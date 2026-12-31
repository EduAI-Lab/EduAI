/** Verify campus-only configuration, bounded inference and release on every path. */
import { afterEach, expect, it, vi } from "vitest";
import { consumerProvider } from "~/lib/extensions-v1/consumer-provider.server";
const { run, release } = vi.hoisted(() => ({ run: vi.fn(), release: vi.fn() }));
vi.mock("~/lib/ai/admission.server", () => ({
  aiRequestTimeoutMs: () => 5000,
  acquireAiAdmission: async (_signal: AbortSignal, lane: string) => {
    expect(lane).toBe("extension");
    return { release };
  },
}));
vi.mock("~/lib/ai/completion.server", () => ({ runCompletion: run }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("does not enable inference without an explicit campus model and positive budget", () => {
  for (const [model, budget] of [
    ["other:model", "10"],
    ["vllm:test", ""],
    ["vllm:test", "0"],
    ["vllm:test", "2.5"],
  ]) {
    vi.stubEnv("EXTENSION_CAMPUS_MODEL", model);
    vi.stubEnv("EXTENSION_DAILY_REQUEST_LIMIT", budget);
    expect(consumerProvider()).toBeUndefined();
  }
});
it("uses Core admission with fixed output and conservatively reports uncertain results", async () => {
  vi.stubEnv("EXTENSION_CAMPUS_MODEL", "vllm:test");
  vi.stubEnv("EXTENSION_DAILY_REQUEST_LIMIT", "2");
  const provider = consumerProvider()!;
  expect(provider.dailyLimit).toBe(2);
  const input = { prompt: "demo", resource_id: "external:demo" };
  run.mockResolvedValueOnce({
    ok: true,
    streaming: false,
    body: { content: "test", model: "vllm:test", usage: { totalTokens: 4 } },
  });
  expect(await provider.execute(input, "tx")).toEqual({
    status: "SUCCEEDED",
    usage: 4,
    text: "test",
  });
  expect(run).toHaveBeenCalledWith({
    model: "vllm:test",
    apiKeys: {},
    extensionRequestId: "tx",
    systemPrompt: expect.any(String),
    messages: [{ role: "user", content: "demo" }],
    streaming: false,
    maxTokens: 512,
    signal: expect.anything(),
  });
  run.mockResolvedValueOnce({ ok: false, status: 504 });
  await expect(provider.execute(input, "tx2")).rejects.toThrow("unconfirmed_completion");
  expect(run).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(2);
});
