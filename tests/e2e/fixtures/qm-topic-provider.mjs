/** Test-only fixture builder and deterministic OpenAI-compatible provider.
 * No application route is added. This process refuses non-test databases.
 */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";

const database = new URL(process.env.DATABASE_URL ?? "http://missing").pathname.slice(1);
if (process.env.NODE_ENV !== "test" || !/^(eduai|qm_topic_[a-z0-9_]+)_e2e$/.test(database)) {
  throw new Error(
    "The topic fixture server requires NODE_ENV=test and a dedicated *_e2e database.",
  );
}
const require = createRequire(resolve(process.cwd(), "package.json"));
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
const calls = [];
let progressiveCalls = 0;
let releaseProgressive;
function resetProgressive() {
  releaseProgressive?.();
  progressiveCalls = 0;
}
const json = (response, status, data) => {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
};
const server = createServer(async (request, response) => {
  try {
    let raw = "";
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > 200000) return json(response, 413, { error: "Test request too large" });
    }
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(request.url, "http://fixture.test");
    if (url.pathname === "/health") return json(response, 200, { ok: true });
    if (url.pathname === "/requests") return json(response, 200, calls);
    if (url.pathname === "/release-progressive" && request.method === "POST") {
      if (!releaseProgressive) return json(response, 409, { error: "No held completion" });
      releaseProgressive();
      return json(response, 200, { ok: true });
    }
    if (url.pathname === "/reset" && request.method === "POST") {
      resetProgressive();
      calls.length = 0;
      return json(response, 200, { ok: true });
    }
    if (url.pathname === "/fixture" && request.method === "POST") {
      const course = await prisma.course.findUnique({ where: { id: body.coreCourseId } });
      if (!course?.name.startsWith("QM topic E2E"))
        return json(response, 400, { error: "Expected this suite's disposable course" });
      const topics = {};
      for (const name of ["Trees", "Sorting", "Astronomy", "Empty"]) {
        topics[name] = await prisma.courseTopic.create({ data: { courseId: course.id, name } });
      }
      const files = {};
      for (const [name, text] of [
        [
          "Trees",
          "TREE_E2E_CANARY: a tree is an acyclic connected graph. Tree traversal visits vertices.",
        ],
        ["Sorting", "SORT_E2E_CANARY: mergesort recursively divides and merges sorted sequences."],
        ["Astronomy", "UNRELATED_E2E_CANARY: stars undergo nuclear fusion."],
      ]) {
        files[name] = await prisma.courseMaterial.create({
          data: {
            courseId: course.id,
            title: `${name}.txt`,
            mimeType: "text/plain",
            fileSize: text.length,
            checksum: randomUUID(),
            status: "READY",
            rawText: text,
            derivedTopics: { create: { topicId: topics[name].id } },
          },
        });
        await prisma.$executeRaw`INSERT INTO material_chunks (id, "materialId", "index", content, "createdAt") VALUES (${randomUUID()}, ${files[name].id}, 0, ${text}, NOW())`;
      }
      const provider = await prisma.aIProvider.upsert({
        where: { name: "vllm" },
        update: { isActive: true },
        create: {
          name: "vllm",
          displayName: "UBC",
          description: "Deterministic topic E2E provider",
          requiresApiKey: false,
        },
      });
      await prisma.aIModel.upsert({
        where: { providerId_modelId: { providerId: provider.id, modelId: "qm-topic-e2e" } },
        update: { isActive: true },
        create: {
          providerId: provider.id,
          modelId: "qm-topic-e2e",
          name: "QM topic E2E",
          description: "Fixture model",
          type: "CHAT",
          maxTokens: 32768,
          supportsTools: false,
          supportsImages: false,
          supportsStreaming: true,
        },
      });
      return json(response, 201, { topics, files });
    }
    if (url.pathname === "/v1/models")
      return json(response, 200, {
        object: "list",
        data: [{ id: "qm-topic-e2e", object: "model", owned_by: "test" }],
      });
    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      calls.push(body);
      const text = JSON.stringify(body.messages);
      let content = text.includes("TREE_E2E_CANARY")
        ? JSON.stringify([
            {
              type: "MCQ",
              content: "E2E grounded question: what defines a tree?",
              answer: "A",
              difficulty: "medium",
              reasoning_level: "factual",
              choices: [
                { letter: "A", text: "An acyclic connected graph" },
                { letter: "B", text: "Any graph with a cycle" },
                { letter: "C", text: "A collection of stars" },
                { letter: "D", text: "A sorting algorithm" },
              ],
            },
          ])
        : JSON.stringify({
            error: true,
            reason: "Expected selected-topic tree file passage was absent",
          });
      if (text.includes("GENERAL_GENERATION_E2E")) {
        content = JSON.stringify([
          {
            type: "MCQ",
            content: "General generation draft: what is two plus two?",
            choices: [
              { letter: "A", text: "4" },
              { letter: "B", text: "3" },
              { letter: "C", text: "5" },
              { letter: "D", text: "6" },
            ],
            answer: "A",
            difficulty: "medium",
            reasoning_level: "factual",
          },
        ]);
      }
      if (text.includes("TREE_E2E_CANARY") && text.includes("READABILITY_E2E")) {
        const readableQuestions = [
          {
            type: "SA",
            difficulty: "medium",
            reasoning_level: "factual",
            content:
              "Explain **this loop**.\n\n1. State the output.\n2. Explain each iteration.\n\n```python\nfor n in range(2):\n    print(n)\n```",
            answer:
              "The output is:\n\n```text\n0\n1\n```\n\n### Reasoning\n\n- `range(2)` starts at zero.\n- Each value is printed on its own line.",
          },
          {
            type: "SA",
            difficulty: "medium",
            reasoning_level: "factual",
            content: "Discard **this extra question**.",
            answer: "This answer must not be saved.",
          },
        ];
        const requested = Number(text.match(/(?:Generate|Write) exactly (\d+)/i)?.[1] ?? 2);
        const requestIndex =
          calls.filter((call) => JSON.stringify(call.messages).includes("READABILITY_E2E")).length -
          1;
        content = JSON.stringify(
          requested === 1 ? [readableQuestions[Math.min(requestIndex, 1)]] : readableQuestions,
        );
      }
      if (text.includes("TREE_E2E_CANARY") && text.includes("PROGRESSIVE_E2E")) {
        const index = ++progressiveCalls;
        const draft = JSON.parse(content)[0];
        draft.content = index === 1 ? "First progressive draft" : "Second progressive draft";
        content = JSON.stringify([draft]);
        if (index === 2) {
          await new Promise((resolve) => {
            const release = () => {
              releaseProgressive = undefined;
              response.off("close", release);
              resolve();
            };
            releaseProgressive = release;
            response.once("close", release);
          });
          if (response.destroyed) return;
        }
      }
      const base = {
        id: "topic-e2e",
        object: "chat.completion.chunk",
        created: 1,
        model: "qm-topic-e2e",
      };
      if (!body.stream)
        return json(response, 200, {
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        });
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        "data: " +
          JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
          }) +
          "\n\n",
      );
      response.write(
        "data: " +
          JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
          }) +
          "\n\n",
      );
      return response.end("data: [DONE]\n\n");
    }
    return json(response, 404, { error: "Unexpected test provider endpoint" });
  } catch (error) {
    console.error(error);
    return json(response, 500, { error: "Fixture request failed" });
  }
});
server.listen(
  Number(process.env.QM_TOPIC_FIXTURE_PORT ?? 19091),
  process.env.QM_TOPIC_FIXTURE_HOST ?? "127.0.0.1",
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () =>
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    }),
  );
