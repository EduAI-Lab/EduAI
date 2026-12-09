/** Real Express route + QM database + Core HTTP client + completion payload.
 * Only caller authentication and the external Core HTTP server are substituted.
 * The Core SQL side is exercised separately by topic-material-context.integration.test.ts.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

const caller = vi.hoisted(() => ({ id: "", role: "ADMIN" }));
vi.mock("../../src/middleware/auth.js", async (original) => ({
  ...(await original()),
  authenticateToken: (req, _res, next) => {
    req.user = caller;
    next();
  },
}));

const describeDb = process.env.TEST_DATABASE_URL ? describe : describe.skip;
describeDb("selected-topic question generation across the Core HTTP boundary", () => {
  let server, app, prisma, course, other, a, b, empty, foreign;
  let calls = [],
    denyContext = false;
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://core.test");
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : null;
      calls.push({
        path: url.pathname,
        search: url.search,
        headers: req.headers,
        body,
      });
      res.setHeader("Content-Type", "application/json");
      if (url.pathname.endsWith("/topic-material-context")) {
        if (denyContext) {
          res.writeHead(403);
          return res.end(JSON.stringify({ error: "Forbidden" }));
        }
        const ids = body.topicIds;
        if (ids.includes("core-empty")) {
          res.writeHead(422);
          return res.end(JSON.stringify({ error: "SELECTED_TOPICS_HAVE_NO_USABLE_FILES" }));
        }
        return res.end(
          JSON.stringify({
            sources: ids.map((id) => ({
              id: `file-${id}`,
              title: `${id}.txt`,
              topicIds: [id],
              text:
                id === "core-a"
                  ? "PRIMARY_FILE_CANARY: trees are acyclic graphs."
                  : "SECONDARY_FILE_CANARY: mergesort uses divide and conquer.",
            })),
          }),
        );
      }
      if (url.pathname === "/api/completion") {
        return res.end(
          JSON.stringify({
            content: JSON.stringify([
              {
                type: "SA",
                content: "What is a tree?",
                answer: "An acyclic connected graph",
                difficulty: "easy",
                reasoning_level: "factual",
              },
            ]),
          }),
        );
      }
      if (url.pathname.startsWith("/api/courses/")) {
        return res.end(
          JSON.stringify({
            id: "core-course",
            code: "TEST 101",
            name: "Topic files",
            department: "COSC",
          }),
        );
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: "Unexpected test request" }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const coreUrl = `http://127.0.0.1:${server.address().port}`;
    vi.stubEnv("CORE_URL", coreUrl);
    vi.stubEnv("EDUAI_API_URL", coreUrl);
    vi.stubEnv("EDUAI_API_KEY", "test-service-key");
    ({ prisma } = await import("../../src/config/database.js"));
    ({ default: app } = await import("../../src/app.js"));
    caller.id = `topic-integration-${randomUUID()}`;
    await prisma.user.create({
      data: { id: caller.id, name: "Topic integration", email: `${caller.id}@test.ubc.ca` },
    });
    course = await prisma.course.create({
      data: { userId: caller.id, coreCourseId: "core-course" },
    });
    other = await prisma.course.create({
      data: { userId: caller.id, coreCourseId: "foreign-core-course" },
    });
    const topic = (name, courseId, coreTopicId) =>
      prisma.topics.create({ data: { id: randomUUID(), name, courseId, coreTopicId } });
    a = await topic("Trees", course.id, "core-a");
    b = await topic("Sorting", course.id, "core-b");
    empty = await topic("No files", course.id, "core-empty");
    foreign = await topic("Foreign", other.id, "core-foreign");
  });
  beforeEach(() => {
    calls = [];
    denyContext = false;
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.course.deleteMany({
        where: { id: { in: [course?.id, other?.id].filter(Boolean) } },
      });
      if (caller.id) await prisma.user.deleteMany({ where: { id: caller.id } });
      await prisma.$disconnect();
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
  });
  const generate = (topicIds, streaming = false) =>
    request(app)
      .post("/api/eduai/generate-questions")
      .set("Cookie", "session=integration-caller")
      .set("Sec-Fetch-Site", "same-origin")
      .send({
        courseId: course.id,
        topicIds,
        streaming,
        prompt: "Generate a short answer question",
        model: "vllm:test-model",
        numQuestions: 1,
      });

  it("maps local topic IDs, retrieves with the caller cookie, and grounds the real completion payload", async () => {
    const response = await generate([a.id]);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const contextCalls = calls.filter((call) => call.path.endsWith("/topic-material-context"));
    expect(contextCalls).toHaveLength(1);
    expect(contextCalls[0].body.topicIds).toEqual(["core-a"]);
    expect(contextCalls[0].search).toBe("");
    expect(contextCalls[0].headers.cookie).toBe("session=integration-caller");
    expect(contextCalls[0].headers.authorization).toBe("Bearer test-service-key");
    const payload = calls.find((call) => call.path === "/api/completion").body;
    expect(JSON.stringify(payload.messages)).toContain("PRIMARY_FILE_CANARY");
    expect(JSON.stringify(payload.messages)).not.toContain("SECONDARY_FILE_CANARY");
    expect(payload.systemPrompt).toContain(
      "grounded in the supplied selected-topic course file passages",
    );
    expect(response.body.data.sources).toEqual([
      { id: "file-core-a", title: "core-a.txt", topicIds: ["core-a"] },
    ]);
    expect(response.body.data.questions).toHaveLength(1);
  });
  it("includes secondary-topic content, deduplicating repeated selected topic IDs", async () => {
    expect((await generate([a.id, b.id, a.id])).status).toBe(200);
    const contextCall = calls.find((call) => call.path.endsWith("/topic-material-context"));
    expect(contextCall.body.topicIds.sort()).toEqual(["core-a", "core-b"]);
    const payload = JSON.stringify(calls.find((call) => call.path === "/api/completion").body);
    expect(payload).toContain("PRIMARY_FILE_CANARY");
    expect(payload).toContain("SECONDARY_FILE_CANARY");
  });
  it("rejects another course's topic before retrieving content or calling the provider", async () => {
    const response = await generate([foreign.id]);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("INVALID_SELECTED_TOPICS");
    expect(calls.some((call) => /topic-material-context|completion/.test(call.path))).toBe(false);
  });
  it("returns an actionable error and makes no completion call when a topic has no files", async () => {
    const response = await generate([a.id, empty.id]);
    expect(response.status).toBe(422);
    expect(response.body.code).toBe("SELECTED_TOPICS_HAVE_NO_USABLE_FILES");
    expect(calls.some((call) => call.path === "/api/completion")).toBe(false);
  });
  it.each([false, true])(
    "returns 403 without a service-key retry or model call (streaming: %s)",
    async (streaming) => {
      denyContext = true;
      const response = await generate([a.id], streaming);
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ success: false, code: "QM_TOPIC_CONTEXT_FORBIDDEN" });
      const contextCalls = calls.filter((call) => call.path.endsWith("/topic-material-context"));
      expect(contextCalls).toHaveLength(1);
      expect(contextCalls[0].headers.cookie).toBe("session=integration-caller");
      expect(contextCalls[0].headers.authorization).toBe("Bearer test-service-key");
      expect(calls.some((call) => call.path === "/api/completion")).toBe(false);
    },
  );
});
