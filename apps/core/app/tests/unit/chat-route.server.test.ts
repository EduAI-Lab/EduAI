// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);
import { cloudProvidersState } from "../helpers/cloud-providers";

vi.mock("~/lib/chat-history/server", () => ({
  resolveChatReadAccess: vi.fn(),
  getChatMessages: vi.fn(),
}));

vi.mock("~/lib/chat/learner-sources.server", () => ({
  loadVisibleLearnerTopicNames: vi.fn().mockResolvedValue(new Set(["Labs"])),
  loadVisibleLearnerMaterialTitles: vi.fn().mockResolvedValue(new Set(["L14.pdf"])),
  readerSeesMaterialFiles: vi.fn().mockResolvedValue(true),
}));

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/prisma.server", () => ({
  default: { aIModel: { findMany: vi.fn() } },
}));

vi.mock("~/lib/courses/server", () => ({
  getAccessibleCourseCodes: vi.fn(),
}));

vi.mock("~/lib/user-preferences.server", () => ({
  getUserPreference: vi.fn(),
  saveUserPreference: vi.fn(),
}));

vi.mock("~/lib/routing-model-settings.server", () => ({
  getRoutingModelSettings: vi.fn(),
}));

vi.mock("~/lib/assist-model-settings.server", () => ({
  getAssistModelId: vi.fn(),
}));

import { resolveChatReadAccess, getChatMessages } from "~/lib/chat-history/server";
import { readerSeesMaterialFiles } from "~/lib/chat/learner-sources.server";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import { getAccessibleCourseCodes } from "~/lib/courses/server";
import { getUserPreference, saveUserPreference } from "~/lib/user-preferences.server";
import { getRoutingModelSettings } from "~/lib/routing-model-settings.server";
import { getAssistModelId } from "~/lib/assist-model-settings.server";
import {
  loadChatBaseData,
  loadChatBaseDataForUser,
  loadChatTranscript,
  requireChatSessionUser,
  chatPreferencesAction,
} from "~/lib/chat/chat-route.server";

const CHAT_ACCESS = {
  chat: {
    id: "chat-1",
    userId: "owner-1",
    courseId: "c1",
    systemPrompt: null,
    title: "Test chat",
    adhdAssist: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-02T00:00:00Z"),
    chatbotType: "LEARNING" as const,
    course: { id: "c1", code: "COSC 101", name: "Intro" },
    user: { id: "owner-1", name: "Alex Patel", email: "student1@eduai.local" },
  },
  isOwner: true,
  canEdit: true,
};

const USER = { id: "user-1", role: "STUDENT", name: "Alex Patel" } as never;

const PREFERENCES = {
  assistDefault: false,
  lastCourseCode: null,
  motionReduced: false,
  density: "comfortable",
  theme: "system",
};

/**
 * Wrap a mock so it holds until `release()` is called, tracking how many of the
 * wrapped calls were in flight at once. Sequential awaits peak at 1.
 */
function makeConcurrencyTracker() {
  let inFlight = 0;
  let maxInFlight = 0;
  const releases: Array<() => void> = [];

  return {
    get maxInFlight() {
      return maxInFlight;
    },
    track<T>(value: T) {
      return () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<T>((resolve) => {
          releases.push(() => {
            inFlight -= 1;
            resolve(value);
          });
        });
      };
    },
    /**
     * Release everything currently held, yielding between passes so a *serial*
     * implementation — which only enqueues its next release a microtask after
     * the previous one resolves — still runs to completion instead of hanging
     * the test. The concurrency assertion must therefore be made before this
     * is called, so a serial regression fails on the assertion rather than on
     * a 5s vitest timeout.
     */
    async drain() {
      for (let pass = 0; pass < 10; pass += 1) {
        while (releases.length > 0) {
          releases.shift()!();
        }
        await Promise.resolve();
        await Promise.resolve();
      }
    },
  };
}

describe("requireChatSessionUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the session user", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: USER } as never);

    await expect(requireChatSessionUser(new Request("http://localhost/chat/chat-1"))).resolves.toBe(
      USER,
    );
  });

  it("redirects to login when there is no session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);

    const thrown = await requireChatSessionUser(new Request("http://localhost/chat/chat-1")).catch(
      (cause: unknown) => cause,
    );

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).headers.get("Location")).toBe("/auth/login");
  });
});

