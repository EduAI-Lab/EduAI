import { describe, it, expect, vi, beforeAll } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatMessage, coerceMessageContent } from "~/components/chat/chat-message";
import type { Message } from "ai";

beforeAll(() => {
  vi.stubGlobal("navigator", {
    ...navigator,
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

const userMessage: Message = {
  id: "1",
  role: "user",
  content: "Hello from user",
  createdAt: new Date(),
};

const aiMessage: Message = {
  id: "2",
  role: "assistant",
  content: "Hello from AI",
  createdAt: new Date(),
};

// ---------------------------------------------------------------------------
// User messages
// ---------------------------------------------------------------------------

describe("ChatMessage — user message", () => {
  it("renders the text content", () => {
    render(<ChatMessage message={userMessage} />);
    expect(screen.getByText("Hello from user")).toBeInTheDocument();
  });

  it("renders in a muted bubble (flat transcript layout)", () => {
    const { container } = render(<ChatMessage message={userMessage} />);
    expect(container.querySelector(".rounded-2xl.bg-muted\\/60")).toBeInTheDocument();
  });

  it("does not render legacy avatar labels", () => {
    render(<ChatMessage message={userMessage} />);
    expect(screen.queryByText("U")).not.toBeInTheDocument();
  });

  it("marks user message text as a reading surface", () => {
    const { container } = render(<ChatMessage message={userMessage} />);
    expect(container.querySelector(".reading-surface")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AI messages
// ---------------------------------------------------------------------------

describe("ChatMessage — AI message", () => {
  it("renders the text content", () => {
    render(<ChatMessage message={aiMessage} />);
    expect(screen.getByText("Hello from AI")).toBeInTheDocument();
  });

  it("does not render legacy avatar labels", () => {
    render(<ChatMessage message={aiMessage} />);
    expect(screen.queryByText("AI")).not.toBeInTheDocument();
  });

  it("renders a copy button", () => {
    render(<ChatMessage message={aiMessage} />);

    expect(screen.getByRole("button", { name: /copy/i })).toBeInTheDocument();
  });

  it("marks AI message content as a reading surface", () => {
    const { container } = render(<ChatMessage message={aiMessage} />);
    expect(container.querySelector(".reading-surface")).toBeInTheDocument();
  });

  it("applies active highlight class when highlightRole is active", () => {
    const { container } = render(<ChatMessage message={aiMessage} highlightRole="active" />);
    expect(container.querySelector(".chat-message--active")).toBeInTheDocument();
  });

  it("applies inactive highlight class when highlightRole is inactive", () => {
    const { container } = render(<ChatMessage message={aiMessage} highlightRole="inactive" />);
    expect(container.querySelector(".chat-message--inactive")).toBeInTheDocument();
  });

  it("renders an animated eduai-diagram widget instead of a code fence", () => {
    const withDiagram: Message = {
      ...aiMessage,
      content: `Intro

\`\`\`eduai-diagram
gradient-descent
\`\`\`

Outro`,
    };
    const { container } = render(<ChatMessage message={withDiagram} assistiveDisplay />);
    expect(container.querySelector('[data-eduai-diagram="gradient-descent"]')).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /replay/i })).toBeInTheDocument();
    expect(screen.queryByText(/```eduai-diagram/)).not.toBeInTheDocument();
  });

  it("does not turn eduai-diagram fences into widgets outside Assist mode", () => {
    const withDiagram: Message = {
      ...aiMessage,
      content: `\`\`\`eduai-diagram
process-flow
title: Baseline
Introduce: Step one
\`\`\``,
    };
    const { container } = render(<ChatMessage message={withDiagram} />);
    expect(container.querySelector("[data-eduai-diagram]")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /replay/i })).not.toBeInTheDocument();
  });

  it("renders labeled process-flow stages and shows detail on tap", () => {
    const withDiagram: Message = {
      ...aiMessage,
      content: `\`\`\`eduai-diagram
process-flow
title: How a bill becomes law
Introduce bill: Member files the proposal
Committee: Experts study and amend
Floor vote: Chamber decides
Become law: President signs
\`\`\``,
    };
    const { container } = render(<ChatMessage message={withDiagram} assistiveDisplay />);
    const diagram = container.querySelector('[data-eduai-diagram="process-flow"]');
    expect(diagram).toBeInTheDocument();
    expect(screen.getByText("How a bill becomes law")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Committee" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Committee" }));
    expect(diagram?.textContent).toMatch(/Committee\s+—\s+Experts study and amend/);
  });

  it("keeps process-flow stage selection after autoplay timers fire", () => {
    vi.useFakeTimers();
    const withDiagram: Message = {
      ...aiMessage,
      content: `\`\`\`eduai-diagram
process-flow
title: Bill
Introduce Bill: file
Committee: review
Vote: decide
Law: sign
\`\`\``,
    };
    const { container } = render(<ChatMessage message={withDiagram} assistiveDisplay />);
    fireEvent.click(screen.getByRole("button", { name: "Committee" }));
    const diagram = container.querySelector('[data-eduai-diagram="process-flow"]');
    expect(diagram?.textContent).toMatch(/Committee\s+—\s+review/);
    vi.advanceTimersByTime(5000);
    // Detail panel must still describe Committee, not the last autoplay stage.
    expect(diagram?.textContent).toMatch(/Committee\s+—\s+review/);
    expect(diagram?.textContent).not.toMatch(/Law\s+—\s+sign/);
    vi.useRealTimers();
  });

  it("renders gradient-descent stage chips and detail on tap", () => {
    const withDiagram: Message = {
      ...aiMessage,
      content: `\`\`\`eduai-diagram
gradient-descent
title: Gradient descent
Start high: Pick a starting point
Compute slope: Measure steepness
Step downhill: Move opposite the slope
\`\`\``,
    };
    const { container } = render(<ChatMessage message={withDiagram} assistiveDisplay />);
    const diagram = container.querySelector('[data-eduai-diagram="gradient-descent"]');
    expect(diagram).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Compute slope" }));
    expect(diagram?.textContent).toMatch(/Compute slope\s+—\s+Measure steepness/);
  });

  it("renders hierarchy and compare stage detail on tap", () => {
    const hierarchy: Message = {
      ...aiMessage,
      id: "h",
      content: `\`\`\`eduai-diagram
hierarchy
title: Neuron
Neuron: Whole cell
Dendrites: Receive
Axon: Send
\`\`\``,
    };
    const { container, unmount } = render(<ChatMessage message={hierarchy} assistiveDisplay />);
    fireEvent.click(screen.getByRole("button", { name: "Dendrites" }));
    expect(container.querySelector('[data-eduai-diagram="hierarchy"]')?.textContent).toMatch(
      /Dendrites\s+—\s+Receive/,
    );
    unmount();

    const compare: Message = {
      ...aiMessage,
      id: "c",
      content: `\`\`\`eduai-diagram
compare
title: TCP vs UDP
TCP: Reliable
UDP: Fast
\`\`\``,
    };
    const compareRender = render(<ChatMessage message={compare} assistiveDisplay />);
    fireEvent.click(screen.getByRole("button", { name: "UDP" }));
    expect(
      compareRender.container.querySelector('[data-eduai-diagram="compare"]')?.textContent,
    ).toMatch(/UDP\s+—\s+Fast/);
  });

  it("falls back unknown type ids to process-flow animation", () => {
    const withDiagram: Message = {
      ...aiMessage,
      content: "```eduai-diagram\nphotosynthesis-cycle\n```",
    };
    const { container } = render(<ChatMessage message={withDiagram} assistiveDisplay />);
    expect(container.querySelector('[data-eduai-diagram="process-flow"]')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Streaming state
// ---------------------------------------------------------------------------

describe("ChatMessage — streaming", () => {
  it("renders streamed AI content", () => {
    const streamingMessage: Message = { ...aiMessage, content: "Partial response..." };
    render(<ChatMessage message={streamingMessage} isStreaming={true} />);
    expect(screen.getByText("Partial response...")).toBeInTheDocument();
  });

  it("progressively relabels Assist headings mid-stream without waiting for Next? (#1171)", () => {
    const partialAssist: Message = {
      ...aiMessage,
      content: "**Top summary**\n- Only half so far",
    };
    render(<ChatMessage message={partialAssist} isStreaming assistiveDisplay />);
    // Progressive relabel — no final-frame snap waiting for Next?.
    expect(screen.getByText(/TLDR/i)).toBeInTheDocument();
    expect(screen.queryByText(/Top summary/i)).not.toBeInTheDocument();
  });

  it("relabels Next?-only redirect turns mid-stream (#1171)", () => {
    const redirect: Message = {
      ...aiMessage,
      content: "**Next?** Want to try a different angle?",
    };
    render(<ChatMessage message={redirect} isStreaming assistiveDisplay />);
    expect(screen.getByText(/Continue/i)).toBeInTheDocument();
    expect(screen.queryByText(/\*\*Next\?/i)).not.toBeInTheDocument();
  });

  it("applies full Assist reorder when a complete dump arrives while streaming", () => {
    const completeAssist: Message = {
      ...aiMessage,
      content: "**Top summary**\n- Point\n\n**Next?** Want to continue?",
    };
    render(<ChatMessage message={completeAssist} isStreaming assistiveDisplay />);
    expect(screen.getByText(/TLDR/i)).toBeInTheDocument();
    expect(screen.getByText(/Continue/i)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// coerceMessageContent — unit tests for the content-coercion helper
// ---------------------------------------------------------------------------

describe("coerceMessageContent", () => {
  it("returns a string as-is", () => {
    expect(coerceMessageContent("hello")).toBe("hello");
  });

  it("returns empty string for null", () => {
    expect(coerceMessageContent(null)).toBe("");
  });

  it("returns empty string for undefined", () => {
    expect(coerceMessageContent(undefined)).toBe("");
  });

  it("extracts .text from a plain object (DB-revived JSON content)", () => {
    expect(coerceMessageContent({ text: "restored text" })).toBe("restored text");
  });

  it("joins text parts from an array of AI-SDK parts", () => {
    const parts = [
      { type: "text", text: "Hello" },
      { type: "text", text: "World" },
    ];

    expect(coerceMessageContent(parts)).toBe("Hello\nWorld");
  });

  it("skips non-text parts in an array", () => {
    const parts = [
      { type: "tool-invocation", toolInvocation: {} },
      { type: "text", text: "Only this" },
    ];

    expect(coerceMessageContent(parts)).toBe("Only this");
  });

  it("falls back to JSON.stringify for an unrecognised object", () => {
    const obj = { someField: 42 };

    expect(coerceMessageContent(obj)).toBe(JSON.stringify(obj));
  });

  it("never returns a value that would render as [object Object]", () => {
    const result = coerceMessageContent({ role: "assistant" });

    expect(result).toEqual(expect.any(String));
    expect(result).not.toBe("[object Object]");
  });
});

// ---------------------------------------------------------------------------
// Continue affordance
// ---------------------------------------------------------------------------

describe("ChatMessage — Continue affordance", () => {
  it("shows Continue when requested", () => {
    const onContinue = vi.fn();

    render(<ChatMessage message={aiMessage} showContinue onContinue={onContinue} />);

    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
  });

  it("calls onContinue when clicked", () => {
    const onContinue = vi.fn();

    render(<ChatMessage message={aiMessage} showContinue onContinue={onContinue} />);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("does not show Continue by default", () => {
    render(<ChatMessage message={aiMessage} />);

    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
  });

  it("disables Continue while loading", () => {
    render(<ChatMessage message={aiMessage} showContinue onContinue={vi.fn()} continueDisabled />);

    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// Course-material sources (#1936)
// ---------------------------------------------------------------------------

describe("ChatMessage — course-material sources", () => {
  const citedMessage: Message = {
    id: "3",
    role: "assistant",
    content: "Lab 14 is due Nov 20.\n\n*(Source: ZZ-TEST-DATA301-L15-Data-Cleaning)*",
    createdAt: new Date(),
  };

  it("hides the model's own citation and lists the retrieved materials", () => {
    render(
      <ChatMessage
        message={citedMessage}
        materialSources={["ZZ-TEST-DATA301-L14-Data-Cleaning", "301_1_Intro"]}
      />,
    );

    expect(screen.getByText("Lab 14 is due Nov 20.")).toBeInTheDocument();
    expect(screen.queryByText(/L15-Data-Cleaning/)).not.toBeInTheDocument();
    expect(
      screen.getByText("Based on: ZZ-TEST-DATA301-L14-Data-Cleaning; 301_1_Intro"),
    ).toBeInTheDocument();
  });

  it("leaves a turn with no course retrieval untouched (PR #1946 review)", () => {
    const adminMessage: Message = {
      id: "4",
      role: "assistant",
      content: "Bug report 12\n\n- **Source:** AI_TUTOR",
      createdAt: new Date(),
    };
    render(<ChatMessage message={adminMessage} />);

    expect(screen.getByText(/AI_TUTOR/)).toBeInTheDocument();
  });

  it("copies the reply without the hidden citation (PR #1946 review)", async () => {
    render(<ChatMessage message={citedMessage} materialSources={[]} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

    await vi.waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith("Lab 14 is due Nov 20."),
    );
  });

  it("shows no Sources line when nothing was retrieved", () => {
    render(<ChatMessage message={citedMessage} materialSources={[]} />);

    expect(screen.queryByText(/^Sources:/)).not.toBeInTheDocument();
  });
});

describe("ChatMessage — a saved cut-off reply (#2269)", () => {
  const partial: Message = { id: "6", role: "assistant", content: "Recursion is when" };

  it("notes that the reply was cut off", () => {
    render(<ChatMessage message={partial} incomplete />);
    expect(screen.getByText("Recursion is when")).toBeInTheDocument();
    expect(screen.getByText("This reply was cut off.")).toBeInTheDocument();
  });

  it("shows no note on a finished reply", () => {
    render(<ChatMessage message={partial} />);
    expect(screen.queryByText("This reply was cut off.")).not.toBeInTheDocument();
  });
});

describe("ChatMessage — a student's course turn (#1963)", () => {
  const citedMessage: Message = {
    id: "5",
    role: "assistant",
    content: "Lab 14 is due Nov 20.\n\n*(Source: ZZ-TEST-DATA301-L14-Data-Cleaning)*",
    createdAt: new Date(),
  };

  it("lists topics, and strips the model's own file citation", () => {
    render(<ChatMessage message={citedMessage} materialTopics={["Data cleaning", "Labs"]} />);

    expect(screen.getByText("Topics: Data cleaning, Labs")).toBeInTheDocument();
    expect(screen.queryByText(/ZZ-TEST-DATA301/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Sources:/)).not.toBeInTheDocument();
  });

  it("shows no Topics line when no topic is known, still without the citation", () => {
    render(<ChatMessage message={citedMessage} materialTopics={[]} />);

    expect(screen.queryByText(/^Topics:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ZZ-TEST-DATA301/)).not.toBeInTheDocument();
  });

  it("hides the model's file citation while a student's reply is still streaming", () => {
    // ragTopics arrives with the finish annotation; until then only learnerView says
    // this is a student turn.
    render(<ChatMessage message={citedMessage} isStreaming learnerView />);

    expect(screen.getByText("Lab 14 is due Nov 20.")).toBeInTheDocument();
    expect(screen.queryByText(/ZZ-TEST-DATA301/)).not.toBeInTheDocument();
  });

  it("shows a student's course-material search as a chip with nothing to expand", () => {
    const withTool = {
      id: "6",
      role: "assistant",
      content: "Answer.",
      createdAt: new Date(),
      parts: [
        {
          type: "tool-invocation",
          toolInvocation: {
            toolCallId: "call-1",
            toolName: "getInformation",
            state: "result",
            args: { question: "Lab 14" },
            result: { relevantContent: [{ content: "Lab 14 is due.", topics: ["Labs"] }] },
          },
        },
        { type: "text", text: "Answer." },
      ],
    } as Message;

    render(<ChatMessage message={withTool} learnerView />);

    expect(screen.getByText("Searching course materials…")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Searching course materials/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Lab 14 is due\./)).not.toBeInTheDocument();
  });

  it("keeps the expandable search panel for staff", () => {
    const withTool = {
      id: "7",
      role: "assistant",
      content: "Answer.",
      createdAt: new Date(),
      parts: [
        {
          type: "tool-invocation",
          toolInvocation: {
            toolCallId: "call-2",
            toolName: "getInformation",
            state: "result",
            args: { question: "Lab 14" },
            result: { relevantContent: [{ content: "Lab 14 is due.", materialTitle: "L14.pdf" }] },
          },
        },
        { type: "text", text: "Answer." },
      ],
    } as Message;

    render(<ChatMessage message={withTool} />);

    expect(screen.getByRole("button", { name: /Searching course materials/ })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// More detail affordance (#2244)
// ---------------------------------------------------------------------------

describe("ChatMessage — More detail affordance (#2244)", () => {
  it("shows More detail when requested", () => {
    render(<ChatMessage message={aiMessage} showMoreDetail onMoreDetail={vi.fn()} />);

    expect(screen.getByRole("button", { name: "More detail" })).toBeInTheDocument();
  });

  it("calls onMoreDetail when clicked", () => {
    const onMoreDetail = vi.fn();

    render(<ChatMessage message={aiMessage} showMoreDetail onMoreDetail={onMoreDetail} />);

    fireEvent.click(screen.getByRole("button", { name: "More detail" }));

    expect(onMoreDetail).toHaveBeenCalledOnce();
  });

  it("does not show More detail by default", () => {
    render(<ChatMessage message={aiMessage} onMoreDetail={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "More detail" })).not.toBeInTheDocument();
  });
});
