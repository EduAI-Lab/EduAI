// @vitest-environment node
// #2259: a model that sends a few tokens and then stalls must not hang course chat.
import type { LanguageModelV1StreamPart } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouteRequestBody } from "../helpers/route-fixtures";

vi.mock("~/lib/ai/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/providers")>();
  return { ...actual, createAIProviderRegistry: vi.fn() };
});

vi.mock("~/lib/ai/embedding", () => ({
  findRelevantContent: vi.fn().mockResolvedValue([]),
  generateEmbedding: vi.fn().mockResolvedValue([]),
  processMaterialEmbeddings: vi.fn(),
}));

vi.mock("~/lib/agent-tools", () => ({
  buildAdminSystemPrompt: vi.fn().mockReturnValue(""),
  chatbotTypeFromMode: vi.fn().mockReturnValue("learning"),
  createChatTools: vi.fn().mockReturnValue({}),
  isPrivilegedChatMode: vi.fn().mockReturnValue(false),
  parseChatMode: vi.fn().mockReturnValue("learning"),
  pickCoreAdminChatTools: vi.fn((tools) => tools),
  ADMIN_CORE_TOOL_NAMES: [],
}));

vi.mock("~/lib/auth/server", () => ({ auth: { api: { getSession: vi.fn() } } }));

vi.mock("~/lib/auth/guards.server", () => ({
  enforceAdminIfApiKey: vi.fn().mockResolvedValue({ response: null, session: null }),
}));

vi.mock("~/lib/auth/course-access.server", () => ({
  resolveCourseAccessWithCourse: vi.fn().mockResolvedValue({
    course: { id: "course-1", isPublished: true, code: "COSC101" },
    access: { level: "student" },
  }),
}));

vi.mock("~/lib/ai/providers.server", async () => ({
  ...(await vi.importActual<typeof import("~/lib/ai/providers.server")>(
    "~/lib/ai/providers.server",
  )),
  getChatModelCapabilities: vi.fn().mockResolvedValue({
    supportsTools: false,
    maxTokens: null,
    name: null,
  }),
  modelSupportsTools: vi.fn().mockResolvedValue(false),
}));

vi.mock("~/lib/assistive-events.server", () => ({
  recordResponseComplianceEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/policy.server", () => ({
  getPolicy: vi.fn().mockResolvedValue(false),
  invalidatePolicyCache: vi.fn(),
}));

vi.mock("~/lib/user-provider-settings.server", () => ({
  getUserProviderSettings: vi.fn().mockResolvedValue({}),
}));

vi.mock("~/lib/ai/routing/fleet/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/routing/fleet/registry")>();
  return { ...actual, fleetRoutingEnabled: vi.fn(() => false) };
});

vi.mock("~/lib/ai/routing/fleet/resolve-fleet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/ai/routing/fleet/resolve-fleet")>();
  return { ...actual, resolveFleetHost: vi.fn(), resolveFleetHostAfterFailure: vi.fn() };
});

vi.mock("~/lib/prisma.server", () => ({
  default: {
    chat: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    chatMessage: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn(), createMany: vi.fn() },
    course: { findFirst: vi.fn(), findUnique: vi.fn() },
    aIModel: { findFirst: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
  },
}));

import { action } from "~/routes/api/chat";
import { createAIProviderRegistry } from "~/lib/ai/providers";
import { getChatModelCapabilities } from "~/lib/ai/providers.server";
import { fleetRoutingEnabled } from "~/lib/ai/routing/fleet/registry";
import {
  resolveFleetHost,
  resolveFleetHostAfterFailure,
} from "~/lib/ai/routing/fleet/resolve-fleet";
import { getAiAdmissionStats, resetAiAdmission } from "~/lib/ai/admission.server";
import { resetRateLimitsForTests } from "~/lib/auth/rate-limit.server";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";

const CHAT_ID = "cjld2cjxh0000qzrmn831i7rn";
const ENV_KEYS = [
  "AI_STREAM_STALL_TIMEOUT_MS",
  "AI_STREAM_FIRST_TOKEN_TIMEOUT_MS",
  "AWS_BEARER_TOKEN_BEDROCK",
  "FLEET_STREAM_PROBE_MS",
  "VLLM_BASE_URL",
  "OLLAMA_BASE_URL",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** Upstream state the test inspects after the turn. */
let upstreamSignal: AbortSignal | undefined;

/** A model that streams `tokens` and then neither sends more nor closes, like `[mock:hang]`. */
function stallingModel(tokens: string[]) {
  return new MockLanguageModelV1({
    doStream: async ({ abortSignal }) => {
      upstreamSignal = abortSignal;
      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        start(controller) {
          for (const textDelta of tokens) controller.enqueue({ type: "text-delta", textDelta });
          // Like fetch: the body only ends when the request is aborted.
          abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason), {
            once: true,
          });
        },
      });
      return { stream, rawCall: { rawPrompt: null, rawSettings: {} } };
    },
  });
}

