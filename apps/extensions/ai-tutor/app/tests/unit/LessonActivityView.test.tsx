import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";

import {
  LessonActivityView,
  LessonQuestionNav,
  type LessonActivityFeedbackState,
} from "~/components/lessons/LessonActivityView";
import { looksLikeCode } from "~/lib/question-text";
import type { Activity } from "~/lib/types";

/**
 * #1644 (bugs 4 & 5) on the student lesson player's answer card:
 *  - a wrong MCQ option stays red on a same-question retry, and
 *  - Submit stays enabled after a correct answer (spammy resubmit).
 * The red styling and the Submit disabled state both derive from result /
 * wasCorrect, so these pin how the presentational view maps those props.
 */
const activity: Activity = {
  id: 1,
  instructionsMd: "",
  position: 0,
  question: "Pick one",
  type: "MCQ",
  options: { choices: ["Alpha", "Beta"] },
  hints: [],
  mainTopic: null,
  secondaryTopics: [],
  enableTeachMode: false,
  enableGuideMode: true,
  enableCustomMode: false,
  customPrompt: null,
  customPromptTitle: null,
};

const feedback: LessonActivityFeedbackState = {
  rating: null,
  note: "",
  promptShown: false,
  promptVisible: false,
  submitted: false,
  dismissed: false,
  saving: false,
  error: null,
};

function renderView(overrides: Partial<React.ComponentProps<typeof LessonActivityView>> = {}) {
  return render(
    <MemoryRouter>
      <LessonActivityView
        activity={activity}
        questionChunks={["Pick one"]}
        questionNumber={1}
        questionCount={1}
        mcq={0}
        onSelectMcq={vi.fn()}
        text=""
        onTextChange={vi.fn()}
        submitting={false}
        onSubmit={vi.fn()}
        result={null}
        wasCorrect={false}
        awaitingReview={false}
        answerLocked={false}
        onRetry={vi.fn()}
        submitState="allowed"
        isUserReady
        onGuideMe={vi.fn()}
        hintsRevealed={false}
        onToggleHints={vi.fn()}
        feedback={feedback}
        onFeedbackRating={vi.fn()}
        onFeedbackNote={vi.fn()}
        onFeedbackSubmit={vi.fn()}
        onFeedbackDismiss={vi.fn()}
        {...overrides}
      />
    </MemoryRouter>,
  );
}

