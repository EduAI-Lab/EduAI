import type { JsonObject, JsonValue } from "~/lib/json-value";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useMemo, useRef, useState } from "react";
import { createMemoryRouter, RouterProvider, type LoaderFunction } from "react-router";

import { ChatScreen } from "~/components/chat/chat-screen";
import { ChatInput } from "~/components/chat/chat-input";
import type { ChatViewSharedProps } from "~/components/chat/chat-view-types";
import {
  ChatChromeContext,
  type ChatChromeBridge,
  type ChatPageController,
} from "~/components/chat/chat-chrome";
import { MORE_DETAIL_REQUEST } from "~/lib/chat/more-detail";
import { PolicyProvider } from "~/components/policy/policy-gate";
import { SidebarProvider } from "@eduai/ui";
import type { ChatBaseData } from "~/lib/chat/chat-route.server";
import type { ChatTranscript } from "~/hooks/api/use-chat-history";

const captureCourseViewProps = vi.hoisted(() => vi.fn());
const captureUseChatOptions = vi.hoisted(() => vi.fn());
const captureApiKeysOwner = vi.hoisted(() => vi.fn());
const chatState = vi.hoisted(() => ({ isLoading: false, renderComposer: false }));
const {
  handleSubmitMock,
  handleInputChangeMock,
  postAssistiveClientEventMock,
  appendMock,
  stopChat,
  setChatMessages,
  setChatInput,
} = vi.hoisted(() => ({
  handleSubmitMock: vi.fn(),
  handleInputChangeMock: vi.fn(),
  postAssistiveClientEventMock: vi.fn(),
  appendMock: vi.fn(),
  stopChat: vi.fn(),
  setChatMessages: vi.fn(),
  setChatInput: vi.fn(),
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: { initialMessages?: unknown[] }) => {
    captureUseChatOptions(options);
    // A real useState so setMessages-driven content swaps (#1246) are visible
    // to the next render, seeded from whatever transcript the test passed in.
    // Also routed through the setChatMessages/setChatInput spies so the
    // handleCourseChange reset-path tests can assert on call args.
    const [messages, setMessagesState] = useState(options.initialMessages ?? []);
    const setMessages: typeof setMessagesState = (...args) => {
      setChatMessages(...args);
      setMessagesState(...args);
    };
    const [input, setInputState] = useState("");
    return {
      messages,
      input,
      handleInputChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        handleInputChangeMock(event);
        setInputState(event.target.value);
      },
      handleSubmit: handleSubmitMock,
      isLoading: chatState.isLoading,
      stop: stopChat,
      append: appendMock,
      setMessages,
      setInput: (value: string) => {
        setChatInput(value);
        setInputState(value);
      },
    };
  },
}));

vi.mock("~/lib/assistive-events.client", () => ({
  postAssistiveClientEvent: postAssistiveClientEventMock,
}));

const DEFAULT_COURSES = [
  { id: "c1", code: "COSC 101", name: "Intro to CS" },
  { id: "c2", code: "PHYS 121", name: "Mechanics" },
];
// Mutable so the not-enrolled tests can replay the in-flight fetch a remount
// starts with (#1517); `resetCoursesState` restores it between tests.
const coursesState = vi.hoisted(() => ({
  courses: [] as Array<{
    id: string;
    code: string;
    name: string;
    callerEnrollmentRole?: string | null;
  }>,
  loading: false,
}));

function resetCoursesState() {
  coursesState.courses = DEFAULT_COURSES;
  coursesState.loading = false;
}
resetCoursesState();

vi.mock("~/hooks/api/use-courses", () => ({
  useCourses: () => coursesState,
}));

// The conversations the history column lists; empty unless a test fills it.
const refreshHistoryMock = vi.hoisted(() => vi.fn());
const historyState = vi.hoisted(() => ({
  chats: [] as Array<
    Record<"id" | "updatedAt" | "createdAt" | "userId", string> & {
      title: string | null;
      preview: string | null;
      courseId: string | null;
      courseCode: string | null;
      courseName: string | null;
      userName: string | null;
      userEmail: string | null;
      messageCount: number;
    }
  >,
}));

vi.mock("~/hooks/api/use-chat-history", () => ({
  useChatHistory: () => ({
    chats: historyState.chats,
    isLoading: false,
    error: null,
    refresh: refreshHistoryMock,
  }),
}));

vi.mock("~/hooks/use-api-keys", () => ({
  useApiKeys: (ownerId?: string | null) => {
    captureApiKeysOwner(ownerId);
    return {
      getValidApiKeys: vi.fn(() => ({})),
      apiKeys: {},
      isProviderConfigured: () => false,
    };
  },
}));

vi.mock("~/hooks/use-assistive-reorientation", () => ({
  useAssistiveReorientation: vi.fn(),
}));

vi.mock("~/components/assistive/assistive-ui-provider", () => ({
  useAssistiveUi: () => ({
    assistive: false,
    setAssistive: vi.fn(),
  }),
}));

vi.mock("~/components/chat/chat-course-scoped-view", () => ({
  ChatCourseScopedView: (props: ChatViewSharedProps) => {
    captureCourseViewProps(props);
    if (chatState.renderComposer) return <ChatInput {...props} courseSelectionKey="id" />;

    return (
      <button
        type="button"
        aria-label="Select suggested prompt"
        onClick={() => props.onSelectPrompt?.("Summarize this whole chat")}
      >
        Select suggested prompt
      </button>
    );
  },
}));

