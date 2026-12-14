/**
 * @vitest-environment jsdom
 *
 * "Send to AI Tutor" is the one primary button that takes a reviewed question
 * to AI Tutor's "which lesson?" picker. An unshared question is shared first.
 * The tab is opened inside the click (a window.open after an await is blocked
 * as a popup) and only pointed at AI Tutor once sharing succeeds; a failed
 * share closes it. Drafts see the button disabled with the next step.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { QuestionVariantEntry } from "@/types/question";
import { getAiTutorInstructorUrl } from "@/lib/coreUrl";

const setVariantTestable = vi.fn();

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/services/questionService", () => ({
  questionService: {
    updateVariant: vi.fn(),
    updateQuestion: vi.fn(),
    setVariantTestable: (id: number, next: boolean) => setVariantTestable(id, next),
  },
}));
vi.mock("@/services/courseService", () => ({
  courseService: {
    getCourse: vi.fn().mockResolvedValue({ coreCourseId: "core_1" }),
    getCourseTopics: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock("@/services/assessmentService", () => ({
  default: { getAssessments: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/services/eduaiService", () => ({
  default: { getModels: vi.fn().mockResolvedValue([]), getCourses: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/services/apiKeyStorage", () => ({
  apiKeyStorage: {
    getProviderFromModel: vi.fn().mockReturnValue(null),
    getAllApiKeys: vi.fn().mockResolvedValue({}),
    getApiKey: vi.fn().mockResolvedValue(null),
    setApiKey: vi.fn(),
    removeApiKey: vi.fn(),
  },
  isCloudProvider: vi.fn().mockReturnValue(false),
}));
vi.mock("@/hooks/useEduAIStatus", () => ({
  useEduAIStatus: () => ({ status: "ok", refresh: vi.fn(), setQuestionGenerationPhase: vi.fn() }),
}));
vi.mock("@/hooks/useQmPermissions", () => ({
  useQmPermissions: () => ({}),
  useQmPermissionsForCourse: () => ({
    canApproveVariant: true,
    canCreateQuestion: true,
    canEditResource: () => true,
    canDeleteResource: () => true,
    accessLoading: false,
    hasCourseAccess: true,
  }),
}));

const { AddQuestionDialog } = await import("@/components/questions/AddQuestionDialog");

function renderEntry({
  isDraft = false,
  testable = false,
  questionType = "SA",
  selectAllThatApply = false,
} = {}) {
  const entry = {
    questionId: 1,
    questionDescription: "Arithmetic",
    questionType,
    primaryTopicId: "1",
    primaryTopicName: "Addition",
    courseId: 7,
    isDraft,
    isAiGenerated: false,
    variant: {
      id: 10,
      questionText: "What is 2 + 2?",
      difficulty: "easy",
      isDraft,
      coreQuestionId: isDraft ? null : "cuid-q1",
      testable,
      selectAllThatApply,
      createdAt: "2026-05-01T10:00:00.000Z",
    },
  } as QuestionVariantEntry;
  render(
    <AddQuestionDialog
      mode="view"
      entry={entry}
      relatedVariants={[]}
      onClose={vi.fn()}
      onCreateVariant={vi.fn()}
      onDeleteVariant={vi.fn()}
      onSelectVariant={vi.fn()}
      onUpdateVariant={vi.fn()}
    />,
  );
}

const sendButton = () => screen.findByRole("button", { name: /send to ai tutor/i });
const expectedUrl = () =>
  getAiTutorInstructorUrl({ coreCourseId: "core_1", bankQuestionId: "cuid-q1" });

describe("Send to AI Tutor", () => {
  const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tab.opener = {};
    tab.location.href = "";
    openSpy = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  });

  afterEach(() => {
    cleanup();
    openSpy.mockRestore();
    vi.clearAllMocks();
  });

  it("shares an unshared question, then points the already-open tab at the lesson picker", async () => {
    setVariantTestable.mockResolvedValue({ testable: true });
    renderEntry();
    // Wait for the course's Core id, which the link needs.
    await waitFor(() => expect(screen.getByText(/Not usable by other/)).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 0));

    fireEvent.click(await sendButton());

    // Opened synchronously inside the click, before sharing resolves.
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    await waitFor(() => expect(tab.location.href).toBe(expectedUrl()));
    expect(setVariantTestable).toHaveBeenCalledWith(10, true);
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("closes the blank tab when sharing fails", async () => {
    setVariantTestable.mockRejectedValue(new Error("core unreachable"));
    renderEntry();

    fireEvent.click(await sendButton());

    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(tab.location.href).toBe("");
  });

  it("opens AI Tutor straight away for an already-shared question", async () => {
    renderEntry({ testable: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    fireEvent.click(await sendButton());

    expect(setVariantTestable).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith(expectedUrl(), "_blank", "noopener,noreferrer");
  });

  it("is disabled on a draft, with the next step", async () => {
    renderEntry({ isDraft: true });

    expect((await sendButton()).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Review this question first.")).toBeTruthy();
  });

  it("shares a written-response question", async () => {
    renderEntry({ questionType: "SA" });

    const button = await sendButton();
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(/can't become AI Tutor activities/)).toBeNull();
  });

  it.each([
    [
      { questionType: "MCQ", selectAllThatApply: true },
      "Select-all-that-apply questions can't become AI Tutor activities yet.",
    ],
  ])("never shares a question AI Tutor would refuse (%o)", async (question, reason) => {
    renderEntry(question);

    const button = await sendButton();
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toBe(reason);
    fireEvent.click(button);
    expect(setVariantTestable).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });
});