describe("loadChatBaseDataForUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRoutingModelSettings).mockResolvedValue({
      autoLlmEnabled: false,
      autoRulesEnabled: false,
    } as never);
    vi.mocked(getAssistModelId).mockResolvedValue(null);
    vi.mocked(prisma.aIModel.findMany).mockResolvedValue([] as never);
    vi.mocked(getAccessibleCourseCodes).mockResolvedValue(["COSC 101"] as never);
    vi.mocked(getUserPreference).mockResolvedValue(PREFERENCES as never);
  });

  it("issues the four independent reads concurrently", async () => {
    const tracker = makeConcurrencyTracker();
    vi.mocked(getRoutingModelSettings).mockImplementation(
      tracker.track({ autoLlmEnabled: false, autoRulesEnabled: false }) as never,
    );
    vi.mocked(getAssistModelId).mockImplementation(tracker.track(null) as never);
    vi.mocked(prisma.aIModel.findMany).mockImplementation(tracker.track([]) as never);
    vi.mocked(getAccessibleCourseCodes).mockImplementation(tracker.track(["COSC 101"]) as never);

    const pending = loadChatBaseDataForUser(USER);
    await Promise.resolve();

    // Asserted while all four are still held: a serial rewrite peaks at 1 and
    // fails here, rather than deadlocking on the drain below.
    expect(tracker.maxInFlight).toBe(4);

    await tracker.drain();
    await pending;
  });

  it("passes the accessible course codes to the preference read", async () => {
    const data = await loadChatBaseDataForUser(USER);

    expect(getUserPreference).toHaveBeenCalledWith("user-1", ["COSC 101"]);
    expect(data.user).toBe(USER);
    expect(data.lastCourseCode).toBeNull();
  });

  it("prepends routing models when auto routing is enabled", async () => {
    vi.mocked(getRoutingModelSettings).mockResolvedValue({
      autoLlmEnabled: true,
      autoRulesEnabled: true,
    } as never);

    const data = await loadChatBaseDataForUser(USER);

    expect(data.routerAutoEnabled).toBe(true);
    expect(data.showRoutingModels).toBe(true);
    expect(data.chatModels.map((model) => model.id)).toEqual(["auto-llm", "auto"]);
  });

  it("maps the selected model columns into ChatModelOption", async () => {
    vi.mocked(prisma.aIModel.findMany).mockResolvedValue([
      {
        modelId: "gpt-4o",
        name: "GPT-4o",
        description: "Fast multimodal",
        maxTokens: 128000,
        supportsImages: true,
        supportsTools: true,
        provider: { name: "openai" },
      },
    ] as never);

    const data = await loadChatBaseDataForUser(USER);

    expect(data.chatModels).toEqual([
      {
        id: "openai:gpt-4o",
        name: "GPT-4o",
        description: "Fast multimodal",
        provider: "openai",
        maxTokens: 128000,
        supportsImages: true,
        supportsTools: true,
      },
    ]);
  });

  it("leaves cloud models out of the picker while cloud providers are off (#2275)", async () => {
    vi.mocked(prisma.aIModel.findMany).mockResolvedValue([
      {
        modelId: "gpt-4o",
        name: "GPT-4o",
        description: "",
        maxTokens: null,
        supportsImages: false,
        supportsTools: true,
        provider: { name: "openai" },
      },
      {
        modelId: "qwen",
        name: "Qwen",
        description: "",
        maxTokens: null,
        supportsImages: false,
        supportsTools: true,
        provider: { name: "vllm" },
      },
    ] as never);
    cloudProvidersState.enabled = false;
    try {
      const data = await loadChatBaseDataForUser(USER);
      expect(data.chatModels.map((model) => model.id)).toEqual(["vllm:qwen"]);
    } finally {
      cloudProvidersState.enabled = true;
    }
  });

  it("includes the configured Assist model id for chat requests", async () => {
    vi.mocked(getAssistModelId).mockResolvedValue("openai:gpt-4o");

    const data = await loadChatBaseDataForUser(USER);

    expect(data.assistModelId).toBe("openai:gpt-4o");
  });

  it("is what loadChatBaseData composes with the session lookup", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: USER } as never);

    const data = await loadChatBaseData(new Request("http://localhost/chat"));

    expect(data.user).toBe(USER);
    expect(getAccessibleCourseCodes).toHaveBeenCalledWith(USER);
  });

  it("propagates the login redirect out of loadChatBaseData", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);

    const thrown = await loadChatBaseData(new Request("http://localhost/chat")).catch(
      (cause: unknown) => cause,
    );

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).headers.get("Location")).toBe("/auth/login");
  });

  it("reads nothing from the database when there is no session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);

    await loadChatBaseData(new Request("http://localhost/chat")).catch(() => {});

    // The parallel block must stay behind the auth guard: an unauthenticated
    // caller costs zero queries.
    expect(getRoutingModelSettings).not.toHaveBeenCalled();
    expect(getAssistModelId).not.toHaveBeenCalled();
    expect(prisma.aIModel.findMany).not.toHaveBeenCalled();
    expect(getAccessibleCourseCodes).not.toHaveBeenCalled();
    expect(getUserPreference).not.toHaveBeenCalled();
  });

  it("resolves the session before issuing any base-data read", async () => {
    let releaseSession: ((session: { user: { id: string } } | null) => void) | undefined;
    vi.mocked(auth.api.getSession).mockReturnValue(
      new Promise((resolve) => {
        releaseSession = resolve;
      }) as never,
    );

    const pending = loadChatBaseData(new Request("http://localhost/chat"));
    await Promise.resolve();

    expect(getRoutingModelSettings).not.toHaveBeenCalled();
    expect(prisma.aIModel.findMany).not.toHaveBeenCalled();
    expect(getAccessibleCourseCodes).not.toHaveBeenCalled();

    releaseSession!({ user: USER });
    await pending;

    expect(getAccessibleCourseCodes).toHaveBeenCalledWith(USER);
  });
});

