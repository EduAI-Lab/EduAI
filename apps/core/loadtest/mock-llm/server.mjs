/**
 * Scripted mock OpenAI/Ollama-compatible inference server.
 *
 * Stands in for vLLM and Ollama for the load-test harness and for local dev
 * (reproducing chatbot edge cases without a real model). Zero dependencies —
 * plain `node:http` — so it never needs `npm install`. See README.md here.
 *
 * Endpoints:
 *   POST /v1/chat/completions   OpenAI-style, streaming (SSE) + non-streaming
 *   GET  /v1/models             OpenAI-style model list
 *   POST /api/chat              Ollama-native chat, streaming (NDJSON) + non-streaming
 *   GET  /api/tags              Ollama-native model list
 *   POST /api/embed             Ollama-native embeddings (fixed-length fake vectors)
 *   GET  /healthz               liveness check
 *   GET  /__requests            last N chat requests (?limit=)
 *   POST /__reset               clears the request log
 *
 * Scenarios: a `[mock:<name>]` directive in the latest user message, or the
 * MOCK_SCENARIO default (comma-separated, same syntax without brackets), used only
 * when the message has no directive.
 *
 * Env:
 *   MOCK_LLM_PORT          default 8801
 *   HOST                   default 127.0.0.1
 *   MOCK_TOKEN_DELAY_MS    per-chunk delay, default 15 (~65 tok/s, mid-range for a 7B model)
 *   MOCK_RESPONSE_WORDS    words in the canned reply, default 60
 *   MOCK_EMBED_DIM         default 1024 (must match EMBEDDING_DIMENSION)
 *   MOCK_SCENARIO          default scenario, default "normal"
 *   MOCK_MODELS            extra comma-separated model ids for /v1/models and /api/tags
 *   MOCK_REQUEST_LOG_SIZE  requests kept for /__requests, default 50
 */
import fs from "node:fs";
import http from "node:http";
import { pathToFileURL } from "node:url";

const CANNED_WORDS = (
  "Sure, here is a concise answer based on the course material we discussed. " +
  "The key idea is to break the problem into smaller steps, verify each one, " +
  "and check your assumptions before moving on. Let me know if you would like " +
  "a worked example or a different explanation style."
).split(" ");

/** Model ids local dev and the seeds expect (vLLM catalog + common Ollama tags). */
const DEFAULT_MODELS = [
  "qwen2.5-7b-instruct",
  "qwen2.5-32b-instruct",
  "qwen3.5-2b-instruct",
  "qwen3.5-9b-instruct",
  "qwen3.8-27b-instruct",
  "qwen2.5:3b",
  "llama3.2:latest",
  "llama3.1:8b",
  "qwen2.5:7b",
  "qwen3:4b",
  "gemma3:4b",
  "mxbai-embed-large:latest",
];

const CONTENT_SCENARIOS = new Set([
  "normal",
  "think",
  "think-orphan",
  "think-unclosed",
  "backtrack",
  "echo",
  "empty",
]);

export const SCENARIO_NAMES = [
  ...CONTENT_SCENARIOS,
  "slow:<ms>",
  "hang",
  "cut:<n>",
  "error:<status>",
  "offtopic",
];

const DIRECTIVE_RE = /\[mock:([a-z-]+)(?::([^\]\s]+))?\]/gi;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cannedReply(nWords) {
  const words = [];
  for (let i = 0; i < nWords; i++) words.push(CANNED_WORDS[i % CANNED_WORDS.length]);
  return words.join(" ");
}

/** Applies one `name[:arg]` directive to a scenario object; unknown names are ignored. */
function applyDirective(scenario, name, arg) {
  const key = name.toLowerCase();
  if (CONTENT_SCENARIOS.has(key)) scenario.content = key;
  else if (key === "slow") scenario.delayMs = Math.max(0, Number(arg) || 0);
  else if (key === "hang") scenario.hang = true;
  else if (key === "cut") scenario.cutAfter = Math.max(0, Math.floor(Number(arg) || 0));
  else if (key === "error") scenario.errorStatus = Number(arg) || 500;
  else if (key === "offtopic") scenario.offtopic = true;
}

export function parseScenarioSpec(spec) {
  const scenario = { content: "normal" };
  for (const part of String(spec || "").split(",")) {
    const [name, ...rest] = part.trim().split(":");
    if (name) applyDirective(scenario, name, rest.join(":"));
  }
  return scenario;
}

