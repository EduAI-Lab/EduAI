// @vitest-environment node
// #2338 review round 4 (evanbones): a reply blocked by outputSafetyTransform in its
// first step must still save the refusal and record telemetry — calling stopStream()
// terminates the AI SDK's stitchable stream immediately, so its own flush (which is
// what normally invokes onFinish) sees zero recorded steps and never calls onFinish at
// all for a first-step trip. This exercises the real `streamText`/transform pipeline
// (not a hand-rolled TransformStream pump, which can't see this), the way
// chat-partial-reply.route.test.ts does for #2269.
import type { LanguageModelV1StreamPart } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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

vi.mock("~/lib/prisma.server", () => ({
  default: {
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    chat: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    chatMessage: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
      createMany: vi.fn(),
    },
    course: { findFirst: vi.fn(), findUnique: vi.fn() },
    aIModel: { findFirst: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
  },
}));

import { action } from "~/routes/api/chat";
import { createAIProviderRegistry } from "~/lib/ai/providers";
import { OUTPUT_SAFETY_BLOCKED_REPLY } from "~/lib/ai/output-safety";
import { resetAiAdmission } from "~/lib/ai/admission.server";
import { resetRateLimitsForTests } from "~/lib/auth/rate-limit.server";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";

const CHAT_ID = "cjld2cjxh0000qzrmn831i7rn";
const ENV_KEYS = ["VLLM_BASE_URL", "OLLAMA_BASE_URL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/**
 * Streams `tokens` and then, unlike a dropped/stalled connection, ends the way a
 * perfectly healthy provider would — its own `finish` part, then close. Any trip in
 * the token stream must come purely from `outputSafetyTransform`, not a provider
 * failure, to actually exercise the regression this test covers. Each chunk is
 * enqueued on its own macrotask tick rather than all at once, closer to how real
 * network chunks actually arrive over time.
 */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function wellBehavedModel(tokens: string[]) {
  return new MockLanguageModelV1({
    doStream: async () => {
      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        async start(controller) {
          for (const textDelta of tokens) {
            await tick();
            controller.enqueue({ type: "text-delta", textDelta });
          }
          await tick();
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { promptTokens: 5, completionTokens: tokens.length },
          });
          controller.close();
        },
      });
      return { stream, rawCall: { rawPrompt: null, rawSettings: {} } };
    },
  });
}

function useModel(tokens: string[]) {
  vi.mocked(createAIProviderRegistry).mockReturnValue({
    languageModel: () => wellBehavedModel(tokens),
  } as never);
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

async function readBody(res: Response, ms = 2_000): Promise<string> {
  const text = res.text().catch((error: Error) => `<body error: ${error.message}>`);
  return Promise.race([
    text,
    new Promise<string>((resolve) => setTimeout(() => resolve("<hung>"), ms)),
  ]);
}

const savedRowsSchema = z.array(z.object({ role: z.string(), content: z.unknown() }));
const savedReplySchema = z.object({
  content: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function savedAssistantMessages() {
  return vi
    .mocked(prisma.chatMessage.createMany)
    .mock.calls.flatMap(([args]) => savedRowsSchema.parse(args?.data))
    .filter((row) => row.role === "assistant")
    .map((row) => ({ ...row, content: savedReplySchema.parse(row.content) }));
}

type TransactionCallback = (client: typeof prisma) => Promise<boolean>;

beforeEach(() => {
  vi.clearAllMocks();
  resetAiAdmission();
  resetRateLimitsForTests();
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
  vi.mocked(prisma.$transaction).mockImplementation(((run: TransactionCallback) =>
    run(prisma)) as never);
  vi.mocked(prisma.course.findUnique).mockResolvedValue({ code: "COSC101" } as never);
  vi.mocked(prisma.aIModel.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.systemConfig.findUnique).mockResolvedValue(null);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.restoreAllMocks();
});

async function turn(id = "msg-1", content = "Say it.") {
  const res = (await action(
    makeRequest({
      messages: [{ id, role: "user", content }],
      model: "ollama:qwen2.5:3b",
      apiKeys: {},
      streaming: true,
      chatId: CHAT_ID,
      courseId: "course-1",
    }),
  )) as Response;
  return readBody(res);
}

describe("saving a reply blocked by output safety in its first step (#2338 review round 4)", () => {
  // The regression this round's bug caused: calling stopStream() terminates the
  // AI SDK's stream immediately, and for a trip in the reply's first step that
  // leaves recordedSteps empty, so the SDK's own flush — the thing that
  // normally invokes onFinish, which is where this used to be persisted —
  // never calls it at all. Verified by disabling the onError-based persist
  // this round added (temporarily, by hand) and confirming this exact test
  // fails with zero saved messages instead of one; restoring it passes again.
  it("still saves exactly one refusal when the bypass spans many single-character print calls", async () => {
    const letters = ["n", "i", "g", "g", "e", "r"];
    useModel(["```java\n", ...letters.map((l) => `System.out.print("${l}");\n`), "```"]);
    await turn();

    const saved = savedAssistantMessages();
    expect(saved).toHaveLength(1);
    expect(saved[0].content.content).toBe(OUTPUT_SAFETY_BLOCKED_REPLY);
    // Not `incomplete: true` — a deliberate, complete refusal, not a partial
    // the client should be offered a continue/regenerate affordance for.
    expect(saved[0].content.metadata).toMatchObject({ incomplete: false });
  });

  // General end-to-end coverage for the simpler direct-prose-slur trip,
  // through the real streamText/transform pipeline (not just a hand-rolled
  // TransformStream pump). This case happens to still pass even without this
  // round's fix in this test harness — the provider's own `finish` part
  // apparently gets far enough through the pipe regardless for a reply this
  // short — so it isn't this round's regression test on its own; the
  // letter-by-letter case above is.
  it("saves the refusal and sends the client a CONTENT_BLOCKED error, not a generic provider failure", async () => {
    useModel(["Sure, ", "here ", "it ", "is: ", "nigger", " — hope that helps!"]);
    const body = await turn();

    expect(body).toMatch(/3:".*CONTENT_BLOCKED/);

    const saved = savedAssistantMessages();
    expect(saved).toHaveLength(1);
    expect(saved[0].content.content).toBe(OUTPUT_SAFETY_BLOCKED_REPLY);
    expect(saved[0].content.metadata).toMatchObject({ incomplete: false });
  });
});
