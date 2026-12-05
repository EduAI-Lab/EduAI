import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ChatConversationLayout } from "~/components/chat/chat-conversation-layout";
import { UiPreferencesProvider } from "~/components/assistive/ui-preferences-provider";
import { CHAT_SCROLL_PANE_CLASS } from "~/components/chat/chat-scroll-pane";
import {
  resolvedModelIdFromMessage,
  wasAutoRoutedFromMessage,
  adhdAssistFromMessage,
} from "~/lib/chat/chat-message-metadata";

const baseProps = {
  bannerTitle: "Chat",
  bannerDescription: "Chat",
  showCourseSelector: true,
  assistive: false,
  onAssistiveChange: vi.fn(),
  focusMode: false,
  onFocusModeChange: vi.fn(),
  chatModels: [],
  selectedModel: "",
  setSelectedModel: vi.fn(),
  selectedModelInfo: undefined,
  selectedCourseId: null,
  selectedCourseCode: null,
  setSelectedCourseId: vi.fn(),
  availableCourses: [],
  messages: [],
  input: "",
  isLoading: false,
  adhdAssist: false,
  webToolsEnabled: false,
  systemPrompt: null,
  onSystemPromptSave: vi.fn(),
  onInputChange: vi.fn(),
  onSubmit: vi.fn(),
  onStop: vi.fn(),
  onSelectPrompt: vi.fn(),
  isStudentWithCourseChat: false,
  disabledReason: undefined,
};

describe("ChatConversationLayout — empty state layout", () => {
  it("does not clip overflowing welcome content behind the input bar", () => {
    const { container } = render(<ChatConversationLayout {...baseProps} />);
    // justify-center on an overflow-y-auto ancestor clips top content when it
    // doesn't fit — see Task 4 root-cause note in the mobile-fixes plan.
    const centeredWithJustify = container.querySelector(".flex-1.flex-col.justify-center");
    expect(centeredWithJustify).toBeNull();
  });

  it("wraps the welcome content in a safe-centering (margin-auto) container", () => {
    const { container } = render(<ChatConversationLayout {...baseProps} />);
    const safeCentered = container.querySelector(".my-auto");
    expect(safeCentered).not.toBeNull();
  });

  it("fills the shell pane instead of re-calculating 100vh (no scroll past composer)", () => {
    const { container } = render(<ChatConversationLayout {...baseProps} />);
    const root = container.firstElementChild as HTMLElement | null;
    expect(root?.className).toMatch(/\bh-full\b/);
    expect(root?.className).toMatch(/\bmin-h-0\b/);
    expect(root?.className).not.toMatch(/100vh/);
  });

  it("uses the shared #1320 scroll-pane class including overflow-x-hidden", () => {
    const { container } = render(<ChatConversationLayout {...baseProps} />);
    const pane = container.querySelector(".overflow-x-hidden.overflow-y-auto");
    expect(pane).not.toBeNull();
    expect(pane?.className).toBe(CHAT_SCROLL_PANE_CLASS);
  });

  it("leaves smooth scrolling to the stick-to-bottom hook, not CSS (#1517)", () => {
    // `scroll-behavior: smooth` in CSS overrides a programmatic
    // `behavior: "auto"`, animating every streamed token.
    expect(CHAT_SCROLL_PANE_CLASS).not.toMatch(/\bscroll-smooth\b/);
  });
});