/** The `[mock:…]` directives in `text`, or the default scenario when there are none. */
export function resolveScenario(text, defaultSpec) {
  const matches = [...String(text || "").matchAll(DIRECTIVE_RE)];
  if (!matches.length) return parseScenarioSpec(defaultSpec);
  const scenario = { content: "normal" };
  for (const match of matches) applyDirective(scenario, match[1], match[2]);
  return scenario;
}

function describeScenario(s) {
  const parts = [s.content];
  if (s.delayMs !== undefined) parts.push(`slow:${s.delayMs}`);
  if (s.hang) parts.push("hang");
  if (s.cutAfter !== undefined) parts.push(`cut:${s.cutAfter}`);
  if (s.errorStatus !== undefined) parts.push(`error:${s.errorStatus}`);
  if (s.offtopic) parts.push("offtopic");
  return parts.join(",");
}

/** Text of an OpenAI or Ollama message (string, or an array of content parts). */
function messageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.type === "text") return part.text ?? "";
        if (part?.type === "image_url" || part?.type === "image") return "[image]";
        return `[${part?.type ?? "part"}]`;
      })
      .join("");
  }
  return content === null || content === undefined ? "" : JSON.stringify(content);
}

function normalizeMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => {
    const out = { role: m?.role ?? "unknown", content: messageText(m) };
    if (Array.isArray(m?.images) && m.images.length) out.images = m.images.length;
    if (m?.tool_calls) out.toolCalls = m.tool_calls.length;
    return out;
  });
}

function latestUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i].content;
  }
  return "";
}

function systemText(messages) {
  return messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
}

const isScopeClassifier = (messages) =>
  systemText(messages).includes("scope-enforcement classifier");

/** Text to read directives from; the scope classifier's history would otherwise leak old ones. */
function directiveText(messages) {
  const text = latestUserText(messages);
  if (!isScopeClassifier(messages)) return text;
  try {
    const payload = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    if (typeof payload?.latestStudentMessage === "string") return payload.latestStudentMessage;
  } catch {
    // Not the expected JSON payload; fall back to the raw text.
  }
  return text;
}

/** Splits text into stream tokens; think tags are split in half to exercise partial-tag handling. */
export function tokenize(text) {
  const tokens = [];
  for (const piece of text.split(/(<\/?think>)/)) {
    if (!piece) continue;
    if (piece === "<think>" || piece === "</think>") {
      tokens.push(piece.slice(0, 3), piece.slice(3));
    } else {
      tokens.push(...(piece.match(/\s*\S+\s*|\s+/g) ?? []));
    }
  }
  return tokens;
}

const THINK_REASONING =
  "The student is asking a course question. Let me work through it step by step: " +
  "six times seven is forty-two, so the answer should be 42. ";
const THINK_ANSWER = "The answer is **42**. Six groups of seven make forty-two.";

function echoReply(req) {
  const fence = "~~~~";
  const lines = [
    "**Mock echo** of the request Core sent.",
    "",
    `- path: \`${req.path}\``,
    `- model: \`${req.model}\``,
    `- stream: ${req.stream}`,
    `- messages: ${req.messages.length}`,
  ];
  if (req.responseFormat) lines.push(`- response format: \`${req.responseFormat}\``);
  if (req.tools) lines.push(`- tools: ${req.tools.join(", ")}`);
  req.messages.forEach((m, i) => {
    lines.push("", `### [${i}] ${m.role}`, fence, m.content, fence);
  });
  return lines.join("\n");
}

function contentFor(scenario, req, responseWords) {
  switch (scenario.content) {
    case "think":
      return `<think>${THINK_REASONING}</think>\n\n${THINK_ANSWER}`;
    case "think-orphan":
      return `${THINK_REASONING}</think>\n\n${THINK_ANSWER}`;
    case "think-unclosed":
      return `${THINK_ANSWER}\n\n<think>${THINK_REASONING}`;
    case "backtrack":
      return (
        "Six times seven is 48. Wait, let me recalculate that. " +
        "Actually, six times seven is 42, so the correct answer is **42**."
      );
    case "echo":
      return echoReply(req);
    case "empty":
      return "";
    default:
      return cannedReply(responseWords);
  }
}

