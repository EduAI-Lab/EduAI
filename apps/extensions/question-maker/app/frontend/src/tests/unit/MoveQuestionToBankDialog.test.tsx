/** Bank membership editor tests. Service calls are mocked; the dialog UI renders for real. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { addQuestionToBank, removeQuestionFromBank, listBankIdsForQuestion } = vi.hoisted(() => ({
  addQuestionToBank: vi.fn(),
  removeQuestionFromBank: vi.fn(),
  listBankIdsForQuestion: vi.fn(),
}));

vi.mock("@/services/questionBankService", () => ({
  questionBankService: {
    addQuestionToBank,
    removeQuestionFromBank,
    listBankIdsForQuestion,
  },
}));

import { MoveQuestionToBankDialog } from "@/components/question-bank/MoveQuestionToBankDialog";

beforeEach(() => {
  listBankIdsForQuestion.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const BANKS = [
  { id: "b1", courseId: 5, name: "Course bank", isDefault: true },
  { id: "b2", courseId: 5, name: "Midterm", isDefault: false },
];

function renderDialog(overrides: Partial<Parameters<typeof MoveQuestionToBankDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onEdited = vi.fn();
  render(
    <MoveQuestionToBankDialog
      open
      onOpenChange={onOpenChange}
      courseId={5}
      questionId={42}
      banks={BANKS}
      onEdited={onEdited}
      {...overrides}
    />,
  );
  return { onOpenChange, onEdited };
}

describe("MoveQuestionToBankDialog", () => {
  it("shows an empty state and blocks saving when there are no banks", async () => {
    renderDialog({ banks: [] });

    expect(await screen.findByText("Create a bank on the Banks tab first.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save banks" })).toBeDisabled();
  });

  it("requires at least one selected bank before saving", async () => {
    listBankIdsForQuestion.mockResolvedValue(["b1"]);
    renderDialog();
    const save = await screen.findByRole("button", { name: "Save banks" });
    expect(save).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Course bank (default)" }));
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Midterm" }));
    expect(save).toBeEnabled();
  });

  it("prefills all memberships and saves only the changes, adding before removing", async () => {
    listBankIdsForQuestion.mockResolvedValue(["b1", "b2"]);
    addQuestionToBank.mockResolvedValue(undefined);
    removeQuestionFromBank.mockResolvedValue(undefined);
    const { onEdited } = renderDialog({
      banks: [...BANKS, { id: "b3", courseId: 5, name: "Final", isDefault: false }],
    });

    const midterm = await screen.findByRole("checkbox", { name: "Midterm" });
    expect(midterm).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Course bank (default)" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Select all banks" }));
    expect(screen.getByRole("checkbox", { name: "Final" })).toBeChecked();
    fireEvent.click(midterm);
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    await waitFor(() => expect(onEdited).toHaveBeenCalledWith(["b1", "b3"]));
    expect(addQuestionToBank).toHaveBeenCalledExactlyOnceWith(5, "b3", 42);
    expect(removeQuestionFromBank).toHaveBeenCalledExactlyOnceWith(5, "b2", 42);
    expect(addQuestionToBank).toHaveBeenCalledBefore(removeQuestionFromBank);
  });

  it("keeps existing memberships when adding a selected bank fails", async () => {
    listBankIdsForQuestion.mockResolvedValue(["b1"]);
    addQuestionToBank.mockRejectedValue(new Error("Bank unavailable"));
    const { onEdited } = renderDialog();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Course bank (default)" }));
    expect(screen.getByRole("button", { name: "Save banks" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Midterm" }));
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Bank unavailable");
    expect(removeQuestionFromBank).not.toHaveBeenCalled();
    expect(onEdited).not.toHaveBeenCalled();
  });

  it("retries a partially saved edit without repeating the successful add", async () => {
    listBankIdsForQuestion
      .mockResolvedValueOnce(["b1"])
      .mockResolvedValueOnce(["b1"])
      .mockResolvedValueOnce(["b1", "b2"]);
    addQuestionToBank.mockResolvedValue(undefined);
    removeQuestionFromBank
      .mockRejectedValueOnce(new Error("Removal failed"))
      .mockResolvedValueOnce(undefined);
    const { onEdited } = renderDialog();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Course bank (default)" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Midterm" }));
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Removal failed");
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    await waitFor(() => expect(onEdited).toHaveBeenCalledWith(["b2"]));
    expect(addQuestionToBank).toHaveBeenCalledExactlyOnceWith(5, "b2", 42);
    expect(removeQuestionFromBank).toHaveBeenCalledTimes(2);
  });

  it("refreshes stale memberships and asks the user to review before saving again", async () => {
    listBankIdsForQuestion
      .mockResolvedValueOnce(["b1", "b2"])
      .mockResolvedValueOnce(["b2", "b4"])
      .mockResolvedValueOnce(["b2", "b4"]);
    const { onEdited } = renderDialog({
      banks: [
        ...BANKS,
        { id: "b3", courseId: 5, name: "Final", isDefault: false },
        { id: "b4", courseId: 5, name: "Practice", isDefault: false },
      ],
    });

    fireEvent.click(await screen.findByRole("checkbox", { name: "Course bank (default)" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Final" }));
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Review the updated selections");
    expect(screen.getByRole("checkbox", { name: "Course bank (default)" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Midterm" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Final" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Practice" })).toBeChecked();
    expect(addQuestionToBank).not.toHaveBeenCalled();
    expect(removeQuestionFromBank).not.toHaveBeenCalled();
    expect(onEdited).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Final" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Practice" }));
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    await waitFor(() => expect(onEdited).toHaveBeenCalledWith(["b2", "b3"]));
    expect(addQuestionToBank).toHaveBeenCalledExactlyOnceWith(5, "b3", 42);
    expect(removeQuestionFromBank).toHaveBeenCalledExactlyOnceWith(5, "b4", 42);
  });

  it("asks the user to reselect a bank if concurrent removals would leave no memberships", async () => {
    listBankIdsForQuestion
      .mockResolvedValueOnce(["b1", "b2"])
      .mockResolvedValueOnce(["b1"])
      .mockResolvedValueOnce(["b1"]);
    const { onEdited } = renderDialog();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Course bank (default)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Bank memberships changed");
    expect(addQuestionToBank).not.toHaveBeenCalled();
    expect(removeQuestionFromBank).not.toHaveBeenCalled();
    const midterm = screen.getByRole("checkbox", { name: "Midterm" });
    expect(midterm).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Course bank (default)" }));
    fireEvent.click(midterm);
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    await waitFor(() => expect(onEdited).toHaveBeenCalledWith(["b2"]));
    expect(addQuestionToBank).toHaveBeenCalledExactlyOnceWith(5, "b2", 42);
    expect(removeQuestionFromBank).toHaveBeenCalledExactlyOnceWith(5, "b1", 42);
  });

  it("shows a course bank load failure instead of the empty-bank message", async () => {
    listBankIdsForQuestion.mockResolvedValue(["b1"]);
    renderDialog({ banks: [], banksError: "Try again later." });

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load course banks");
    expect(screen.queryByText("Create a bank on the Banks tab first.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save banks" })).toBeDisabled();
  });

  it("blocks saving while the course bank list loads", async () => {
    listBankIdsForQuestion.mockResolvedValue(["b1"]);
    renderDialog({ banks: [], banksLoading: true });

    expect(await screen.findByRole("status")).toHaveTextContent("Loading course banks");
    expect(screen.getByRole("button", { name: "Save banks" })).toBeDisabled();
  });

  it("blocks changes if the current memberships cannot be loaded", async () => {
    listBankIdsForQuestion.mockRejectedValue(new Error("offline"));
    renderDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the current banks");
    expect(screen.getByRole("button", { name: "Save banks" })).toBeDisabled();
    expect(addQuestionToBank).not.toHaveBeenCalled();
  });

  it("shows the server error inline and stays open", async () => {
    listBankIdsForQuestion.mockResolvedValue(["b1"]);
    addQuestionToBank.mockRejectedValue(
      Object.assign(new Error("Request failed with status code 404"), {
        isAxiosError: true,
        response: { data: { error: "Question is not a member of this bank" } },
      }),
    );
    const { onOpenChange, onEdited } = renderDialog();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Course bank (default)" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Midterm" }));
    fireEvent.click(screen.getByRole("button", { name: "Save banks" }));

    expect(await screen.findByText("Question is not a member of this bank")).toBeInTheDocument();
    expect(onEdited).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
