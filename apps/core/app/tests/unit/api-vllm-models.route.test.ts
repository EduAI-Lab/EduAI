// @vitest-environment node
// #1213 — GET /api/vllm-models: ADMIN-only, proxies the vLLM /models
// endpoint, and maps connection/SSL/timeout failures to friendly hints.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

import { action, loader } from "~/routes/api/vllm-models";
import { auth } from "~/lib/auth/server";
import { resetFleetRegistryCache } from "~/lib/ai/routing/fleet/registry";

function makeArgs() {
  return {
    request: new Request("http://localhost/api/vllm-models"),
    params: {},
    context: {} as never,
  } as never;
}

const ORIGINAL_FETCH = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "admin-1", role: "ADMIN" },
  } as never);
});

afterEach(() => {
  global.fetch = ORIGINAL_FETCH;
  vi.unstubAllEnvs();
  resetFleetRegistryCache();
});

describe("GET /api/vllm-models", () => {
  it("keeps cmps02 and cmps03 models and reports partial failures without duplicates", async () => {
    vi.stubEnv("VLLM_API_KEY", "test");
    vi.stubEnv("VLLM_FLEET_CHAT_URLS", "http://cmps01:8001,http://cmps02:8001,http://cmps03:8001");
    resetFleetRegistryCache();
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "shared" }, { id: "27b" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "shared" }, { id: "qwen4-35b-a3b" }] }));
    const body = await (await loader(makeArgs())).json();
    expect(body.models).toEqual([{ id: "shared" }, { id: "27b" }, { id: "qwen4-35b-a3b" }]);
    expect(body.servers[0].error).toContain("503");
    expect(body.servers[2].models).toEqual(["shared", "qwen4-35b-a3b"]);
  });

  it("returns 403 for a non-admin", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);
    const res = await loader(makeArgs());
    expect(res.status).toBe(403);
  });

  it("returns 403 for anonymous callers", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    const res = await loader(makeArgs());
    expect(res.status).toBe(403);
  });

  it("maps the proxy's model list on success", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "llama-3", owned_by: "vllm", created: 1 }] }), {
        status: 200,
      }),
    ) as never;

    const res = await loader(makeArgs());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.models).toEqual([{ id: "llama-3", owned_by: "vllm", created: 1 }]);
  });

  it("passes through a non-ok upstream status", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 502, statusText: "Bad Gateway" })) as never;

    const res = await loader(makeArgs());
    expect(res.status).toBe(502);
  });

  it("maps ECONNREFUSED to a configuration hint with a 500", async () => {
    global.fetch = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      ) as never;

    const res = await loader(makeArgs());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toContain("VLLM_BASE_URL");
  });

  it("maps an AbortError (timeout) to a friendly message", async () => {
    global.fetch = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" })) as never;

    const res = await loader(makeArgs());
    const body = await res.json();
    expect(body.error).toContain("timeout");
  });
});

// #2390 — never publish partial capability evidence after the shared sync budget expires.
it("aborts active inference and preserves inventory without starting queued probes", async () => {
  vi.stubEnv("VLLM_API_KEY", "test");
  vi.stubEnv("VLLM_FLEET_CHAT_URLS", "http://cmps01:8001");
  resetFleetRegistryCache();
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const timer = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 50_000 ? deadline.signal : timeout(ms)));
  const ids = ["qwen4-35b-a3b", "queued"];
  const request = new Request("http://localhost/api/vllm-models", {
    method: "POST",
    headers: { "X-EduAI-Sync": "vllm" },
  });
  let active: AbortSignal | null | undefined;
  global.fetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: ids.map((id) => ({ id })) }))
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ pipeline_tag: "image-text-to-text" }))
    .mockImplementationOnce(async (_url, init) => {
      active = init?.signal;
      deadline.abort();
      throw new Error("cancelled");
    });
  try {
    const response = await action({ request } as never);
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({
      servers: [expect.objectContaining({ models: ids })],
      error: expect.stringContaining("retry"),
    });
    expect(active?.aborted).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(4);
    expect(global.fetch).toHaveBeenLastCalledWith(
      expect.stringContaining("/v1/chat/completions"),
      expect.anything(),
    );
  } finally {
    timer.mockRestore();
  }
});

// A background read or non-admin request must never dispatch synthetic inference.
it("rejects sync without the explicit header or an admin session", async () => {
  global.fetch = vi.fn();
  const args = (headers: Record<string, string>) =>
    ({
      request: new Request("http://localhost/api/vllm-models", { method: "POST", headers }),
    }) as never;
  expect((await action(args({}))).status).toBe(400);
  vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
  expect((await action(args({ "X-EduAI-Sync": "vllm" }))).status).toBe(403);
  expect(global.fetch).not.toHaveBeenCalled();
});