function makeRequest(body: RouteRequestBody) {
  return {
    request: new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
    context: {} as never,
  } as never;
}

/** Reads the whole body, or reports "hung" if it does not end within `ms`. */
async function readBody(res: Response, ms = 2_000): Promise<string> {
  const text = res.text();
  text.catch(() => {});
  return Promise.race([
    text,
    new Promise<string>((resolve) => setTimeout(() => resolve("<hung>"), ms)),
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetAiAdmission();
  resetRateLimitsForTests();
  upstreamSignal = undefined;
  process.env.AI_STREAM_STALL_TIMEOUT_MS = "100";
  process.env.AI_STREAM_FIRST_TOKEN_TIMEOUT_MS = "150";
  delete process.env.AWS_BEARER_TOKEN_BEDROCK;
  process.env.FLEET_STREAM_PROBE_MS = "1000";
  process.env.VLLM_BASE_URL = "http://localhost:8001";
  process.env.OLLAMA_BASE_URL = "http://localhost:11434";
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});

  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "user-1", role: "STUDENT" },
  } as never);
  vi.mocked(prisma.chat.findFirst).mockResolvedValue({
    id: CHAT_ID,
    userId: "user-1",
    courseId: "course-1",
    adhdAssist: false,
    systemPrompt: null,
  } as never);
  vi.mocked(prisma.chatMessage.findMany).mockResolvedValue([]);
  vi.mocked(prisma.chatMessage.createMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.course.findUnique).mockResolvedValue({ code: "COSC101" } as never);
  vi.mocked(prisma.aIModel.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.systemConfig.findUnique).mockResolvedValue(null);
  vi.mocked(createAIProviderRegistry).mockReturnValue({
    languageModel: () => stallingModel(["The ", "answer ", "is "]),
  } as never);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.restoreAllMocks();
});

function turn(model: string) {
  return action(
    makeRequest({
      messages: [{ id: "msg-1", role: "user", content: "Explain recursion." }],
      model,
      apiKeys: {},
      streaming: true,
      chatId: CHAT_ID,
      courseId: "course-1",
    }),
  );
}

/** The streamed text, however #2261's reasoning filter chunks it. */
function streamedText(body: string): string {
  return body
    .split("\n")
    .filter((line) => line.startsWith("0:"))
    .map((line) => JSON.parse(line.slice(2)) as string)
    .join("");
}

describe("course chat stream stall timeout (#2259)", () => {
  it.each(["ollama:qwen2.5:3b", "vllm:test-model"])(
    "ends a stalled %s stream with the normal error part and frees the slot",
    async (model) => {
      const res = (await turn(model)) as Response;
      expect(res.status).toBe(200);

      const body = await readBody(res);
      expect(body).not.toBe("<hung>");
      expect(streamedText(body)).toContain("The ");
      expect(body).toMatch(/3:".*PROVIDER_TIMEOUT/);
      expect(upstreamSignal?.aborted).toBe(true);
      await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
    },
  );

  it("covers a stall after the fleet startup probe accepted the stream", async () => {
    vi.mocked(fleetRoutingEnabled).mockReturnValue(true);
    vi.mocked(resolveFleetHost).mockResolvedValue({
      serverId: "cmps01",
      baseUrl: "http://localhost:8001",
      reason: "interactive-round-robin",
    } as never);

    const res = (await turn("vllm:test-model")) as Response;
    expect(res.status).toBe(200);
    expect(resolveFleetHost).toHaveBeenCalled();

    const body = await readBody(res);
    expect(body).not.toBe("<hung>");
    expect(body).toMatch(/3:".*PROVIDER_TIMEOUT/);
    expect(upstreamSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
  });

  // Like other failed turns (startup errors, aborts), no assistant reply is saved.
  it("saves no partial assistant reply for the failed turn", async () => {
    const res = (await turn("ollama:qwen2.5:3b")) as Response;
    expect(await readBody(res)).toMatch(/3:".*PROVIDER_TIMEOUT/);

    const saved = vi
      .mocked(prisma.chatMessage.createMany)
      .mock.calls.flatMap(([args]) => (args as { data: { role: string }[] }).data)
      .filter((message) => message.role === "assistant");
    expect(saved).toEqual([]);
  });

  // ai 4.3 runs the tool and starts the next step after an error part; the stall must end the turn.
  it("ends a tool-calling turn on stall without starting another model step", async () => {
    vi.mocked(getChatModelCapabilities).mockResolvedValue({
      supportsTools: true,
      maxTokens: null,
      name: null,
    } as never);
    const doStream = vi.fn(async ({ abortSignal }: { abortSignal?: AbortSignal }) => {
      upstreamSignal = abortSignal;
      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        start(controller) {
          controller.enqueue({
            type: "tool-call",
            toolCallType: "function",
            toolCallId: "call-1",
            toolName: "getInformation",
            args: '{"question":"recursion"}',
          });
          abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason), {
            once: true,
          });
        },
      });
      return { stream, rawCall: { rawPrompt: null, rawSettings: {} } };
    });
    vi.mocked(createAIProviderRegistry).mockReturnValue({
      languageModel: () => new MockLanguageModelV1({ doStream }),
    } as never);

    const res = (await turn("ollama:qwen2.5:3b")) as Response;
    const body = await readBody(res);
    expect(body).not.toBe("<hung>");
    expect(body).toMatch(/3:".*PROVIDER_TIMEOUT/);
    expect(doStream).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
  });
});

const HOST_A = { serverId: "cmps01", baseUrl: "http://host-a:8001", reason: "interactive" };
const HOST_B = { serverId: "cmps02", baseUrl: "http://host-b:8001", reason: "retry" };

/** Host A's model sends nothing at all; host B streams a full reply. */
function useHosts() {
  const signals: Record<string, AbortSignal | undefined> = {};
  vi.mocked(createAIProviderRegistry).mockImplementation(((settings: {
    vllm?: { baseUrl?: string };
  }) => ({
    languageModel: () => {
      const host = settings.vllm?.baseUrl === HOST_B.baseUrl ? "b" : "a";
      return new MockLanguageModelV1({
        doStream: async ({ abortSignal }) => {
          signals[host] = abortSignal;
          const stream = new ReadableStream<LanguageModelV1StreamPart>({
            start(controller) {
              if (host === "b") {
                controller.enqueue({ type: "text-delta", textDelta: "From host B." });
                controller.enqueue({
                  type: "finish",
                  finishReason: "stop",
                  usage: { promptTokens: 1, completionTokens: 1 },
                });
                controller.close();
                return;
              }
              abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason), {
                once: true,
              });
            },
          });
          return { stream, rawCall: { rawPrompt: null, rawSettings: {} } };
        },
      });
    },
  })) as never);
  vi.mocked(fleetRoutingEnabled).mockReturnValue(true);
  vi.mocked(resolveFleetHost).mockResolvedValue(HOST_A as never);
  return signals;
}

