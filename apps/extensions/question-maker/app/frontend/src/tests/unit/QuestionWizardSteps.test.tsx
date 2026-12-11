/**
 * Unit tests for the composer wizard's building blocks: stepper, start-method cards,
 * Details step, footer save options, AI panel and generated-draft list. Rendered with the
 * real design system; the composer page's own flow is covered in QuestionComposerPage.test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";

import { WizardStepper } from "@/components/composer/wizard/WizardStepper";
import { WizardMethodStep } from "@/components/composer/wizard/WizardMethodStep";
import { WizardDetailsStep } from "@/components/composer/wizard/WizardDetailsStep";
import { WizardFooter } from "@/components/composer/wizard/WizardFooter";
import { WizardAIPanel, appendToPrompt } from "@/components/composer/wizard/WizardAIPanel";
import { WizardDraftList } from "@/components/composer/wizard/WizardDraftList";
import { WizardDetailsSummary } from "@/components/composer/wizard/WizardDetailsSummary";

afterEach(() => cleanup());

const renderInRouter = (ui: ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("WizardStepper", () => {
  const labels: [string, string, string] = ["How to start", "Details", "Write question"];

  it("lets only completed steps be clicked", () => {
    const onSelect = vi.fn();
    render(<WizardStepper labels={labels} current={2} onSelect={onSelect} />);
    const step = (name: string) => screen.getByRole("button", { name: new RegExp(name) });
    expect(step("Details")).toHaveAttribute("aria-current", "step");
    expect(step("Details")).toBeDisabled();
    expect(step("Write question")).toBeDisabled();
    fireEvent.click(step("How to start"));
    expect(onSelect).toHaveBeenCalledWith(1);
  });
});

describe("WizardMethodStep", () => {
  it.each([
    { mode: "question" as const, value: "manual" as const, label: "Write it myself" },
    { mode: "question" as const, value: "ai" as const, label: "Generate with AI" },
    { mode: "variant" as const, value: "manual" as const, label: "Start from a copy" },
  ])(
    "reactivates the selected $label button when returning to step 1",
    ({ mode, value, label }) => {
      const onChange = vi.fn();
      render(<WizardMethodStep mode={mode} value={value} onChange={onChange} />);
      const button = screen.getByRole("button", { name: new RegExp(label) });
      expect(button).toHaveAttribute("type", "button");
      expect(button).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(button);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(value);
    },
  );

  it("prevents either disabled start button from changing the method", () => {
    const onChange = vi.fn();
    render(<WizardMethodStep mode="question" value={null} onChange={onChange} disabled />);
    for (const button of screen.getAllByRole("button")) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it("offers write-it-myself and AI cards for a new question", () => {
    const onChange = vi.fn();
    render(<WizardMethodStep mode="question" value={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Generate with AI/ }));
    expect(onChange).toHaveBeenCalledWith("ai");
    expect(screen.getByRole("button", { name: /Write it myself/ })).toBeInTheDocument();
  });

  it("offers start-from-a-copy for a variant", () => {
    render(<WizardMethodStep mode="variant" value="manual" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Start from a copy/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("shows the AI status note inside the AI card only", () => {
    render(
      <WizardMethodStep
        mode="question"
        value={null}
        onChange={vi.fn()}
        aiStatusNote="UBC model offline"
      />,
    );
    expect(
      screen.getByRole("button", { name: /Generate with AI/ }).closest("button"),
    ).toHaveTextContent("UBC model offline");
    expect(
      screen.getByRole("button", { name: /Write it myself/ }).closest("button"),
    ).not.toHaveTextContent("UBC model offline");
  });
});

const detailsValue = {
  questionType: "MCQ" as const,
  primaryTopicId: "t1",
  secondaryTopicIds: [],
  description: "",
  difficulty: "easy" as const,
  reasoningLevel: "factual" as const,
};

describe("WizardDetailsStep", () => {
  it("creates the first topic from an empty course", async () => {
    const onChange = vi.fn();
    const onCreateTopic = vi.fn().mockResolvedValue({ id: "new-topic", name: "Python" });
    renderInRouter(
      <WizardDetailsStep
        mode="question"
        value={{ ...detailsValue, primaryTopicId: "" }}
        topics={[]}
        onChange={onChange}
        onCreateTopic={onCreateTopic}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add topic", exact: true }));
    fireEvent.change(screen.getByPlaceholderText("New topic name"), {
      target: { value: "Python" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add", exact: true }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ primaryTopicId: "new-topic" }));
    expect(onCreateTopic).toHaveBeenCalledWith("Python");
  });
  it("clears all topic selections for general generation", () => {
    const onChange = vi.fn();
    renderInRouter(
      <WizardDetailsStep mode="question" value={detailsValue} topics={[]} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear topics for general generation" }));
    expect(onChange).toHaveBeenCalledWith({ primaryTopicId: "", secondaryTopicIds: [] });
  });
  it("lists difficulty and thinking-skill options with hints and reports changes", () => {
    const onChange = vi.fn();
    renderInRouter(
      <WizardDetailsStep
        mode="question"
        value={detailsValue}
        onChange={onChange}
        topics={[{ id: "t1", name: "Topic 1" } as never]}
      />,
    );
    const thinking = screen.getByRole("radiogroup", { name: /Thinking skill/ });
    expect(within(thinking).getByRole("radio", { name: /Recall/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(thinking).toHaveTextContent("Use the idea in a new situation or code");
    fireEvent.click(within(thinking).getByRole("radio", { name: /Apply/ }));
    expect(onChange).toHaveBeenCalledWith({ reasoningLevel: "application" });

    const difficulty = screen.getByRole("radiogroup", { name: /Difficulty/ });
    fireEvent.click(within(difficulty).getByRole("radio", { name: /Hard/ }));
    expect(onChange).toHaveBeenCalledWith({ difficulty: "hard" });
  });

  it("keeps the label in More options and shows the topic picker outside it", () => {
    renderInRouter(
      <WizardDetailsStep mode="question" value={detailsValue} onChange={vi.fn()} topics={[]} />,
    );
    const details = screen.getByText("More options").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(screen.getByRole("combobox", { name: "Add topic" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /create course topic|add topic/i })).toBeNull();
    expect(screen.queryByPlaceholderText("New topic name")).toBeNull();
    expect(
      within(details).getByPlaceholderText("Leave blank to use the question's first line"),
    ).toBeInTheDocument();
  });

  it("shows format and topic read-only and marks the original values in variant mode", () => {
    renderInRouter(
      <WizardDetailsStep
        mode="variant"
        value={detailsValue}
        onChange={vi.fn()}
        topics={[]}
        original={{ topicName: "Topic 1", difficulty: "easy", reasoningLevel: "factual" }}
      />,
    );
    expect(screen.getByText("(same as the original)")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Written response/ })).toBeNull();
    expect(screen.getByText("Topic 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create course topic" })).toBeNull();
    const difficulty = screen.getByRole("radiogroup", { name: /Difficulty/ });
    expect(within(difficulty).getByRole("radio", { name: /Easy/ })).toHaveTextContent("(original)");
  });
});

describe("WizardDetailsStep field changes", () => {
  it("reports format and label changes as patches", () => {
    const onChange = vi.fn();
    renderInRouter(
      <WizardDetailsStep
        mode="question"
        value={detailsValue}
        onChange={onChange}
        topics={[{ id: "t1", name: "Topic 1" } as never, { id: "t2", name: "Topic 2" } as never]}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: /Written response/ }));
    expect(onChange).toHaveBeenCalledWith({ questionType: "SA" });
    fireEvent.change(screen.getByPlaceholderText("Leave blank to use the question's first line"), {
      target: { value: "Loops" },
    });
    expect(onChange).toHaveBeenCalledWith({ description: "Loops" });
  });
});

describe("WizardDetailsSummary", () => {
  it("shows the chosen details as chips and jumps back with Edit details", () => {
    const onEdit = vi.fn();
    render(
      <WizardDetailsSummary
        format="Multiple choice"
        topicNames={["Topic 1", "Topic 2", "Topic 3"]}
        difficulty="Medium"
        thinkingSkill="Recall"
        onEdit={onEdit}
      />,
    );
    const summary = screen.getByTestId("details-summary");
    for (const chip of ["Multiple choice", "Topic 1", "Topic 2", "Topic 3", "Medium", "Recall"]) {
      expect(summary).toHaveTextContent(chip);
    }
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(onEdit).toHaveBeenCalled();
  });

  it("omits the topic chip when no topic is set", () => {
    render(
      <WizardDetailsSummary
        format="Written response"
        difficulty="Easy"
        thinkingSkill="Apply"
        onEdit={vi.fn()}
      />,
    );
    expect(screen.getByTestId("details-summary")).not.toHaveTextContent("undefined");
  });
});

describe("WizardFooter", () => {
  const baseProps = {
    onBack: vi.fn(),
    onCancel: vi.fn(),
    onPrimary: vi.fn(),
  };

  it("routes Save and Save and Exit to separate handlers", () => {
    const onSave = vi.fn();
    const onPrimary = vi.fn();
    renderInRouter(
      <WizardFooter
        {...baseProps}
        showBack
        primaryLabel="Save and Exit"
        onPrimary={onPrimary}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save and Exit" }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it.each([{ busy: true }, { primaryDisabled: true }])(
    "disables both save actions when %j",
    (state) => {
      renderInRouter(
        <WizardFooter
          {...baseProps}
          showBack
          primaryLabel="Save and Exit"
          onSave={vi.fn()}
          {...state}
        />,
      );
      expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Save and Exit" })).toBeDisabled();
    },
  );

  it("hides Back and Continue on step 1", () => {
    renderInRouter(
      <WizardFooter {...baseProps} showBack={false} showPrimary={false} primaryLabel="Continue" />,
    );
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Draft" })).toBeNull();
  });

  it("enables sharing only when Reviewed is selected", () => {
    const onReviewedChange = vi.fn();
    const { rerender } = renderInRouter(
      <WizardFooter
        {...baseProps}
        showBack
        primaryLabel="Save question"
        saveOptions={{
          reviewed: false,
          share: false,
          canReview: true,
          onReviewedChange,
          onShareChange: vi.fn(),
        }}
      />,
    );
    expect(screen.getByRole("checkbox", { name: "Share with other EduAI tools" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Reviewed" }));
    expect(onReviewedChange).toHaveBeenCalledWith(true);

    rerender(
      <MemoryRouter>
        <WizardFooter
          {...baseProps}
          showBack
          primaryLabel="Save question"
          saveOptions={{
            reviewed: true,
            share: false,
            canReview: true,
            onReviewedChange,
            onShareChange: vi.fn(),
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("checkbox", { name: "Share with other EduAI tools" })).toBeEnabled();
  });
});

describe("WizardAIPanel", () => {
  const panelProps = {
    prompt: "",
    onPromptChange: vi.fn(),
    questionCount: 1,
    onQuestionCountChange: vi.fn(),
    model: "gpt",
    onModelChange: vi.fn(),
    availableModels: [],
    status: "ok" as const,
    onRefreshStatus: vi.fn(),
    courseWarningMessage: null,
    providerApiKey: "",
    onProviderApiKeyChange: vi.fn(),
    onSaveProviderApiKey: vi.fn(),
    apiKeySaveState: "idle" as const,
    onGenerate: vi.fn(),
    isGenerating: false,
    hasGenerated: false,
  };

  it("keeps the AI-step UBC chip green when only the legacy probe fails", () => {
    renderInRouter(
      <WizardAIPanel
        {...panelProps}
        mode="question"
        status="error"
        fleetStatus={{ ubc: { state: "operational" }, cloud: { state: "unknown" }, stale: false }}
      />,
    );
    expect(
      screen.getByLabelText("UBC-hosted AI status").querySelector("span[aria-hidden]"),
    ).toHaveClass("bg-emerald-500");
  });

  it("appends quick-add text to the prompt on its own line", () => {
    expect(appendToPrompt("", "Make it harder.")).toBe("Make it harder.");
    expect(appendToPrompt("Loops  ", "Use a real-world example.")).toBe(
      "Loops\nUse a real-world example.",
    );
  });

  it("labels the prompt per mode and offers the matching quick-adds", () => {
    const onPromptChange = vi.fn();
    renderInRouter(
      <WizardAIPanel
        {...panelProps}
        mode="variant"
        prompt="Base"
        onPromptChange={onPromptChange}
      />,
    );
    expect(screen.getByLabelText("How should the variant differ?")).toBeInTheDocument();
    expect(screen.queryByText("How many")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ Harder" }));
    expect(onPromptChange).toHaveBeenCalledWith("Base\nMake it harder.");
  });

  it("lets the user stop generation while keeping the generation controls locked", () => {
    const onStopGeneration = vi.fn();
    renderInRouter(
      <WizardAIPanel
        {...panelProps}
        mode="question"
        isGenerating
        onStopGeneration={onStopGeneration}
      />,
    );
    expect(screen.getByRole("button", { name: /^Generating/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
    expect(onStopGeneration).toHaveBeenCalledOnce();
  });

  it("allows ten MCQs and disables the increment at ten", () => {
    const onQuestionCountChange = vi.fn();
    const view = renderInRouter(
      <WizardAIPanel
        {...panelProps}
        mode="question"
        questionType="MCQ"
        questionCount={9}
        onQuestionCountChange={onQuestionCountChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More questions" }));
    expect(onQuestionCountChange).toHaveBeenCalledWith(10);
    view.rerender(
      <MemoryRouter>
        <WizardAIPanel {...panelProps} mode="question" questionType="MCQ" questionCount={10} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "More questions" })).toBeDisabled();
  });

  it.each(["SA"])("keeps the %s maximum at five", (questionType) => {
    renderInRouter(
      <WizardAIPanel
        {...panelProps}
        mode="question"
        questionType={questionType}
        questionCount={5}
      />,
    );
    expect(screen.getByRole("button", { name: "More questions" })).toBeDisabled();
  });

  it("steps the question count between 1 and 5 and switches Generate to Regenerate", () => {
    const onQuestionCountChange = vi.fn();
    const { rerender } = renderInRouter(
      <WizardAIPanel
        {...panelProps}
        mode="question"
        prompt="Loops"
        questionCount={5}
        onQuestionCountChange={onQuestionCountChange}
      />,
    );
    expect(screen.getByLabelText("What should the questions cover?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More questions" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Fewer questions" }));
    expect(onQuestionCountChange).toHaveBeenCalledWith(4);
    expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();

    rerender(
      <MemoryRouter>
        <WizardAIPanel {...panelProps} mode="question" prompt="Loops" hasGenerated />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeInTheDocument();
  });
});

describe("WizardDraftList", () => {
  const draft = {
    questionType: "MCQ" as const,
    questionText: "Pick one",
    choices: [
      { letter: "A", text: "Right" },
      { letter: "B", text: "Wrong" },
    ],
    answer: "A",
    selectAllThatApply: false,
    correctAnswers: [],
    keep: true,
  };

  it("highlights the correct choice and wires keep, edit and regenerate", () => {
    const onKeepChange = vi.fn();
    const onEdit = vi.fn();
    const onRegenerate = vi.fn();
    render(
      <WizardDraftList
        drafts={[draft, { ...draft, questionType: "SA", answer: "Because", keep: false }]}
        onKeepChange={onKeepChange}
        onEdit={onEdit}
        onRegenerate={onRegenerate}
        onDiscard={vi.fn()}
      />,
    );
    const list = screen.getByRole("list", { name: "Generated drafts" });
    const [first, second] = Array.from(list.children) as HTMLElement[];
    expect(within(first).getByText("Right").closest("li")).toHaveTextContent("Correct");
    expect(within(first).getByText("Wrong").closest("li")).not.toHaveTextContent("Correct");
    expect(second).toHaveTextContent("Because");

    fireEvent.click(screen.getByRole("checkbox", { name: "Keep draft 1" }));
    expect(onKeepChange).toHaveBeenCalledWith(0, false);
    expect(screen.getByRole("checkbox", { name: "Keep draft 2" })).not.toBeChecked();
    fireEvent.click(within(second).getByRole("button", { name: /Edit/ }));
    expect(onEdit).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "Regenerate draft 1" }));
    expect(onRegenerate).toHaveBeenCalledWith(0);
  });

  it("discards the requested draft and blocks discard while busy", () => {
    const onDiscard = vi.fn();
    const props = {
      drafts: [draft],
      onKeepChange: vi.fn(),
      onEdit: vi.fn(),
      onRegenerate: vi.fn(),
      onDiscard,
    };
    const { rerender } = render(<WizardDraftList {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Discard draft 1" }));
    expect(onDiscard).toHaveBeenCalledExactlyOnceWith(0);
    rerender(<WizardDraftList {...props} disabled />);
    expect(screen.getByRole("button", { name: "Discard draft 1" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Discard draft 1" }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});
