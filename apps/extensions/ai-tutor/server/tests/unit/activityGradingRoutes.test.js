/**
 * Submit/override messaging for short answers (#1982, #2027, #2033): a null
 * verdict must never read as "Not quite", and a staff override must replace
 * the submit-time feedback so it can't contradict the new result.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const activityFindUnique = vi.fn();
const submissionFindUnique = vi.fn();
const submissionUpdate = vi.fn();
const submissionCount = vi.fn();
const createSubmissionWithNextAttempt = vi.fn();
const recordSubmissionMetrics = vi.fn();
const resyncSubmissionMetrics = vi.fn();

vi.mock("../../src/config/database.js", () => ({
  prisma: {
    activity: { findUnique: (...args) => activityFindUnique(...args) },
    submission: {
      findUnique: (...args) => submissionFindUnique(...args),
      update: (...args) => submissionUpdate(...args),
      count: (...args) => submissionCount(...args),
    },
  },
}));

vi.mock("../../src/middleware/liveCoursePrincipal.js", () => ({
  gateCourseThrough: () => (_req, _res, next) => next(),
}));

vi.mock("../../src/services/liveCoursePrincipal.js", () => ({
  authorizeLiveCoursePrincipal: vi.fn(async () => ({ state: "allowed", kind: "INSTRUCTOR" })),
  isAllowedLiveCourseStaffPrincipal: vi.fn(() => true),
  LIVE_COURSE_AUTH_UNAVAILABLE_CODE: "COURSE_AUTH_UNAVAILABLE",
  LIVE_COURSE_AUTH_UNAVAILABLE_MESSAGE: "Course authorization unavailable",
}));

vi.mock("../../src/services/enrollmentSync.js", () => ({
  authorizeLiveStudentEnrollment: vi.fn(async () => ({
    allowed: true,
    state: "allowed",
    role: "STUDENT",
  })),
  LIVE_ENROLLMENT_AUTH_UNAVAILABLE_CODE: "ENROLLMENT_AUTH_UNAVAILABLE",
  LIVE_ENROLLMENT_AUTH_UNAVAILABLE_MESSAGE: "Enrollment authorization unavailable",
}));

vi.mock("../../src/services/courseResolver.js", () => ({
  isCoursePublishedLive: vi.fn(async () => true),
  resolveCoreCourseById: vi.fn(),
  resolveCoreCourseCatalog: vi.fn(),
}));

vi.mock("../../src/services/submissionAttempts.js", () => ({
  createSubmissionWithNextAttempt: (...args) => createSubmissionWithNextAttempt(...args),
}));

vi.mock("../../src/services/activityAnalytics.js", () => ({
  hasActivityFeedback: vi.fn(async () => false),
  recordActivityFeedback: vi.fn(),
  recordAiHelpRequest: vi.fn(),
  recordSubmissionMetrics: (...args) => recordSubmissionMetrics(...args),
  resyncSubmissionMetrics: (...args) => resyncSubmissionMetrics(...args),
}));

// Grading resolves its model through the admin policy and checks the provider
// key gate against Core's catalog; both touch the database, so stub them here.
// Defaults keep the stock behavior: policy allows the default model and Core
// holds a deployment key for its provider.
vi.mock("../../src/services/aiModelPolicy.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    resolveTutorModelSelection: vi.fn(async (requested) => requested || "google:gemini-2.5-flash"),
    loadProvidersWithCoreKey: vi.fn(async () => new Set(["google"])),
  };
});

const { default: activityRoutes } = await import("../../src/routes/activities.js");
const { resetWrittenGradeAdmissionForTests, MAX_GRADED_ATTEMPTS_PER_ACTIVITY } =
  await import("../../src/services/writtenGradeAdmission.js");

const COURSE = { id: 1, coreOfferingId: "core-1", enrollments: [], instructors: [] };
const LESSON = { isPublished: true, module: { isPublished: true, courseOffering: COURSE } };

function buildApp(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use("/api", activityRoutes);
  return app;
}

const student = buildApp({ id: "student-1", role: "STUDENT" });
const instructor = buildApp({ id: "prof-1", role: "INSTRUCTOR" });

beforeEach(() => {
  vi.clearAllMocks();
  resetWrittenGradeAdmissionForTests();
  submissionCount.mockResolvedValue(0);
  createSubmissionWithNextAttempt.mockImplementation(async (data) => ({ id: 99, ...data }));
  submissionUpdate.mockImplementation(async ({ where, data }) => ({
    id: where.id,
    userId: "student-1",
    activityId: 5,
    ...data,
  }));
});

describe("POST /questions/:id/answer", () => {
  it("grades a written answer with the model and does not return its reasoning", async () => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: {
        questionType: "SHORT_TEXT",
        question: "What stops recursion?",
        answer: { text: "base case" },
      },
      lesson: LESSON,
    });
    let sent;
    const fetchImpl = vi.fn(async (_url, requestInit) => {
      sent = JSON.parse(requestInit.body);
      return {
        ok: true,
        json: async () => ({
          content: JSON.stringify({
            reasoning: "Names the same stopping condition.",
            isCorrect: true,
          }),
        }),
      };
    });
    vi.stubGlobal("fetch", fetchImpl);

    const res = await request(student)
      .post("/api/questions/5/answer")
      .set("Cookie", "sid=student")
      .send({ answerText: "the base case" });

    expect(res.status).toBe(200);
    expect(sent.temperature).toBe(0);
    expect(sent.messages[0].content).toContain("What stops recursion?");
    expect(sent.messages[0].content).toContain("<student_answer>");
    expect(res.body).toMatchObject({
      isCorrect: true,
      message: "Nice! That looks right.",
    });
    expect(res.body).not.toHaveProperty("reasoning");
    expect(JSON.stringify(res.body)).not.toMatch(/Names the same stopping condition/);
    expect(createSubmissionWithNextAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        isCorrect: true,
        aiFeedback: { message: "Nice! That looks right." },
      }),
    );
    expect(recordSubmissionMetrics).toHaveBeenCalledWith({
      userId: "student-1",
      activityId: 5,
      isCorrect: true,
    });
    vi.unstubAllGlobals();
  });

  it("returns Core's 429 with Retry-After instead of a 503 retry", async () => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: {
        questionType: "SHORT_TEXT",
        question: "What stops recursion?",
        answer: { text: "base case" },
      },
      lesson: LESSON,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        headers: { get: (name) => (name === "Retry-After" ? "42" : null) },
        text: async () => JSON.stringify({ error: "RATE_LIMITED", retryAfter: 42 }),
      })),
    );

    const res = await request(student)
      .post("/api/questions/5/answer")
      .set("Cookie", "sid=student")
      .send({ answerText: "the base case" });

    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("42");
    expect(res.body).toMatchObject({
      code: "AI_TUTOR_RATE_LIMITED",
      retryAfter: 42,
    });
    expect(res.body.error).toMatch(/Wait 42 seconds/);
    expect(createSubmissionWithNextAttempt).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("passes a Core 401 through instead of telling the student to retry", async () => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: {
        questionType: "SHORT_TEXT",
        question: "What stops recursion?",
        answer: { text: "base case" },
      },
      lesson: LESSON,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 401,
        headers: { get: () => null },
        text: async () => "",
      })),
    );

    const res = await request(student)
      .post("/api/questions/5/answer")
      .set("Cookie", "sid=student")
      .send({ answerText: "the base case" });

    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({
      code: "GRADE_UNAVAILABLE",
      error: "Your session expired. Sign in again, then resubmit.",
    });
    expect(createSubmissionWithNextAttempt).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("stops model grading after the per-activity attempt cap", async () => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: {
        questionType: "SHORT_TEXT",
        question: "What stops recursion?",
        answer: { text: "base case" },
      },
      lesson: LESSON,
    });
    submissionCount.mockResolvedValue(MAX_GRADED_ATTEMPTS_PER_ACTIVITY);
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);

    const res = await request(student)
      .post("/api/questions/5/answer")
      .set("Cookie", "sid=student")
      .send({ answerText: "another guess" });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("GRADE_ATTEMPTS_EXHAUSTED");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(createSubmissionWithNextAttempt).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("rate-limits repeated model grades for one student", async () => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: {
        questionType: "SHORT_TEXT",
        question: "What stops recursion?",
        answer: { text: "base case" },
      },
      lesson: LESSON,
    });
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        content: JSON.stringify({ reasoning: "Same idea.", isCorrect: false }),
      }),
    }));
    vi.stubGlobal("fetch", fetchImpl);

    for (let i = 0; i < 5; i += 1) {
      const ok = await request(student)
        .post("/api/questions/5/answer")
        .set("Cookie", "sid=student")
        .send({ answerText: `guess ${i}` });
      expect(ok.status).toBe(200);
    }

    const limited = await request(student)
      .post("/api/questions/5/answer")
      .set("Cookie", "sid=student")
      .send({ answerText: "guess again" });

    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("AI_TUTOR_RATE_LIMITED");
    expect(limited.headers["retry-after"]).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    vi.unstubAllGlobals();
  });

  it("does not call Core for a written question with no model answer", async () => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: { questionType: "SHORT_TEXT", question: "Explain." },
      lesson: LESSON,
    });
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);

    const res = await request(student)
      .post("/api/questions/5/answer")
      .set("Cookie", "sid=student")
      .send({ answerText: "because" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      isCorrect: null,
      message: "Submitted. Your instructor will review this answer.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(createSubmissionWithNextAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        isCorrect: null,
        aiFeedback: { message: "Submitted. Your instructor will review this answer." },
      }),
    );
    vi.unstubAllGlobals();
  });

  it.each([
    [1, true, "Nice! That looks right."],
    [0, false, "Not quite. Try another angle."],
  ])("MCQ answer %i still auto-grades", async (answerOption, isCorrect, message) => {
    activityFindUnique.mockResolvedValue({
      id: 5,
      config: {
        questionType: "MCQ",
        options: { choices: ["a", "b"] },
        answer: { correctIndex: 1 },
      },
      lesson: LESSON,
    });

    const res = await request(student).post("/api/questions/5/answer").send({ answerOption });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ isCorrect, message });
    expect(createSubmissionWithNextAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ isCorrect, aiFeedback: { message } }),
    );
  });
});

describe("PATCH /activities/:activityId/submissions/:submissionId", () => {
  function existingSubmission(isCorrect, message) {
    submissionFindUnique.mockResolvedValue({
      id: 42,
      activityId: 5,
      userId: "student-1",
      isCorrect,
      aiFeedback: { message },
      activity: { lesson: LESSON },
    });
  }

  it("replaces stale feedback when the verdict changes (#2033)", async () => {
    existingSubmission(false, "Not quite. Try another angle.");

    const res = await request(instructor)
      .patch("/api/activities/5/submissions/42")
      .send({ isCorrect: true, score: 1 });

    expect(res.status).toBe(200);
    expect(submissionUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: {
        isCorrect: true,
        score: 1,
        aiFeedback: { message: "Marked correct by your instructor." },
      },
    });
    expect(res.body.aiFeedback).toEqual({ message: "Marked correct by your instructor." });
    expect(resyncSubmissionMetrics).toHaveBeenCalled();
  });

  it("grading a pending answer incorrect replaces the pending note", async () => {
    existingSubmission(null, "Submitted. Your instructor will review this answer.");

    const res = await request(instructor)
      .patch("/api/activities/5/submissions/42")
      .send({ isCorrect: false });

    expect(res.status).toBe(200);
    expect(res.body.aiFeedback).toEqual({ message: "Marked incorrect by your instructor." });
  });

  it("keeps feedback on a score-only or same-verdict edit", async () => {
    existingSubmission(true, "Nice! That looks right.");

    await request(instructor).patch("/api/activities/5/submissions/42").send({ score: 0.5 });
    await request(instructor)
      .patch("/api/activities/5/submissions/42")
      .send({ isCorrect: true, score: 1 });

    expect(submissionUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: 42 },
      data: { score: 0.5 },
    });
    expect(submissionUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: 42 },
      data: { isCorrect: true, score: 1 },
    });
  });
});
