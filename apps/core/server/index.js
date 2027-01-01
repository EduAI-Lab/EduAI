// Production entry: react-router-serve's pipeline plus a bounded shutdown drain (#2194).
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequestHandler } from "@react-router/express";
import { configureLoopbackProxy } from "./loopback-proxy.js";
import compression from "compression";
import express from "express";
import morgan from "morgan";
import { createGracefulShutdown, createListenCallback } from "./graceful-shutdown.js";

process.env.NODE_ENV = process.env.NODE_ENV ?? "production";

// Keep TimeoutStopSec in the systemd units above drain + cleanup.
const DRAIN_MS = Number(process.env.SHUTDOWN_DRAIN_MS) || 25_000;
const CLEANUP_MS = 5_000;

const buildPath = path.resolve(process.argv[2] ?? "build/server/index.js");
const build = await import(pathToFileURL(buildPath).href);
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST;

const app = express();
app.disable("x-powered-by");
configureLoopbackProxy(app, process.env);
app.use(compression());
app.use(
  path.posix.join(build.publicPath, "assets"),
  express.static(path.join(build.assetsBuildDirectory, "assets"), {
    immutable: true,
    maxAge: "1y",
  }),
);
app.use(build.publicPath, express.static(build.assetsBuildDirectory));
app.use(express.static("public", { maxAge: "1h" }));
app.use(morgan("tiny"));
app.use(createRequestHandler({ build, mode: process.env.NODE_ENV }));

const onListen = createListenCallback(`http://${host ?? "localhost"}:${port}`);
const server = host ? app.listen(port, host, onListen) : app.listen(port, onListen);

const shutdown = createGracefulShutdown(server, {
  drainMs: DRAIN_MS,
  cleanupMs: CLEANUP_MS,
  cleanup: () => build.entry.module.stopCoreServerRuntime?.(),
});
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => void shutdown(signal));
}