const baseData: ChatBaseData = {
  chatModels: [
    {
      id: "openai:gpt-4",
      name: "GPT-4",
      description: "Test model",
      provider: "openai",
    },
  ],
  assistModelId: null,
  routerAutoEnabled: false,
  showRoutingModels: false,
  user: {
    id: "user-1",
    name: "Test User",
    email: "test@eduai.test",
    role: "INSTRUCTOR",
    emailVerified: true,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  assistDefault: false,
  lastCourseCode: "COSC 101",
  motionReduced: false,
  density: "comfortable",
  theme: "system",
};

const autoRoutingData: ChatBaseData = {
  ...baseData,
  routerAutoEnabled: true,
  showRoutingModels: true,
  chatModels: [
    {
      id: "auto",
      name: "Auto (rules)",
      description: "Automatic routing",
      provider: "routing",
    },
    ...baseData.chatModels,
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  resetCoursesState();
  historyState.chats = [];
  window.localStorage.clear();
  // append returns a Promise in the real AI SDK; the chip handler chains
  // .finally() on it to clear its in-flight guard, so the mock must resolve.
  appendMock.mockResolvedValue(undefined);
  chatState.isLoading = false;
  chatState.renderComposer = false;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderChatScreen(
  initialTranscript: ChatTranscript | null = null,
  data: ChatBaseData = baseData,
  initialEntry: string | { pathname: string; state?: unknown } = "/chat",
) {
  const router = createMemoryRouter(
    [
      {
        path: "/chat",
        element: (
          <PolicyProvider policies={{}}>
            <SidebarProvider>
              <ChatScreen data={data} initialTranscript={initialTranscript} />
            </SidebarProvider>
          </PolicyProvider>
        ),
      },
      {
        path: "/chat/:chatId",
        element: <div data-testid="created-chat-route" />,
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

function renderBlankChat(initialEntry = "/chat") {
  const router = createMemoryRouter(
    [
      {
        path: "/chat",
        action: async () => null,
        element: (
          <PolicyProvider policies={{}}>
            <SidebarProvider>
              <ChatScreen data={baseData} initialTranscript={null} />
            </SidebarProvider>
          </PolicyProvider>
        ),
      },
      {
        path: "/chat/:chatId",
        element: <div data-testid="persisted-chat-route" />,
      },
    ],
    { initialEntries: [initialEntry] },
  );

  return { router, ...render(<RouterProvider router={router} />) };
}

function makePersistedTranscript(): ChatTranscript {
  return {
    chat: {
      id: "chat-1",
      title: "Stored chat",
      systemPrompt: null,
      adhdAssist: false,
      courseId: "c1",
      courseCode: "COSC 101",
      courseName: "Intro to CS",
      ownerId: "user-1",
      ownerName: "Test User",
      updatedAt: new Date().toISOString(),
    },
    messages: [
      {
        id: "assistant-1",
        role: "assistant",
        content: "Stored answer",
        metadata: { resolvedModelId: "openai:gpt-4" },
      },
    ],
    canEdit: true,
  };
}

function renderPersistedChatWithBlankChatRoute(
  transcript: ChatTranscript,
  loadBlankChat?: LoaderFunction,
) {
  const wrap = (initialTranscript: ChatTranscript | null) => (
    <PolicyProvider policies={{}}>
      <SidebarProvider>
        <ChatScreen
          key={initialTranscript?.chat.id ?? "new-chat"}
          data={baseData}
          initialTranscript={initialTranscript}
        />
      </SidebarProvider>
    </PolicyProvider>
  );
  const router = createMemoryRouter(
    [
      {
        path: "/chat/:chatId",
        action: async () => null,
        element: wrap(transcript),
      },
      {
        path: "/chat",
        action: async () => null,
        loader: loadBlankChat,
        element: wrap(null),
      },
    ],
    { initialEntries: [`/chat/${transcript.chat.id}`] },
  );
  const visited: string[] = [];
  router.subscribe((state) => {
    visited.push(`${state.location.pathname}${state.location.search}`);
  });

  return {
    router,
    visited,
    ...render(<RouterProvider router={router} />),
  };
}

/** The slice of `Response` the component under test reads off a mocked fetch. */
type FetchResponseStub = { ok?: boolean; status?: number; json: () => Promise<JsonValue> };

describe("ChatScreen — header", () => {
  it("binds its provider-key store to the authenticated loader user", () => {
    renderChatScreen();
    expect(captureApiKeysOwner).toHaveBeenCalledWith(baseData.user.id);
  });

  it('renders the live page header as "Ask AI"', () => {
    renderChatScreen();
    expect(screen.getByRole("heading", { level: 1, name: "Ask AI" })).toBeInTheDocument();
  });
  it("uses the configured Assist model only when Auto is selected", () => {
    const assistAutoData: ChatBaseData = {
      ...autoRoutingData,
      assistModelId: "openai:gpt-4",
      assistDefault: true,
    };

    renderChatScreen(null, assistAutoData);

    expect(captureUseChatOptions.mock.lastCall?.[0].body).toEqual(
      expect.objectContaining({ model: "openai:gpt-4", adhdAssist: true }),
    );
  });

  it("keeps an explicitly selected model when Assist is enabled", () => {
    const assistAutoData: ChatBaseData = {
      ...autoRoutingData,
      assistModelId: "openai:gpt-4",
      assistDefault: true,
      chatModels: [
        ...autoRoutingData.chatModels,
        {
          id: "anthropic:claude-sonnet",
          name: "Claude Sonnet",
          description: "Explicit test model",
          provider: "anthropic",
        },
      ],
    };

    renderChatScreen(null, assistAutoData, {
      pathname: "/chat",
      state: { selectedModel: "anthropic:claude-sonnet" },
    });

    expect(captureUseChatOptions.mock.lastCall?.[0].body).toEqual(
      expect.objectContaining({ model: "anthropic:claude-sonnet", adhdAssist: true }),
    );
  });
  it("sends a request-specific Stop beacon before stopping the chat", async () => {
    const originalSendBeacon = navigator.sendBeacon;
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });

    try {
      renderChatScreen();
      const options = captureUseChatOptions.mock.lastCall?.[0] as {
        fetch: typeof fetch;
      };

      await act(async () => {
        await options.fetch("/api/chat", { method: "POST" });
      });
      const initialFetch = vi.mocked(globalThis.fetch).mock.calls.at(-1);
      const requestId = new Headers(initialFetch?.[1]?.headers).get("X-EduAI-Request-Id");
      expect(requestId).toEqual(expect.any(String));

      await act(async () => {
        captureCourseViewProps.mock.lastCall?.[0].onStop();
      });

      expect(sendBeacon).toHaveBeenCalledTimes(1);
      expect(sendBeacon.mock.calls[0][0]).toBe("/api/chat/cancel");
      const body = sendBeacon.mock.calls[0][1] as Blob;
      expect(body.type).toBe("application/json");
      expect(JSON.parse(await body.text())).toEqual({ requestId });
      expect(stopChat).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(navigator, "sendBeacon", {
        configurable: true,
        value: originalSendBeacon,
      });
    }
  });

  it("uses a same-origin keepalive request when sendBeacon is unavailable", async () => {
    const originalSendBeacon = navigator.sendBeacon;
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: undefined,
    });

    try {
      renderChatScreen();
      const options = captureUseChatOptions.mock.lastCall?.[0] as {
        fetch: typeof fetch;
      };

      await act(async () => {
        await options.fetch("/api/chat", { method: "POST" });
      });

      await act(async () => {
        captureCourseViewProps.mock.lastCall?.[0].onStop();
      });

      const fetchMock = vi.mocked(globalThis.fetch);
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/chat/cancel",
        expect.objectContaining({
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
        }),
      );
    } finally {
      Object.defineProperty(navigator, "sendBeacon", {
        configurable: true,
        value: originalSendBeacon,
      });
    }
  });

  it("falls back to keepalive when sendBeacon refuses to queue", async () => {
    const originalSendBeacon = navigator.sendBeacon;
    const sendBeacon = vi.fn().mockReturnValue(false);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });

    try {
      renderChatScreen();
      const options = captureUseChatOptions.mock.lastCall?.[0] as {
        fetch: typeof fetch;
      };

      await act(async () => {
        await options.fetch("/api/chat", { method: "POST" });
      });

      await act(async () => {
        captureCourseViewProps.mock.lastCall?.[0].onStop();
      });

      expect(sendBeacon).toHaveBeenCalledTimes(1);
      expect(vi.mocked(globalThis.fetch)).toHaveBeenLastCalledWith(
        "/api/chat/cancel",
        expect.objectContaining({
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
        }),
      );
    } finally {
      Object.defineProperty(navigator, "sendBeacon", {
        configurable: true,
        value: originalSendBeacon,
      });
    }
  });

  it("cancels the server-side request before switching courses mid-turn (#1649 review)", async () => {
    const originalSendBeacon = navigator.sendBeacon;
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });

    try {
      renderPersistedChatWithBlankChatRoute(makePersistedTranscript());
      const options = captureUseChatOptions.mock.lastCall?.[0] as {
        fetch: typeof fetch;
      };

      // Start an in-flight turn so activeRequestIdRef holds a live request id.
      await act(async () => {
        await options.fetch("/api/chat", { method: "POST" });
      });
      const initialFetch = vi.mocked(globalThis.fetch).mock.calls.at(-1);
      const requestId = new Headers(initialFetch?.[1]?.headers).get("X-EduAI-Request-Id");
      expect(requestId).toEqual(expect.any(String));

      chatState.isLoading = true;
      const persistedViewProps = captureCourseViewProps.mock.lastCall?.[0];
      await act(async () => {
        persistedViewProps.setSelectedCourseId("c2");
      });

      expect(sendBeacon).toHaveBeenCalledTimes(1);
      expect(sendBeacon.mock.calls[0][0]).toBe("/api/chat/cancel");
      const body = sendBeacon.mock.calls[0][1] as Blob;
      expect(JSON.parse(await body.text())).toEqual({ requestId });
      expect(stopChat).toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, "sendBeacon", {
        configurable: true,
        value: originalSendBeacon,
      });
    }
  });

  it("submits a suggested prompt directly via append, not through the input round-trip (#1644)", async () => {
    renderChatScreen();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Select suggested prompt",
      }),
    );

    await waitFor(() => {
      // The known prompt string is submitted directly; no fabricated input
      // event and no rAF-deferred form submit (which raced with typed input).
      expect(appendMock).toHaveBeenCalledWith({
        role: "user",
        content: "Summarize this whole chat",
      });

      expect(postAssistiveClientEventMock).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "task_initiation",
        }),
      );
    });

    expect(handleInputChangeMock).not.toHaveBeenCalled();
    expect(handleSubmitMock).not.toHaveBeenCalled();
  });

  it("clears a typed composer draft when a suggested prompt is submitted (#1648)", async () => {
    // AI SDK v4's `append` (unlike the old `handleSubmit` path) does not clear
    // the composer. A draft the user typed before clicking a chip must be
    // cleared as part of the chip submission — otherwise it lingers and the
    // next Send fires the stale draft as an unintended extra turn.
    renderChatScreen();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Select suggested prompt",
      }),
    );

    await waitFor(() => {
      expect(appendMock).toHaveBeenCalledTimes(1);
    });
    expect(setChatInput).toHaveBeenCalledWith("");
  });

  it("ignores a second suggested-prompt click while the first is in flight (#1644)", async () => {
    // append resolves only when we let it, so the guard window stays open.
    let releaseAppend: () => void = () => {};
    appendMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseAppend = resolve;
        }),
    );

    renderChatScreen();
    const chip = screen.getByRole("button", { name: "Select suggested prompt" });

    fireEvent.click(chip);
    fireEvent.click(chip);

    await waitFor(() => {
      expect(appendMock).toHaveBeenCalledTimes(1);
    });

    releaseAppend();
  });
  it("hydrates routed model ids from the stored transcript", () => {
    const transcript = makePersistedTranscript();

    renderChatScreen(transcript);

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];

    expect(latestProps?.routedModelByMessageId).toEqual({
      "assistant-1": "openai:gpt-4",
    });
  });

  it("restores Continue from persisted capped-message metadata", () => {
    const transcript: ChatTranscript = {
      chat: {
        id: "chat-1",
        title: "Stored chat",
        systemPrompt: null,
        adhdAssist: false,
        courseId: "c1",
        courseCode: "COSC 101",
        courseName: "Intro to CS",
        ownerId: "user-1",
        ownerName: "Test User",
        updatedAt: new Date().toISOString(),
      },
      messages: [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Stored partial answer",
          metadata: {
            resolvedModelId: "openai:gpt-4",
            hitLongOutputCap: true,
          },
        },
      ],
      canEdit: true,
    };

    renderChatScreen(transcript);

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];

    expect(latestProps?.cappedMessageIds).toEqual(new Set(["assistant-1"]));
  });

  it("marks a saved cut-off reply from persisted metadata (#2269)", () => {
    const transcript = makePersistedTranscript();
    transcript.messages[0] = {
      ...transcript.messages[0],
      metadata: { incomplete: true },
    };
    renderChatScreen(transcript);

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];
    expect(latestProps?.incompleteMessageIds).toEqual(new Set([transcript.messages[0].id]));
  });

  it("shows Continue from the server's live-stream annotation", () => {
    renderChatScreen();

    const options = captureUseChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: (message: JsonObject) => void;
    };

    act(() => {
      options.onFinish({
        id: "assistant-live",
        role: "assistant",
        content: "Partial answer",
        annotations: [{ hitLongOutputCap: true }],
      });
    });

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];
    expect(latestProps?.cappedMessageIds).toEqual(new Set(["assistant-live"]));
  });

  it("shows Continue when the explicit cap signal is true even for a non-length finish", () => {
    renderChatScreen();

    const options = captureUseChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: (message: JsonObject, details?: { finishReason?: string }) => void;
    };

    act(() => {
      options.onFinish(
        {
          id: "assistant-provider-stop",
          role: "assistant",
          content: "Capped answer",
          annotations: [{ hitLongOutputCap: true }],
        },
        { finishReason: "stop" },
      );
    });

    expect(captureCourseViewProps.mock.calls.at(-1)?.[0]?.cappedMessageIds).toEqual(
      new Set(["assistant-provider-stop"]),
    );
  });

  it("does not show Continue from finishReason alone without the cap signal", () => {
    renderChatScreen();

    const options = captureUseChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: (message: JsonObject, details?: { finishReason?: string }) => void;
    };

    act(() => {
      options.onFinish(
        {
          id: "assistant-unrelated-length",
          role: "assistant",
          content: "Provider-limited answer",
          annotations: [{ hitLongOutputCap: false }],
        },
        { finishReason: "length" },
      );
    });

    expect(captureCourseViewProps.mock.calls.at(-1)?.[0]?.cappedMessageIds).toEqual(new Set());
  });

  it("shows Continue again when a continuation also hits the server cap", async () => {
    const transcript = makePersistedTranscript();
    transcript.messages[0] = {
      ...transcript.messages[0],
      metadata: { hitLongOutputCap: true },
    };
    renderChatScreen(transcript);

    let latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];
    const options = captureUseChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: (message: JsonObject) => void;
    };

    await act(async () => {
      await latestProps.onContinue("assistant-1");
    });

    act(() => {
      options.onFinish({
        id: "assistant-2",
        role: "assistant",
        content: "Another capped answer",
        annotations: [{ hitLongOutputCap: true }],
      });
    });

    latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];
    expect(latestProps.cappedMessageIds).toEqual(new Set(["assistant-2"]));
  });

  it("submits a continuation for a persisted capped response", async () => {
    const transcript: ChatTranscript = {
      chat: {
        id: "chat-1",
        title: "Stored chat",
        systemPrompt: null,
        adhdAssist: false,
        courseId: "c1",
        courseCode: "COSC 101",
        courseName: "Intro to CS",
        ownerId: "user-1",
        ownerName: "Test User",
        updatedAt: new Date().toISOString(),
      },
      messages: [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Stored partial answer",
          metadata: {
            hitLongOutputCap: true,
          },
        },
      ],
      canEdit: true,
    };

    renderChatScreen(transcript);

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];

    expect(latestProps?.onContinue).toBeDefined();

    await latestProps?.onContinue?.("assistant-1");

    expect(appendMock).toHaveBeenCalledWith({
      role: "user",
      content:
        "Continue the previous response from where it stopped. Do not repeat content already provided.",
    });
  });

  it("asks for more detail on the last answer (#2244)", async () => {
    renderChatScreen(makePersistedTranscript());

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];
    expect(latestProps?.onMoreDetail).toBeDefined();

    await act(async () => {
      await latestProps.onMoreDetail();
    });

    expect(appendMock).toHaveBeenCalledWith({
      role: "user",
      content: MORE_DETAIL_REQUEST,
    });
  });

  it("sends one more-detail request for a double click (#2244 review)", async () => {
    let finishAppend: () => void = () => {};
    appendMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishAppend = resolve;
        }),
    );
    renderChatScreen(makePersistedTranscript());

    const latestProps = captureCourseViewProps.mock.calls.at(-1)?.[0];
    let first: Promise<void> | undefined;
    await act(async () => {
      first = latestProps.onMoreDetail();
      await latestProps.onMoreDetail();
    });
    expect(appendMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishAppend();
      await first;
    });
    await act(async () => {
      await latestProps.onMoreDetail();
    });
    expect(appendMock).toHaveBeenCalledTimes(2);
  });

  it("carries an explicit model selection into the created chat route", async () => {
    const { router } = renderChatScreen(null, autoRoutingData);
    const selectedModel = "openai:gpt-4";

    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].setSelectedModel(selectedModel);
    });

    const options = captureUseChatOptions.mock.lastCall?.[0] as {
      onResponse: (response: Response) => Promise<void>;
      onFinish: (message: { id: string; role: string }) => void;
    };

    await act(async () => {
      await options.onResponse(new Response(null, { headers: { "X-Chat-Id": "chat-1" } }));
      options.onFinish({ id: "assistant-1", role: "assistant" });
    });

    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(router.state.location.state).toEqual({
      focusMode: false,
      selectedModel,
    });
  });

  it("restores a valid model selection carried across a route remount", () => {
    renderChatScreen(null, autoRoutingData, {
      pathname: "/chat",
      state: { selectedModel: "openai:gpt-4" },
    });

    expect(captureCourseViewProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ selectedModel: "openai:gpt-4" }),
    );
  });

  it("carries the live Focus Mode value into the created chat route even when toggled mid-response (#1244)", async () => {
    const { router } = renderChatScreen(null, autoRoutingData);

    // Bound at mount, before Focus Mode is toggled on — mirrors a chat hook
    // that keeps its original callback reference once a request starts
    // streaming, rather than always handing back the newest render's closure.
    const initialOptions = captureUseChatOptions.mock.calls[0][0] as {
      onResponse: (response: Response) => Promise<void>;
      onFinish: (message: { id: string; role: string }) => void;
    };

    await act(async () => {
      await initialOptions.onResponse(new Response(null, { headers: { "X-Chat-Id": "chat-1" } }));
    });

    // User flips Focus Mode on while the response is still in flight.
    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onFocusModeChange(true);
    });

    act(() => {
      initialOptions.onFinish({ id: "assistant-1", role: "assistant" });
    });

    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(router.state.location.state).toEqual(expect.objectContaining({ focusMode: true }));
  });

  it("carries the live Focus Mode value into the created chat route after saving a system prompt mid-toggle (#1244)", async () => {
    let resolveFetch: (value: FetchResponseStub) => void;
    const fetchPromise = new Promise<FetchResponseStub>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchSpy = vi.spyOn(global, "fetch").mockReturnValue(fetchPromise as Promise<Response>);

    const { router } = renderChatScreen(null, autoRoutingData);

    // Save fires before Focus Mode is toggled on — mirrors
    // handleSystemPromptSave reading focusModeRef only after its in-flight
    // fetch resolves.
    const savePromise = captureCourseViewProps.mock.lastCall?.[0].onSystemPromptSave("Be concise");

    // User flips Focus Mode on while the save request is still in flight.
    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onFocusModeChange(true);
    });

    await act(async () => {
      resolveFetch({ json: () => Promise.resolve({ chatId: "chat-1" }) });
      await savePromise;
    });

    fetchSpy.mockRestore();

    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(router.state.location.state).toEqual(expect.objectContaining({ focusMode: true }));
  });

  it("starts a blank chat with the selected course when switching a persisted chat", async () => {
    const { router, visited } = renderPersistedChatWithBlankChatRoute(makePersistedTranscript());
    const persistedViewProps = captureCourseViewProps.mock.lastCall?.[0];

    await act(async () => {
      persistedViewProps.setSelectedCourseId("c2");
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat");
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({
          selectedCourseCode: "PHYS 121",
          selectedCourseId: "c2",
          messages: [],
        }),
      );
    });
    expect(visited).toContain("/chat?courseId=c2");
  });

  it("keeps the requested course when the loader has no last course", async () => {
    renderBlankChat("/chat?courseCode=PHYS%20121");

    await waitFor(() => {
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseId: "c2", selectedCourseCode: "PHYS 121" }),
      );
    });
  });

  it("keeps duplicate course codes distinct by id", async () => {
    coursesState.courses = [
      { id: "c1", code: "COSC 101", name: "Fall section" },
      { id: "c2", code: "COSC 101", name: "Spring section" },
    ];
    renderBlankChat("/chat?courseId=c2");

    await waitFor(() => {
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseId: "c2", selectedCourseCode: "COSC 101" }),
      );
    });
  });

  it("clears an in-flight chat id before switching courses on /chat", async () => {
    const { router } = renderBlankChat();

    await waitFor(() => {
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseCode: "COSC 101" }),
      );
    });

    const responseOptions = captureUseChatOptions.mock.lastCall?.[0];
    await act(async () => {
      await responseOptions.onResponse(
        new Response(null, { headers: { "X-Chat-Id": "chat-in-flight" } }),
      );
    });

    const inFlightViewProps = captureCourseViewProps.mock.lastCall?.[0];
    await act(async () => {
      inFlightViewProps.setSelectedCourseId("c2");
    });

    await waitFor(() => {
      expect(captureUseChatOptions.mock.lastCall?.[0].body).toEqual(
        expect.objectContaining({
          courseId: "c2",
          courseCode: "PHYS 121",
          chatId: undefined,
        }),
      );
    });
    expect(stopChat).toHaveBeenCalled();
    expect(setChatMessages).toHaveBeenCalledWith([]);
    expect(setChatInput).toHaveBeenCalledWith("");

    await act(async () => {
      responseOptions.onFinish({ id: "assistant-2", role: "assistant" });
    });
    expect(router.state.location.pathname).toBe("/chat");
  });
});

