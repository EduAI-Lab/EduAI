// @vitest-environment node
// /api/completion abortSignal + provider-setup error coverage (#858 review).
import type { JsonObject } from "~/lib/json-value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    streamText: vi.fn(),
  };
});

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/auth/guards.server", () => ({
  enforceAdminIfApiKey: vi.fn().mockResolvedValue({ response: null, session: null }),
  requireServiceKey: vi.fn().mockResolvedValue(null),
}));

vi.mock("~/lib/ai/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/providers")>();
  return {
    ...actual,
    createAIProviderRegistry: vi.fn(),
    mergeLocalInferenceFromEnv: vi.fn((settings) => settings),
  };
});

vi.mock("~/lib/ai/providers.server", () => ({
  resolveActiveChatModel: vi.fn(),
}));

vi.mock("~/lib/ai/admission.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/admission.server")>();
  return {
    ...actual,
    acquireAiAdmission: vi.fn().mockResolvedValue({ release: vi.fn(), waitedMs: 0 }),
    withAdmissionRelease: vi.fn((response: Response) => response),
  };
});

vi.mock("~/lib/ai/routing/fleet/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/routing/fleet/registry")>();
  return {
    ...actual,
    fleetRoutingEnabled: vi.fn().mockReturnValue(false),
  };
});

vi.mock("~/lib/ai/routing/fleet/resolve-fleet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/routing/fleet/resolve-fleet")>();
  return {
    ...actual,
    resolveFleetHost: vi.fn(),
  };
});

vi.mock("~/lib/user-provider-settings.server", () => ({
  getUserProviderSettings: vi.fn().mockResolvedValue({}),
}));

import { APICallError, streamText } from "ai";
import { action } from "~/routes/api/completion";
import { auth } from "~/lib/auth/server";
import { createAIProviderRegistry } from "~/lib/ai/providers";
import { fleetRoutingEnabled } from "~/lib/ai/routing/fleet/registry";
import { FleetUnavailableError, resolveFleetHost } from "~/lib/ai/routing/fleet/resolve-fleet";
import { resolveActiveChatModel } from "~/lib/ai/providers.server";
import { acquireAiAdmission } from "~/lib/ai/admission.server";
import { getUserProviderSettings } from "~/lib/user-provider-settings.server";
import type { RouteRequestBody } from "../helpers/route-fixtures";

