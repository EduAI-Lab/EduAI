// @vitest-environment node
import http from "node:http";
import type { AddressInfo } from "node:net";
// @ts-expect-error -- express ships no types; the test pins its listen-error behaviour.
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGracefulShutdown, createListenCallback } from "../../../server/graceful-shutdown.js";

const servers: http.Server[] = [];
const agents: http.Agent[] = [];

afterEach(() => {
  for (const agent of agents.splice(0)) agent.destroy();
  for (const server of servers.splice(0)) server.closeAllConnections();
});

/** A server whose `/slow?ms=N` route answers after N ms. */
async function startServer(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => {
    const ms = Number(new URL(req.url ?? "/", "http://x").searchParams.get("ms") ?? 0);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("start ");
    setTimeout(() => res.end("end"), ms);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

function get(
  port: number,
  path: string,
  agent: http.Agent,
): Promise<{ body: string; connection?: string; error?: string }> {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ body, connection: res.headers.connection }));
      res.on("error", (err) => resolve({ body, error: err.message }));
      res.on("aborted", () => resolve({ body, error: "aborted" }));
    });
    req.on("error", (err) => resolve({ body: "", error: err.message }));
  });
}

function keepAliveAgent(): http.Agent {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
  agents.push(agent);
  return agent;
}

const quietLog = () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe("createGracefulShutdown (#2194)", () => {
  it("closes idle keep-alive sockets at once instead of waiting out the drain", async () => {
    const { server, port } = await startServer();
    const agent = keepAliveAgent();
    await get(port, "/slow?ms=0", agent); // leaves one idle kept-alive socket
    const exit = vi.fn();
    const cleanup = vi.fn();

    const started = Date.now();
    await createGracefulShutdown(server, { drainMs: 5_000, cleanup, exit, log: quietLog() })(
      "SIGTERM",
    );

    expect(Date.now() - started).toBeLessThan(1_000);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("lets an in-flight request finish inside the drain window", async () => {
    const { server, port } = await startServer();
    const agent = keepAliveAgent();
    const exit = vi.fn();
    const log = quietLog();

    const inFlight = get(port, "/slow?ms=300", agent);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const done = createGracefulShutdown(server, { drainMs: 5_000, exit, log })("SIGTERM");

    expect((await inFlight).body).toBe("start end");
    await done;
    expect(log.warn).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("asks clients to drop a reused keep-alive socket during the drain", async () => {
    const { server, port } = await startServer();
    const agent = keepAliveAgent();
    await get(port, "/slow?ms=0", agent);
    // Simulate the proxy reusing the idle socket before the idle sweep reaches it.
    vi.spyOn(server, "closeIdleConnections").mockImplementation(() => {});
    const exit = vi.fn();
    const done = createGracefulShutdown(server, { drainMs: 5_000, exit, log: quietLog() })(
      "SIGTERM",
    );

    expect(await get(port, "/slow?ms=0", agent)).toEqual({
      body: "start end",
      connection: "close",
    });
    await done;
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("cuts requests that outlive the drain and still exits cleanly", async () => {
    const { server, port } = await startServer();
    const exit = vi.fn();
    const cleanup = vi.fn();
    const log = quietLog();

    const stuck = get(port, "/slow?ms=60000", keepAliveAgent());
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    await createGracefulShutdown(server, { drainMs: 200, cleanup, exit, log })("SIGTERM");

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(log.warn).toHaveBeenCalledWith(
      "[shutdown] drain timeout; closing remaining connections",
    );
    expect((await stuck).body).toBe("start ");
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("skips the rest of the drain on a second signal", async () => {
    const { server, port } = await startServer();
    const exit = vi.fn();
    const log = quietLog();
    void get(port, "/slow?ms=60000", keepAliveAgent());
    await new Promise((resolve) => setTimeout(resolve, 50));

    const shutdown = createGracefulShutdown(server, { drainMs: 60_000, exit, log });
    const first = shutdown("SIGINT");
    const second = shutdown("SIGINT");

    expect(second).toBe(first);
    await first;
    expect(log.warn).toHaveBeenCalledWith("[shutdown] drain forced; closing remaining connections");
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("bounds a hanging cleanup and exits anyway", async () => {
    const { server } = await startServer();
    const exit = vi.fn();
    const log = quietLog();

    await createGracefulShutdown(server, {
      drainMs: 1_000,
      cleanupMs: 100,
      cleanup: () => new Promise(() => {}),
      exit,
      log,
    })("SIGTERM");

    expect(log.error).toHaveBeenCalledWith("[shutdown] cleanup failed:", "cleanup exceeded 100ms");
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe("createListenCallback (#2194)", () => {
  it("exits non-zero when the port is already taken", async () => {
    const { port } = await startServer();
    const exit = vi.fn();
    const log = quietLog();
    const done = new Promise<void>((resolve) => exit.mockImplementation(() => resolve()));

    servers.push(express().listen(port, "127.0.0.1", createListenCallback("url", { exit, log })));
    await done;

    expect(exit).toHaveBeenCalledWith(1);
    expect(log.error).toHaveBeenCalledWith(
      "[core-server] failed to listen on url:",
      expect.stringContaining("EADDRINUSE"),
    );
    expect(log.log).not.toHaveBeenCalled();
  });

  it("logs the address and stays up once listening", async () => {
    const exit = vi.fn();
    const log = quietLog();
    const listening = new Promise<void>((resolve) => log.log.mockImplementation(() => resolve()));

    const server = express().listen(0, "127.0.0.1", createListenCallback("url", { exit, log }));
    servers.push(server);
    await listening;

    expect(log.log).toHaveBeenCalledWith("[core-server] url");
    expect(exit).not.toHaveBeenCalled();
    server.close();
  });
});