describe("ChatScreen — switching courses with an unsent message", () => {
  const latestView = () => captureCourseViewProps.mock.lastCall?.[0];
  const typeDraft = (value: string) => act(() => latestView().onInputChange({ target: { value } }));
  const selectCourse = (id: string) =>
    act(async () => {
      latestView().setSelectedCourseId(id);
    });

  it("keeps the saved chat, course, and draft when the user cancels", async () => {
    const { router } = renderPersistedChatWithBlankChatRoute(makePersistedTranscript());
    typeDraft("Unsent question");
    await selectCourse("c2");

    const dialog = screen.getByRole("alertdialog");
    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(latestView()).toMatchObject({ selectedCourseId: "c1", input: "Unsent question" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(latestView()).toMatchObject({ selectedCourseId: "c1", input: "Unsent question" });
    expect(setChatMessages).not.toHaveBeenCalled();
    expect(setChatInput).not.toHaveBeenCalled();
  });

  it("discards the draft and starts a new chat only after confirming in a saved chat", async () => {
    const { router } = renderPersistedChatWithBlankChatRoute(makePersistedTranscript());
    typeDraft("Unsent question");
    await selectCourse("c2");
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Discard and switch" }),
    );

    await waitFor(() => expect(router.state.location.pathname).toBe("/chat"));
    expect(latestView()).toMatchObject({ selectedCourseId: "c2", input: "", messages: [] });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("returns keyboard focus to the unsent message when Escape dismisses the warning", async () => {
    chatState.renderComposer = true;
    renderBlankChat();
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "Unsent question" } });
    const picker = screen.getByRole("button", { name: "Switch course COSC 101" });
    picker.focus();
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /PHYS 121/ }));

    const cancel = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.keyDown(cancel, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(composer).toHaveFocus());
    expect(composer).toHaveValue("Unsent question");
    expect(latestView().selectedCourseId).toBe("c1");
  });

  it("disables the composer until the new course and its clean URL have both loaded", async () => {
    chatState.renderComposer = true;
    let finishLoad!: () => void;
    const loadBlankChat = () =>
      new Promise<null>((resolve) => {
        finishLoad = () => resolve(null);
      });
    const { router } = renderPersistedChatWithBlankChatRoute(
      makePersistedTranscript(),
      loadBlankChat,
    );
    const outgoing = screen.getByRole("textbox");
    fireEvent.change(outgoing, { target: { value: "Unsent question" } });
    await selectCourse("c2");
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Discard and switch" }),
    );

    await waitFor(() => expect(outgoing).toBeDisabled());
    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(outgoing).toHaveAttribute("placeholder", "Switching courses…");
    await act(async () => finishLoad());

    await waitFor(() => expect(router.state.location.search).toBe("?courseId=c2"));
    const incoming = screen.getByRole("textbox");
    expect(incoming).toBeDisabled();
    await act(async () => finishLoad());

    await waitFor(() => expect(incoming).toBeEnabled());
    expect(router.state.location.search).toBe("");
    expect(latestView().selectedCourseId).toBe("c2");
    fireEvent.change(incoming, { target: { value: "My question for PHYS 121" } });
    expect(incoming).toHaveValue("My question for PHYS 121");
  });

  it("keeps the draft when the user confirms a switch in a new chat", async () => {
    renderBlankChat();
    typeDraft("Unsent question");
    await selectCourse("c2");
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Switch course" }),
    );

    await waitFor(() =>
      expect(latestView()).toMatchObject({ selectedCourseId: "c2", input: "Unsent question" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("lets the user cancel or confirm a course-tray link before leaving a saved chat", async () => {
    const { router, visited } = renderPersistedChatWithBlankChatRoute(makePersistedTranscript());
    typeDraft("Unsent question");
    const destination = "/chat?courseId=c2";
    const followCourseLink = () =>
      act(async () => {
        await router.navigate(destination);
      });

    await followCourseLink();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(visited).not.toContain(destination);
    expect(router.state.location.pathname).toBe("/chat/chat-1");
    expect(latestView()).toMatchObject({ selectedCourseId: "c1", input: "Unsent question" });

    await followCourseLink();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Discard and switch" }),
    );
    await waitFor(() => expect(visited).toContain(destination));
    expect(router.state.location.pathname).toBe("/chat");
    expect(latestView()).toMatchObject({ selectedCourseId: "c2", input: "", messages: [] });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("switches immediately for a whitespace-only draft", async () => {
    renderBlankChat();
    typeDraft("  \t ");
    await selectCourse("c2");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(latestView().selectedCourseId).toBe("c2");
  });

  it("keeps the draft without prompting when reselecting the current course", async () => {
    renderBlankChat();
    typeDraft("Unsent question");
    await selectCourse("c1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(latestView()).toMatchObject({ selectedCourseId: "c1", input: "Unsent question" });
  });
});

describe("ChatScreen — Assist toggle race during an in-flight request (#1671 review)", () => {
  it("attributes the in-flight message to the Assist value captured at dispatch, not a mid-flight toggle", async () => {
    renderChatScreen();

    // Bound once, mirroring the real chat hook keeping a request's callbacks
    // stable for the lifetime of that request (see the Focus Mode #1244
    // tests above for the same closure-staleness pattern).
    const initialOptions = captureUseChatOptions.mock.calls[0][0] as {
      experimental_prepareRequestBody: (args: { messages: unknown[]; requestBody?: unknown }) => {
        adhdAssist?: boolean;
      };
      onResponse: (response: Response) => Promise<void>;
      onFinish: (message: { id: string; role: string }) => void;
    };

    // Assist is OFF at the moment the request body is actually prepared/sent.
    act(() => {
      const body = initialOptions.experimental_prepareRequestBody({
        messages: [{ role: "user", content: "hi" }],
      });
      expect(body.adhdAssist).toBe(false);
    });

    // The Assist toggle is not disabled while a request is in flight (see
    // chat-input.tsx), so a user really can flip it before the response
    // arrives — this mirrors that.
    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
    });
    expect(captureCourseViewProps.mock.lastCall?.[0].adhdAssist).toBe(true);

    await act(async () => {
      await initialOptions.onResponse(new Response(null, { headers: {} }));
    });

    // The streaming bubble must still reflect what was sent (OFF), not the
    // live toggle that changed after dispatch.
    expect(captureCourseViewProps.mock.lastCall?.[0].streamingAdhdAssist).toBe(false);

    act(() => {
      initialOptions.onFinish({ id: "assistant-race", role: "assistant" });
    });

    // And the persisted per-message record must match what the request was
    // actually sent with, not the mid-flight toggle value.
    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.adhdAssistByMessageId["assistant-race"]).toBe(false);
  });
});

describe("ChatScreen — Assist toggle regenerates content (#1246)", () => {
  const transcriptWithAssistantReply: ChatTranscript = {
    chat: {
      id: "chat-1",
      title: "Stored chat",
      systemPrompt: null,
      adhdAssist: false,
      courseId: "c1",
      courseCode: "COSC 101",
      courseName: "Intro to CS",
      ownerId: "user-1",
      ownerName: "Test User",
      updatedAt: new Date().toISOString(),
    },
    messages: [
      { id: "user-1", role: "user", content: "Explain tax brackets" },
      { id: "assistant-1", role: "assistant", content: "A long baseline paragraph." },
    ],
    canEdit: true,
  };

  it("calls the regenerateOnly endpoint and swaps in the new content when toggled on", async () => {
    let resolveFetch: (value: FetchResponseStub) => void;
    const fetchPromise = new Promise((resolve) => {
      resolveFetch = resolve;
    });
    const fetchSpy = vi.spyOn(global, "fetch").mockReturnValue(fetchPromise as never);

    renderChatScreen(transcriptWithAssistantReply);

    expect(captureCourseViewProps.mock.lastCall?.[0].assistBusy).toBe(false);

    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
    });

    // Busy while the regenerate request is in flight — the toggle hasn't
    // flipped yet and the old content is still on screen.
    expect(captureCourseViewProps.mock.lastCall?.[0].assistBusy).toBe(true);
    expect(captureCourseViewProps.mock.lastCall?.[0].adhdAssist).toBe(false);

    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/chat",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"regenerateOnly":true'),
      }),
    );
    const chatApiCall = fetchSpy.mock.calls.find(([url]) => url === "/api/chat");
    const requestBody = JSON.parse(chatApiCall?.[1]?.body as string);
    expect(requestBody).toMatchObject({
      chatId: "chat-1",
      adhdAssist: true,
      regenerateOnly: true,
      streaming: false,
      messages: [{ role: "user", content: "Explain tax brackets" }],
    });
    // A fresh, non-persisted id — reusing the stored id would let the API's
    // dedup drop the turn and regenerate against stale context (#1365 review).
    expect(requestBody.messages[0].id).not.toBe("user-1");
    expect(requestBody.messages[0].id).toMatch(/^preview-/);

    await act(async () => {
      resolveFetch({
        ok: true,
        json: () => Promise.resolve({ content: "**Top summary**\n- Adapted point" }),
      });
      await fetchPromise;
    });
    // Fully drain the update chain (setMessages/setAdhdAssist happen after the
    // .json() continuation, one more microtask turn past the awaited fetch).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fetchSpy.mockRestore();

    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.assistBusy).toBe(false);
    expect(finalProps.adhdAssist).toBe(true);
    expect(finalProps.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "assistant-1",
          content: "**Top summary**\n- Adapted point",
        }),
      ]),
    );
  });

  it("drops the cut-off marker once a cut-off reply is regenerated (#2269)", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ content: "The full answer." }),
    } as never);
    renderChatScreen({
      ...transcriptWithAssistantReply,
      messages: [
        transcriptWithAssistantReply.messages[0],
        { ...transcriptWithAssistantReply.messages[1], metadata: { incomplete: true } },
      ],
    });
    expect(captureCourseViewProps.mock.lastCall?.[0].incompleteMessageIds).toEqual(
      new Set(["assistant-1"]),
    );

    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fetchSpy.mockRestore();

    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.adhdAssist).toBe(true);
    expect(finalProps.incompleteMessageIds).toEqual(new Set());
  });

  it("reuses the cached variant instead of re-calling the endpoint once both have been seen", async () => {
    // Unrelated components in the tree (e.g. ai-service-indicators) poll their
    // own endpoints on the same global fetch — count only /api/chat calls.
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation((async (
      url: string,
      init?: { body?: string },
    ) => {
      if (url !== "/api/chat" || !init?.body) {
        return { ok: false, json: () => Promise.resolve({}) };
      }
      const body = JSON.parse(init.body);
      return {
        ok: true,
        json: () =>
          Promise.resolve({
            content: body.adhdAssist ? "**Top summary**\n- Adapted point" : "Baseline paragraph.",
          }),
      };
    }) as typeof fetch);
    const chatApiCallCount = () =>
      fetchSpy.mock.calls.filter(([url]) => url === "/api/chat").length;

    renderChatScreen(transcriptWithAssistantReply);

    // Toggle on: not cached yet, fetches the ADHD variant.
    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(chatApiCallCount()).toBe(1);

    // Toggle off: baseline variant isn't cached either, so this also fetches.
    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(chatApiCallCount()).toBe(2);

    // Toggle back on: the ADHD variant is now cached from the first call —
    // no third fetch.
    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(chatApiCallCount()).toBe(2);

    // Fully drain any trailing update-chain work before the next test starts.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fetchSpy.mockRestore();
  });

  async function flipThroughCachedVariant(patchApplied: boolean) {
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation((async (
      url: string,
      init?: { method?: string; body?: string },
    ) => {
      if (url === "/api/chats/chat-1/messages" && init?.method === "PATCH") {
        return { ok: true, json: () => Promise.resolve({ applied: patchApplied }) };
      }
      if (url !== "/api/chat" || !init?.body) {
        return { ok: false, json: () => Promise.resolve({}) };
      }
      const body = JSON.parse(init.body);
      return {
        ok: true,
        json: () =>
          Promise.resolve(
            body.adhdAssist
              ? { content: "**Top summary**\n- Adapted point", ragSources: ["assist.pdf"] }
              : { content: "Baseline paragraph.", ragSources: ["baseline.pdf"] },
          ),
      };
    }) as typeof fetch);
    const drain = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

    renderChatScreen(transcriptWithAssistantReply);
    for (const checked of [true, false, true]) {
      act(() => {
        captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(checked);
      });
      await drain();
    }
    const urls = fetchSpy.mock.calls.map(([url]) => url);
    fetchSpy.mockRestore();
    return urls;
  }

  it("shows a cached variant, with its own sources, only once the stored reply is switched (#2212)", async () => {
    const urls = await flipThroughCachedVariant(true);

    expect(urls.filter((url) => url === "/api/chats/chat-1/messages")).toHaveLength(1);
    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.adhdAssist).toBe(true);
    expect(finalProps.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "assistant-1", content: "**Top summary**\n- Adapted point" }),
      ]),
    );
    expect(finalProps.ragSourcesByMessageId["assistant-1"]).toEqual(["assist.pdf"]);
  });

  it("keeps the current variant on screen when the stored reply was not switched (#2212)", async () => {
    await flipThroughCachedVariant(false);

    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.adhdAssist).toBe(false);
    expect(finalProps.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "assistant-1", content: "Baseline paragraph." }),
      ]),
    );
    expect(finalProps.ragSourcesByMessageId["assistant-1"]).toEqual(["baseline.pdf"]);
  });

  it("leaves the toggle and content unchanged when the regenerate call fails", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation((async (url: string) => {
      if (url !== "/api/chat") return { ok: false, json: () => Promise.resolve({}) };
      return { ok: false, status: 500, json: () => Promise.resolve({}) };
    }) as typeof fetch);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    renderChatScreen(transcriptWithAssistantReply);

    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    // Neither the toggle nor the displayed content commit on a failed regenerate.
    expect(finalProps.assistBusy).toBe(false);
    expect(finalProps.adhdAssist).toBe(false);
    expect(finalProps.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "assistant-1", content: "A long baseline paragraph." }),
      ]),
    );

    consoleErrorSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it("leaves the toggle and content unchanged when the regenerate response has no content", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    } as never);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    renderChatScreen(transcriptWithAssistantReply);

    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.adhdAssist).toBe(false);
    expect(finalProps.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "assistant-1", content: "A long baseline paragraph." }),
      ]),
    );

    consoleErrorSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it("leaves the toggle and content unchanged when the regenerate response is whitespace-only (#1365 review)", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ content: "   \n  " }),
    } as never);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    renderChatScreen(transcriptWithAssistantReply);

    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const finalProps = captureCourseViewProps.mock.lastCall?.[0];
    expect(finalProps.adhdAssist).toBe(false);
    expect(finalProps.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "assistant-1", content: "A long baseline paragraph." }),
      ]),
    );

    consoleErrorSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it("ignores a second toggle click while a regenerate request is already in flight", () => {
    // Never resolves — simulates the request still being in flight.
    const fetchSpy = vi.spyOn(global, "fetch").mockReturnValue(new Promise(() => {}) as never);

    renderChatScreen(transcriptWithAssistantReply);

    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      // Fires synchronously, before assistBusy's re-render would disable the
      // toggle — mirrors a rapid double-click landing inside that window.
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
    });

    const chatApiCalls = fetchSpy.mock.calls.filter(([url]) => url === "/api/chat");
    expect(chatApiCalls.length).toBe(1);

    fetchSpy.mockRestore();
  });

  it("preserves existing tool-invocation parts when swapping in regenerated text", async () => {
    const transcriptWithToolParts: ChatTranscript = {
      ...transcriptWithAssistantReply,
      messages: [
        { id: "user-1", role: "user", content: "Explain tax brackets" },
        {
          id: "assistant-1",
          role: "assistant",
          content: "A long baseline paragraph.",
          parts: [
            {
              type: "tool-invocation",
              toolInvocation: { toolName: "getInformation", state: "result" },
            },
            { type: "text", text: "A long baseline paragraph." },
          ],
        } as never,
      ],
    };
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ content: "**Top summary**\n- Adapted point" }),
    } as never);

    renderChatScreen(transcriptWithToolParts);

    await act(async () => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const updatedMessage = captureCourseViewProps.mock.lastCall?.[0].messages.find(
      (m: { id: string }) => m.id === "assistant-1",
    );
    expect(updatedMessage.parts).toEqual([
      { type: "tool-invocation", toolInvocation: { toolName: "getInformation", state: "result" } },
      { type: "text", text: "**Top summary**\n- Adapted point" },
    ]);

    fetchSpy.mockRestore();
  });

  it("falls back to the cosmetic-only toggle when there is no assistant reply yet", () => {
    // Unrelated components in the tree (e.g. ai-service-indicators) poll their
    // own endpoints — only assert on the regenerate call this test cares about.
    const fetchSpy = vi.spyOn(global, "fetch");

    renderChatScreen(null, autoRoutingData);

    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].onAssistiveChange(true);
    });

    expect(fetchSpy).not.toHaveBeenCalledWith("/api/chat", expect.anything());
    expect(captureCourseViewProps.mock.lastCall?.[0].adhdAssist).toBe(true);
    fetchSpy.mockRestore();
  });
});

