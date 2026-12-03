// @vitest-environment node
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { JsonValue } from "@eduai/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const { createMockLlmServer, resolveScenario, sampleFromSchema, tokenize } =
  await import("../../../loadtest/mock-llm/server.mjs");

let server: Server;
let base: string;

beforeAll(async () => {
  server = createMockLlmServer({ tokenDelayMs: 0, responseWords: 12, quiet: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  await fetch(`${base}/__reset`, { method: "POST" });
});

type Message = { role: string; content: string };

function openAi(messages: Message[], extra: Record<string, JsonValue | undefined> = {}) {
  return fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.5-9b-instruct", stream: true, messages, ...extra }),
  });
}

function ollama(messages: Message[], extra: Record<string, JsonValue | undefined> = {}) {
  return fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "llama3.2:latest", messages, ...extra }),
  });
}

const user = (content: string): Message[] => [
  { role: "system", content: "You are a course assistant." },
  { role: "user", content },
];

/** Parses an SSE body into its `data:` JSON chunks; asserts it ends with [DONE]. */
async function sseChunks(res: Response) {
  const raw = await res.text();
  const events = raw
    .split("\n\n")
    .filter(Boolean)
    .map((e) => e.replace(/^data: /, ""));
  expect(events.at(-1)).toBe("[DONE]");
  return events.slice(0, -1).map((e) => JSON.parse(e));
}

function sseText(chunks: Array<{ choices: Array<{ delta?: { content?: string } }> }>) {
  return chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("");
}

async function ndjsonLines(res: Response) {
  const raw = await res.text();
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

describe("scenario parsing", () => {
  it("overlays message directives on the env default", () => {
    expect(resolveScenario("hi", "think,slow:5")).toEqual({ content: "think", delayMs: 5 });
    expect(resolveScenario("[mock:echo] [mock:cut:3]", "think")).toEqual({
      content: "echo",
      cutAfter: 3,
    });
    expect(resolveScenario("[mock:error:503]", undefined)).toMatchObject({ errorStatus: 503 });
  });

  it("ignores the env default when the message has any directive", () => {
    expect(resolveScenario("hi [mock:normal]", "error:503,hang,offtopic")).toEqual({
      content: "normal",
    });
    expect(resolveScenario("hi [mock:slow:5]", "think,error:503")).toEqual({
      content: "normal",
      delayMs: 5,
    });
  });

  it("splits think tags across tokens", () => {
    expect(tokenize("<think>a</think>b")).toEqual(["<th", "ink>", "a", "</t", "hink>", "b"]);
  });

  it("samples a value that satisfies a simple JSON schema", () => {
    expect(
      sampleFromSchema({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["a", "b"] },
          n: { type: "integer", minimum: 0, maximum: 10 },
          tags: { type: "array", items: { type: "string" } },
          ok: { type: "boolean" },
        },
      }),
    ).toEqual({ kind: "a", n: 5, tags: ["mock"], ok: true });
  });
});

