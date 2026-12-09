import express from "express";
import compression from "compression";
import http from "node:http";
import supertest from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { generate, access } = vi.hoisted(() => ({ generate: vi.fn(), access: vi.fn() }));
vi.mock("../../src/config/settings.js", () => ({
  config: {
    nodeEnv: "test",
    qmAiRateLimitMax: 100000,
    qmAiProviderCallLimit: 100000,
    qmGenerateDeadlineMs: 240000,
    qmGenerateProviderTimeoutMs: 120000,
  },
}));
vi.mock("../../src/middleware/auth.js", () => ({
  authenticateToken: (_req, _res, next) => next(),
}));
vi.mock("../../src/middleware/courseAccess.js", () => ({
  LEVELS: { ta: { rank: 2 } },
  resolveAccessForCourse: vi.fn(),
  resolveCourseAccessWithCourse: access,
  requireQmAuthoringOrLiveTa: (_req, _res, next) => next(),
}));
vi.mock("../../src/services/eduaiService.js", () => ({ default: { generateQuestions: generate } }));
vi.mock("../../src/services/questionMaterialContext.js", () => ({
  questionMaterialContext: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../src/services/courseListService.js", () => ({
  findCoursesByProjectedCode: vi.fn(),
  listCoursesForUser: vi.fn(),
}));
vi.mock("../../src/config/database.js", () => ({ prisma: {} }));
const router = (await import("../../src/routes/eduai.js")).default;
let caller = 0;
const app = express();
app.use(express.json());
app.use(compression());
app.use((req, _res, next) => {
  req.user = { id: `stream-test-${++caller}`, role: "ADMIN" };
  next();
});
app.use("/api/eduai", router);
const question = (index) => ({
  content: `Question ${index}`,
  type: "MCQ",
  difficulty: "medium",
  choices: [
    { letter: "A", text: "Yes" },
    { letter: "B", text: "No" },
    { letter: "C", text: "Only sometimes" },
    { letter: "D", text: "None of these" },
  ],
  answer: "A",
});
const parse = (response, callback) => {
  let text = "";
  response.setEncoding("utf8");
  response.on("data", (chunk) => {
    text += chunk;
  });
  response.on("end", () => callback(null, text));
};
beforeEach(() => {
  vi.clearAllMocks();
  generate.mockReset();
  access.mockResolvedValue({
    course: { id: 7, name: "Data 301", coreCourseId: "core-course" },
    access: { rank: 3 },
  });
});
describe("progressive generation HTTP", () => {
  it("streams ten complete MCQs with ordered progress and a completion event", async () => {
    let next = 0;
    generate.mockImplementation(async () => [question(++next)]);
    const response = await supertest(app)
      .post("/api/eduai/generate-questions")
      .send({
        courseId: 7,
        prompt: "loops",
        questionType: "MCQ",
        numQuestions: 10,
        streaming: true,
      })
      .buffer(true)
      .parse(parse);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/x-ndjson");
    expect(response.headers["cache-control"]).toContain("no-transform");
    const events = response.body.trim().split("\n").map(JSON.parse);
    expect(events[0]).toMatchObject({ type: "started", requested: 10 });
    expect(events.filter((event) => event.type === "question").map((event) => event.count)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );
    expect(events.at(-1)).toMatchObject({
      type: "complete",
      success: true,
      data: { count: 10, incomplete: false },
    });
    expect(generate).toHaveBeenCalledTimes(10);
    for (const [request] of generate.mock.calls) {
      expect(request.numQuestions).toBe(1);
      expect(request.timeoutMs).toBeLessThanOrEqual(120_000);
    }
  });
  it("keeps non-streaming ten-MCQ API requests compatible", async () => {
    let next = 0;
    generate.mockImplementation(async () => [question(++next)]);
    const response = await supertest(app)
      .post("/api/eduai/generate-questions")
      .send({ courseId: 7, prompt: "loops", questionType: "MCQ", numQuestions: 10 });
    expect(response.status).toBe(200);
    expect(response.body.data.questions).toHaveLength(10);
    expect(response.body.data.incomplete).toBe(false);
  });

  it.each([false, true])("allows explicit null topics (streaming: %s)", async (streaming) => {
    generate.mockResolvedValue([question(1)]);
    const request = supertest(app).post("/api/eduai/generate-questions").send({
      courseId: 7,
      prompt: "loops",
      questionType: "MCQ",
      numQuestions: 1,
      topicIds: null,
      mcqRequiredChoiceCount: 4.7,
      streaming,
    });
    const response = await (streaming ? request.buffer(true).parse(parse) : request);
    expect(response.status).toBe(200);
    const responseBody = streaming
      ? response.body.trim().split("\n").map(JSON.parse).at(-1)
      : response.body;
    expect(responseBody).toMatchObject({ success: true, data: { count: 1 } });
    expect(generate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ materialSources: [], mcqRequiredChoiceCount: 4 }),
    );
  });

  it.each([false, true])(
    "uses the shared difficulty default and preserves a supplied mix (streaming: %s)",
    async (streaming) => {
      const hard = { easy: 0, medium: 0, hard: 1 };
      for (const difficultyDistribution of [undefined, hard]) {
        generate.mockClear().mockResolvedValue([question(1)]);
        const request = supertest(app).post("/api/eduai/generate-questions").send({
          courseId: 7,
          prompt: "loops",
          numQuestions: 1,
          questionType: "MCQ",
          difficultyDistribution,
          streaming,
        });
        const response = await (streaming ? request.buffer(true).parse(parse) : request);
        expect(response.status).toBe(200);
        const defaultMix = streaming
          ? { easy: 0, medium: 1, hard: 0 }
          : { easy: 1, medium: 2, hard: 2 };
        expect(generate).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ difficultyDistribution: difficultyDistribution ?? defaultMix }),
        );
      }
    },
  );

  it("uses multiple difficulty levels for a default three-question streaming request", async () => {
    let next = 0;
    generate.mockImplementation(async () => [question(++next)]);
    const response = await supertest(app)
      .post("/api/eduai/generate-questions")
      .send({ courseId: 7, prompt: "loops", numQuestions: 3, questionType: "MCQ", streaming: true })
      .buffer(true)
      .parse(parse);
    expect(response.status).toBe(200);
    const requestedMix = generate.mock.calls.reduce(
      (mix, [draft]) => ({
        easy: mix.easy + draft.difficultyDistribution.easy,
        medium: mix.medium + draft.difficultyDistribution.medium,
        hard: mix.hard + draft.difficultyDistribution.hard,
      }),
      { easy: 0, medium: 0, hard: 0 },
    );
    expect(requestedMix).toEqual({ easy: 1, medium: 1, hard: 1 });
  });

  it("rejects an inaccessible course before opening a question stream", async () => {
    access.mockResolvedValue({ course: null, access: null });
    const response = await supertest(app).post("/api/eduai/generate-questions").send({
      courseId: 7,
      prompt: "loops",
      questionType: "MCQ",
      numQuestions: 10,
      streaming: true,
    });
    expect(response.status).toBe(404);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(["SA", "LA"])("streams five %s drafts with written answers", async (questionType) => {
    let next = 0;
    generate.mockImplementation(async () => [
      {
        ...question(++next),
        type: questionType,
        choices: null,
        answer: "The loop runs once for each item in the sequence.",
      },
    ]);
    const response = await supertest(app)
      .post("/api/eduai/generate-questions")
      .send({ courseId: 7, prompt: "loops", questionType, numQuestions: 5, streaming: true })
      .buffer(true)
      .parse(parse);
    expect(response.status).toBe(200);
    const events = response.body.trim().split("\n").map(JSON.parse);
    const drafts = events.filter((event) => event.type === "question");
    expect(drafts.map((event) => event.count)).toEqual([1, 2, 3, 4, 5]);
    for (const { question: draft } of drafts) {
      expect(draft).toMatchObject({
        type: questionType,
        choices: null,
        answer: "The loop runs once for each item in the sequence.",
      });
    }
    expect(events.at(-1)).toMatchObject({
      type: "complete",
      success: true,
      data: { count: 5, requested: 5, incomplete: false },
    });
  });

  it.each(["SA", "LA"])(
    "rejects six %s questions before access resolution or generation",
    async (questionType) => {
      const response = await supertest(app)
        .post("/api/eduai/generate-questions")
        .send({ courseId: 7, prompt: "loops", questionType, numQuestions: 6, streaming: true });
      expect(response.status).toBe(400);
      expect(access).not.toHaveBeenCalled();
      expect(generate).not.toHaveBeenCalled();
    },
  );
  it("delivers an HTTP question chunk before the remaining inference finishes", async () => {
    let release;
    generate.mockResolvedValueOnce([question(1)]).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const body = JSON.stringify({
        courseId: 7,
        prompt: "loops",
        questionType: "MCQ",
        numQuestions: 2,
        streaming: true,
      });
      const response = await new Promise((resolve, reject) => {
        const request = http.request(
          {
            host: "127.0.0.1",
            port: server.address().port,
            path: "/api/eduai/generate-questions",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Accept-Encoding": "gzip",
              "Content-Length": Buffer.byteLength(body),
            },
          },
          resolve,
        );
        request.on("error", reject);
        request.end(body);
      });
      expect(response.headers["content-encoding"]).toBeUndefined();
      let text = "";
      let released = false;
      const finished = new Promise((resolve, reject) => {
        response.setEncoding("utf8");
        response.on("error", reject);
        response.on("data", (chunk) => {
          text += chunk;
          if (!released && text.includes('"type":"question"')) {
            expect(text).not.toContain('"type":"complete"');
            released = true;
            release([question(2)]);
          }
        });
        response.on("end", resolve);
      });
      await finished;
      expect(released).toBe(true);
      expect(text).toContain('"type":"complete"');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
  it("aborts pending provider work when a streaming client disconnects", async () => {
    const started = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    generate.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled.resolve();
              reject(signal.reason);
            },
            { once: true },
          );
          started.resolve();
        }),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const body = JSON.stringify({
      courseId: 7,
      prompt: "loops",
      questionType: "MCQ",
      numQuestions: 1,
      streaming: true,
    });
    const request = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path: "/api/eduai/generate-questions",
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    });
    request.on("error", () => {});
    try {
      request.end(body);
      await started.promise;
      request.destroy();
      await cancelled.promise;
    } finally {
      request.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
  it("finishes with partial drafts when a later provider call is rate limited", async () => {
    generate
      .mockResolvedValueOnce([question(1)])
      .mockRejectedValue(Object.assign(new Error("Rate limit"), { statusCode: 429 }));
    const response = await supertest(app)
      .post("/api/eduai/generate-questions")
      .send({ courseId: 7, prompt: "loops", questionType: "MCQ", numQuestions: 5, streaming: true })
      .buffer(true)
      .parse(parse);
    const complete = response.body.trim().split("\n").map(JSON.parse).at(-1);
    expect(complete).toMatchObject({
      type: "complete",
      success: true,
      data: { count: 1, incomplete: true },
    });
    expect(complete.data.questions).toHaveLength(1);
  });
});
