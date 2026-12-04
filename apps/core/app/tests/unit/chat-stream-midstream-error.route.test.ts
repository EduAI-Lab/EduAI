// @vitest-environment node
// #2260: a model connection that drops mid-reply must end course chat with the normal error part.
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
import { getAiAdmissionStats, resetAiAdmission } from "~/lib/ai/admission.server";
import { resetRateLimitsForTests } from "~/lib/auth/rate-limit.server";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";

const CHAT_ID = "cjld2cjxh0000qzrmn831i7rn";
const ENV_KEYS = ["VLLM_BASE_URL", "OLLAMA_BASE_URL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** A model that streams `tokens` and then fails like undici when the socket closes (`[mock:cut:n]`). */
function droppingModel(tokens: string[]) {
  return new MockLanguageModelV1({
    doStream: async () => {
      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        start(controller) {
          for (const textDelta of tokens) controller.enqueue({ type: "text-delta", textDelta });
          setTimeout(() => controller.error(new TypeError("terminated")), 10);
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

type TransactionCallback = (tx: typeof prisma) => Promise<boolean>;

beforeEach(() => {
  vi.clearAllMocks();
  // A locked chat write (#2269) runs its callback against the same mocked client.
  vi.mocked(prisma.$transaction).mockImplementation(((run: TransactionCallback) =>
    run(prisma)) as never);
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
    languageModel: () => droppingModel(["Sure, ", "here ", "is "]),
  } as never);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.restoreAllMocks();
});

function streamedText(body: string): string {
  return body
    .split("\n")
    .filter((line) => line.startsWith("0:"))
    .map((line) => JSON.parse(line.slice(2)) as string)
    .join("");
}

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

describe("course chat mid-stream model disconnect (#2260)", () => {
  it.each(["ollama:qwen2.5:3b", "vllm:test-model"])(
    "ends a dropped %s stream with the normal error part and frees the slot",
    async (model) => {
      const res = (await turn(model)) as Response;
      expect(res.status).toBe(200);

      const body = await readBody(res);
      // Text before the drop still reaches the client, however it is chunked.
      expect(streamedText(body)).toBe("Sure, here is ");
      expect(body).toMatch(/3:".*PROVIDER_REQUEST_FAILED/);
      expect(body).toMatch(/d:\{"finishReason":"error"/);
      await vi.waitFor(() => expect(getAiAdmissionStats().inflight).toBe(0));
    },
  );

  // #2269: the partial reply the student saw is saved, marked incomplete.
  it("saves the partial assistant reply marked incomplete", async () => {
    const res = (await turn("ollama:qwen2.5:3b")) as Response;
    expect(await readBody(res)).toMatch(/3:".*PROVIDER_REQUEST_FAILED/);
    expect(savedAssistantMessages()).toEqual([
      expect.objectContaining({
        content: expect.objectContaining({
          content: "Sure, here is ",
          metadata: expect.objectContaining({ incomplete: true }),
        }),
      }),
    ]);
  });

  it("answers a non-streaming turn with the provider failure instead of hanging", async () => {
    const outcome = await Promise.race([
      turn("ollama:qwen2.5:3b", false),
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 2_000)),
    ]);
    expect(outcome).not.toBe("hung");
    const res = outcome as Response;
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ code: "PROVIDER_REQUEST_FAILED" });
    expect(getAiAdmissionStats().inflight).toBe(0);
  });
});