describe("ChatScreen — not-enrolled overlay gating (#1517)", () => {
  it("does not report no-courses while the course fetch is still in flight", () => {
    // What a remount looks like: answering the first message on `/chat`
    // replaces the route with `/chat/:id`, so useCourses restarts at `[]`.
    coursesState.courses = [];
    coursesState.loading = true;

    renderChatScreen();

    expect(captureCourseViewProps.mock.lastCall?.[0].disabledReason).toBeUndefined();
  });

  it("reports no-courses once the fetch resolves with an empty list", () => {
    coursesState.courses = [];
    coursesState.loading = false;

    renderChatScreen();

    expect(captureCourseViewProps.mock.lastCall?.[0].disabledReason).toBe("no-courses");
  });

  it("leaves chat enabled when the fetch resolves with courses", () => {
    renderChatScreen();

    expect(captureCourseViewProps.mock.lastCall?.[0].disabledReason).toBeUndefined();
  });
});

describe("ChatScreen — student course chat (#1963)", () => {
  it("marks the chat as a learner view when the user is a student in the selected course", () => {
    coursesState.courses = [
      { id: "c1", code: "COSC 101", name: "Intro to CS", callerEnrollmentRole: "STUDENT" },
    ];
    renderChatScreen();

    expect(captureCourseViewProps.mock.calls.at(-1)?.[0].learnerView).toBe(true);
  });

  it("is not a learner view for a TA in that course", () => {
    coursesState.courses = [
      { id: "c1", code: "COSC 101", name: "Intro to CS", callerEnrollmentRole: "TA" },
    ];
    renderChatScreen();

    expect(captureCourseViewProps.mock.calls.at(-1)?.[0].learnerView).toBe(false);
  });

  it("hydrates each stored turn's topics", () => {
    const transcript: ChatTranscript = {
      chat: {
        id: "chat-1",
        title: "Stored chat",
        systemPrompt: null,
        adhdAssist: false,
        courseId: "c1",
        courseCode: "COSC 101",
        courseName: "Intro to CS",
        ownerId: "user-1",
        ownerName: "Test User",
        updatedAt: new Date().toISOString(),
      },
      messages: [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Answer",
          metadata: { ragTopics: ["Labs"] },
        },
      ],
      canEdit: true,
    };
    renderChatScreen(transcript);

    expect(captureCourseViewProps.mock.calls.at(-1)?.[0].ragTopicsByMessageId).toEqual({
      "assistant-1": ["Labs"],
    });
  });
});