describe("ChatConversationLayout — stick to bottom (#1517)", () => {
  it("scrolls the transcript to the bottom when a streamed token grows it", () => {
    const { container, rerender } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "a1", role: "assistant", content: "Streaming" }]}
        isLoading
      />,
    );

    const pane = container.querySelector(".overflow-x-hidden.overflow-y-auto") as HTMLElement;
    Object.defineProperty(pane, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(pane, "scrollTop", { value: 600, writable: true, configurable: true });
    const scrollTo = vi.fn();
    pane.scrollTo = scrollTo as unknown as HTMLElement["scrollTo"];

    // A streamed token: same message id, longer text, new array identity.
    rerender(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "a1", role: "assistant", content: "Streaming more" }]}
        isLoading
      />,
    );

    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "auto" });
  });

  it("hides the jump-to-latest button while pinned to the bottom", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "a1", role: "assistant", content: "Answer" }]}
      />,
    );

    expect(screen.queryByRole("button", { name: /jump to latest/i })).not.toBeInTheDocument();
  });

  it("offers a jump-to-latest button once the reader scrolls up", () => {
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "a1", role: "assistant", content: "Answer" }]}
      />,
    );

    const pane = container.querySelector(".overflow-x-hidden.overflow-y-auto") as HTMLElement;
    Object.defineProperty(pane, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(pane, "scrollTop", { value: 0, writable: true, configurable: true });

    act(() => {
      pane.dispatchEvent(new Event("scroll"));
    });

    expect(screen.getByRole("button", { name: /jump to latest/i })).toBeInTheDocument();
  });

  it("scrolls smoothly back to the bottom when the jump button is clicked", () => {
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "a1", role: "assistant", content: "Answer" }]}
      />,
    );

    const pane = container.querySelector(".overflow-x-hidden.overflow-y-auto") as HTMLElement;
    Object.defineProperty(pane, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(pane, "scrollTop", { value: 0, writable: true, configurable: true });
    const scrollTo = vi.fn();
    pane.scrollTo = scrollTo as unknown as HTMLElement["scrollTo"];

    act(() => {
      pane.dispatchEvent(new Event("scroll"));
    });

    act(() => {
      screen.getByRole("button", { name: /jump to latest/i }).click();
    });

    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "smooth" });
    expect(screen.queryByRole("button", { name: /jump to latest/i })).not.toBeInTheDocument();
  });

  it("jumps without animating for a reader who has asked for reduced motion", () => {
    const { container } = render(
      <UiPreferencesProvider initialMotionReduced initialDensity="comfortable">
        <ChatConversationLayout
          {...baseProps}
          messages={[{ id: "a1", role: "assistant", content: "Answer" }]}
        />
      </UiPreferencesProvider>,
    );

    const pane = container.querySelector(".overflow-x-hidden.overflow-y-auto") as HTMLElement;
    Object.defineProperty(pane, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(pane, "scrollTop", { value: 0, writable: true, configurable: true });
    const scrollTo = vi.fn();
    pane.scrollTo = scrollTo as unknown as HTMLElement["scrollTo"];

    act(() => {
      pane.dispatchEvent(new Event("scroll"));
    });

    act(() => {
      screen.getByRole("button", { name: /jump to latest/i }).click();
    });

    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "auto" });
  });

  it("does not offer the jump button on an empty transcript", () => {
    const { container } = render(<ChatConversationLayout {...baseProps} />);

    const pane = container.querySelector(".overflow-x-hidden.overflow-y-auto") as HTMLElement;
    Object.defineProperty(pane, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(pane, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(pane, "scrollTop", { value: 0, writable: true, configurable: true });

    act(() => {
      pane.dispatchEvent(new Event("scroll"));
    });

    expect(screen.queryByRole("button", { name: /jump to latest/i })).not.toBeInTheDocument();
  });
});

describe("ChatConversationLayout — routed model labels", () => {
  it("keeps a message-owned label visible when the picker changes", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        selectedModel="google:gemini-2.5-pro"
        chatModels={[
          {
            id: "openai:gpt-4o",
            name: "GPT-4o",
            description: "OpenAI model",
            provider: "openai",
          },
        ]}
        messages={[{ id: "assistant-1", role: "assistant", content: "Persisted answer" }]}
        routedModelByMessageId={{ "assistant-1": "openai:gpt-4o" }}
      />,
    );

    expect(screen.getByText("Answered by GPT-4o")).toBeInTheDocument();
  });

  it("shows the routed vLLM model for an in-flight auto-routed reply", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        selectedModel="auto"
        messages={[{ id: "assistant-stream", role: "assistant", content: "Streaming" }]}
        isLoading
        streamingRoutedRegistryId="vllm:qwen2.5-7b-instruct"
        streamingWasAutoRouted
      />,
    );

    expect(screen.getByText("Answered by vllm:qwen2.5-7b-instruct")).toBeInTheDocument();
  });

  it("keeps a persisted auto-routed message's label after the picker is switched to an explicit model (#829)", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        selectedModel="vllm:qwen2.5-7b-instruct"
        messages={[{ id: "assistant-1", role: "assistant", content: "Auto-routed answer" }]}
        routedModelByMessageId={{ "assistant-1": "vllm:qwen2.5-7b-instruct" }}
        wasAutoRoutedByMessageId={{ "assistant-1": true }}
      />,
    );

    expect(screen.getByText("Answered by vllm:qwen2.5-7b-instruct")).toBeInTheDocument();
  });

  it("still shows a persisted explicit-model message's label after the picker is switched to auto", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        selectedModel="auto"
        chatModels={[
          {
            id: "openai:gpt-4o",
            name: "GPT-4o",
            description: "OpenAI model",
            provider: "openai",
          },
        ]}
        messages={[{ id: "assistant-1", role: "assistant", content: "Explicit answer" }]}
        routedModelByMessageId={{ "assistant-1": "openai:gpt-4o" }}
        wasAutoRoutedByMessageId={{ "assistant-1": false }}
      />,
    );

    expect(screen.getByText("Answered by GPT-4o")).toBeInTheDocument();
  });

  it("keeps an auto-routed reply's label after a reload with no live selector state (#829)", () => {
    // Simulates ChatScreen's hydration path: a DB-loaded transcript, not a
    // client session that ever saw the picker change.
    const storedTranscript = [
      {
        id: "assistant-1",
        role: "assistant",
        content: "Auto-routed answer",
        metadata: { resolvedModelId: "vllm:qwen2.5-7b-instruct", wasAutoRouted: true },
      },
    ];
    const routedModelByMessageId: Record<string, string> = {};
    const wasAutoRoutedByMessageId: Record<string, boolean> = {};
    for (const message of storedTranscript) {
      const modelId = resolvedModelIdFromMessage(message);
      if (modelId) {
        routedModelByMessageId[message.id] = modelId;
        wasAutoRoutedByMessageId[message.id] = wasAutoRoutedFromMessage(message);
      }
    }

    render(
      <ChatConversationLayout
        {...baseProps}
        selectedModel="vllm:qwen2.5-7b-instruct"
        messages={storedTranscript}
        routedModelByMessageId={routedModelByMessageId}
        wasAutoRoutedByMessageId={wasAutoRoutedByMessageId}
      />,
    );

    expect(screen.getByText("Answered by vllm:qwen2.5-7b-instruct")).toBeInTheDocument();
  });
});

