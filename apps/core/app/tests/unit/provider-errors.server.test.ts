// @vitest-environment node
import { APICallError, NoSuchModelError, NoSuchProviderError, RetryError } from "ai";
import { describe, expect, it } from "vitest";
import {
  classifyProviderFailure,
  createProviderFailure,
  normalizeRetryAfter,
  providerErrorStatusCode,
} from "~/lib/ai/provider-errors.server";

describe("provider error normalization", () => {
  it("builds a stable, sanitized invalid-config response", () => {
    expect(createProviderFailure("openai", "INVALID_PROVIDER_CONFIG")).toEqual({
      ok: false,
      status: 400,
      error: "Provider configuration is invalid",
      code: "INVALID_PROVIDER_CONFIG",
      retryable: false,
      provider: "openai",
    });
  });

  it("classifies a missing registry provider without exposing SDK details", () => {
    const error = new NoSuchProviderError({
      modelId: "secret-model",
      modelType: "languageModel",
      providerId: "openai",
      availableProviders: [],
      message: "api key sk-super-secret is missing",
    });

    const result = classifyProviderFailure("openai", error);

    expect(result).toMatchObject({
      status: 400,
      code: "INVALID_PROVIDER_CONFIG",
      retryable: false,
      provider: "openai",
    });
    expect(JSON.stringify(result)).not.toContain("sk-super-secret");
  });

  it("classifies a missing model as retryable availability failure", () => {
    const error = new NoSuchModelError({
      modelId: "missing-model",
      modelType: "languageModel",
      message: "raw upstream model detail",
    });

    expect(classifyProviderFailure("vllm", error)).toEqual({
      ok: false,
      status: 503,
      error: "Requested model is unavailable",
      code: "MODEL_UNAVAILABLE",
      retryable: true,
      provider: "vllm",
    });
  });

  it("maps provider authentication failures to invalid configuration", () => {
    const error = apiCallError({ statusCode: 401, isRetryable: false });
    expect(classifyProviderFailure("google", error)).toMatchObject({
      status: 400,
      code: "INVALID_PROVIDER_CONFIG",
      retryable: false,
    });
  });

  it("maps transient provider failures and carries only a valid Retry-After hint", () => {
    const error = apiCallError({
      statusCode: 503,
      isRetryable: true,
      responseHeaders: { "Retry-After": "17" },
    });
    expect(classifyProviderFailure("openai", error)).toMatchObject({
      status: 503,
      code: "PROVIDER_UNAVAILABLE",
      retryable: true,
      retryAfter: 17,
    });
  });

  it("does not publish malformed or date-based Retry-After hints", () => {
    for (const value of ["0", "1.5", "Wed, 21 Oct 2026 07:28:00 GMT", -2, null]) {
      expect(normalizeRetryAfter(value)).toBeUndefined();
    }
  });

  it("classifies nested timeout causes without publishing raw messages", () => {
    const secret = "https://provider.test?api_key=secret";
    const timeout = new Error(secret);
    timeout.name = "TimeoutError";
    const result = classifyProviderFailure("vllm", new Error("wrapper", { cause: timeout }));
    expect(result).toMatchObject({
      status: 502,
      code: "PROVIDER_TIMEOUT",
      retryable: true,
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("uses a non-retryable request failure for unknown provider exceptions", () => {
    expect(classifyProviderFailure("ollama", { token: "do-not-leak" })).toEqual({
      ok: false,
      status: 502,
      error: "Provider request failed",
      code: "PROVIDER_REQUEST_FAILED",
      retryable: false,
      provider: "ollama",
    });
  });
});

// #2263: the AI SDK retries 429/5xx itself and then throws RetryError, which
// used to fall through to a non-retryable PROVIDER_REQUEST_FAILED.
describe("provider error normalization: transient failures after SDK retries", () => {
  function exhausted(cause: unknown) {
    return new RetryError({
      message: "Failed after 3 attempts. Last error: Service Unavailable",
      reason: "maxRetriesExceeded",
      errors: [cause, cause, cause],
    });
  }

  it.each([429, 502, 503, 504])("classifies a RetryError around %i as retryable", (statusCode) => {
    const result = classifyProviderFailure(
      "vllm",
      exhausted(apiCallError({ statusCode, isRetryable: true })),
    );
    expect(result).toMatchObject({
      status: 503,
      code: "PROVIDER_UNAVAILABLE",
      retryable: true,
    });
  });

  it("keeps the last attempt's Retry-After hint", () => {
    const last = apiCallError({
      statusCode: 429,
      isRetryable: true,
      responseHeaders: { "retry-after": "9" },
    });
    expect(classifyProviderFailure("ollama", exhausted(last))).toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      retryable: true,
      retryAfter: 9,
    });
  });

  it("unwraps a plain-object AI_RetryError too", () => {
    const last = { name: "AI_APICallError", statusCode: 503, isRetryable: true };
    expect(
      classifyProviderFailure("ollama", { name: "AI_RetryError", lastError: last }),
    ).toMatchObject({ code: "PROVIDER_UNAVAILABLE", retryable: true });
  });

  it("classifies a direct 408 as retryable", () => {
    expect(
      classifyProviderFailure("vllm", apiCallError({ statusCode: 408, isRetryable: true })),
    ).toMatchObject({ code: "PROVIDER_UNAVAILABLE", retryable: true });
  });

  it("keeps a client 400 non-retryable", () => {
    expect(
      classifyProviderFailure("vllm", apiCallError({ statusCode: 400, isRetryable: false })),
    ).toMatchObject({ status: 502, code: "PROVIDER_REQUEST_FAILED", retryable: false });
  });

  it("classifies a connection reset in the cause chain as retryable", () => {
    const reset = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    const fetchFailed = new TypeError("fetch failed", { cause: reset });
    expect(classifyProviderFailure("vllm", fetchFailed)).toMatchObject({
      status: 503,
      code: "PROVIDER_UNAVAILABLE",
      retryable: true,
    });
  });

  it("stops on a self-referential RetryError", () => {
    const loop = new Error("loop");
    loop.name = "AI_RetryError";
    Object.assign(loop, { lastError: loop });
    expect(classifyProviderFailure("vllm", loop).code).toBe("PROVIDER_REQUEST_FAILED");
  });

  it("exposes the upstream status behind a RetryError", () => {
    expect(
      providerErrorStatusCode(exhausted(apiCallError({ statusCode: 503, isRetryable: true }))),
    ).toBe(503);
    expect(providerErrorStatusCode(new Error("connection refused"))).toBeNull();
  });
});

function apiCallError(options: {
  statusCode: number;
  isRetryable: boolean;
  responseHeaders?: Record<string, string>;
}) {
  return new APICallError({
    message: "raw provider error with sk-secret",
    url: "https://provider.test/v1",
    requestBodyValues: { apiKey: "sk-secret" },
    responseBody: "sensitive provider response",
    ...options,
  });
}

// #2009 (prod 2026-10-18/20): the 2B's 16,384-token window refused a 13,313-token
// prompt plus 3,072 output tokens. That must surface as a clear, non-retryable 400,
// not a generic failure a client keeps retrying.
describe("context-window refusals", () => {
  const apiError = (message: string) =>
    new APICallError({
      message,
      url: "http://cmps01/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 400,
      isRetryable: false,
    });

  it.each([
    [
      "LiteLLM",
      "litellm.ContextWindowExceededError: litellm.BadRequestError: ContextWindowExceededError: OpenAIException - This model's maximum context length is 16384 tokens. However, you requested 3072 output tokens and your prompt contains at least 13313 input tokens",
    ],
    [
      "vLLM",
      "This model's maximum context length is 16384 tokens. However, you requested 16385 tokens.",
    ],
  ])("classifies %s's wording as CONTEXT_LENGTH_EXCEEDED", (_label, message) => {
    expect(classifyProviderFailure("vllm", apiError(message))).toMatchObject({
      status: 400,
      code: "CONTEXT_LENGTH_EXCEEDED",
      retryable: false,
      error: expect.stringContaining("Shorten the prompt or lower maxTokens"),
    });
  });

  it("keeps an unrelated 400 as PROVIDER_REQUEST_FAILED", () => {
    const failure = classifyProviderFailure(
      "vllm",
      apiError("temperature must be between 0 and 2"),
    );
    expect(failure.code).toBe("PROVIDER_REQUEST_FAILED");
  });
});