function historyRow(overrides: Partial<(typeof historyState.chats)[number]> = {}) {
  const now = new Date().toISOString();
  return {
    id: "chat-9",
    title: "Recursion help",
    preview: "Recursion help",
    courseId: "c1",
    courseCode: "COSC 101",
    courseName: "Intro to CS",
    userId: "user-1",
    userName: "Test User",
    userEmail: "test@eduai.test",
    messageCount: 2,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("ChatScreen — history inside the chat page (#2208)", () => {
  it("renders a history column with New chat and no rail History tray", () => {
    renderChatScreen();
    const column = screen.getByRole("complementary", { name: "Chat history" });
    expect(within(column).getByRole("button", { name: "New chat" })).toBeInTheDocument();
    const rail = screen.getByRole("navigation", { name: "Global" });
    expect(within(rail).queryByRole("button", { name: "History" })).toBeNull();
  });

  it("selecting a conversation from the column navigates to it", async () => {
    historyState.chats = [historyRow()];
    const { router } = renderChatScreen();
    const column = screen.getByRole("complementary", { name: "Chat history" });
    fireEvent.click(within(column).getByText("Recursion help"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/chat-9"));
  });

  it("New chat starts a blank chat and carries the selected model", async () => {
    const { router } = renderChatScreen(makePersistedTranscript(), autoRoutingData);
    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].setSelectedModel("openai:gpt-4");
    });
    const column = screen.getByRole("complementary", { name: "Chat history" });
    fireEvent.click(within(column).getByRole("button", { name: "New chat" }));
    await waitFor(() =>
      expect(router.state.location.state).toEqual({
        focusMode: false,
        selectedModel: "openai:gpt-4",
      }),
    );
    expect(router.state.location.pathname).toBe("/chat");
  });

  it("New chat on /chat mid-first-turn clears the conversation in place", async () => {
    renderChatScreen();
    const options = captureUseChatOptions.mock.lastCall?.[0];
    await act(async () => {
      await options.onResponse(new Response(null, { headers: { "X-Chat-Id": "chat-new" } }));
    });
    const column = screen.getByRole("complementary", { name: "Chat history" });
    fireEvent.click(within(column).getByRole("button", { name: "New chat" }));
    expect(stopChat).toHaveBeenCalled();
    expect(setChatMessages).toHaveBeenCalledWith([]);
    await waitFor(() =>
      expect(captureUseChatOptions.mock.lastCall?.[0].body).toEqual(
        expect.objectContaining({ chatId: undefined }),
      ),
    );
  });

  it("New chat from /chat/:id lands on a settled blank /chat with the model kept", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    window.localStorage.setItem("eduai:chat-model:user-1", "openai:gpt-4");
    const { router } = renderPersistedChatWithBlankChatRoute(makePersistedTranscript());
    const column = screen.getByRole("complementary", { name: "Chat history" });
    fireEvent.click(within(column).getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat"));
    const renders = captureCourseViewProps.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(captureCourseViewProps.mock.calls.length - renders).toBeLessThan(5);
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/Maximum update depth/);
    errors.mockRestore();
  });

  it("the mobile History button opens the list in a sheet", async () => {
    historyState.chats = [historyRow()];
    const { router } = renderChatScreen();
    fireEvent.click(screen.getByRole("button", { name: "Open chat history" }));
    const sheet = await screen.findByRole("dialog", { name: "Chat history" });
    fireEvent.click(within(sheet).getByText("Recursion help"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/chat-9"));
  });

  it("focus mode hides the column but keeps the header buttons", () => {
    renderChatScreen(null, baseData, { pathname: "/chat", state: { focusMode: true } });
    expect(screen.queryByRole("complementary", { name: "Chat history" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open chat history" })).toBeInTheDocument();
  });

  it("shows the open chat's live message count over a stale server count (#1943)", () => {
    historyState.chats = [historyRow({ id: "chat-1", preview: "Stored chat", messageCount: 1 })];
    const transcript = makePersistedTranscript();
    transcript.messages = [
      { id: "u1", role: "user", content: "Q1" },
      { id: "a1", role: "assistant", content: "A1" },
      { id: "u2", role: "user", content: "Q2" },
      { id: "a2", role: "assistant", content: "A2" },
    ];
    renderChatScreen(transcript);
    const column = screen.getByRole("complementary", { name: "Chat history" });
    expect(within(column).getByText("· 4 msgs")).toBeInTheDocument();
  });

  it("refreshes the history list when a turn finishes (#1943)", async () => {
    renderChatScreen(makePersistedTranscript());
    const options = captureUseChatOptions.mock.lastCall?.[0] as {
      onFinish: (message: { id: string; role: string }) => void;
    };
    refreshHistoryMock.mockClear();
    act(() => {
      options.onFinish({ id: "assistant-2", role: "assistant" });
    });
    expect(refreshHistoryMock).toHaveBeenCalled();
  });
});

describe("ChatScreen — model choice survives reloads (#2208)", () => {
  const STORAGE_KEY = "eduai:chat-model:user-1";

  it("restores the stored model after mount", async () => {
    window.localStorage.setItem(STORAGE_KEY, "openai:gpt-4");
    renderChatScreen(null, autoRoutingData);
    await waitFor(() =>
      expect(captureCourseViewProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ selectedModel: "openai:gpt-4" }),
      ),
    );
  });

  it("falls back to the default when the stored model is no longer allowed", async () => {
    window.localStorage.setItem(STORAGE_KEY, "retired:model");
    renderChatScreen(null, autoRoutingData);
    await waitFor(() =>
      expect(captureCourseViewProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ selectedModel: "auto" }),
      ),
    );
  });

  it("stores the user's pick", () => {
    renderChatScreen(null, autoRoutingData);
    act(() => {
      captureCourseViewProps.mock.lastCall?.[0].setSelectedModel("openai:gpt-4");
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("openai:gpt-4");
  });
});

describe("ChatScreen — inside the Course Chat app (#1996)", () => {
  it("applies a courseId that arrives after mount", async () => {
    const { router } = renderBlankChat();
    await waitFor(() =>
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseCode: "COSC 101" }),
      ),
    );
    await act(async () => {
      await router.navigate("/chat?courseId=c2");
    });
    await waitFor(() =>
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseCode: "PHYS 121" }),
      ),
    );
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("ignores a courseId the user cannot see", async () => {
    const { router } = renderBlankChat();
    await waitFor(() =>
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseCode: "COSC 101" }),
      ),
    );
    await act(async () => {
      await router.navigate("/chat?courseId=nope");
    });
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({ selectedCourseCode: "COSC 101" }),
    );
  });

  it("a course change during a streaming reply starts a new chat", async () => {
    const { router } = renderBlankChat();
    await waitFor(() =>
      expect(captureCourseViewProps.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ selectedCourseCode: "COSC 101" }),
      ),
    );
    const responseOptions = captureUseChatOptions.mock.lastCall?.[0];
    await act(async () => {
      await responseOptions.onResponse(
        new Response(null, { headers: { "X-Chat-Id": "chat-in-flight" } }),
      );
    });
    chatState.isLoading = true;
    await act(async () => {
      await router.navigate("/chat?courseId=c2");
    });
    await waitFor(() => expect(stopChat).toHaveBeenCalled());
    expect(setChatMessages).toHaveBeenCalledWith([]);
  });

  it("cancels a streaming reply when the rail leaves a saved chat (#1996 review)", async () => {
    const originalSendBeacon = navigator.sendBeacon;
    const sendBeacon = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: sendBeacon });
    try {
      // In the app /chat and /chat/:chatId are separate route modules, so
      // leaving a saved chat unmounts its ChatScreen; a different element on
      // /chat reproduces that here (shared wrappers would reuse the instance).
      const router = createMemoryRouter(
        [
          {
            path: "/chat/:chatId",
            element: (
              <PolicyProvider policies={{}}>
                <SidebarProvider>
                  <ChatScreen data={baseData} initialTranscript={makePersistedTranscript()} />
                </SidebarProvider>
              </PolicyProvider>
            ),
          },
          { path: "/chat", element: <div data-testid="other-chat-route" /> },
        ],
        { initialEntries: ["/chat/chat-1"] },
      );
      render(<RouterProvider router={router} />);
      const options = captureUseChatOptions.mock.lastCall?.[0] as { fetch: typeof fetch };
      await act(async () => {
        await options.fetch("/api/chat", { method: "POST" });
      });
      chatState.isLoading = true;
      stopChat.mockClear();

      await act(async () => {
        await router.navigate("/chat?courseId=c2");
      });

      expect(sendBeacon).toHaveBeenCalledWith("/api/chat/cancel", expect.any(Blob));
      expect(stopChat).toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, "sendBeacon", {
        configurable: true,
        value: originalSendBeacon,
      });
    }
  });

  it("a read-only transcript still gets the chat rail", async () => {
    renderChatScreen({ ...makePersistedTranscript(), canEdit: false });
    // The read-only transcript is a modal sheet, so the shell behind it is
    // aria-hidden while it is open. #2105: a non-admin keeps Core's rail on chat.
    const rail = screen.getByRole("navigation", { name: "Global", hidden: true });
    expect(within(rail).getByRole("link", { name: "Ask AI", hidden: true })).toBeInTheDocument();
  });
});

