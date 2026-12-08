/**
 * "Send to AI Tutor" adds the Core question id to the AI Tutor link, so AI
 * Tutor's course page can ask which lesson the question goes into.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAiTutorInstructorUrl } from "../../lib/coreUrl";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getAiTutorInstructorUrl with a bank question", () => {
  it("adds and encodes bankQuestionId after coreCourseId", () => {
    vi.stubEnv("VITE_AI_TUTOR_URL", "https://tutor.example.com");
    expect(getAiTutorInstructorUrl({ coreCourseId: "core_1", bankQuestionId: "cuid q1" })).toBe(
      "https://tutor.example.com/instructor?coreCourseId=core_1&bankQuestionId=cuid%20q1",
    );
  });

  it("drops a blank bankQuestionId", () => {
    vi.stubEnv("VITE_AI_TUTOR_URL", "https://tutor.example.com");
    expect(getAiTutorInstructorUrl({ coreCourseId: "core_1", bankQuestionId: "  " })).toBe(
      "https://tutor.example.com/instructor?coreCourseId=core_1",
    );
  });

  it("keeps bankQuestionId when the course id is missing", () => {
    vi.stubEnv("VITE_AI_TUTOR_URL", "https://tutor.example.com");
    expect(getAiTutorInstructorUrl({ coreCourseId: null, bankQuestionId: "cuid-q1" })).toBe(
      "https://tutor.example.com/instructor?bankQuestionId=cuid-q1",
    );
  });
});