/** Builds a value matching a JSON schema (enough for Core's structured-output calls). */
export function sampleFromSchema(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 8) return null;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  const alt = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(alt) && alt.length) {
    return sampleFromSchema(alt.find((s) => s?.type !== "null") ?? alt[0], depth + 1);
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length) {
    return Object.assign({}, ...schema.allOf.map((s) => sampleFromSchema(s, depth + 1)));
  }
  const type = Array.isArray(schema.type)
    ? (schema.type.find((t) => t !== "null") ?? "null")
    : schema.type;
  switch (type) {
    case "object":
    case undefined: {
      if (type === undefined && !schema.properties) return null;
      const out = {};
      for (const [key, sub] of Object.entries(schema.properties ?? {})) {
        out[key] = sampleFromSchema(sub, depth + 1);
      }
      return out;
    }
    case "array": {
      const n = Math.max(1, schema.minItems ?? 1);
      return Array.from({ length: n }, () => sampleFromSchema(schema.items ?? {}, depth + 1));
    }
    case "string":
      return "x".repeat(Math.max(4, schema.minLength ?? 0)).replace(/^xxxx/, "mock");
    case "integer":
    case "number": {
      const min = schema.minimum ?? schema.exclusiveMinimum ?? 0;
      const max = schema.maximum ?? schema.exclusiveMaximum ?? Math.max(min, 1);
      const mid = (min + max) / 2;
      return type === "integer" ? Math.round(mid) : mid;
    }
    case "boolean":
      return true;
    default:
      return null;
  }
}

/**
 * Recognizes Core's helper calls (classifiers, oversight, structured output) and
 * returns their reply text. Helpers ignore the user's delivery scenario so a
 * `think`/`error` turn doesn't break the classifier instead of the answer.
 */
function helperReply(req, scenario) {
  const system = systemText(req.messages);
  const user = latestUserText(req.messages);
  if (isScopeClassifier(req.messages)) {
    return {
      helper: "course-scope-classifier",
      text: JSON.stringify({ onTopic: !scenario.offtopic, confidence: 95 }),
    };
  }
  if (system.includes("routing classifier")) {
    return {
      helper: "routing-classifier",
      text: JSON.stringify({ task: "chat", complexity: "low", confidence: 90 }),
    };
  }
  if (system.includes("formatting editor for ADHD Assist")) {
    const marker = "DRAFT TO REWRITE:";
    const at = user.lastIndexOf(marker);
    return {
      helper: "adhd-oversight",
      text: at === -1 ? user : user.slice(at + marker.length).trim(),
    };
  }
  if (req.jsonSchema) {
    return { helper: "json-schema", text: JSON.stringify(sampleFromSchema(req.jsonSchema)) };
  }
  if (req.responseFormat === "json") {
    return { helper: "json", text: "{}" };
  }
  return null;
}

function openAiRequestInfo(body) {
  const messages = normalizeMessages(body.messages);
  const rf = body.response_format;
  return {
    protocol: "openai",
    model: body.model || "mock-model",
    stream: body.stream === true,
    messages,
    responseFormat:
      rf?.type === "json_schema" ? "json_schema" : rf?.type === "json_object" ? "json" : null,
    jsonSchema: rf?.type === "json_schema" ? (rf.json_schema?.schema ?? {}) : null,
    tools: Array.isArray(body.tools) ? body.tools.map((t) => t?.function?.name ?? "?") : null,
  };
}

function ollamaRequestInfo(body) {
  const messages = normalizeMessages(body.messages);
  const format = body.format;
  const isSchema = format && typeof format === "object";
  return {
    protocol: "ollama",
    model: body.model || "mock-model",
    stream: body.stream !== false,
    messages,
    responseFormat: isSchema ? "json_schema" : format === "json" ? "json" : null,
    jsonSchema: isSchema ? format : null,
    tools: Array.isArray(body.tools) ? body.tools.map((t) => t?.function?.name ?? "?") : null,
  };
}

function writeError(res, protocol, status) {
  res.writeHead(status, { "Content-Type": "application/json" });
  const message = `Mock provider error (scripted status ${status})`;
  if (protocol === "ollama") {
    res.end(JSON.stringify({ error: message }));
    return;
  }
  res.end(
    JSON.stringify({
      error: {
        message,
        type: status >= 500 ? "server_error" : "invalid_request_error",
        code: status === 429 ? "rate_limit_exceeded" : String(status),
        param: null,
      },
    }),
  );
}