describe("LessonActivityView", () => {
  it("shows the attached figure with its alt text on the question card (#2295)", () => {
    renderView({
      activity: {
        ...activity,
        figure: { url: "/api/activities/1/figure?v=1", alt: "Flowchart of the if/else" },
      },
    });
    expect(screen.getByRole("img", { name: "Flowchart of the if/else" })).toHaveAttribute(
      "src",
      expect.stringMatching(/\/api\/activities\/1\/figure\?v=1$/),
    );
  });

  it("disables Submit once the answer is correct (#1644 bug 5)", () => {
    renderView({ result: "Correct!", wasCorrect: true });
    expect(screen.getByRole("button", { name: /submit answer/i })).toBeDisabled();
  });

  it("keeps Submit enabled for an ungraded selected answer", () => {
    renderView();
    expect(screen.getByRole("button", { name: /submit answer/i })).not.toBeDisabled();
  });

  it("locks a restored wrong answer behind a Try again button (#2030)", () => {
    const onRetry = vi.fn();
    renderView({ result: "Not quite. Keep going!", answerLocked: true, onRetry });
    expect(screen.queryByRole("button", { name: /submit answer/i })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Option A" })).toBeDisabled();
    screen.getByRole("button", { name: /try again/i }).click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("marks a written answer correct or incorrect in the field", () => {
    const written = { ...activity, type: "SHORT_TEXT" as const, options: null };
    const { rerender } = renderView({
      activity: written,
      text: "base case",
      result: "Correct!",
      wasCorrect: true,
      answerLocked: true,
    });
    expect(screen.getByLabelText("Your answer")).toHaveAttribute("data-answer-state", "correct");
    expect(screen.queryByText(/instructor will review/i)).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <LessonActivityView
          activity={written}
          questionChunks={["Pick one"]}
          questionNumber={1}
          questionCount={1}
          mcq={null}
          onSelectMcq={vi.fn()}
          text="nope"
          onTextChange={vi.fn()}
          submitting={false}
          onSubmit={vi.fn()}
          result="Not quite. Keep going!"
          wasCorrect={false}
          awaitingReview={false}
          answerLocked
          onRetry={vi.fn()}
          submitState="allowed"
          isUserReady
          onGuideMe={vi.fn()}
          hintsRevealed={false}
          onToggleHints={vi.fn()}
          feedback={feedback}
          onFeedbackRating={vi.fn()}
          onFeedbackNote={vi.fn()}
          onFeedbackSubmit={vi.fn()}
          onFeedbackDismiss={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText("Your answer")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Not quite. Keep going!")).toBeInTheDocument();
  });

  it("offers no retry once a restored answer is correct (#2030)", () => {
    renderView({ result: "Correct!", wasCorrect: true, answerLocked: true });
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /submit answer/i })).toBeDisabled();
  });

  it("marks the picked option red only while a wrong grade stands (#1644 bug 4)", () => {
    // A wrong grade in effect: the selected option renders in the error palette.
    const { rerender } = renderView({
      result: "Not quite. Keep going!",
      wasCorrect: false,
      mcq: 0,
    });
    expect(screen.getByRole("radio", { name: "Option A" }).className).toContain(
      "border-destructive",
    );

    // Clearing the grade (what re-selecting does in the route) drops the red —
    // the option reads as merely "selected", not incorrect.
    rerender(
      <MemoryRouter>
        <LessonActivityView
          activity={activity}
          questionChunks={["Pick one"]}
          questionNumber={1}
          questionCount={1}
          mcq={0}
          onSelectMcq={vi.fn()}
          text=""
          onTextChange={vi.fn()}
          submitting={false}
          onSubmit={vi.fn()}
          result={null}
          wasCorrect={false}
          awaitingReview={false}
          answerLocked={false}
          onRetry={vi.fn()}
          submitState="allowed"
          isUserReady
          onGuideMe={vi.fn()}
          hintsRevealed={false}
          onToggleHints={vi.fn()}
          feedback={feedback}
          onFeedbackRating={vi.fn()}
          onFeedbackNote={vi.fn()}
          onFeedbackSubmit={vi.fn()}
          onFeedbackDismiss={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("radio", { name: "Option A" }).className).not.toContain(
      "border-destructive",
    );
  });
});

describe("LessonActivityView hints (#2029)", () => {
  const hinted: Activity = { ...activity, hints: ["Think about when it should stop."] };

  it("hides the hint button when the activity has no hints", () => {
    renderView({ activity: { ...activity, hints: [" "] } });
    expect(screen.queryByRole("button", { name: /show hint/i })).not.toBeInTheDocument();
  });

  it("offers a collapsed Show hint button before any attempt", () => {
    const onToggleHints = vi.fn();
    renderView({ activity: hinted, onToggleHints });
    const button = screen.getByRole("button", { name: "Show hint" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Think about when it should stop.")).not.toBeInTheDocument();

    fireEvent.click(button);
    expect(onToggleHints).toHaveBeenCalledTimes(1);
  });

  it("shows the hint text inline once revealed", () => {
    renderView({ activity: hinted, hintsRevealed: true });
    const button = screen.getByRole("button", { name: "Hide hint" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    const hint = screen.getByText("Think about when it should stop.");
    expect(button.getAttribute("aria-controls")).toBe(hint.parentElement?.id);
  });

  it("lists every hint when there are several", () => {
    renderView({ activity: { ...activity, hints: ["First", "Second"] }, hintsRevealed: true });
    expect(screen.getByRole("button", { name: "Hide hints" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "First",
      "Second",
    ]);
  });

  it("shows the lessonEnd link instead of Next on the last question only (#2213)", () => {
    const lessonEnd = { href: "/student/lesson/7", label: "Next lesson" };
    const navigation = (questionNumber: number) => (
      <MemoryRouter>
        <LessonQuestionNav
          questionNumber={questionNumber}
          questionCount={2}
          lessonEnd={lessonEnd}
          canPrev={questionNumber > 1}
          canNext={questionNumber < 2}
          onPrev={vi.fn()}
          onNext={vi.fn()}
        />
      </MemoryRouter>
    );
    const { rerender } = render(navigation(2));
    expect(screen.getByRole("link", { name: /next lesson/i })).toHaveAttribute(
      "href",
      "/student/lesson/7",
    );
    rerender(navigation(1));
    expect(screen.queryByRole("link", { name: /next lesson/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^next/i })).toBeInTheDocument();
  });
});

describe("question text with code", () => {
  it("keeps code indentation in a monospace block and leaves prose as text", () => {
    const code = 'if (age > 16) {\n    System.out.print("Eligible. ");\n}';
    const { container } = renderView({ questionChunks: ["What does this code print?", code] });
    const pre = container.querySelector("pre");
    expect(pre?.textContent).toBe(code);
    expect(screen.getByText("What does this code print?").tagName).toBe("P");
  });

  it("only treats indented lines or lines ending in ; { } as code", () => {
    expect(looksLikeCode("int x = 5;")).toBe(true);
    expect(looksLikeCode("for (int v : ar)\n    v = v * 10;")).toBe(true);
    expect(looksLikeCode("Which method header is valid?")).toBe(false);
    expect(looksLikeCode("A program reads numbers until -1. What kind of loop is this?")).toBe(
      false,
    );
  });
});