describe("course chat first-token timeout (#2270)", () => {
  beforeEach(() => {
    vi.mocked(fleetRoutingEnabled).mockReturnValue(false);
    vi.mocked(createAIProviderRegistry).mockReturnValue({
      languageModel: () => stallingModel([]),
    } as never);
  });

  it.each(["ollama:qwen2.5:3b", "vllm:test-model"])(
    "ends a %s stream that never sends a first chunk with the normal error part",
    async (model) => {
      const res = (await turn(model)) as Response;
      expect(res.status).toBe(200);

      const body = await readBody(res);
      expect(body).not.toBe("<hung>");
      expect(body).not.toMatch(/^0:/m);
      expect(body).toMatch(/3:".*PROVIDER_TIMEOUT/);
      expect(upstreamSignal?.aborted).toBe(true);
      await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
    },
  );

  it("counts as a fleet startup failure and retries another host while the probe waits", async () => {
    const signals = useHosts();
    vi.mocked(resolveFleetHostAfterFailure).mockResolvedValue(HOST_B as never);

    const res = (await turn("vllm:test-model")) as Response;
    expect(res.status).toBe(200);
    expect(resolveFleetHostAfterFailure).toHaveBeenCalledWith(
      expect.objectContaining({ failedPick: HOST_A }),
    );

    const body = await readBody(res);
    expect(body).toContain('0:"From host B."');
    expect(body).not.toContain("PROVIDER_TIMEOUT");
    expect(signals.a?.aborted).toBe(true);
    await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
  });

  it("answers PROVIDER_TIMEOUT and frees the slot when no other host or overflow is left", async () => {
    const signals = useHosts();
    vi.mocked(resolveFleetHostAfterFailure).mockResolvedValue(null);

    const res = (await turn("vllm:test-model")) as Response;
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.text()).toContain("PROVIDER_TIMEOUT");
    expect(signals.a?.aborted).toBe(true);
    expect(getAiAdmissionStats().inflight).toBe(0);
  });

  it("ends the stream with the error part when the probe's soft timeout passed first", async () => {
    process.env.FLEET_STREAM_PROBE_MS = "30";
    const signals = useHosts();

    const res = (await turn("vllm:test-model")) as Response;
    expect(res.status).toBe(200);

    const body = await readBody(res);
    expect(body).toMatch(/3:".*PROVIDER_TIMEOUT/);
    expect(resolveFleetHostAfterFailure).not.toHaveBeenCalled();
    expect(signals.a?.aborted).toBe(true);
    await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
  });
});