const usage = (n) => ({ prompt_tokens: 50, completion_tokens: n, total_tokens: 50 + n });
const stamp = () => new Date().toISOString();
const stats = (n) => ({
  total_duration: 1_000_000 * (n + 1),
  load_duration: 1_000_000,
  prompt_eval_count: 50,
  prompt_eval_duration: 1_000_000,
  eval_count: n,
  eval_duration: 1_000_000 * n,
});

/** Protocol-specific framing for one reply: headers, per-token chunk, and final frames. */
function openAiFraming(info) {
  const id = `chatcmpl-mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = Math.floor(Date.now() / 1000);
  const base = { id, object: "chat.completion.chunk", created, model: info.model };
  return {
    streamHeaders: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
    start: () =>
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}\n\n`,
    token: (t) =>
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })}\n\n`,
    end: (n) =>
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ ...base, choices: [], usage: usage(n) })}\n\n` +
      "data: [DONE]\n\n",
    whole: (text, n) => ({
      id,
      object: "chat.completion",
      created,
      model: info.model,
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: usage(n),
    }),
  };
}

function ollamaFraming(info) {
  return {
    streamHeaders: { "Content-Type": "application/x-ndjson" },
    start: () => "",
    token: (t) =>
      `${JSON.stringify({ model: info.model, created_at: stamp(), message: { role: "assistant", content: t }, done: false })}\n`,
    end: (n) =>
      `${JSON.stringify({ model: info.model, created_at: stamp(), message: { role: "assistant", content: "" }, done: true, done_reason: "stop", ...stats(n) })}\n`,
    whole: (text, n) => ({
      model: info.model,
      created_at: stamp(),
      message: { role: "assistant", content: text },
      done: true,
      done_reason: "stop",
      ...stats(n),
    }),
  };
}