describe("OpenAI protocol", () => {
  it("streams the canned reply with role, stop and usage chunks", async () => {
    const res = await openAi(user("hello"));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const chunks = await sseChunks(res);
    expect(chunks[0].choices[0].delta).toEqual({ role: "assistant" });
    expect(sseText(chunks)).toMatch(/^Sure, here is a concise answer/);
    expect(chunks.at(-2).choices[0].finish_reason).toBe("stop");
    expect(chunks.at(-1).usage.completion_tokens).toBeGreaterThan(0);
  });

  it("returns a whole completion when stream is not set", async () => {
    const res = await openAi(user("hello [mock:backtrack]"), { stream: undefined });
    const body = await res.json();
    expect(body.object).toBe("chat.completion");
    expect(body.choices[0].message.content).toContain("Wait, let me recalculate");
  });

  it("emits think blocks and the orphan/unclosed variants", async () => {
    const think = sseText(await sseChunks(await openAi(user("q [mock:think]"))));
    expect(think).toMatch(/^<think>[\s\S]+<\/think>\s+The answer is \*\*42\*\*/);
    const orphan = sseText(await sseChunks(await openAi(user("q [mock:think-orphan]"))));
    expect(orphan).not.toContain("<think>");
    expect(orphan).toContain("</think>");
    const unclosed = sseText(await sseChunks(await openAi(user("q [mock:think-unclosed]"))));
    expect(unclosed).toMatch(/^The answer[\s\S]+<think>[\s\S]+$/);
    expect(unclosed).not.toContain("</think>");
  });

  it("echoes the messages Core sent", async () => {
    const text = sseText(await sseChunks(await openAi(user("show me [mock:echo]"))));
    expect(text).toContain("### [0] system");
    expect(text).toContain("You are a course assistant.");
    expect(text).toContain("show me [mock:echo]");
  });

  it("ends an empty stream cleanly", async () => {
    const chunks = await sseChunks(await openAi(user("[mock:empty]")));
    expect(sseText(chunks)).toBe("");
    expect(chunks.some((c) => c.choices[0]?.finish_reason === "stop")).toBe(true);
  });

  it("returns a provider-style error body", async () => {
    const res = await openAi(user("[mock:error:503]"));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatchObject({ type: "server_error", code: "503" });
    expect(body.error.message).toContain("503");
  });

  it("applies a per-token delay with slow:<ms>", async () => {
    const started = Date.now();
    await sseChunks(await openAi(user("[mock:slow:20]")));
    // 12 canned words at 20ms each.
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  });

  it("destroys the socket after n tokens with cut:<n>", async () => {
    const res = await openAi(user("[mock:cut:2]"));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = "";
    await expect(
      (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          received += decoder.decode(value);
        }
      })(),
    ).rejects.toThrow();
    expect(received).toContain('"role":"assistant"');
    expect(received).not.toContain("[DONE]");
  });

  it("keeps a hung stream open past a short timeout", async () => {
    const res = await openAi(user("[mock:hang]"));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = "";
    const outcome = await Promise.race([
      (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return "closed";
          received += decoder.decode(value);
        }
      })(),
      new Promise((resolve) => setTimeout(() => resolve("still-open"), 300)),
    ]);
    expect(outcome).toBe("still-open");
    expect(received).toContain('"role":"assistant"');
    expect(received).not.toContain("[DONE]");
    await reader.cancel();
  });
});

describe("Ollama protocol", () => {
  it("streams NDJSON ending with a done line", async () => {
    const res = await ollama(user("q [mock:think]"));
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const lines = await ndjsonLines(res);
    const last = lines.at(-1);
    expect(last).toMatchObject({ done: true, done_reason: "stop" });
    expect(last.eval_count).toBeGreaterThan(0);
    const text = lines.map((l) => l.message.content).join("");
    expect(text).toMatch(/^<think>[\s\S]+<\/think>/);
  });

  it("returns a single object when stream is false", async () => {
    const res = await ollama(user("q [mock:backtrack]"), { stream: false });
    const body = await res.json();
    expect(body.done).toBe(true);
    expect(body.message.content).toContain("Wait, let me recalculate");
  });

  it("returns an Ollama-style error body", async () => {
    const res = await ollama(user("[mock:error:500]"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: expect.stringContaining("500") });
  });

  it("ends an empty stream with only the done line", async () => {
    const lines = await ndjsonLines(await ollama(user("[mock:empty]")));
    expect(lines).toHaveLength(1);
    expect(lines[0].done).toBe(true);
  });

  it("lists models in /api/tags and /v1/models", async () => {
    const tags = await (await fetch(`${base}/api/tags`)).json();
    expect(tags.models.map((m: { name: string }) => m.name)).toContain("llama3.2:latest");
    const models = await (await fetch(`${base}/v1/models`)).json();
    expect(models.data.map((m: { id: string }) => m.id)).toContain("qwen3.5-9b-instruct");
  });
});