describe("ChatConversationLayout — Assist toggle doesn't reformat history (#1671)", () => {
  it("does not apply the live Assist toggle's relabeling to an older message sent under the other mode", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        adhdAssist // live toggle is now ON
        messages={[
          { id: "assistant-old", role: "assistant", content: "**Top summary**\nOlder answer." },
        ]}
        adhdAssistByMessageId={{ "assistant-old": false }} // that turn was sent with Assist OFF
      />,
    );

    // relabelAssistiveHeadings would turn this into "TLDR" if the live
    // toggle were applied instead of the per-message value.
    expect(screen.getByText(/Top summary/i)).toBeInTheDocument();
    expect(screen.queryByText(/TLDR/i)).not.toBeInTheDocument();
  });

  it("does apply relabeling to an older message that was itself sent with Assist on", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        adhdAssist={false} // live toggle is now OFF
        messages={[
          { id: "assistant-old", role: "assistant", content: "**Top summary**\nOlder answer." },
        ]}
        adhdAssistByMessageId={{ "assistant-old": true }} // that turn was sent with Assist ON
      />,
    );

    expect(screen.getByText(/TLDR/i)).toBeInTheDocument();
  });

  it("falls back to the live toggle for a legacy message with no recorded Assist metadata", () => {
    const storedTranscript: Array<{
      id: string;
      role: string;
      content: string;
      metadata?: unknown;
    }> = [
      { id: "assistant-legacy", role: "assistant", content: "**Top summary**\nLegacy answer." },
    ];
    const adhdAssistByMessageId: Record<string, boolean> = {};
    for (const message of storedTranscript) {
      const wasAssist = adhdAssistFromMessage(message);
      if (wasAssist !== undefined) adhdAssistByMessageId[message.id] = wasAssist;
    }

    render(
      <ChatConversationLayout
        {...baseProps}
        adhdAssist // live toggle is ON, and there's nothing recorded for this legacy message
        messages={storedTranscript}
        adhdAssistByMessageId={adhdAssistByMessageId}
      />,
    );

    expect(screen.getByText(/TLDR/i)).toBeInTheDocument();
  });

  it("uses streamingAdhdAssist, not the live toggle, for the in-flight message", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        adhdAssist={false} // toggled off after the in-flight request was already sent
        isLoading
        messages={[
          { id: "assistant-streaming", role: "assistant", content: "**Top summary**\nStreaming." },
        ]}
        streamingAdhdAssist // the in-flight request was sent with Assist on
      />,
    );

    expect(screen.getByText(/TLDR/i)).toBeInTheDocument();
  });
});

