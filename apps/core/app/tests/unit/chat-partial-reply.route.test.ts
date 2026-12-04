// @vitest-environment node
// #2269: a course chat turn that fails mid-stream saves the partial reply it showed, marked incomplete.
import type { LanguageModelV1Prompt, LanguageModelV1StreamPart } from "ai";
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

/** Whether the mocked interactive transaction is running, to tell locked reads from bare ones. */
const tx = vi.hoisted(() => ({ open: false }));

vi.mock("~/lib/prisma.server", () => ({
  default: {
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    chat: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    chatMessage: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    course: { findFirst: vi.fn(), findUnique: vi.fn() },
    aIModel: { findFirst: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
  },
}));

import { action } from "~/routes/api/chat";
import { createAIProviderRegistry } from "~/lib/ai/providers";
import { INCOMPLETE_REPLY_MODEL_NOTE } from "~/lib/chat/revive-message.server";
import { resetAiAdmission } from "~/lib/ai/admission.server";
import { resetRateLimitsForTests } from "~/lib/auth/rate-limit.server";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";

const CHAT_ID = "cjld2cjxh0000qzrmn831i7rn";
const ENV_KEYS = ["VLLM_BASE_URL", "OLLAMA_BASE_URL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** Named like #2266's StreamStallTimeoutError, so it maps to `PROVIDER_TIMEOUT`. */
class StallTimeoutError extends Error {
  name = "TimeoutError";
}

type Ending = "stall" | "drop" | "finish";

/** The prompt the model was last given. */
let modelPrompt: LanguageModelV1Prompt | undefined;

/**
 * Streams `tokens`, then ends like the stall timeout (#2266, an in-band TimeoutError part),
 * a dropped connection (#2267, undici `terminated`), or a normal finish.
 */
function scriptedModel(tokens: string[], ending: Ending) {
  return new MockLanguageModelV1({
    doStream: async ({ prompt }) => {
      modelPrompt = prompt;
      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        start(controller) {
          for (const textDelta of tokens) controller.enqueue({ type: "text-delta", textDelta });
          if (ending === "stall") {
            controller.enqueue({ type: "error", error: new StallTimeoutError("stalled") });
            controller.close();
          } else if (ending === "drop") {
            setTimeout(() => controller.error(new TypeError("terminated")), 10);
          } else {
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { promptTokens: 5, completionTokens: tokens.length },
            });
            controller.close();
          }
        },
      });
      return { stream, rawCall: { rawPrompt: null, rawSettings: {} } };
    },
  });
}

