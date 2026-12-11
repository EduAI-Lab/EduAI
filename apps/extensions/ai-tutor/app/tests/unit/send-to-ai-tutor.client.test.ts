/**
 * Question Maker's "Send to AI Tutor" link: the contextual-course redirect
 * keeps `?bankQuestionId=` so the course page can open its lesson picker, and
 * `api.getBankQuestion` unwraps `.question` and throws the server's own
 * `error` sentence (shown as-is in the picker card and the Add activity form).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirectToContextualCourse } from "~/lib/list-params";

const mockFetch = vi.fn();

beforeEach(() => {
  global.fetch = mockFetch as typeof fetch;
  mockFetch.mockReset();
});

async function redirectLocation(url: string): Promise<string | null> {
  const listCourses = vi.fn().mockResolvedValue({ data: [{ id: 321 }] });
  const thrown = await redirectToContextualCourse(new Request(url), "instructor", listCourses).then(
    () => null,
    (error: Response) => error,
  );
  return thrown?.headers.get("Location") ?? null;
}

describe("redirectToContextualCourse with a bank question", () => {
  it("carries bankQuestionId through to the course page", async () => {
    const location = await redirectLocation(
      "http://x/instructor?coreCourseId=core-1&bankQuestionId=cuid-q1",
    );
    expect(location).toBe("/instructor/courses/321?coreCourseId=core-1&bankQuestionId=cuid-q1");
  });

  it("leaves the URL as before when there is no bank question", async () => {
    expect(await redirectLocation("http://x/instructor?coreCourseId=core-1")).toBe(
      "/instructor/courses/321?coreCourseId=core-1",
    );
  });
});

describe("api.getBankQuestion", () => {
  const question = {
    id: "cuid-q1",
    content: "What does Big-O measure?",
    type: "MCQ",
    choices: [{ letter: "A", text: "Growth rate" }],
    answer: "A",
    topicId: null,
    topicName: null,
  };

  it("requests the one question and unwraps it", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ question }),
    });
    const { api } = await import("~/lib/api");

    await expect(api.getBankQuestion(7, "cuid-q1")).resolves.toEqual(question);
    expect(mockFetch.mock.calls[0][0]).toBe(
      "http://localhost:4000/api/courses/7/bank-questions/cuid-q1",
    );
  });

  it("throws the server's error sentence, keeping the status", async () => {
    const reason =
      "Select-all-that-apply questions can't become AI Tutor activities yet. Pick a question with one correct answer.";
    mockFetch.mockResolvedValue({
      ok: false,
      status: 422,
      text: () => Promise.resolve(JSON.stringify({ error: reason })),
    });
    const { api, ApiHttpError } = await import("~/lib/api");

    await expect(api.getBankQuestion(7, "cuid-q1")).rejects.toThrow(
      expect.objectContaining({ message: reason, status: 422 }),
    );
    await expect(api.getBankQuestion(7, "cuid-q1")).rejects.toBeInstanceOf(ApiHttpError);
  });
});
