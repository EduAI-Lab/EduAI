/**
 * @vitest-environment jsdom
 *
 * Bank detail page (#845) — load bank/questions, not-found, back nav.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import BankDetailPage from "./BankDetailPage";

const navigate = vi.fn();
const { toast } = vi.hoisted(() => {
  const toastFn = Object.assign(vi.fn(), { error: vi.fn() });
  return { toast: toastFn };
});

vi.mock("sonner", () => ({
  toast,
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useNavigate: () => navigate,
  };
});

vi.mock("../hooks/useCourseFromRoute", () => ({
  useCourseFromRoute: () => ({
    course: { id: 9, name: "CS 101", code: "CS101" },
    courseId: 9,
    isLoading: false,
    notFound: false,
  }),
}));

vi.mock("../hooks/useQmPermissions", () => ({
  useQmPermissionsForCourse: () => ({
    hasCourseAccess: true,
    accessLoading: false,
    canCreateQuestion: true,
    canManageAssessment: true,
  }),
}));

vi.mock("../services/questionBankService", () => ({
  questionBankService: {
    listBanks: vi.fn(),
    updateBank: vi.fn(),
    deleteBank: vi.fn(),
    removeQuestionFromBank: vi.fn(),
  },
}));

vi.mock("../services/questionService", () => ({
  questionService: {
    getQuestionsPage: vi.fn(),
  },
}));

vi.mock("../services/courseService", () => ({
  courseService: {
    getCourseTopics: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../components/question-bank/QuestionBank", () => ({
  QuestionBank: ({ emptyMessage, onAddQuestion, onRemoveFromBank, variants }: any) => (
    <div data-testid="question-bank-grid">
      <p>{emptyMessage}</p>
      <button type="button" onClick={onAddQuestion}>
        Add question
      </button>
      {variants?.map((v: any) => (
        <button key={v.questionId} type="button" onClick={() => onRemoveFromBank?.(v)}>
          Remove {v.questionId}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../components/question-bank/AddQuestionsToBankDialog", () => ({
  AddQuestionsToBankDialog: ({
    open,
    initialTopicIds,
  }: {
    open: boolean;
    initialTopicIds?: string[];
  }) =>
    open ? <div data-testid="add-dialog-open" data-topics={initialTopicIds?.join(",")} /> : null,
}));

vi.mock("../components/questions/QuestionModal", () => ({
  QuestionModal: () => null,
}));

vi.mock("../components/ui/DeleteConfirmationModal", () => ({
  DeleteConfirmationModal: ({ open, onConfirm, title }: any) =>
    open ? (
      <div data-testid="remove-confirm">
        <span>{title}</span>
        <button type="button" onClick={() => void onConfirm()}>
          Confirm remove
        </button>
      </div>
    ) : null,
}));

import { questionBankService } from "../services/questionBankService";
import { courseService } from "../services/courseService";
import { questionService } from "../services/questionService";

function renderPage(bankId = "bank_1") {
  return render(
    <MemoryRouter initialEntries={[`/courses/9/banks/${bankId}`]}>
      <Routes>
        <Route path="/courses/:courseId/banks/:bankId" element={<BankDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("BankDetailPage", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  beforeEach(() => {
    vi.mocked(courseService.getCourseTopics).mockResolvedValue([]);
    vi.mocked(questionBankService.listBanks).mockResolvedValue([
      {
        id: "bank_1",
        courseId: 9,
        name: "Midterm",
        description: "Prep",
        isDefault: false,
      },
    ]);
    vi.mocked(questionService.getQuestionsPage).mockResolvedValue({
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
  });

  it("loads the bank and shows its name", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Midterm" })).toBeInTheDocument();
    });
    expect(questionBankService.listBanks).toHaveBeenCalledWith(9);
    expect(questionService.getQuestionsPage).toHaveBeenCalledWith(
      expect.objectContaining({ courseId: 9, questionBankId: "bank_1" }),
    );
  });

  it("edits saved bank topics and passes the updated defaults to the add dialog", async () => {
    const bank = {
      id: "bank_1",
      courseId: 9,
      name: "Midterm",
      isDefault: false,
      topicIds: ["loops"],
    };
    vi.mocked(questionBankService.listBanks).mockResolvedValue([bank]);
    vi.mocked(courseService.getCourseTopics).mockResolvedValue([
      { id: "loops", name: "Loops", courseId: 9, createdAt: "", updatedAt: "" },
      { id: "data", name: "Data", courseId: 9, createdAt: "", updatedAt: "" },
    ]);
    vi.mocked(questionBankService.updateBank).mockResolvedValue({ ...bank, topicIds: ["data"] });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Edit bank topics" }));
    const loops = await screen.findByRole("checkbox", { name: "Loops" });
    expect(loops).toBeChecked();
    fireEvent.click(loops);
    fireEvent.click(screen.getByRole("checkbox", { name: "Data" }));
    fireEvent.click(screen.getByRole("button", { name: "Save topics" }));
    await waitFor(() => {
      expect(questionBankService.updateBank).toHaveBeenCalledWith(9, "bank_1", {
        topicIds: ["data"],
      });
      expect(screen.queryByRole("button", { name: "Save topics" })).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Add question" }));
    expect(screen.getByTestId("add-dialog-open")).toHaveAttribute("data-topics", "data");
  });

  it("shows not found when the bank id is missing from the course", async () => {
    vi.mocked(questionBankService.listBanks).mockResolvedValue([]);
    renderPage("missing");
    await waitFor(() => {
      expect(screen.getByText(/Question bank not found/i)).toBeInTheDocument();
    });
  });

  it("navigates back to the banks tab", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Midterm" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Back to banks/i }));
    expect(navigate).toHaveBeenCalledWith("/courses/9?tab=banks");
  });

  it("opens the add-questions dialog", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId("question-bank-grid")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Add question" }));
    expect(screen.getByTestId("add-dialog-open")).toBeInTheDocument();
  });

  it("confirms before deleting a non-default bank", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Delete bank" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete bank" }));
    expect(questionBankService.deleteBank).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
    await waitFor(() => expect(questionBankService.deleteBank).toHaveBeenCalledWith(9, "bank_1"));
    expect(navigate).toHaveBeenCalledWith("/courses/9?tab=banks");
  });
});