function useModel(tokens: string[], ending: Ending) {
  vi.mocked(createAIProviderRegistry).mockReturnValue({
    languageModel: () => scriptedModel(tokens, ending),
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

/** Stored rows, oldest first; the route reads them newest first. */
function storeHistory(rows: { messageId: string; role: string; content: object }[]) {
  vi.mocked(prisma.chatMessage.findMany).mockResolvedValue([...rows].reverse() as never);
}

type TransactionCallback = (client: typeof prisma) => Promise<boolean>;

beforeEach(() => {
  vi.clearAllMocks();
  modelPrompt = undefined;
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
  vi.mocked(prisma.chatMessage.deleteMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.chatMessage.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.$executeRaw).mockResolvedValue(0);
  vi.mocked(prisma.$transaction).mockImplementation((async (run: TransactionCallback) => {
    tx.open = true;
    try {
      return await run(prisma);
    } finally {
      tx.open = false;
    }
  }) as never);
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

async function turn(id = "msg-1", content = "Explain recursion.") {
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

describe("saving the partial reply of a failed course chat turn (#2269)", () => {
  it.each([
    ["stall timeout", "stall", /3:".*PROVIDER_TIMEOUT/],
    ["dropped connection", "drop", /3:".*PROVIDER_REQUEST_FAILED/],
  ] as const)("saves the partial reply after a %s, marked incomplete", async (_, ending, code) => {
    useModel(["Recursion ", "is when "], ending);
    expect(await turn()).toMatch(code);

    const saved = savedAssistantMessages();
    expect(saved).toHaveLength(1);
    expect(saved[0].content.content).toBe("Recursion is when ");
    expect(saved[0].content.metadata).toMatchObject({
      incomplete: true,
      finishReason: "error",
      replyTo: "msg-1",
    });
  });

  it("skips a stale partial once a newer row follows its user message", async () => {
    vi.mocked(prisma.chatMessage.findFirst).mockResolvedValue({
      messageId: "a-2",
      content: { id: "a-2", role: "assistant", content: "A full reply.", metadata: {} },
    } as never);
    useModel(["Recursion ", "is when "], "drop");
    expect(await turn()).toMatch(/3:".*PROVIDER_REQUEST_FAILED/);
    expect(savedAssistantMessages()).toEqual([]);
  });

  it("checks for a newer row and saves the partial under the chat's lock", async () => {
    const lockedReads: boolean[] = [];
    vi.mocked(prisma.chatMessage.findFirst).mockImplementation((async () => {
      lockedReads.push(tx.open);
      return null;
    }) as never);
    useModel(["Recursion ", "is when "], "drop");
    await turn();

    expect(lockedReads).toEqual([true]);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.$executeRaw).mock.calls[0].slice(1)).toEqual([
      `chat-messages:${CHAT_ID}`,
    ]);
    const [lockOrder] = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder;
    const [checkOrder] = vi.mocked(prisma.chatMessage.findFirst).mock.invocationCallOrder;
    const saveOrder = vi.mocked(prisma.chatMessage.createMany).mock.invocationCallOrder.at(-1);
    expect(lockOrder).toBeLessThan(checkOrder);
    expect(checkOrder).toBeLessThan(saveOrder ?? 0);
  });

  it("saves the visible text only, without the model's thinking", async () => {
    useModel(["<think>", "Plan it.", "</think>", "Recursion is "], "drop");
    await turn();
    expect(savedAssistantMessages().map((row) => row.content.content)).toEqual(["Recursion is "]);
  });

  it.each([
    ["no text at all", []],
    ["only thinking", ["<think>", "Plan it."]],
  ])("saves nothing for a failed turn with %s", async (_, tokens) => {
    useModel(tokens, "drop");
    expect(await turn()).toMatch(/3:".*PROVIDER_REQUEST_FAILED/);
    expect(savedAssistantMessages()).toEqual([]);
  });

  it("saves a normal reply unchanged, with no incomplete marker", async () => {
    useModel(["Recursion is ", "a function calling itself."], "finish");
    expect(await turn()).toMatch(/d:\{"finishReason":"stop"/);

    const saved = savedAssistantMessages();
    expect(saved).toHaveLength(1);
    expect(saved[0].content.content).toBe("Recursion is a function calling itself.");
    expect(saved[0].content.metadata).not.toHaveProperty("incomplete");
  });
});

describe("a saved cut-off reply in later turns (#2269)", () => {
  const user = {
    messageId: "msg-1",
    role: "user",
    content: { id: "msg-1", role: "user", content: "Explain recursion." },
  };
  const cutOff = {
    messageId: "a-1",
    role: "assistant",
    content: {
      id: "a-1",
      role: "assistant",
      content: "Recursion is when",
      metadata: { finishReason: "error", incomplete: true },
    },
  };

  it("goes back to the model with a cut-off note on the next turn", async () => {
    storeHistory([user, cutOff]);
    useModel(["It calls itself."], "finish");
    await turn("msg-2", "Go on.");

    const assistantTurn = modelPrompt?.find((message) => message.role === "assistant");
    expect(JSON.stringify(assistantTurn)).toContain(
      `Recursion is when\\n\\n${INCOMPLETE_REPLY_MODEL_NOTE}`,
    );
    expect(modelPrompt?.at(-1)?.role).toBe("user");
    expect(prisma.chatMessage.deleteMany).not.toHaveBeenCalled();
  });

  const deletesPartialOf = (userId: string) => ({
    where: {
      chatId: CHAT_ID,
      role: "assistant",
      content: { path: ["metadata", "replyTo"], equals: userId },
    },
  });

  it("saves a new turn's question under the lock while a late partial may still land", async () => {
    storeHistory([user]);
    useModel(["It calls itself."], "finish");
    await turn("msg-2", "Go on.");

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [lockOrder] = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder;
    const [questionOrder] = vi.mocked(prisma.chatMessage.createMany).mock.invocationCallOrder;
    expect(lockOrder).toBeLessThan(questionOrder);
  });

  it("saves a new turn without the lock once the last turn has a full reply", async () => {
    storeHistory([
      user,
      { ...cutOff, content: { ...cutOff.content, content: "Recursion is a loop.", metadata: {} } },
    ]);
    useModel(["It calls itself."], "finish");
    await turn("msg-2", "Go on.");

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.chatMessage.createMany).toHaveBeenCalledTimes(2);
  });

  it("is replaced, in the same transaction, when a retry of the same turn saves its reply", async () => {
    storeHistory([user, cutOff]);
    useModel(["Recursion is a function calling itself."], "finish");
    await turn("msg-1", "Explain recursion.");

    expect(modelPrompt?.some((message) => message.role === "assistant")).toBe(false);
    expect(modelPrompt?.at(-1)?.role).toBe("user");
    expect(prisma.chatMessage.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.chatMessage.deleteMany).toHaveBeenCalledWith(deletesPartialOf("msg-1"));
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(savedAssistantMessages().map((row) => row.content.content)).toEqual([
      "Recursion is a function calling itself.",
    ]);
  });

  it("is kept when the retry fails before a new reply is saved", async () => {
    storeHistory([user, cutOff]);
    useModel([], "drop");
    expect(await turn("msg-1", "Explain recursion.")).toMatch(/3:".*PROVIDER_REQUEST_FAILED/);

    expect(prisma.chatMessage.deleteMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("is replaced even when the retry loaded history before the partial was written", async () => {
    storeHistory([user]);
    useModel(["Recursion is a function calling itself."], "finish");
    await turn("msg-1", "Explain recursion.");

    expect(prisma.chatMessage.deleteMany).toHaveBeenCalledWith(deletesPartialOf("msg-1"));
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("is swapped for the retry's own partial when the retry is cut off too", async () => {
    storeHistory([user, cutOff]);
    vi.mocked(prisma.chatMessage.findFirst).mockResolvedValue({
      messageId: "a-1",
      content: { ...cutOff.content, metadata: { ...cutOff.content.metadata, replyTo: "msg-1" } },
    } as never);
    useModel(["Recursion means "], "drop");
    await turn("msg-1", "Explain recursion.");

    expect(prisma.chatMessage.deleteMany).toHaveBeenCalledWith(deletesPartialOf("msg-1"));
    const saved = savedAssistantMessages();
    expect(saved.map((row) => row.content.content)).toEqual(["Recursion means "]);
    expect(saved[0].content.metadata).toMatchObject({ incomplete: true, replyTo: "msg-1" });
  });
});
