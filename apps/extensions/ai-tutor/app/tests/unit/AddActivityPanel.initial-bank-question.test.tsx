/**
 * "Add here" on the course page opens the lesson's Add activity dialog with
 * `initialBankQuestionId`: the form starts in bank mode, filled in from that
 * question. When the server refuses it, the server's reason is shown and the
 * bank list stays as the way forward.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent } from "@eduai/ui";
import type { CourseTopicsState } from "~/hooks/useCourseTopics";
import { CourseTopicsProvider } from "~/hooks/useCourseTopics";
import AddActivityPanel from "~/components/AddActivityPanel";
import { ApiHttpError } from "~/lib/api";
import type { BankQuestion } from "~/lib/bankQuestionToActivityDraft";

vi.mock("~/lib/api", async () => {
  const actual = await vi.importActual<typeof import("~/lib/api")>("~/lib/api");
  return {
    ...actual,
    default: {
      createActivity: vi.fn(),
      listBankQuestions: vi.fn(),
      getBankQuestion: vi.fn(),
    },
  };
});

import api from "~/lib/api";

const topics: CourseTopicsState = {
  topics: [{ id: "local-1", name: "Complexity" }],
  total: 1,
  loading: false,
  error: null,
  refresh: vi.fn(),
  createTopic: vi.fn(),
  loadMore: vi.fn().mockResolvedValue(false),
  loadingMore: false,
} as CourseTopicsState;

const BIG_O: BankQuestion = {
  id: "cuid-q1",
  content: "What does Big-O measure?",
  type: "MCQ",
  choices: [
    { letter: "A", text: "Growth rate" },
    { letter: "B", text: "Wall clock time" },
  ],
  answer: "A",
  topicId: "core-t1",
  topicName: "Complexity",
};

function renderPanel() {
  return render(
    <CourseTopicsProvider value={topics}>
      <Dialog open>
        <DialogContent>
          <AddActivityPanel
            lessonId={1}
            courseOfferingId={7}
            initialBankQuestionId="cuid-q1"
            onActivityCreated={vi.fn()}
          />
        </DialogContent>
      </Dialog>
    </CourseTopicsProvider>,
  );
}

describe("AddActivityPanel with initialBankQuestionId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.listBankQuestions).mockResolvedValue({ questions: [], hasMore: false });
  });

  it("opens in bank mode, filled in from the question, topic matched", async () => {
    vi.mocked(api.getBankQuestion).mockResolvedValue(BIG_O);
    renderPanel();

    expect(await screen.findByDisplayValue("What does Big-O measure?")).toBeTruthy();
    expect(api.getBankQuestion).toHaveBeenCalledWith(7, "cuid-q1");
    expect(screen.getByDisplayValue("Growth rate")).toBeTruthy();
    expect(screen.getByTestId("bank-source-chip")).toBeTruthy();
    expect(screen.getByTestId("activity-source-bank").getAttribute("aria-checked")).toBe("true");
    const mainTopic = document.getElementById("new-activity-main-topic")!;
    expect(within(mainTopic).getByText("Complexity")).toBeTruthy();
  });

  it("shows the server's reason when the question can't be used", async () => {
    const reason =
      "Select-all-that-apply questions can't become AI Tutor activities yet. Pick a question with one correct answer.";
    vi.mocked(api.getBankQuestion).mockRejectedValue(new ApiHttpError(422, reason));
    renderPanel();

    expect((await screen.findByRole("alert")).textContent).toBe(reason);
    expect(screen.queryByTestId("bank-source-chip")).toBeNull();
    expect(screen.getByTestId("bank-question-list")).toBeTruthy();
  });

  it("keeps a question the instructor picked while the sent one was still loading", async () => {
    let resolveSent: (question: BankQuestion) => void = () => {};
    vi.mocked(api.getBankQuestion).mockReturnValue(
      new Promise<BankQuestion>((resolve) => {
        resolveSent = resolve;
      }),
    );
    const picked: BankQuestion = { ...BIG_O, id: "q2", content: "What is a hash map?" };
    vi.mocked(api.listBankQuestions).mockResolvedValue({ questions: [picked], hasMore: false });
    renderPanel();

    fireEvent.click(await screen.findByTestId("bank-question-q2"));
    await act(async () => resolveSent(BIG_O));

    expect(screen.getByDisplayValue("What is a hash map?")).toBeTruthy();
    expect(screen.queryByDisplayValue("What does Big-O measure?")).toBeNull();
  });

  it("drops the sent question's error once the instructor writes their own", async () => {
    vi.mocked(api.getBankQuestion).mockRejectedValue(new ApiHttpError(404, "Question not found"));
    renderPanel();

    await screen.findByRole("alert");
    fireEvent.click(screen.getByTestId("activity-source-manual"));

    expect(screen.queryByTestId("initial-bank-error")).toBeNull();
  });
});
