/**
 * Unit tests for AddQuestionsToBankDialog (#1541 close-out): load/error states,
 * search filtering, already-in-bank exclusion, selection toggling, and the
 * add-questions submit flow (partial success and all-failed paths), and a
 * question that is already in the bank (Core 409) counted apart from failures.
 */
import { AxiosError } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { questionService, questionBankService, getCourseTopics, toastFn } = vi.hoisted(() => {
  const toast = vi.fn() as any;
  toast.error = vi.fn();
  return {
    questionService: { getQuestions: vi.fn() },
    questionBankService: { addQuestionToBank: vi.fn() },
    getCourseTopics: vi.fn(),
    toastFn: toast,
  };
});

vi.mock("sonner", () => ({ toast: toastFn }));
vi.mock("@/services/courseService", () => ({ courseService: { getCourseTopics } }));
vi.mock("@/services/questionService", () => ({ questionService }));
vi.mock("@/services/questionBankService", () => ({ questionBankService }));

import { AddQuestionsToBankDialog } from "@/components/question-bank/AddQuestionsToBankDialog";

function makeQuestion(id: number, text: string) {
  return {
    id,
    type: "MCQ",
    description: null,
    variants: [{ questionText: text }],
  } as any;
}

function alreadyInBankError() {
  return new AxiosError("Request failed with status code 409", "ERR_BAD_REQUEST", undefined, null, {
    status: 409,
    data: { error: "Question is already in this bank" },
  } as any);
}