function makeRequest(body: RouteRequestBody, signal?: AbortSignal): Parameters<typeof action>[0] {
  return {
    request: new Request("http://localhost/api/completion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
    url: new URL("http://localhost/api/completion"),
    pattern: "/api/completion",
    params: {},
    context: {} as never,
  } as Parameters<typeof action>[0];
}

function baseBody(overrides: JsonObject = {}) {
  return {
    model: "vllm:test-model",
    apiKeys: { vllm: { isEnabled: true, baseUrl: "http://localhost:8001" } },
    systemPrompt: "You are a helpful assistant.",
    messages: [{ role: "user", content: "Hello" }],
    streaming: false,
    ...overrides,
  };
}

function mockStream() {
  vi.mocked(streamText).mockResolvedValue({
    consumeStream: vi.fn().mockResolvedValue(undefined),
    text: Promise.resolve("Done."),
    usage: Promise.resolve({ promptTokens: 1, completionTokens: 2 }),
    finishReason: Promise.resolve("stop"),
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUserProviderSettings).mockResolvedValue({});
  process.env.VLLM_BASE_URL = "http://localhost:8001";
  vi.mocked(fleetRoutingEnabled).mockReturnValue(false);
  vi.mocked(resolveActiveChatModel).mockResolvedValue({
    name: "Test model",
    supportsTools: false,
    supportsImages: false,
    maxTokens: 16_384,
  });
  vi.mocked(acquireAiAdmission).mockResolvedValue({ release: vi.fn(), waitedMs: 0 });

  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "user-1", role: "STUDENT" },
  } as never);

  vi.mocked(createAIProviderRegistry).mockReturnValue({
    languageModel: vi.fn().mockReturnValue({ provider: "vllm", modelId: "test-model" }),
  } as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/completion review regressions", () => {
  // #2009 (prod outage 2026-10-18): after an abort, AI SDK 4 leaves the result
  // promises pending forever. A client that hung up mid-answer used to keep its
  // admission slot, and eight of them blocked every local-model request.
  it("frees the admission slot when the client hangs up mid-answer", async () => {
    const release = vi.fn();
    vi.mocked(acquireAiAdmission).mockResolvedValue({ release, waitedMs: 0 });
    const never = new Promise<never>(() => {});
    const controller = new AbortController();
    // Hang up once the model call has started, i.e. mid-answer.
    vi.mocked(streamText).mockImplementation((() => {
      setTimeout(() => controller.abort(), 10);
      return {
        consumeStream: vi.fn().mockResolvedValue(undefined),
        text: never,
        usage: never,
        finishReason: never,
      };
    }) as never);

    const res = await action(makeRequest(baseBody(), controller.signal));

    expect(res.status).toBe(499);
    expect(release).toHaveBeenCalledTimes(1);
  });

  // #2009, the real trigger (prod 2026-10-20): the 2B refused a prompt one token
  // over its context window. The error arrives inside the stream, which left the
  // result promises pending forever, so the request hung and leaked its slot.
  it("fails at once with CONTEXT_LENGTH_EXCEEDED when the model refuses the prompt mid-stream", async () => {
    const release = vi.fn();
    vi.mocked(acquireAiAdmission).mockResolvedValue({ release, waitedMs: 0 });
    const never = new Promise<never>(() => {});
    vi.mocked(streamText).mockImplementation(((options: {
      onError?: (event: { error: unknown }) => void;
    }) => {
      setTimeout(
        () =>
          options.onError?.({
            error: new APICallError({
              message:
                "litellm.ContextWindowExceededError: This model's maximum context length is 16384 tokens. However, you requested 3072 output tokens and your prompt contains at least 13313 input tokens",
              url: "http://cmps01/v1/chat/completions",
              requestBodyValues: {},
              statusCode: 400,
              isRetryable: false,
            }),
          }),
        10,
      );
      return {
        consumeStream: vi.fn().mockResolvedValue(undefined),
        text: never,
        usage: never,
        finishReason: never,
      };
    }) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const started = Date.now();
    const res = await action(makeRequest(baseBody({ maxTokens: 3072 })));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      code: "CONTEXT_LENGTH_EXCEEDED",
      retryable: false,
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("answers 504 and frees the slot when the request outlives AI_REQUEST_TIMEOUT_MS", async () => {
    process.env.AI_REQUEST_TIMEOUT_MS = "30";
    try {
      const release = vi.fn();
      vi.mocked(acquireAiAdmission).mockResolvedValue({ release, waitedMs: 0 });
      const never = new Promise<never>(() => {});
      vi.mocked(streamText).mockResolvedValue({
        consumeStream: vi.fn().mockResolvedValue(undefined),
        text: never,
        usage: never,
        finishReason: never,
      } as never);

      const res = await action(makeRequest(baseBody()));

      expect(res.status).toBe(504);
      await expect(res.json()).resolves.toEqual({ error: "AI request timed out" });
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.AI_REQUEST_TIMEOUT_MS;
    }
  });

  it("passes streamText an abortSignal that follows the request's", async () => {
    const controller = new AbortController();
    const args = makeRequest(baseBody(), controller.signal);
    mockStream();

    const res = await action(args);
    expect(res.status).toBe(200);

    // #2009: the request's signal combined with a deadline, so it is a different
    // object, but a client abort still reaches the provider call.
    const passed = vi.mocked(streamText).mock.calls.at(-1)?.[0].abortSignal;
    expect(passed).toBeInstanceOf(AbortSignal);
    expect(passed?.aborted).toBe(false);
    controller.abort();
    expect(passed?.aborted).toBe(true);

    await expect(res.json()).resolves.toEqual({
      content: "Done.",
      model: "vllm:test-model",
      usage: { promptTokens: 1, completionTokens: 2 },
      finishReason: "stop",
    });
  });

  it("returns a sanitized provider contract when languageModel() throws", async () => {
    const setupError = new Error("AI_NoSuchProviderError: key sk-do-not-leak");
    setupError.name = "AI_NoSuchProviderError";
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    vi.mocked(createAIProviderRegistry).mockReturnValue({
      languageModel: vi.fn().mockImplementation(() => {
        throw setupError;
      }),
    } as never);

    const res = await action(makeRequest(baseBody()));
    expect(res.status).toBe(400);

    const body = await res.json();
    expect(body).toEqual({
      error: "Provider configuration is invalid",
      code: "INVALID_PROVIDER_CONFIG",
      retryable: false,
      provider: "vllm",
    });
    expect(JSON.stringify(body)).not.toContain("sk-do-not-leak");
    expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain("sk-do-not-leak");
    expect(streamText).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it("treats a missing client API key as invalid provider configuration", async () => {
    const res = await action(
      makeRequest(
        baseBody({
          model: "openai:gpt-4o",
          apiKeys: { openai: { isEnabled: true } },
        }),
      ),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Provider configuration is invalid",
      code: "INVALID_PROVIDER_CONFIG",
      retryable: false,
      provider: "openai",
    });
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
  });

  it("preserves stored secrets and base URLs while honoring explicit request enablement", async () => {
    vi.mocked(getUserProviderSettings).mockResolvedValue({
      openai: {
        apiKey: "stored-openai-secret",
        baseUrl: "https://stored.example.test/v1",
        isEnabled: false,
      },
    });
    mockStream();

    const res = await action(
      makeRequest(
        baseBody({
          model: "openai:gpt-4o",
          apiKeys: {
            openai: {
              apiKey: "__core_stored__",
              baseUrl: "https://request.example.test/v1",
              isEnabled: true,
            },
          },
        }),
      ),
    );

    expect(res.status).toBe(200);
    expect(createAIProviderRegistry).toHaveBeenCalledWith(
      expect.objectContaining({
        openai: {
          apiKey: "stored-openai-secret",
          baseUrl: "https://stored.example.test/v1",
          isEnabled: true,
        },
      }),
    );
  });

  it("honors an explicit request isEnabled:false over a stored enabled row", async () => {
    vi.mocked(getUserProviderSettings).mockResolvedValue({
      openai: {
        apiKey: "stored-openai-secret",
        baseUrl: "https://stored.example.test/v1",
        isEnabled: true,
      },
    });
    mockStream();

    const res = await action(
      makeRequest(
        baseBody({
          model: "openai:gpt-4o",
          apiKeys: {
            openai: {
              apiKey: "__core_stored__",
              isEnabled: false,
            },
          },
        }),
      ),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "Provider configuration is invalid",
      code: "INVALID_PROVIDER_CONFIG",
      retryable: false,
      provider: "openai",
    });
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
  });

  it("falls back to the stored isEnabled when the request omits it", async () => {
    vi.mocked(getUserProviderSettings).mockResolvedValue({
      openai: {
        apiKey: "stored-openai-secret",
        baseUrl: "https://stored.example.test/v1",
        isEnabled: true,
      },
    });
    mockStream();

    const res = await action(
      makeRequest(
        baseBody({
          model: "openai:gpt-4o",
          apiKeys: {
            openai: { apiKey: "__core_stored__" },
          },
        }),
      ),
    );

    expect(res.status).toBe(200);
    expect(createAIProviderRegistry).toHaveBeenCalledWith(
      expect.objectContaining({
        openai: expect.objectContaining({ isEnabled: true }),
      }),
    );
  });

  it("maps fleet model unavailability to the stable 503 contract", async () => {
    vi.mocked(fleetRoutingEnabled).mockReturnValue(true);
    vi.mocked(resolveFleetHost).mockRejectedValue(
      new FleetUnavailableError("internal fleet host details"),
    );

    const res = await action(makeRequest(baseBody()));

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "Requested model is unavailable",
      code: "MODEL_UNAVAILABLE",
      retryable: true,
      provider: "vllm",
    });
  });

  it("falls back to a keyed BYOK provider on fleet outage and forwards the complete held-key map (#1645)", async () => {
    // The UBC fleet is down for the selected vLLM model, but the caller holds
    // keys for multiple BYOK providers. Core must switch to the first usable
    // fallback (openai:gpt-4o-mini, the default order) AND build the provider
    // registry from EVERY held key — not only the fallback's — so a request
    // path forcing FleetUnavailableError proves the full map reaches the
    // provider layer (reviewer follow-up: resolver-only mocks can't show this).
    vi.mocked(fleetRoutingEnabled).mockReturnValue(true);
    vi.mocked(resolveFleetHost).mockRejectedValue(
      new FleetUnavailableError("internal fleet host details"),
    );
    mockStream();

    const res = await action(
      makeRequest(
        baseBody({
          model: "vllm:test-model",
          apiKeys: {
            vllm: { isEnabled: true, baseUrl: "http://localhost:8001" },
            openai: { isEnabled: true, apiKey: "sk-openai-do-not-leak" },
            google: { isEnabled: true, apiKey: "sk-google-do-not-leak" },
          },
        }),
      ),
    );

    expect(res.status).toBe(200);
    // The response reports the fallback model actually used, not the down vLLM one.
    await expect(res.json()).resolves.toEqual(
      expect.objectContaining({ model: "openai:gpt-4o-mini" }),
    );

    // The registry was built from the COMPLETE held-key map: the fallback
    // provider's key AND every other held key (so a later outage could reach a
    // different one), not just the selected provider's.
    const registryArg = vi.mocked(createAIProviderRegistry).mock.calls.at(-1)?.[0] as Record<
      string,
      { apiKey?: string }
    >;
    expect(registryArg).toMatchObject({
      openai: expect.objectContaining({ apiKey: "sk-openai-do-not-leak" }),
      google: expect.objectContaining({ apiKey: "sk-google-do-not-leak" }),
    });
  });

  it("normalizes a transient upstream failure and valid retry hint", async () => {
    vi.mocked(streamText).mockRejectedValue(
      new APICallError({
        message: "upstream said sk-sensitive-value",
        url: "https://provider.test/v1/chat",
        requestBodyValues: { apiKey: "sk-sensitive-value" },
        statusCode: 503,
        responseHeaders: { "retry-after": "12" },
        responseBody: "private upstream body",
        isRetryable: true,
      }),
    );

    const res = await action(makeRequest(baseBody()));

    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("12");
    const body = await res.json();
    expect(body).toEqual({
      error: "Provider is temporarily unavailable",
      code: "PROVIDER_UNAVAILABLE",
      retryable: true,
      provider: "vllm",
    });
    expect(JSON.stringify(body)).not.toContain("sk-sensitive-value");
  });

  it("returns the selected fleet host for extension observability", async () => {
    vi.mocked(fleetRoutingEnabled).mockReturnValue(true);
    vi.mocked(resolveFleetHost).mockResolvedValue({
      serverId: "cmps03",
      baseUrl: "http://cmps03.ok.ubc.ca:8001",
      reason: "background-round-robin",
    });
    mockStream();

    const res = await action(
      makeRequest(
        baseBody({
          routingContext: {
            feature: "question-maker",
            jobType: "background",
          },
        }),
      ),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Fleet-Server")).toBe("cmps03");
  });

  it("rejects an excessive completion token budget before provider work", async () => {
    mockStream();

    const res = await action(makeRequest(baseBody({ maxTokens: 1_000_000 })));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "maxTokens must be between 1 and 16384",
    });
    expect(streamText).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });

  it("rejects an out-of-range temperature before admission or provider work", async () => {
    mockStream();

    const res = await action(makeRequest(baseBody({ temperature: 2.01 })));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "temperature must be between 0 and 2",
    });
    expect(streamText).not.toHaveBeenCalled();
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });

  it("rejects oversized JSON streamed without Content-Length before provider work", async () => {
    vi.stubEnv("COMPLETION_MAX_BODY_BYTES", "96");
    const chunks = [
      '{"model":"vllm:test-model","systemPrompt":"',
      "x".repeat(128),
      '","messages":[{"role":"user","content":"Hello"}]}',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    });
    const request = new Request("http://localhost/api/completion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const res = await action({
      request,
      url: new URL(request.url),
      pattern: "/api/completion",
      params: {},
      context: {} as never,
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: "Completion request body exceeds size limit",
    });
    expect(streamText).not.toHaveBeenCalled();
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });

  it("rejects a body that exceeds the cap despite a lying Content-Length", async () => {
    vi.stubEnv("COMPLETION_MAX_BODY_BYTES", "96");
    const bodyText = JSON.stringify(baseBody({ systemPrompt: "x".repeat(128) }));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(bodyText));
        controller.close();
      },
    });
    const request = new Request("http://localhost/api/completion", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": "10",
      },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const res = await action({
      request,
      url: new URL(request.url),
      pattern: "/api/completion",
      params: {},
      context: {} as never,
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: "Completion request body exceeds size limit",
    });
    expect(streamText).not.toHaveBeenCalled();
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });

  it("rejects an over-limit declared Content-Length before reading the body", async () => {
    vi.stubEnv("COMPLETION_MAX_BODY_BYTES", "96");
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const request = new Request("http://localhost/api/completion", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": "97",
      },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const res = await action({
      request,
      url: new URL(request.url),
      pattern: "/api/completion",
      params: {},
      context: {} as never,
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: "Completion request body exceeds size limit",
    });
    // Do not tear down the request socket before the adapter can flush the 413.
    expect(cancel).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });

  it("rejects an oversized system prompt with deterministic field limits", async () => {
    vi.stubEnv("COMPLETION_MAX_SYSTEM_PROMPT_CHARS", "8");

    const res = await action(makeRequest(baseBody({ systemPrompt: "too long!" })));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "systemPrompt exceeds maximum length",
    });
    expect(streamText).not.toHaveBeenCalled();
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });

  it("denies an inactive model before local admission or provider work", async () => {
    vi.mocked(resolveActiveChatModel).mockResolvedValue(null);
    mockStream();

    const res = await action(makeRequest(baseBody({ model: "vllm:inactive-model" })));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: 'Model "vllm:inactive-model" is not active in the Core model catalog',
    });
    expect(streamText).not.toHaveBeenCalled();
    expect(createAIProviderRegistry).not.toHaveBeenCalled();
    expect(acquireAiAdmission).not.toHaveBeenCalled();
  });
});
