# Mock LLM server

`server.mjs` is a zero-dependency stand-in for vLLM and Ollama. The load-test
harness uses it with its defaults (port 8801, one canned reply). Local dev can
use it too, to reproduce chatbot edge cases (thinking leaks, backtracking,
provider errors, hangs, cut streams) without a real model.

## Endpoints

| Endpoint | Protocol |
|---|---|
| `POST /v1/chat/completions` | OpenAI / vLLM. SSE when `stream: true`, one JSON object otherwise. |
| `GET /v1/models` | OpenAI / vLLM model list. |
| `POST /api/chat` | Ollama native. NDJSON stream by default, one object when `stream: false`. |
| `GET /api/tags` | Ollama model list. |
| `POST /api/embed` | Ollama embeddings (deterministic fake vectors). |
| `GET /healthz` | Liveness. |
| `GET /__requests?limit=N` | The last chat requests: path, model, stream, messages, system prompt, scenario, helper. |
| `POST /__reset` | Clears the request log. |

## Scenarios

Put a directive anywhere in the chat message, e.g. `what is 6x7? [mock:think]`.
Directives combine: `[mock:think] [mock:slow:80]`. Set a default for every
turn with `MOCK_SCENARIO` (same names, comma-separated, no brackets, e.g.
`MOCK_SCENARIO=think,slow:40`). A message with any directive ignores the
default entirely, so `hi [mock:normal]` gets a plain reply even with
`MOCK_SCENARIO=error:503`.

| Directive | Reply |
|---|---|
| `normal` | The canned reply (default). |
| `think` | A `<think>…</think>` block, then the answer. Tags are split across tokens. |
| `think-orphan` | Reasoning, an orphan `</think>`, then the answer (Qwen template injected the opener). |
| `think-unclosed` | The answer, then a `<think>` that never closes. |
| `backtrack` | An answer, then "Wait, let me recalculate that." and a different number. |
| `echo` | A readable dump of every message Core sent, including the system prompt. |
| `empty` | A stream that ends cleanly with no content. |
| `slow:<ms>` | Per-token delay for this reply. |
| `hang` | Sends the role chunk and three tokens, then never sends more or closes. |
| `cut:<n>` | Destroys the socket after n tokens. |
| `error:<status>` | Returns that HTTP status with an OpenAI- or Ollama-style error body. |
| `offtopic` | The course-scope classifier answers `onTopic: false` (the reply itself is normal). Only the latest student message counts, not the classifier's conversation history. |

Helper calls are recognized and always answered with valid output, ignoring
the delivery scenario: the course-scope classifier, the routing classifier,
the ADHD oversight rewrite (returns the draft unchanged), and any request with
a JSON `response_format` or Ollama `format` (schema-shaped JSON). They show up
in `/__requests` with `helper` set.

## Pointing `npm run dev` at it

Start the stub (bind and address it as `127.0.0.1`, not `localhost`: Node may
resolve `localhost` to `::1` and miss the IPv4-only listener):

```bash
cd apps/core
MOCK_LLM_PORT=8811 npm run mock-llm
```

Add these overrides to `apps/core/.env`, then restart Core:

```bash
# Ollama path (local dev default)
OLLAMA_BASE_URL="http://127.0.0.1:8811/"
# vLLM path, Auto routing and the classifiers
VLLM_BASE_URL="http://127.0.0.1:8811"
VLLM_API_KEY="mock-key"
VLLM_FLEET_CHAT_URLS="http://127.0.0.1:8811"
ROUTING_LOCAL_VLLM_ONLY="1"
```

The model must exist in Core's catalog. `/api/tags` and `/v1/models` list the
seeded vLLM ids (`qwen3.5-2b-instruct`, `qwen3.5-9b-instruct`,
`qwen3.8-27b-instruct`) and common Ollama tags (`llama3.2:latest`,
`qwen2.5:7b`, …). Add more with `MOCK_MODELS=id1,id2`, then use "Sync" in
Admin → AI Models to register Ollama models.

Check what Core sent:

```bash
curl -s "http://127.0.0.1:8811/__requests?limit=3"
curl -s -X POST http://127.0.0.1:8811/__reset
```

## Env

| Variable | Default |
|---|---|
| `MOCK_LLM_PORT` | `8801` |
| `HOST` | `127.0.0.1` |
| `MOCK_TOKEN_DELAY_MS` | `15` |
| `MOCK_RESPONSE_WORDS` | `60` |
| `MOCK_EMBED_DIM` | `1024` (must match `EMBEDDING_DIMENSION`) |
| `MOCK_SCENARIO` | `normal` |
| `MOCK_MODELS` | none (extra model ids) |
| `MOCK_REQUEST_LOG_SIZE` | `50` |

Tests: `npx vitest run app/tests/unit/mock-llm-server.test.ts` from `apps/core`.