describe("AddQuestionsToBankDialog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getCourseTopics.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it("loads course questions, excludes bank members, and adds a selection", async () => {
    questionService.getQuestions
      .mockResolvedValueOnce([
        makeQuestion(1, "What is 2+2?"),
        makeQuestion(2, "Capital of France"),
      ])
      .mockResolvedValueOnce([makeQuestion(2, "Capital of France")]);
    questionBankService.addQuestionToBank.mockResolvedValue(undefined);

    const onAdded = vi.fn();
    const onClose = vi.fn();
    render(
      <AddQuestionsToBankDialog
        open
        onClose={onClose}
        courseId={7}
        bankId="bank-1"
        bankName="Midterm Bank"
        onAdded={onAdded}
      />,
    );

    expect(await screen.findByTestId("add-to-bank-question-list")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(screen.getByText("In Bank")).toBeInTheDocument();

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes[1]).toBeDisabled();

    fireEvent.click(checkboxes[0]);
    fireEvent.click(screen.getByTestId("add-to-bank-confirm"));

    await waitFor(() =>
      expect(questionBankService.addQuestionToBank).toHaveBeenCalledWith(7, "bank-1", 1),
    );
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));
    expect(onClose).toHaveBeenCalled();
    expect(toastFn).toHaveBeenCalledWith("Questions added", expect.objectContaining({}));
  });

  it("filters the list by search text", async () => {
    questionService.getQuestions
      .mockResolvedValueOnce([
        makeQuestion(1, "What is 2+2?"),
        makeQuestion(2, "Capital of France"),
      ])
      .mockResolvedValueOnce([]);

    render(<AddQuestionsToBankDialog open onClose={vi.fn()} courseId={7} bankId="bank-1" />);

    await screen.findByTestId("add-to-bank-question-list");
    fireEvent.change(screen.getByLabelText("Search questions"), { target: { value: "france" } });

    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText(/Capital of France/)).toBeInTheDocument();
  });

  it("shows an empty state when no questions match", async () => {
    questionService.getQuestions.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    render(<AddQuestionsToBankDialog open onClose={vi.fn()} courseId={7} bankId="bank-1" />);

    expect(
      await screen.findByText("No questions match your search or filters."),
    ).toBeInTheDocument();
  });

  it("surfaces a load error", async () => {
    questionService.getQuestions.mockRejectedValue(new Error("network down"));

    render(<AddQuestionsToBankDialog open onClose={vi.fn()} courseId={7} bankId="bank-1" />);

    expect(await screen.findByRole("alert")).toHaveTextContent("network down");
  });

  it("reports failure when every add call rejects", async () => {
    questionService.getQuestions
      .mockResolvedValueOnce([makeQuestion(1, "Q1")])
      .mockResolvedValueOnce([]);
    questionBankService.addQuestionToBank.mockRejectedValue(new Error("boom"));

    const onClose = vi.fn();
    render(<AddQuestionsToBankDialog open onClose={onClose} courseId={7} bankId="bank-1" />);

    await screen.findByTestId("add-to-bank-question-list");
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    fireEvent.click(screen.getByTestId("add-to-bank-confirm"));

    await waitFor(() =>
      expect(toastFn.error).toHaveBeenCalledWith(
        "Could not add questions",
        expect.objectContaining({}),
      ),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  // #1778 review: Core answers a duplicate add with 409. A question added from
  // another tab since the dialog loaded is already where the user wants it, so
  // it must not read as a failure ("Check Core linkage").
  it("counts a question already in the bank apart from failures", async () => {
    questionService.getQuestions
      .mockResolvedValueOnce([makeQuestion(1, "Q1"), makeQuestion(2, "Q2")])
      .mockResolvedValueOnce([]);
    questionBankService.addQuestionToBank
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(alreadyInBankError());

    const onAdded = vi.fn();
    render(
      <AddQuestionsToBankDialog
        open
        onClose={vi.fn()}
        courseId={7}
        bankId="bank-1"
        bankName="Midterm Bank"
        onAdded={onAdded}
      />,
    );

    await screen.findByTestId("add-to-bank-question-list");
    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);
    fireEvent.click(screen.getByTestId("add-to-bank-confirm"));

    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));
    expect(toastFn).toHaveBeenCalledWith("Questions added", {
      description: "1 question added to Midterm Bank (1 already in the bank).",
    });
    expect(toastFn.error).not.toHaveBeenCalled();
  });

  it("says so, rather than reporting a failure, when every selection is already in the bank", async () => {
    questionService.getQuestions
      .mockResolvedValueOnce([makeQuestion(1, "Q1")])
      .mockResolvedValueOnce([]);
    questionBankService.addQuestionToBank.mockRejectedValue(alreadyInBankError());

    const onAdded = vi.fn();
    const onClose = vi.fn();
    render(
      <AddQuestionsToBankDialog
        open
        onClose={onClose}
        courseId={7}
        bankId="bank-1"
        bankName="Midterm Bank"
        onAdded={onAdded}
      />,
    );

    await screen.findByTestId("add-to-bank-question-list");
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    fireEvent.click(screen.getByTestId("add-to-bank-confirm"));

    await waitFor(() =>
      expect(toastFn).toHaveBeenCalledWith("Already in bank", {
        description: "That question is already in Midterm Bank.",
      }),
    );
    expect(toastFn.error).not.toHaveBeenCalled();
    // Refresh so the list shows the membership the user didn't know about.
    expect(onAdded).toHaveBeenCalledWith(0);
    expect(onClose).toHaveBeenCalled();
  });

  it("does not fetch when courseId or bankId is missing", () => {
    render(<AddQuestionsToBankDialog open onClose={vi.fn()} courseId={null} bankId={null} />);
    expect(questionService.getQuestions).not.toHaveBeenCalled();
  });

  it("closes via onOpenChange when dismissed", async () => {
    questionService.getQuestions.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const onClose = vi.fn();
    render(<AddQuestionsToBankDialog open onClose={onClose} courseId={7} bankId="bank-1" />);
    await screen.findByText("No questions match your search or filters.");

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("combines any selected primary or secondary topic with type, difficulty, and text", async () => {
    const questions = [
      {
        id: 1,
        type: "MCQ",
        primaryTopicId: "loops",
        variants: [{ questionText: "Trace a loop", difficulty: "easy" }],
      },
      {
        id: 2,
        type: "SA",
        primaryTopicId: "data",
        variants: [
          { questionText: "Explain a loop", difficulty: "hard", secondaryTopicsId: ["loops"] },
        ],
      },
      {
        id: 3,
        type: "MCQ",
        primaryTopicId: "data",
        variants: [{ questionText: "Read a dataset", difficulty: "hard" }],
      },
      {
        id: 4,
        type: "MCQ",
        primaryTopicId: "strings",
        variants: [{ questionText: "Format a string", difficulty: "hard" }],
      },
    ];
    questionService.getQuestions.mockImplementation(async (options: { questionBankId?: string }) =>
      options.questionBankId ? [questions[2]] : questions,
    );
    getCourseTopics.mockResolvedValue([
      { id: "loops", name: "Loops" },
      { id: "data", name: "Data" },
      { id: "strings", name: "Strings" },
    ]);
    questionBankService.addQuestionToBank.mockResolvedValue(undefined);
    render(<AddQuestionsToBankDialog open onClose={vi.fn()} courseId={7} bankId="bank" />);

    await screen.findByText("Trace a loop");
    expect(screen.getByRole("checkbox", { name: /Read a dataset/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Trace a loop/ }));
    fireEvent.click(screen.getByText("Topics · All topics"));
    const filter = within(screen.getByRole("group", { name: "Filter by any selected topic" }));
    fireEvent.click(filter.getByRole("checkbox", { name: "Loops", exact: true }));
    expect(screen.getByText("Explain a loop")).toBeVisible();
    expect(screen.queryByText("Read a dataset")).not.toBeInTheDocument();

    fireEvent.click(filter.getByRole("checkbox", { name: "Data", exact: true }));
    expect(screen.getByText("Read a dataset")).toBeVisible();
    expect(screen.queryByText("Format a string")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Question type"), { target: { value: "SA" } });
    fireEvent.change(screen.getByLabelText("Difficulty"), { target: { value: "hard" } });
    expect(screen.getByText("Explain a loop")).toBeVisible();
    expect(screen.queryByText("Trace a loop")).not.toBeInTheDocument();
    expect(screen.queryByText("Read a dataset")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search questions"), { target: { value: "dataset" } });
    expect(screen.getByText("No questions match your search or filters.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Read a dataset")).toBeVisible();
    expect(screen.queryByText("Trace a loop")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 question" }));
    await waitFor(() =>
      expect(questionBankService.addQuestionToBank).toHaveBeenCalledExactlyOnceWith(7, "bank", 1),
    );
  });

  it("shows when bank topic defaults are unavailable and still lets users search", async () => {
    getCourseTopics.mockRejectedValue(new Error("offline"));
    questionService.getQuestions
      .mockResolvedValueOnce([makeQuestion(1, "Trace a loop"), makeQuestion(2, "Read a dataset")])
      .mockResolvedValueOnce([]);
    render(
      <AddQuestionsToBankDialog
        open
        onClose={vi.fn()}
        courseId={7}
        bankId="bank"
        initialTopicIds={["loops"]}
      />,
    );

    expect(await screen.findByText("Topic filters are unavailable.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Search questions" }), {
      target: { value: "dataset" },
    });
    expect(screen.getByText("Read a dataset")).toBeInTheDocument();
    expect(screen.queryByText("Trace a loop")).not.toBeInTheDocument();
  });

  it("starts with bank topics and adds questions without sending topic overrides", async () => {
    questionService.getQuestions
      .mockResolvedValueOnce([
        { ...makeQuestion(1, "Trace a loop"), primaryTopicId: "loops" },
        { ...makeQuestion(2, "Read a dataset"), primaryTopicId: "data" },
        { ...makeQuestion(3, "Repeat a loop"), primaryTopicId: "loops" },
      ])
      .mockResolvedValueOnce([]);
    getCourseTopics.mockResolvedValue([
      { id: "loops", name: "Loops" },
      { id: "data", name: "Data" },
    ]);
    questionBankService.addQuestionToBank.mockResolvedValue(undefined);
    render(
      <AddQuestionsToBankDialog
        open
        onClose={vi.fn()}
        courseId={7}
        bankId="bank"
        initialTopicIds={["loops"]}
      />,
    );

    await screen.findByText("Trace a loop");
    expect(screen.queryByText("Read a dataset")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /Trace a loop/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Repeat a loop/ }));
    expect(screen.queryByRole("group", { name: /Topics for question/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add 2 questions" }));
    await waitFor(() => {
      expect(questionBankService.addQuestionToBank).toHaveBeenNthCalledWith(1, 7, "bank", 1);
      expect(questionBankService.addQuestionToBank).toHaveBeenNthCalledWith(2, 7, "bank", 3);
    });
  });
});