describe("ChatConversationLayout — in-flight progress (#1171)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a status / progress row while loading with no assistant text yet", () => {
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "u1", role: "user", content: "Explain recursion" }]}
        isLoading
        streamingRoutedRegistryId="vllm:qwen2.5-32b-instruct"
      />,
    );

    expect(container.querySelector("[data-chat-progress-stage]")).not.toBeNull();
    expect(screen.getAllByText(/waiting for model|routing/i).length).toBeGreaterThan(0);
  });

  it("hides status while tokens are actively streaming", () => {
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[
          { id: "u1", role: "user", content: "Explain recursion" },
          { id: "a1", role: "assistant", content: "Recursion is" },
        ]}
        isLoading
        streamingRoutedRegistryId="google:gemini-2.5-flash"
      />,
    );

    expect(screen.getByText(/recursion is/i)).toBeInTheDocument();
    expect(container.querySelector("[data-chat-progress-stage]")).toBeNull();
  });

  it("shows Searching… when an in-progress RAG tool part is present", () => {
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[
          { id: "u1", role: "user", content: "What did chapter 3 say?" },
          {
            id: "a1",
            role: "assistant",
            content: "",
            parts: [
              {
                type: "tool-invocation",
                toolInvocation: {
                  toolName: "getInformation",
                  state: "call",
                  toolCallId: "t1",
                  args: {},
                },
              },
            ],
          },
        ]}
        isLoading
        streamingRoutedRegistryId="vllm:qwen2.5-32b-instruct"
      />,
    );

    expect(
      container.querySelector('[data-chat-progress-stage="searching_materials"]'),
    ).not.toBeNull();
    expect(screen.getAllByText(/searching course materials/i).length).toBeGreaterThan(0);
  });

  it("shows Searching… in compact mode when text exists and a tool is active", () => {
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[
          { id: "u1", role: "user", content: "What did chapter 3 say?" },
          {
            id: "a1",
            role: "assistant",
            content: "Looking that up",
            parts: [
              { type: "text", text: "Looking that up" },
              {
                type: "tool-invocation",
                toolInvocation: {
                  toolName: "getInformation",
                  state: "call",
                  toolCallId: "t1",
                  args: {},
                },
              },
            ],
          },
        ]}
        isLoading
        streamingRoutedRegistryId="vllm:qwen2.5-32b-instruct"
      />,
    );

    expect(
      container.querySelector(
        '[data-chat-progress-stage="searching_materials"][data-chat-progress-compact="true"]',
      ),
    ).not.toBeNull();
  });

  it("keeps compact status after a tool finishes until follow-up text arrives", () => {
    const { container, rerender } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={[
          { id: "u1", role: "user", content: "What did chapter 3 say?" },
          {
            id: "a1",
            role: "assistant",
            content: "Looking that up",
            parts: [
              { type: "text", text: "Looking that up" },
              {
                type: "tool-invocation",
                toolInvocation: {
                  toolName: "getInformation",
                  state: "call",
                  toolCallId: "t1",
                  args: {},
                },
              },
            ],
          },
        ]}
        isLoading
        streamingRoutedRegistryId="vllm:qwen2.5-32b-instruct"
      />,
    );

    rerender(
      <ChatConversationLayout
        {...baseProps}
        messages={[
          { id: "u1", role: "user", content: "What did chapter 3 say?" },
          {
            id: "a1",
            role: "assistant",
            content: "Looking that up",
            parts: [
              { type: "text", text: "Looking that up" },
              {
                type: "tool-invocation",
                toolInvocation: {
                  toolName: "getInformation",
                  state: "result",
                  toolCallId: "t1",
                  args: {},
                },
              },
            ],
          },
        ]}
        isLoading
        streamingRoutedRegistryId="vllm:qwen2.5-32b-instruct"
      />,
    );

    expect(
      container.querySelector(
        '[data-chat-progress-stage="generating"][data-chat-progress-compact="true"]',
      ),
    ).not.toBeNull();
  });
});