describe("ChatScreen — course breadcrumb clears with the open chat", () => {
  const previousCourse: ChatChromeBridge = {
    courseCode: "OLD 101",
    focusMode: false,
    activeChatId: "old-chat",
    liveMessageCount: 2,
  };

  function renderBridgedChat(data: ChatBaseData = baseData) {
    let latest = previousCourse;
    function Harness() {
      const [bridge, setBridge] = useState<ChatChromeBridge | null>(previousCourse);
      const controllerRef = useRef<ChatPageController | null>(null);
      latest = bridge ?? previousCourse;
      const api = useMemo(() => ({ setBridge, controllerRef }), []);
      return (
        <ChatChromeContext.Provider value={api}>
          <PolicyProvider policies={{}}>
            <SidebarProvider>
              <ChatScreen data={data} initialTranscript={null} />
            </SidebarProvider>
          </PolicyProvider>
        </ChatChromeContext.Provider>
      );
    }
    const router = createMemoryRouter([{ path: "/chat", element: <Harness /> }], {
      initialEntries: ["/chat"],
    });
    render(<RouterProvider router={router} />);
    return { courseCode: () => latest.courseCode };
  }

  it("drops the previous course once a chat with no course has settled", async () => {
    coursesState.courses = [];
    coursesState.loading = false;
    const bridge = renderBridgedChat({ ...baseData, lastCourseCode: null });
    await waitFor(() => expect(bridge.courseCode()).toBeNull());
  });

  it("keeps the previous course only while the next one is still loading", async () => {
    coursesState.courses = [];
    coursesState.loading = true;
    const bridge = renderBridgedChat({ ...baseData, lastCourseCode: null });
    await act(async () => {});
    expect(bridge.courseCode()).toBe("OLD 101");
  });

  it("replaces the previous course when the new chat has its own", async () => {
    const bridge = renderBridgedChat();
    await waitFor(() => expect(bridge.courseCode()).toBe("COSC 101"));
  });
});
