// @vitest-environment node
// #2262: a model reply with no visible text must end course chat with the normal error part.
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
import { getAiAdmissionStats, resetAiAdmission } from "~/lib/ai/admission.server";
import { resetRateLimitsForTests } from "~/lib/auth/rate-limit.server";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";

const CHAT_ID = "cjld2cjxh0000qzrmn831i7rn";
const ENV_KEYS = ["VLLM_BASE_URL", "OLLAMA_BASE_URL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** A model that streams `tokens` and then finishes cleanly, like `[mock:empty]` when there are none. */
function scriptedModel(tokens: string[], error?: Error) {
  return new MockLanguageModelV1({
    doStream: async () => {
      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        start(controller) {
          for (const textDelta of tokens) controller.enqueue({ type: "text-delta", textDelta });
          if (error) controller.enqueue({ type: "error", error });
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

let modelTokens: string[] = [];
let modelError: Error | undefined;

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

/** Reads the whole body; a body that errors instead of ending is reported as such. */
async function readBody(res: Response, ms = 2_000): Promise<string> {
  const text = res.text().catch((error: Error) => `<body error: ${error.message}>`);
  return Promise.race([
    text,
    new Promise<string>((resolve) => setTimeout(() => resolve("<hung>"), ms)),
  ]);
}

function savedAssistantMessages() {
  return vi
    .mocked(prisma.chatMessage.createMany)
    .mock.calls.flatMap(([args]) => (args as { data: { role: string }[] }).data)
    .filter((message) => message.role === "assistant");
}

beforeEach(() => {
  vi.clearAllMocks();
  modelTokens = [];
  modelError = undefined;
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
  vi.mocked(prisma.course.findUnique).mockResolvedValue({ code: "COSC101" } as never);
  vi.mocked(prisma.aIModel.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.systemConfig.findUnique).mockResolvedValue(null);
  vi.mocked(createAIProviderRegistry).mockReturnValue({
    languageModel: () => scriptedModel(modelTokens, modelError),
  } as never);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.restoreAllMocks();
});

function turn(model: string, streaming = true) {
  return action(
    makeRequest({
      messages: [{ id: "msg-1", role: "user", content: "Explain recursion." }],
      model,
      apiKeys: {},
      streaming,
      chatId: CHAT_ID,
      courseId: "course-1",
    }),
  );
}

const EMPTY_REPLY_PART = /3:".*The model returned an empty reply\. Try again\..*EMPTY_MODEL_REPLY/;

/** The streamed text, however #2261's reasoning filter chunks it. */
function streamedText(body: string): string {
  return body
    .split("\n")
    .filter((line) => line.startsWith("0:"))
    .map((line) => JSON.parse(line.slice(2)) as string)
    .join("");
}

describe("course chat empty model reply (#2262)", () => {
  it.each(["ollama:qwen2.5:3b", "vllm:test-model"])(
    "ends an empty %s stream with the normal error part and frees the slot",
    async (model) => {
      const res = (await turn(model)) as Response;
      expect(res.status).toBe(200);

      const body = await readBody(res);
      expect(body).toMatch(EMPTY_REPLY_PART);
      expect(body).not.toContain("<body error");
      await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
      expect(savedAssistantMessages()).toEqual([]);
    },
  );

  it.each([
    ["a <think> block", ["<think>", "Let me think.", "</think>", "\n\n"]],
    ["an orphan </think>", ["Let me think.", "</think>"]],
  ])("treats a reply whose only content is %s as empty", async (_label, tokens) => {
    modelTokens = tokens;
    const res = (await turn("vllm:test-model")) as Response;
    expect(await readBody(res)).toMatch(EMPTY_REPLY_PART);
    expect(savedAssistantMessages()).toEqual([]);
  });

  it("leaves a reply with visible text alone", async () => {
    modelTokens = ["<think>", "Hmm.", "</think>", "Recursion is ", "a function calling itself."];
    const res = (await turn("ollama:qwen2.5:3b")) as Response;
    const body = await readBody(res);
    expect(streamedText(body)).toBe("Recursion is a function calling itself.");
    expect(body).not.toMatch(/3:"/);
    await vi.waitFor(() =>
      expect(savedAssistantMessages()).toEqual([
        expect.objectContaining({
          content: expect.objectContaining({ content: "Recursion is a function calling itself." }),
        }),
      ]),
    );
  });

  it("does not report an unrelated error after streamed text as an empty reply", async () => {
    modelTokens = ["Recursion is ", "a function calling itself."];
    modelError = new Error("tool exploded");
    const res = (await turn("ollama:qwen2.5:3b")) as Response;
    const body = await readBody(res);
    expect(streamedText(body)).toContain("Recursion is ");
    expect(body).toMatch(/3:"/);
    expect(body).not.toMatch(EMPTY_REPLY_PART);
  });

  it("answers an empty non-streaming turn with an error instead of an empty reply", async () => {
    const res = (await turn("ollama:qwen2.5:3b", false)) as Response;
    expect(res.status).toBe(502);
    expect(getAiAdmissionStats().inflight).toBe(0);
  });
});
