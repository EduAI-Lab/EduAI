/**
 * QM's "Send to AI Tutor" opens one bank question by its Core id. Only Core's
 * HTTP layer is faked (global fetch), so the route, the service rules and the
 * client's 404 handling all run for real.
 */
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isCourseAdmin = vi.fn();
const courseFindUnique = vi.fn();

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual("../../src/middleware/auth.js");
  return {
    ...actual,
    isCourseAdmin: (...args) => isCourseAdmin(...args),
  };
});

// The live-Core course gate is covered elsewhere; this route does its own
// isCourseAdmin check, which is what these tests exercise.
vi.mock("../../src/middleware/liveCoursePrincipal.js", () => ({
  gateCourseById: () => (_req, _res, next) => next(),
}));

vi.mock("../../src/config/database.js", () => ({
  prisma: {
    courseOffering: { findUnique: (...args) => courseFindUnique(...args) },
  },
}));

const { default: courseRoutes } = await import("../../src/routes/courses.js");

function buildApp(user = { id: "instructor-1", role: "INSTRUCTOR" }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use("/api", courseRoutes);
  return app;
}

const coreQuestion = {
  id: "q1",
  courseId: "core-course-1",
  topicId: "core-t1",
  type: "MCQ",
  difficulty: "MEDIUM",
  content: "What does Big-O measure?",
  choices: [
    { letter: "A", text: "Growth rate" },
    { letter: "B", text: "Memory address" },
  ],
  answer: "A",
  selectAllThatApply: false,
  testable: true,
  secondaryTopics: [],
};

const topics = {
  topics: [
    {
      id: "core-t1",
      courseId: "core-course-1",
      name: "Complexity",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Fake Core: `question` is the body for GET /questions/:id, or a status number. */
function stubCore(question) {
  const fetchMock = vi.fn(async (url) => {
    if (String(url).includes("/topics")) return json(200, topics);
    if (typeof question === "number") return json(question, { error: "QUESTION_NOT_FOUND" });
    return json(200, question);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const path = "/api/courses/7/bank-questions/q1";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EDUAI_API_KEY", "test-service-key");
  isCourseAdmin.mockResolvedValue(true);
  courseFindUnique.mockResolvedValue({
    id: 7,
    coreOfferingId: "core-course-1",
    instructors: [{ userId: "instructor-1" }],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GET /api/courses/:courseId/bank-questions/:questionId", () => {
  it("returns the question in the list item shape, with its topic name", async () => {
    const fetchMock = stubCore(coreQuestion);

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      question: {
        id: "q1",
        content: "What does Big-O measure?",
        type: "MCQ",
        choices: coreQuestion.choices,
        answer: "A",
        topicId: "core-t1",
        topicName: "Complexity",
      },
    });
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/questions/q1"))).toBe(true);
  });

  it("hides another course's question as not found", async () => {
    stubCore({ ...coreQuestion, courseId: "core-course-2" });

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Question not found" });
  });

  it("treats a question that is not shared as not found", async () => {
    stubCore({ ...coreQuestion, testable: false });

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Question not found" });
  });

  it("turns Core's 404 into our 404, not an upstream failure", async () => {
    stubCore(404);

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Question not found" });
  });

  it("explains that a long-answer question cannot become an activity", async () => {
    stubCore({ ...coreQuestion, type: "LA", choices: null, answer: null });

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error:
        "Long-answer questions can't become AI Tutor activities yet. Pick a multiple-choice or short-answer question.",
    });
  });

  it("explains that a select-all-that-apply question cannot become an activity", async () => {
    stubCore({ ...coreQuestion, selectAllThatApply: true });

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error:
        "Select-all-that-apply questions can't become AI Tutor activities yet. Pick a question with one correct answer.",
    });
  });

  it("refuses a caller who does not administer the course, without asking Core", async () => {
    isCourseAdmin.mockResolvedValue(false);
    const fetchMock = stubCore(coreQuestion);

    const res = await request(buildApp()).get(path);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Not authorized for this course" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never sends a path-like question id to Core", async () => {
    const fetchMock = stubCore(coreQuestion);

    const res = await request(buildApp()).get(path.replace(/[^/]+$/, "q1%2F..%2Fsettings"));

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Question not found" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