// #1510: a failed /api/chat turn showed the student nothing at all — the
// composer returned to idle and no banner, toast or retry appeared. Ahab's
// product call for the fix was an inline banner *in the conversation* (not a
// toast, which vanishes before a student reads it) carrying a retry.
describe("ChatConversationLayout — inline chat error banner (#1510)", () => {
  const providerDownNotice = {
    kind: "provider-down" as const,
    title: "The AI model isn't responding",
    description: "Something went wrong on EduAI's side, not with your question.",
  };
  const failedTurn = [{ id: "u1", role: "user", content: "What is a p-value?" }];

  it("renders no banner while the turn has not failed", () => {
    render(<ChatConversationLayout {...baseProps} messages={failedTurn} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders the failure title and description once a turn fails", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={failedTurn}
        chatError={providerDownNotice}
      />,
    );

    expect(screen.getByText("The AI model isn't responding")).toBeInTheDocument();
    expect(
      screen.getByText(/Something went wrong on EduAI's side, not with your question\./),
    ).toBeInTheDocument();
  });

  it("announces the failure to screen readers", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={failedTurn}
        chatError={providerDownNotice}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("The AI model isn't responding");
  });

  it("places the banner inside the transcript pane rather than floating over it", () => {
    // The distinction the product call turns on: a toast is a sibling that
    // disappears; this has to sit in the conversation, where the reply the
    // student was waiting for would have been.
    const { container } = render(
      <ChatConversationLayout
        {...baseProps}
        messages={failedTurn}
        chatError={providerDownNotice}
      />,
    );

    const pane = container.querySelector(`.${CHAT_SCROLL_PANE_CLASS.split(" ").join(".")}`);
    expect(pane).not.toBeNull();
    expect(pane?.contains(screen.getByRole("alert"))).toBe(true);
  });

  it("offers a Try again control that re-sends the failed turn", () => {
    const onRetryChat = vi.fn();
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={failedTurn}
        chatError={providerDownNotice}
        onRetryChat={onRetryChat}
      />,
    );

    act(() => {
      screen.getByRole("button", { name: /try again/i }).click();
    });

    expect(onRetryChat).toHaveBeenCalledTimes(1);
  });

  it("omits Try again when the view wires no retry handler", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={failedTurn}
        chatError={providerDownNotice}
      />,
    );

    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument();
  });

  it("still surfaces the banner when the failed turn left the transcript empty", () => {
    // Guards against nesting the banner in the non-empty branch of the
    // transcript's messages.length ternary, where the one failure mode with no
    // rendered user message would silently show nothing again.
    render(<ChatConversationLayout {...baseProps} messages={[]} chatError={providerDownNotice} />);

    expect(screen.getByRole("alert")).toHaveTextContent("The AI model isn't responding");
  });
});

describe("ChatConversationLayout — student turn topics (#1963)", () => {
  it("passes each message's topics through to the message", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={[{ id: "a1", role: "assistant", content: "Answer" }]}
        ragTopicsByMessageId={{ a1: ["Labs"] }}
        learnerView
      />,
    );

    expect(screen.getByText("Topics: Labs")).toBeInTheDocument();
  });
});

describe("ChatConversationLayout — More detail follow-up (#2244)", () => {
  const twoReplies = [
    { id: "a1", role: "assistant" as const, content: "First answer" },
    { id: "u2", role: "user" as const, content: "Next question" },
    { id: "a2", role: "assistant" as const, content: "Second answer" },
  ];

  it("offers More detail on the latest reply only", () => {
    const onMoreDetail = vi.fn();
    render(
      <ChatConversationLayout {...baseProps} messages={twoReplies} onMoreDetail={onMoreDetail} />,
    );

    const buttons = screen.getAllByRole("button", { name: "More detail" });
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    expect(onMoreDetail).toHaveBeenCalledOnce();
  });

  it("hides More detail while a reply is in flight", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={twoReplies}
        isLoading
        onMoreDetail={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "More detail" })).not.toBeInTheDocument();
  });

  it("shows Continue instead of More detail on a reply that hit the length cap", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={twoReplies}
        cappedMessageIds={new Set(["a2"])}
        onContinue={vi.fn()}
        onMoreDetail={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More detail" })).not.toBeInTheDocument();
  });

  it("offers More detail on a reply cut off mid-stream, which has no Continue (#2244 review)", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={twoReplies}
        incompleteMessageIds={new Set(["a2"])}
        onMoreDetail={vi.fn()}
      />,
    );

    expect(screen.getByText("This reply was cut off.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More detail" })).toBeInTheDocument();
  });

  it("offers More detail on the continuation once a capped reply is continued (#2244 review)", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={[
          ...twoReplies,
          { id: "u3", role: "user" as const, content: "Continue" },
          { id: "a3", role: "assistant" as const, content: "The rest" },
        ]}
        cappedMessageIds={new Set()}
        onContinue={vi.fn()}
        onMoreDetail={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "More detail" })).toHaveLength(1);
  });

  it("hides More detail on an Assist reply, which ends with its own Next? offer", () => {
    render(
      <ChatConversationLayout
        {...baseProps}
        messages={twoReplies}
        adhdAssistByMessageId={{ a2: true }}
        onMoreDetail={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "More detail" })).not.toBeInTheDocument();
  });

  it("omits More detail when the view wires no handler", () => {
    render(<ChatConversationLayout {...baseProps} messages={twoReplies} />);

    expect(screen.queryByRole("button", { name: "More detail" })).not.toBeInTheDocument();
  });
});