describe("loadChatTranscript", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("serves a student owner their transcript with its Based-on materials (#1963, #2304)", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue(CHAT_ACCESS);
    vi.mocked(readerSeesMaterialFiles).mockResolvedValueOnce(false);
    vi.mocked(getChatMessages).mockResolvedValue([
      {
        messageId: "a1",
        role: "assistant",
        content: {
          id: "a1",
          role: "assistant",
          content: "Answer",
          metadata: { ragSources: ["L14.pdf"], ragTopics: ["Labs"] },
        },
      },
    ]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    expect(result?.messages[0].metadata).toEqual({ ragSources: ["L14.pdf"], ragTopics: ["Labs"] });
    expect(readerSeesMaterialFiles).toHaveBeenCalledWith(
      { id: "owner-1", role: "STUDENT" },
      CHAT_ACCESS,
    );
  });

  it("keeps file names for a reader who may see them (#1963)", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue(CHAT_ACCESS);
    vi.mocked(getChatMessages).mockResolvedValue([
      {
        messageId: "a1",
        role: "assistant",
        content: {
          id: "a1",
          role: "assistant",
          content: "Answer",
          metadata: { ragSources: ["L14.pdf"] },
        },
      },
    ]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    expect(result?.messages[0].metadata).toEqual({ ragSources: ["L14.pdf"] });
  });

  it("returns null when the viewer may not read the chat", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue(null);

    const result = await loadChatTranscript({ id: "other-user", role: "STUDENT" }, "chat-1");

    expect(result).toBeNull();
    expect(getChatMessages).not.toHaveBeenCalled();
  });

  it("returns a hydrated transcript for an authorized owner", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue(CHAT_ACCESS);
    vi.mocked(getChatMessages).mockResolvedValue([
      { messageId: "m1", role: "user", content: { id: "m1", role: "user", content: "hello" } },
    ]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    expect(result).not.toBeNull();
    expect(result!.canEdit).toBe(true);
    expect(result!.chat.id).toBe("chat-1");
    expect(result!.chat.courseCode).toBe("COSC 101");
    expect(result!.messages).toHaveLength(1);
    expect(result!.messages[0]).toMatchObject({ role: "user", content: "hello" });
    expect(getChatMessages).toHaveBeenCalledWith("chat-1");
  });

  it("restores the durable long-output cap flag through transcript hydration", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue(CHAT_ACCESS);
    vi.mocked(getChatMessages).mockResolvedValue([
      {
        messageId: "assistant-capped",
        role: "assistant",
        content: {
          id: "assistant-capped",
          role: "assistant",
          content: "Partial answer",
          metadata: { hitLongOutputCap: true },
        },
      },
    ]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    expect(result?.messages).toEqual([
      expect.objectContaining({
        id: "assistant-capped",
        role: "assistant",
        metadata: { hitLongOutputCap: true },
      }),
    ]);
  });

  it("restores each message's own recorded Assist mode through transcript hydration (#1671 review)", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue(CHAT_ACCESS);
    vi.mocked(getChatMessages).mockResolvedValue([
      {
        messageId: "assistant-on",
        role: "assistant",
        content: {
          id: "assistant-on",
          role: "assistant",
          content: "Step 1...",
          metadata: { adhdAssist: true },
        },
      },
      {
        messageId: "assistant-off",
        role: "assistant",
        content: {
          id: "assistant-off",
          role: "assistant",
          content: "Plain answer.",
          metadata: { adhdAssist: false },
        },
      },
      {
        messageId: "assistant-legacy",
        role: "assistant",
        content: { id: "assistant-legacy", role: "assistant", content: "Pre-#1671 row." },
      },
    ]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    // Reload must be able to tell "recorded on", "recorded off", and "no
    // recorded value" apart — collapsing any two of these back into the live
    // toggle default is the exact bug #1671 filed.
    expect(result?.messages).toEqual([
      expect.objectContaining({ id: "assistant-on", metadata: { adhdAssist: true } }),
      expect.objectContaining({ id: "assistant-off", metadata: { adhdAssist: false } }),
      expect.objectContaining({ id: "assistant-legacy" }),
    ]);
    expect(result?.messages[2]).not.toHaveProperty("metadata");
  });

  it("marks oversight reads as non-editable", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue({
      ...CHAT_ACCESS,
      isOwner: false,
      canEdit: false,
    });
    vi.mocked(getChatMessages).mockResolvedValue([]);

    const result = await loadChatTranscript({ id: "instr-1", role: "INSTRUCTOR" }, "chat-1");

    expect(result!.canEdit).toBe(false);
  });

  it("stringifies a non-Date updatedAt value coming back from the DB", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue({
      ...CHAT_ACCESS,
      chat: { ...CHAT_ACCESS.chat, updatedAt: "2026-01-02T00:00:00.000Z" as never },
    });
    vi.mocked(getChatMessages).mockResolvedValue([]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    expect(result!.chat.updatedAt).toBe("2026-01-02T00:00:00.000Z");
  });

  it("falls back to null course fields when the chat has no course", async () => {
    vi.mocked(resolveChatReadAccess).mockResolvedValue({
      ...CHAT_ACCESS,
      chat: { ...CHAT_ACCESS.chat, courseId: null, course: null },
    });
    vi.mocked(getChatMessages).mockResolvedValue([]);

    const result = await loadChatTranscript({ id: "owner-1", role: "STUDENT" }, "chat-1");

    expect(result!.chat.courseCode).toBeNull();
    expect(result!.chat.courseName).toBeNull();
  });
});

