// @vitest-environment node
/**
 * The help assistant's model call: each attempt gets its own timeout, only
 * failures a retry could fix are retried, and a provider that answered (e.g.
 * 503 "high demand") is never reported as unreachable just because the retry
 * then timed out.
 */
import { APICallError } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);
import { cloudProvidersState } from "../helpers/cloud-providers";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: vi.fn(),
}));

import { generateText } from "ai";
import {
  acquireAiAdmission,
  getAiAdmissionStats,
  resetAiAdmission,
} from "~/lib/ai/admission.server";
import { callAssistantModel } from "~/lib/assistant/assistant-model.server";

const generate = vi.mocked(generateText);

function upstream(statusCode: number) {
  return new APICallError({
    message: `status ${statusCode}`,
    url: "https://provider.test",
    requestBodyValues: {},
    statusCode,
  });
}

const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");

function call() {
  return callAssistantModel({
    provider: "google",
    model: "gemini-flash-latest",
    key: { tier: "SAVED", apiKey: "test-key" },
    messages: [{ role: "user", content: "q" }],
    maxTokens: 100,
  });
}

describe("callAssistantModel", () => {
  beforeEach(() => {
    generate.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("refuses a cloud provider before any call while cloud providers are off (#2275)", async () => {
    cloudProvidersState.enabled = false;
    try {
      expect(await call()).toEqual({ kind: "invalid" });
      expect(generate).not.toHaveBeenCalled();
    } finally {
      cloudProvidersState.enabled = true;
    }
  });

  it("gives each attempt its own timeout and does not let the SDK retry", async () => {
    generate.mockResolvedValue({ text: " answer " } as Awaited<ReturnType<typeof generateText>>);
    expect(await call()).toEqual({ kind: "success", text: "answer" });
    const options = generate.mock.calls[0]![0];
    expect(options.maxRetries).toBe(0);
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("retries a 503 once and succeeds", async () => {
    generate
      .mockRejectedValueOnce(upstream(503))
      .mockResolvedValueOnce({ text: "ok" } as Awaited<ReturnType<typeof generateText>>);
    expect(await call()).toEqual({ kind: "success", text: "ok" });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1]![0].abortSignal).not.toBe(generate.mock.calls[0]![0].abortSignal);
  });

  it("reports the 503 when the retry then times out", async () => {
    generate.mockRejectedValueOnce(upstream(503)).mockRejectedValueOnce(timeout());
    expect(await call()).toEqual({ kind: "upstream_error", status: 503 });
  });

  it("is a transport failure only when no attempt got an answer", async () => {
    generate.mockRejectedValue(timeout());
    expect(await call()).toEqual({ kind: "transport_failure" });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 429])("does not retry a %i", async (status) => {
    generate.mockRejectedValue(upstream(status));
    expect(await call()).toEqual({ kind: "upstream_error", status });
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

function localCall() {
  return callAssistantModel({
    provider: "ollama",
    model: "llama3.2",
    key: { tier: "PLATFORM", apiKey: "" },
    messages: [{ role: "user", content: "q" }],
    maxTokens: 100,
  });
}

describe("callAssistantModel — local inference admission", () => {
  beforeEach(() => {
    generate.mockReset();
    resetAiAdmission();
    vi.stubEnv("AI_MAX_INFLIGHT", "1");
    vi.stubEnv("AI_ADMISSION_WAIT_MS", "1");
  });

  afterEach(() => {
    resetAiAdmission();
    vi.unstubAllEnvs();
  });

  it("holds a slot for the call and releases it afterwards", async () => {
    generate.mockImplementation(async () => {
      expect(getAiAdmissionStats().inflight).toBe(1);
      return { text: "ok" } as Awaited<ReturnType<typeof generateText>>;
    });
    expect(await localCall()).toEqual({ kind: "success", text: "ok" });
    expect(getAiAdmissionStats().inflight).toBe(0);
  });

  it("is busy, without calling the model, when no slot frees up in time", async () => {
    await acquireAiAdmission();
    expect(await localCall()).toEqual({ kind: "busy" });
    expect(generate).not.toHaveBeenCalled();
  });
});