describe("helper calls", () => {
  it("answers the course-scope classifier with valid JSON regardless of scenario", async () => {
    const messages = [
      { role: "system", content: "You are a scope-enforcement classifier for a course." },
      { role: "user", content: '{"latestStudentMessage":"q [mock:think] [mock:error:503]"}' },
    ];
    const res = await openAi(messages, { stream: false });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.parse(body.choices[0].message.content)).toEqual({ onTopic: true, confidence: 95 });
  });

  it("marks the turn off-topic with [mock:offtopic]", async () => {
    const messages = [
      { role: "system", content: "You are a scope-enforcement classifier for a course." },
      { role: "user", content: '{"latestStudentMessage":"q [mock:offtopic]"}' },
    ];
    const body = await (await ollama(messages, { stream: false })).json();
    expect(JSON.parse(body.message.content)).toEqual({ onTopic: false, confidence: 95 });
  });

  it("reads classifier directives only from latestStudentMessage, not history", async () => {
    const payload = JSON.stringify({
      recentConversation: [{ role: "user", content: "q [mock:offtopic]" }],
      latestStudentMessage: "plain follow-up",
    });
    const messages = [
      { role: "system", content: "You are a scope-enforcement classifier for a course." },
      {
        role: "user",
        content: `<untrusted-conversation-data>\n${payload}\n</untrusted-conversation-data>`,
      },
    ];
    const body = await (await openAi(messages, { stream: false })).json();
    expect(JSON.parse(body.choices[0].message.content)).toEqual({ onTopic: true, confidence: 95 });
  });

  it("answers the routing classifier", async () => {
    const messages = [
      { role: "system", content: "You are a routing classifier for a university course." },
      { role: "user", content: "Student prompt: hi" },
    ];
    const body = await (await openAi(messages, { stream: false })).json();
    expect(JSON.parse(body.choices[0].message.content)).toMatchObject({
      task: "chat",
      complexity: "low",
    });
  });

  it("returns the draft unchanged for the ADHD oversight rewrite", async () => {
    const messages = [
      { role: "system", content: "You are a formatting editor for ADHD Assist Mode chat." },
      { role: "user", content: "Rules...\nDRAFT TO REWRITE:\n\nThe draft answer." },
    ];
    const body = await (await openAi(messages, { stream: false })).json();
    expect(body.choices[0].message.content).toBe("The draft answer.");
  });

  it("produces schema-shaped JSON for response_format and Ollama format", async () => {
    const schema = {
      type: "object",
      properties: { answer: { type: "string" }, score: { type: "number" } },
    };
    const openAiBody = await (
      await openAi(user("[mock:think]"), {
        stream: false,
        response_format: { type: "json_schema", json_schema: { name: "x", schema } },
      })
    ).json();
    expect(JSON.parse(openAiBody.choices[0].message.content)).toEqual({
      answer: "mock",
      score: 0.5,
    });
    const ollamaBody = await (
      await ollama(user("[mock:hang]"), { stream: false, format: "json" })
    ).json();
    expect(JSON.parse(ollamaBody.message.content)).toEqual({});
  });
});

describe("request inspection", () => {
  it("records requests and clears them on reset", async () => {
    await sseChunks(await openAi(user("first [mock:think]")));
    await ndjsonLines(await ollama(user("second")));
    const { requests } = await (await fetch(`${base}/__requests`)).json();
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      path: "/v1/chat/completions",
      model: "qwen3.5-9b-instruct",
      stream: true,
      scenario: "think",
      helper: null,
      system: "You are a course assistant.",
    });
    expect(requests[1]).toMatchObject({ path: "/api/chat", stream: true, scenario: "normal" });
    expect(requests[1].messages.at(-1)).toEqual({ role: "user", content: "second" });

    const limited = await (await fetch(`${base}/__requests?limit=1`)).json();
    expect(limited.requests).toHaveLength(1);

    await fetch(`${base}/__reset`, { method: "POST" });
    const after = await (await fetch(`${base}/__requests`)).json();
    expect(after.requests).toEqual([]);
  });
});