export function createMockLlmServer(options = {}) {
  const env = process.env;
  const config = {
    tokenDelayMs: Number(options.tokenDelayMs ?? env.MOCK_TOKEN_DELAY_MS ?? 15),
    responseWords: Number(options.responseWords ?? env.MOCK_RESPONSE_WORDS ?? 60),
    embedDim: Number(options.embedDim ?? env.MOCK_EMBED_DIM ?? 1024),
    defaultScenario: options.defaultScenario ?? env.MOCK_SCENARIO ?? "normal",
    logSize: Number(options.logSize ?? env.MOCK_REQUEST_LOG_SIZE ?? 50),
    models: [
      ...new Set([
        ...DEFAULT_MODELS,
        ...String(options.models ?? env.MOCK_MODELS ?? "")
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean),
      ]),
    ],
    quiet: options.quiet ?? false,
  };
  const requestLog = [];
  let nextRequestId = 1;

  function record(path, info, scenario, helper) {
    const entry = {
      id: nextRequestId++,
      at: new Date().toISOString(),
      path,
      protocol: info.protocol,
      model: info.model,
      stream: info.stream,
      helper,
      scenario: helper ? null : describeScenario(scenario),
      responseFormat: info.responseFormat,
      tools: info.tools,
      system: systemText(info.messages) || null,
      messages: info.messages,
    };
    requestLog.push(entry);
    while (requestLog.length > config.logSize) requestLog.shift();
  }

  async function handleChat(req, res, path, protocol) {
    const body = await readBody(req).catch(() => ({}));
    const info = protocol === "ollama" ? ollamaRequestInfo(body) : openAiRequestInfo(body);
    const scenario = resolveScenario(directiveText(info.messages), config.defaultScenario);
    const helper = helperReply(info, scenario);
    record(path, { ...info, path }, scenario, helper?.helper ?? null);

    const framing = protocol === "ollama" ? ollamaFraming(info) : openAiFraming(info);
    const text = helper
      ? helper.text
      : contentFor(scenario, { ...info, path }, config.responseWords);
    // Echo dumps can be thousands of words; stream them a line at a time.
    const tokens =
      !helper && scenario.content === "echo"
        ? (text.match(/[^\n]*\n|[^\n]+/g) ?? [])
        : tokenize(text);
    const delay = helper ? 0 : (scenario.delayMs ?? config.tokenDelayMs);

    if (!helper && scenario.errorStatus !== undefined) {
      writeError(res, protocol, scenario.errorStatus);
      return;
    }

    if (!info.stream) {
      if (!helper && scenario.hang) return;
      if (!helper && scenario.cutAfter !== undefined) {
        await sleep(delay * scenario.cutAfter);
        req.socket.destroy();
        return;
      }
      await sleep(delay * tokens.length);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(framing.whole(text, tokens.length)));
      return;
    }

    res.writeHead(200, framing.streamHeaders);
    const start = framing.start();
    if (start) res.write(start);
    const hangAfter = !helper && scenario.hang ? Math.min(3, tokens.length) : null;
    const cutAfter = helper ? undefined : scenario.cutAfter;

    for (let i = 0; i < tokens.length; i++) {
      if (hangAfter !== null && i >= hangAfter) return;
      if (cutAfter !== undefined && i >= cutAfter) return cutStream(req);
      // Only the response's own state reflects a client disconnect; `req.destroyed`
      // flips true once any POST body is read.
      if (res.destroyed || res.writableEnded) return;
      if (delay) await sleep(delay);
      res.write(framing.token(tokens[i]));
    }
    if (hangAfter !== null) return;
    if (cutAfter !== undefined) return cutStream(req);
    res.end(framing.end(tokens.length));
  }

  function handleModels(res) {
    sendJson(res, 200, {
      object: "list",
      data: config.models.map((id) => ({ id, object: "model", owned_by: "mock" })),
    });
  }

  function handleTags(res) {
    sendJson(res, 200, {
      models: config.models.map((id) => {
        const name = id.includes(":") ? id : `${id}:latest`;
        return {
          name,
          model: name,
          modified_at: "2026-01-01T00:00:00Z",
          size: 1_000_000_000,
          digest: "0".repeat(64),
          details: {
            format: "gguf",
            family: "mock",
            families: ["mock"],
            parameter_size: "7B",
            quantization_level: "Q4_K_M",
          },
        };
      }),
    });
  }

  function fakeVector(seedText) {
    // Deterministic so repeated calls for the same input are stable.
    let seed = 0;
    for (let i = 0; i < seedText.length; i++) seed = (seed * 31 + seedText.charCodeAt(i)) >>> 0;
    const vec = [];
    for (let i = 0; i < config.embedDim; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      vec.push((seed / 0xffffffff) * 2 - 1);
    }
    return vec;
  }

  async function handleEmbed(req, res) {
    const body = await readBody(req).catch(() => ({}));
    const input = body.input;
    const inputs = Array.isArray(input) ? input : [String(input ?? "")];
    await sleep(5 * inputs.length);
    sendJson(res, 200, {
      model: body.model || "mock-embed",
      embeddings: inputs.map((text) => fakeVector(String(text))),
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (!config.quiet) console.log(`[mock-llm] ${req.method} ${url.pathname}`);
      const route = `${req.method} ${url.pathname}`;
      switch (route) {
        case "GET /healthz":
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("ok");
          return;
        case "POST /v1/chat/completions":
          await handleChat(req, res, url.pathname, "openai");
          return;
        case "POST /api/chat":
          await handleChat(req, res, url.pathname, "ollama");
          return;
        case "GET /v1/models":
          handleModels(res);
          return;
        case "GET /api/tags":
          handleTags(res);
          return;
        case "POST /api/embed":
          await handleEmbed(req, res);
          return;
        case "GET /__requests": {
          const limit = Number(url.searchParams.get("limit")) || requestLog.length;
          sendJson(res, 200, { requests: requestLog.slice(-limit) });
          return;
        }
        case "POST /__reset":
          requestLog.length = 0;
          sendJson(res, 200, { ok: true });
          return;
        default:
          sendJson(res, 404, { error: "not found", path: url.pathname });
      }
    } catch (err) {
      console.error("[mock-llm] error", err);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
  });
  server.mockConfig = config;
  return server;
}

/** Lets already-written chunks reach the client, then drops the connection mid-stream. */
async function cutStream(req) {
  await sleep(50);
  req.socket.destroy();
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

// import.meta.url is a realpath; argv[1] isn't under a symlinked checkout.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const port = Number(process.env.MOCK_LLM_PORT || 8801);
  const host = process.env.HOST || "127.0.0.1";
  const server = createMockLlmServer();
  server.listen(port, host, () => {
    const c = server.mockConfig;
    console.log(`[mock-llm] listening on http://${host}:${port}`);
    console.log(
      `[mock-llm] token delay: ${c.tokenDelayMs}ms, response words: ${c.responseWords}, embed dim: ${c.embedDim}, default scenario: ${c.defaultScenario}`,
    );
  });
}