describe("chatPreferencesAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 for anonymous callers", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);

    const res = (await chatPreferencesAction({
      request: new Request("http://localhost/chat", {
        method: "POST",
        body: JSON.stringify({ assistDefault: true }),
      }),
    } as never)) as Response;

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(saveUserPreference).not.toHaveBeenCalled();
  });

  it("returns 400 when the body has no valid preference fields", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);

    const res = (await chatPreferencesAction({
      request: new Request("http://localhost/chat", {
        method: "POST",
        body: JSON.stringify({ unknownField: "x" }),
      }),
    } as never)) as Response;

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "No valid preference fields provided" });
    expect(saveUserPreference).not.toHaveBeenCalled();
  });

  it("returns 400 when the request body is not valid JSON", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);

    const res = (await chatPreferencesAction({
      request: new Request("http://localhost/chat", {
        method: "POST",
        body: "not json",
        headers: { "Content-Type": "application/json" },
      }),
    } as never)) as Response;

    expect(res.status).toBe(400);
    expect(saveUserPreference).not.toHaveBeenCalled();
  });

  it("saves valid preference updates for a signed-in user", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);
    const savedResponse = new Response(JSON.stringify(PREFERENCES), { status: 200 });
    vi.mocked(saveUserPreference).mockResolvedValue(savedResponse as never);

    const res = await chatPreferencesAction({
      request: new Request("http://localhost/chat", {
        method: "POST",
        body: JSON.stringify({ assistDefault: true, lastCourseCode: "COSC 101" }),
      }),
    } as never);

    expect(res).toBe(savedResponse);
    expect(saveUserPreference).toHaveBeenCalledWith("u1", {
      assistDefault: true,
      lastCourseCode: "COSC 101",
    });
  });
});
