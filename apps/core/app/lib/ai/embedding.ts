import { embed, embedMany, type EmbeddingModel } from "ai";
import { Prisma } from "@prisma/client";
import type { MaterialCategory } from "~/lib/materials/material-category";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOllama } from "ollama-ai-provider";
import pLimit from "p-limit";
import { cmps01InternalAuthHeadersForUrl } from "~/lib/ai/cmps01-internal-auth.server";
import { resolveAllowedVllmBaseUrl } from "~/lib/ai/vllm-url.server";
import prisma from "../prisma.server";
import { FALLBACK_TOPIC_NAME } from "../topics/fallback.server";
import { getCourseRagSettings } from "../courses/server";
import { randomUUID } from "crypto";
import { SEMANTIC_CHUNK_SEPARATOR } from "./file-processing";
import { areCloudProvidersEnabled } from "~/lib/ai/cloud-providers.server";
import {
  type CourseEmbeddingFields,
  type EffectiveEmbeddingSettings,
  DEFAULT_OLLAMA_EMBEDDING_MODEL,
  DEFAULT_OPENROUTER_OPENAI_MODEL,
  DEFAULT_OPENAI_EMBEDDING_MODEL,
  isIndexProviderMismatch,
  resolveEffectiveEmbeddingSettings,
  resolveEnvEmbeddingProvider,
} from "./embedding-config";
import { formatPgVectorLiteral } from "./pgvector";
import { providerErrorDiagnostic } from "~/lib/ai/provider-errors.server";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Provider hard limit (e.g. Google Gemini embedMany — "At most 100 requests per batch"). */
const CLOUD_EMBED_MANY_MAX_BATCH_SIZE = 100;

/**
 * Max rows per multi-row `material_embeddings` INSERT (#943).
 *
 * The payload cap is based on the actual vector dimension (`embedding.length`)
 * rather than only the number of bind parameters: a vector component is
 * conservatively budgeted at 8 bytes plus SQL/identifier overhead. This keeps
 * each bind payload below 2 MiB for 1024-dimension vectors and automatically
 * reduces the row count when a larger configured dimension is used.
 */
export const MATERIAL_EMBEDDING_INSERT_BATCH_SIZE = 500;
const MATERIAL_EMBEDDING_INSERT_MAX_BYTES = 2_000_000;

function resolveMaterialEmbeddingInsertBatchSize(): number {
  const configured = Number(process.env.MATERIAL_EMBEDDING_INSERT_BATCH_SIZE);
  if (!Number.isSafeInteger(configured) || configured <= 0) {
    return MATERIAL_EMBEDDING_INSERT_BATCH_SIZE;
  }
  return Math.min(configured, MATERIAL_EMBEDDING_INSERT_BATCH_SIZE);
}

/** pgvector column dimension — must match docs/rag-ai/EMBEDDINGS.md and `EMBEDDING_DIMENSION`. */
export const DEFAULT_EMBEDDING_DIMENSION = 1024;

/** Cloud Gemini default (legacy 3072 path — only if EMBEDDING_DIMENSION=3072). */
const DEFAULT_OPENROUTER_GEMINI_MODEL = "google/gemini-embedding-001";

/** Max inputs per `embedMany` batch for cloud providers (env override, capped at provider limit). */
const CLOUD_EMBED_MANY_BATCH_SIZE = Math.min(
  CLOUD_EMBED_MANY_MAX_BATCH_SIZE,
  Math.max(8, Number(process.env.EMBED_MANY_BATCH_SIZE) || 64),
);

/** Ollama often returns HTTP 400 if a batch is too large; start small (split retries on Bad Request). */
const LOCAL_EMBED_MANY_BATCH_SIZE = Math.min(
  32,
  Math.max(1, Number(process.env.OLLAMA_EMBED_MANY_BATCH_SIZE) || 8),
);

function resolveEmbedManyBatchSize(wantsLocal: boolean): number {
  return wantsLocal ? LOCAL_EMBED_MANY_BATCH_SIZE : CLOUD_EMBED_MANY_BATCH_SIZE;
}

/**
 * ivfflat.probes (#940): how many of the index's `lists` clusters to scan per
 * query. Higher = better recall, closer to exact search, at the cost of more
 * rows scanned; pgvector's own default is 1, which is fast but recall-poor
 * once `lists` is non-trivial. This is a session/transaction-scoped Postgres
 * GUC, not an index property, so it can't be "baked into" the migration.
 *
 * Env override lets ops raise recall (or lower latency) without a code change;
 * clamped to the index's 100-list range. `probes = lists` (100) is a valid,
 * fully-index-scan value in pgvector — it just visits every list rather than
 * degrading to a sequential scan — and is useful for validating filtered
 * recall. 0 / invalid input resolves to the code default of 10 (not to
 * Postgres' own GUC default of 1).
 */
const DEFAULT_IVFFLAT_PROBES = 10;
const MIN_IVFFLAT_PROBES = 1;
const MAX_IVFFLAT_PROBES = 100;

export function resolveIvfflatProbes(): number {
  const raw = Number(process.env.RAG_IVFFLAT_PROBES);
  if (!Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_IVFFLAT_PROBES;
  }
  return Math.min(MAX_IVFFLAT_PROBES, Math.max(MIN_IVFFLAT_PROBES, Math.round(raw)));
}

/**
 * `ivfflat.max_probes` (#940): the ceiling iterative scanning is allowed to
 * raise the *effective* probe count to while it looks for enough
 * post-filter rows to satisfy a LIMIT. This is a different knob from
 * `ivfflat.probes` above (the *initial* number of lists scanned) — probes is
 * clamped to the index's `lists = 100` because scanning more lists than
 * exist is meaningless, but `max_probes` must be allowed to reach (and
 * pgvector recommends comfortably exceed) `lists` so a course-filtered query
 * can keep asking for more lists instead of coming back short. pgvector's own
 * documented default/max for this GUC is 32768; we reuse that value rather
 * than inventing a smaller one that could once again sit below `lists` after
 * a future re-tune of the index.
 */
const IVFFLAT_ITERATIVE_MAX_PROBES = 32768;

/** Minimum pgvector extension version that supports `ivfflat.iterative_scan` / `ivfflat.max_probes`. */
const IVFFLAT_ITERATIVE_SCAN_MIN_VERSION = [0, 8, 0] as const;

/**
 * Parses a Postgres extension version string (e.g. "0.8.0", "0.8",
 * "0.7.4-dev") into a numeric triple for comparison. Missing components
 * default to 0 so "0.8" compares equal to "0.8.0" instead of sorting before
 * it (a plain element-wise array compare in SQL would treat the shorter
 * array as "less than", which is wrong here).
 */
function parseExtensionVersion(version: string): [number, number, number] {
  const parts = version
    .trim()
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function isVersionAtLeast(
  version: [number, number, number],
  minimum: readonly [number, number, number],
): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i] > minimum[i]) return true;
    if (version[i] < minimum[i]) return false;
  }
  return true;
}

let cachedPgvectorSupportsIterativeScan: Promise<boolean> | null = null;

/**
 * Whether the connected Postgres' `vector` extension is new enough
 * (>= 0.8.0) to support `ivfflat.iterative_scan` / `ivfflat.max_probes`.
 * Older extensions reject those GUCs with `unrecognized configuration
 * parameter`, which would abort every retrieval transaction, so this is
 * checked once and cached for the life of the process rather than compared
 * inside a per-query `DO $$` block (which also re-ran the version lookup on
 * every single retrieval call).
 */
async function pgvectorSupportsIterativeScan(): Promise<boolean> {
  if (!cachedPgvectorSupportsIterativeScan) {
    cachedPgvectorSupportsIterativeScan = (async () => {
      try {
        const rows = await prisma.$queryRaw<Array<{ extversion: string }>>`
          SELECT extversion FROM pg_extension WHERE extname = 'vector'
        `;
        const versionText = rows[0]?.extversion;
        if (!versionText) return false;
        return isVersionAtLeast(
          parseExtensionVersion(versionText),
          IVFFLAT_ITERATIVE_SCAN_MIN_VERSION,
        );
      } catch (err) {
        console.warn(
          "[embeddings] failed to read pgvector extension version; " +
            "skipping ivfflat.iterative_scan / ivfflat.max_probes",
          {
            error: providerErrorDiagnostic(err),
          },
        );
        return false;
      }
    })();
  }
  return cachedPgvectorSupportsIterativeScan;
}

/** Test-only: clears the cached pgvector-version check between test cases. */
export function __resetPgvectorIterativeScanCacheForTests(): void {
  cachedPgvectorSupportsIterativeScan = null;
}

/**
 * Default number of materials re-embedded concurrently in `reEmbedCourseMaterials`
 * (#945). Kept modest (rather than unbounded `Promise.all`) so a large re-embed run
 * doesn't exhaust the Postgres connection pool or burst past the embedding
 * provider's rate limit — each in-flight material holds a `prisma.$transaction`
 * connection plus an `embedMany` call for the duration of its chunking/embedding
 * work. Mirrors the same "small bounded pool, env-overridable" pattern as
 * `AI_MAX_INFLIGHT` in admission.server.ts. Override via `REINDEX_CONCURRENCY`.
 */
const DEFAULT_REINDEX_CONCURRENCY = 4;
const MAX_REINDEX_CONCURRENCY = 16;
const REINDEX_TRANSACTION_MAX_WAIT_MS = 10_000;
const REINDEX_TRANSACTION_TIMEOUT_MS = 60_000;
const MAX_TRANSIENT_EMBED_ATTEMPTS = 3;
const TRANSIENT_EMBED_RETRY_DELAY_MS = 500;

/**
 * How hard to retry a transient (429/503/timeout) provider failure (#1791).
 *
 * The default is sized for the *request* path — a chat turn embedding its query
 * cannot make a student wait out a rate limit, so three attempts over ~1.5s and
 * then a visible error is the right trade.
 *
 * Indexing is the opposite trade and used to inherit the request budget anyway.
 * A material embedding runs inside a background job holding a 15-minute
 * extraction lease with nobody waiting on it, so giving up after ~1.5s of 429s
 * turned an ordinary rate limit into a terminally FAILED material — the failure
 * an instructor then could not retry (#1791). `INDEXING_RETRY_BUDGET` spends a
 * minute of that lease instead, which outlasts the bursts that actually occur.
 */
export type TransientRetryBudget = {
  maxAttempts: number;
  baseDelayMs: number;
  /** Ceiling per wait, so doubling cannot run past the caller's deadline. */
  maxDelayMs: number;
};

export const REQUEST_RETRY_BUDGET: TransientRetryBudget = {
  maxAttempts: MAX_TRANSIENT_EMBED_ATTEMPTS,
  baseDelayMs: TRANSIENT_EMBED_RETRY_DELAY_MS,
  maxDelayMs: 4_000,
};

/** 1s, 2s, 4s, 8s, 15s, 15s, 15s ≈ 60s of waiting across 8 attempts. */
export const INDEXING_RETRY_BUDGET: TransientRetryBudget = {
  maxAttempts: 8,
  baseDelayMs: 1_000,
  maxDelayMs: 15_000,
};
export const DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS = 30_000;
const MIN_EMBEDDING_REQUEST_TIMEOUT_MS = 100;
const MAX_EMBEDDING_REQUEST_TIMEOUT_MS = 120_000;

export type EmbeddingRequestOptions = {
  /** Cancels the provider call when the originating request/job is no longer useful. */
  signal?: AbortSignal;
  /**
   * How long to keep retrying transient provider failures. Defaults to
   * `REQUEST_RETRY_BUDGET`; background indexing passes `INDEXING_RETRY_BUDGET`.
   */
  retryBudget?: TransientRetryBudget;
};

export class EmbeddingRequestTimeoutError extends Error {
  readonly code = "EMBEDDING_REQUEST_TIMEOUT" as const;

  constructor(readonly timeoutMs: number) {
    super(`Embedding provider request timed out after ${timeoutMs}ms`);
    this.name = "EmbeddingRequestTimeoutError";
  }
}

export function resolveEmbeddingRequestTimeoutMs(): number {
  const configured = Number(process.env.EMBEDDING_REQUEST_TIMEOUT_MS);
  if (!Number.isSafeInteger(configured) || configured < MIN_EMBEDDING_REQUEST_TIMEOUT_MS) {
    return DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS;
  }
  return Math.min(configured, MAX_EMBEDDING_REQUEST_TIMEOUT_MS);
}

/**
 * The value to throw / reject / re-abort with when `signal` has fired.
 *
 * `AbortSignal.reason` carries no contract, so this normalizes it to something
 * throwable. Every platform abort (and every abort this module raises) already
 * supplies an `Error` — a `DOMException` on the server runtime — and is handed
 * back untouched, so `isEmbeddingTimeoutError`'s name/cause walk is unaffected.
 * Only a caller aborting with a bare value gets wrapped, and that value was
 * already invisible to that walk (it bails on non-objects).
 */
function abortSignalReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;

  const error =
    reason === undefined
      ? new Error("The embedding request was aborted")
      : new Error(String(reason), { cause: reason });
  error.name = "AbortError";
  return error;
}

export function isEmbeddingTimeoutError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current = cause;

  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof EmbeddingRequestTimeoutError) return true;
    if (!(current instanceof Object)) return false;

    const candidate = current as {
      name?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (
      candidate.name === "EmbeddingRequestTimeoutError" ||
      candidate.name === "TimeoutError" ||
      candidate.code === "EMBEDDING_REQUEST_TIMEOUT"
    ) {
      return true;
    }
    current = candidate.cause;
  }

  return false;
}

/**
 * Compose the caller/job signal with a finite per-attempt provider deadline.
 * The cancellation promise is intentional: even a broken provider double that
 * ignores AbortSignal cannot keep the application promise pending forever.
 */
async function withEmbeddingRequestDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  upstreamSignal?: AbortSignal,
): Promise<T> {
  if (upstreamSignal?.aborted) throw abortSignalReason(upstreamSignal);

  const timeoutMs = resolveEmbeddingRequestTimeoutMs();
  const controller = new AbortController();
  const abortFromUpstream = () => controller.abort(abortSignalReason(upstreamSignal!));
  upstreamSignal?.addEventListener("abort", abortFromUpstream, { once: true });

  let rejectCancellation: (cause: unknown) => void = () => undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  const onAbort = () => rejectCancellation(abortSignalReason(controller.signal));
  controller.signal.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    controller.abort(new EmbeddingRequestTimeoutError(timeoutMs));
  }, timeoutMs);

  try {
    const provider = Promise.resolve().then(() => run(controller.signal));
    return await Promise.race([provider, cancellation]);
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
    upstreamSignal?.removeEventListener("abort", abortFromUpstream);
  }
}

function reindexConcurrency(): number {
  const raw = process.env.REINDEX_CONCURRENCY;
  if (raw === undefined || raw.trim() === "") return DEFAULT_REINDEX_CONCURRENCY;

  const configured = Number(raw);
  if (!Number.isSafeInteger(configured) || configured <= 0) {
    return DEFAULT_REINDEX_CONCURRENCY;
  }

  return Math.min(configured, MAX_REINDEX_CONCURRENCY);
}

/**
 * Exported for the material extraction job (#1791): a material that died on a
 * transient provider failure is recorded as rate-limited or provider-unavailable
 * rather than a flat `MATERIAL_EMBED_FAILED`.
 */
const PROVIDER_UNAVAILABLE_STATUSES = new Set([500, 502, 504]);
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
]);
const REJECTED_INPUT_PATTERN = /context[ _-]?window|context length|input length exceeds/i;
const PROVIDER_UNAVAILABLE_PATTERN =
  /\b(500|502|504)\b|bad gateway|gateway time-?out|internal server error|fetch failed|socket hang up|ECONNRESET|ECONNREFUSED/i;

/**
 * The embedding service failed or dropped the connection, rather than
 * rejecting the input (#1876): HTTP 500/502/504 or a network error, anywhere in
 * the cause chain (the local provider wraps the original error). Under a burst
 * of uploads that is load on the service, not a property of the file, so it is
 * retried like a rate limit and, if it persists, recorded as
 * MATERIAL_EMBED_PROVIDER_UNAVAILABLE. An input the model rejected (context
 * window, #1931) never matches, even when its message carries a status code.
 */
export function isEmbeddingProviderUnavailableError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current = cause;

  while (current && !seen.has(current)) {
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    if (REJECTED_INPUT_PATTERN.test(message)) return false;
    if (!(current instanceof Object)) return PROVIDER_UNAVAILABLE_PATTERN.test(message);

    const candidate = current as {
      status?: unknown;
      statusCode?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    const status = Number(candidate.status ?? candidate.statusCode);
    if (PROVIDER_UNAVAILABLE_STATUSES.has(status)) return true;
    if (NETWORK_ERROR_CODES.has(String(candidate.code))) return true;
    if (PROVIDER_UNAVAILABLE_PATTERN.test(message)) return true;
    current = candidate.cause;
  }

  return false;
}

export function isTransientEmbeddingError(cause: unknown): boolean {
  if (isEmbeddingTimeoutError(cause)) return true;
  if (isEmbeddingProviderUnavailableError(cause)) return true;

  const status =
    cause instanceof Object && "status" in cause
      ? Number((cause as { status?: unknown }).status)
      : NaN;
  if (status === 429 || status === 503) return true;

  const message = cause instanceof Error ? cause.message : String(cause);
  return /\b(429|503)\b|rate limit|too many requests|service unavailable/i.test(message);
}

async function waitForEmbeddingRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortSignalReason(signal);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);

    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortSignalReason(signal!));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function retryTransientEmbeddingError<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
  budget: TransientRetryBudget = REQUEST_RETRY_BUDGET,
): Promise<T> {
  const { maxAttempts, baseDelayMs, maxDelayMs } = budget;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await run();
    } catch (err) {
      lastError = err;
      if (signal?.aborted || !isTransientEmbeddingError(err) || attempt === maxAttempts) {
        throw err;
      }

      // Capped exponential backoff: without the cap a long budget's last waits
      // would dwarf the whole window they are meant to fit inside.
      const exponentialDelayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      const delayMs = Math.round(exponentialDelayMs * (0.75 + Math.random() * 0.5));
      console.warn("[embeddings] transient provider failure; retrying", {
        attempt,
        maxAttempts,
        delayMs,
        error: providerErrorDiagnostic(err),
      });
      await waitForEmbeddingRetry(delayMs, signal);
    }
  }

  throw lastError;
}

function isOllamaBadRequestError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /bad request/i.test(message) || /\b400\b/.test(message);
}

function isOllamaContextLengthError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /context length/i.test(message) || /input length exceeds/i.test(message);
}

function isOllamaSplittableError(cause: unknown): boolean {
  return isOllamaBadRequestError(cause) || isOllamaContextLengthError(cause);
}

/**
 * Local Ollama (mxbai-embed-large): call POST /api/embed directly; batch-split on HTTP 400.
 * Slide decks often have no `.`/`!`/`?` — sentence chunking used one oversized chunk and hit
 * "input length exceeds the context length"; use smaller char-based chunks (default 480).
 */
const DEFAULT_OLLAMA_CHUNK_CHARS = 480;

/** How text is split before embedding: chunk width and the overlap carried between chunks. */
type EmbeddingChunkParams = { maxChunkSize: number; overlap: number };

function resolveChunkParams(wantsLocal: boolean): EmbeddingChunkParams {
  if (!wantsLocal) {
    return { maxChunkSize: 800, overlap: 80 };
  }
  const maxChunkSize = Math.min(
    800,
    Math.max(128, Number(process.env.OLLAMA_EMBED_CHUNK_SIZE) || DEFAULT_OLLAMA_CHUNK_CHARS),
  );
  const overlap = Math.min(
    maxChunkSize - 1,
    Math.max(0, Number(process.env.OLLAMA_EMBED_CHUNK_OVERLAP) || 48),
  );
  return { maxChunkSize, overlap };
}

function chunkTextBySize(text: string, maxChunkSize: number, overlap: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + maxChunkSize, text.length);
    const piece = text.slice(start, end).trim();
    if (piece.length > 0) chunks.push(piece);
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

function enforceMaxChunkSize(chunks: string[], maxChunkSize: number, overlap: number): string[] {
  const out: string[] = [];
  for (const chunk of chunks) {
    if (chunk.length <= maxChunkSize) {
      out.push(chunk);
    } else {
      out.push(...chunkTextBySize(chunk, maxChunkSize, overlap));
    }
  }
  return out;
}

function ollamaEmbedEndpoint(): string {
  return `${resolveOllamaBaseUrl()}/embed`;
}

/** Native Ollama `/api/embed` (same contract as `curl`); avoids AI SDK provider batch quirks. */
async function fetchOllamaEmbeddings(
  modelId: string,
  values: string[],
  requestOptions?: EmbeddingRequestOptions,
): Promise<number[][]> {
  const upstreamSignal = requestOptions?.signal;
  return retryTransientEmbeddingError(
    () =>
      withEmbeddingRequestDeadline(async (signal) => {
        const res = await fetch(ollamaEmbedEndpoint(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...cmps01InternalAuthHeadersForUrl(resolveOllamaBaseUrl()),
          },
          body: JSON.stringify({
            model: modelId,
            input: values.length === 1 ? values[0] : values,
          }),
          signal,
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(
            `${res.status} ${res.statusText}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
          );
        }
        const data = (await res.json()) as { embeddings?: number[][] };
        const embeddings = data.embeddings;
        if (!Array.isArray(embeddings) || embeddings.length !== values.length) {
          throw new Error(
            `Ollama embed response invalid (expected ${values.length} vectors, got ${embeddings?.length ?? 0})`,
          );
        }
        return embeddings;
      }, upstreamSignal),
    upstreamSignal,
    requestOptions?.retryBudget,
  );
}

function sanitizeTextForOllamaEmbed(text: string): string {
  return text.replace(/\0/g, "");
}

/** Split batch on Ollama 400 until each chunk embeds or a single chunk fails. */
async function embedManyOllamaNative(
  modelId: string,
  values: string[],
  requestOptions?: EmbeddingRequestOptions,
): Promise<number[][]> {
  if (values.length === 0) return [];
  const sanitized = values.map(sanitizeTextForOllamaEmbed);

  try {
    return await fetchOllamaEmbeddings(modelId, sanitized, requestOptions);
  } catch (err) {
    if (values.length <= 1 || !isOllamaSplittableError(err)) {
      throw err;
    }
    const mid = Math.floor(values.length / 2);
    const left = await embedManyOllamaNative(modelId, values.slice(0, mid), requestOptions);
    const right = await embedManyOllamaNative(modelId, values.slice(mid), requestOptions);
    return [...left, ...right];
  }
}

function wrapLocalEmbeddingError(modelId: string, cause: unknown): Error {
  return new Error(
    `Local embedding provider failed (${modelId}). Index and query must use the same model space; fix Ollama or switch the course to cloud. ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );
}

const queryEmbedCache = new Map<string, { embedding: number[]; expiresAt: number }>();
const QUERY_EMBED_CACHE_TTL_MS = Math.min(
  600_000,
  Math.max(5_000, Number(process.env.QUERY_EMBED_CACHE_TTL_MS) || 90_000),
);
const QUERY_EMBED_CACHE_MAX = Math.min(
  2000,
  Math.max(50, Number(process.env.QUERY_EMBED_CACHE_MAX) || 300),
);

export type EmbeddingProviderKind =
  | "ollama-local"
  | "vllm-local"
  | "openrouter"
  | "google"
  | "openai";

/**
 * An embedding model plus the provider it came from. The `kind` travels with
 * the model because index and query must share a model space: a vector written
 * by one provider cannot be searched with another's.
 */
export type ResolvedEmbeddingModel = {
  model: EmbeddingModel<string>;
  kind: EmbeddingProviderKind;
};

export {
  ALLOWED_CLOUD_EMBEDDING_MODELS,
  ALLOWED_LOCAL_EMBEDDING_MODELS,
  isEmbeddingIndexStale,
  isIndexProviderMismatch,
  parseEmbeddingSettingsUpdate,
  resolveEffectiveEmbeddingSettings,
  validateEmbeddingSettingsUpdate,
  type CourseEmbeddingFields,
  type EffectiveEmbeddingSettings,
} from "./embedding-config";

export function getExpectedEmbeddingDimension(): number {
  const raw = process.env.EMBEDDING_DIMENSION?.trim();
  if (!raw) return DEFAULT_EMBEDDING_DIMENSION;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_EMBEDDING_DIMENSION;
  return Math.floor(n);
}

/** True unless global `EMBEDDING_PROVIDER` is `cloud` (local is the default, #2275). */
export function wantsLocalEmbeddingProvider(): boolean {
  return resolveEnvEmbeddingProvider() === "local";
}

function normalizeQueryForCache(query: string): string {
  return query.trim().replace(/\s+/g, " ").slice(0, 12_000);
}

function queryCacheKey(
  courseId: string | undefined,
  settings: EffectiveEmbeddingSettings,
  query: string,
): string {
  return `${courseId ?? "global"}:${settings.provider}:${settings.model}:${normalizeQueryForCache(query)}`;
}

/** Prunes expired entries from the query embedding cache. */
function pruneQueryEmbedCache(): void {
  const now = Date.now();
  for (const [k, v] of queryEmbedCache) {
    if (v.expiresAt <= now) queryEmbedCache.delete(k);
  }
  while (queryEmbedCache.size > QUERY_EMBED_CACHE_MAX) {
    const first = queryEmbedCache.keys().next().value;
    if (first === undefined) break;
    queryEmbedCache.delete(first);
  }
}

/** Default similarity threshold for RAG (0–1). */
function getDefaultRagSimilarityThreshold(): number {
  const raw = process.env.RAG_SIMILARITY_THRESHOLD;
  if (raw === undefined || raw === "") return 0.5;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n >= 1) return 0.5;
  return n;
}

/**
 * True when RAG_HYBRID_BM25=1 is set.
 * Exported so callers and tests can inspect the active strategy without
 * reading process.env directly.
 */
export function isHybridBm25Enabled(): boolean {
  return process.env.RAG_HYBRID_BM25 === "1";
}

/**
 * Vector weight (α) for hybrid BM25+vector scoring: score = α·vec + (1-α)·bm25.
 * Defaults to 0.7; override with RAG_HYBRID_BM25_ALPHA (0–1 exclusive).
 */
function getHybridAlpha(): number {
  const raw = process.env.RAG_HYBRID_BM25_ALPHA?.trim();
  if (!raw) return 0.7;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n >= 1) return 0.7;
  return n;
}

/** One `[embedding]` console line: which provider served a call, and why. */
type EmbeddingProviderLogEntry = {
  provider: EmbeddingProviderKind;
  dimension: number;
  courseProvider: EffectiveEmbeddingSettings["provider"];
  model: EffectiveEmbeddingSettings["model"];
  detail?: string;
};

function logEmbeddingProvider(
  kind: EmbeddingProviderKind,
  settings: EffectiveEmbeddingSettings,
  detail?: string,
): void {
  const entry: EmbeddingProviderLogEntry = {
    provider: kind,
    dimension: getExpectedEmbeddingDimension(),
    courseProvider: settings.provider,
    model: settings.model,
  };
  // A `detail: undefined` key would print in the log line, so it is added only
  // when the caller passed one.
  if (detail) entry.detail = detail;
  console.log("[embedding]", entry);
}

function assertEmbeddingDimension(embedding: number[], context: string): void {
  const expected = getExpectedEmbeddingDimension();
  if (embedding.length !== expected) {
    throw new Error(
      `Embedding dimension mismatch in ${context}: got ${embedding.length}, expected ${expected}. ` +
        "Ensure EMBEDDING_PROVIDER, EMBEDDING_DIMENSION, and pgvector column match; re-embed materials after model changes.",
    );
  }
}

/**
 * Classifies a `findRelevantContent` / `generateEmbedding` failure for callers
 * that must distinguish "retrieval genuinely failed" from "zero materials
 * matched" (#225 RAG-01/RAG-02). `findRelevantContent` never throws for an
 * empty result set — an exception here always means the query embedding
 * couldn't be generated/compared (stale dimension vs. the stored corpus, or
 * the embedding provider is unreachable), so callers must not silently treat
 * it as "no relevant content" and answer ungrounded (or claim materials don't
 * cover the question) with no signal that RAG never ran.
 */
export function classifyRagRetrievalError(
  cause: unknown,
): "RAG_DIMENSION_MISMATCH" | "RAG_RETRIEVAL_TIMEOUT" | "RAG_RETRIEVAL_FAILED" {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/dimension mismatch/i.test(message) || /different vector dimensions/i.test(message)) {
    return "RAG_DIMENSION_MISMATCH";
  }
  if (isEmbeddingTimeoutError(cause)) return "RAG_RETRIEVAL_TIMEOUT";
  return "RAG_RETRIEVAL_FAILED";
}

const courseSettingsCache = new Map<
  string,
  { course: CourseEmbeddingFields | null; expiresAt: number }
>();
const COURSE_SETTINGS_CACHE_TTL_MS = 30_000;
const warnedMismatchedIndexCourses = new Set<string>();

/** Thrown before any cloud embedding call while cloud providers are off (#2275). */
export class CloudEmbeddingsDisabledError extends Error {
  constructor() {
    super("Cloud embedding providers are turned off by your administrator");
    this.name = "CloudEmbeddingsDisabledError";
  }
}

async function loadCourseEmbeddingFields(courseId: string): Promise<CourseEmbeddingFields | null> {
  const now = Date.now();
  const cached = courseSettingsCache.get(courseId);
  if (cached && cached.expiresAt > now) {
    return cached.course;
  }

  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: {
      embeddingProvider: true,
      embeddingModel: true,
      embeddedWithProvider: true,
      embeddedWithModel: true,
      lastEmbeddedAt: true,
    },
  });

  courseSettingsCache.set(courseId, { course, expiresAt: now + COURSE_SETTINGS_CACHE_TTL_MS });
  return course;
}

/** Effective embedding settings for a course (or the server default), under the cloud policy. */
export async function loadEffectiveEmbeddingSettings(
  courseId?: string,
): Promise<EffectiveEmbeddingSettings> {
  const course = courseId ? await loadCourseEmbeddingFields(courseId) : null;
  return resolveEffectiveEmbeddingSettings(course, await areCloudProvidersEnabled());
}

export function clearCourseEmbeddingSettingsCache(courseId?: string): void {
  if (courseId) {
    courseSettingsCache.delete(courseId);
    warnedMismatchedIndexCourses.delete(courseId);
    return;
  }
  courseSettingsCache.clear();
  warnedMismatchedIndexCourses.clear();
}

/**
 * Generate chunks from text content
 * Simple sentence-based chunking with overlap
 */
export function generateChunks(
  input: string,
  maxChunkSize: number = 800,
  overlap: number = 80,
): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  const parts = trimmed
    .split(/[.!?]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  // Slide decks / bullet lists often have no sentence endings — one giant "sentence" otherwise.
  if (parts.length <= 1 && trimmed.length > maxChunkSize) {
    return chunkTextBySize(trimmed, maxChunkSize, overlap);
  }

  const sentences = parts.map((part) => (part.endsWith(".") ? part : `${part}.`));

  const chunks: string[] = [];
  let currentChunk = "";

  for (const sentence of sentences) {
    if (currentChunk.length + sentence.length > maxChunkSize && currentChunk.length > 0) {
      chunks.push(currentChunk.trim());

      const words = currentChunk.split(" ");
      const overlapWords = words.slice(-Math.floor(overlap / 5));
      currentChunk = overlapWords.join(" ") + " " + sentence;
    } else {
      currentChunk += (currentChunk ? " " : "") + sentence;
    }
  }

  if (currentChunk.trim()) {
    chunks.push(currentChunk.trim());
  }

  return enforceMaxChunkSize(chunks, maxChunkSize, overlap);
}

function resolveOllamaBaseUrl(): string {
  let baseURL = process.env.OLLAMA_BASE_URL?.trim() || "http://localhost:11434";
  if (!baseURL.endsWith("/api")) {
    baseURL = baseURL.replace(/\/$/, "") + "/api";
  }
  return baseURL;
}

function createOllamaEmbeddingClient() {
  return createOllama({
    baseURL: resolveOllamaBaseUrl(),
    headers: cmps01InternalAuthHeadersForUrl(resolveOllamaBaseUrl()),
  });
}

function createVllmEmbeddingClient() {
  const configuredBaseURL = process.env.VLLM_EMBEDDING_BASE_URL?.trim();
  if (!configuredBaseURL) return null;

  const apiKey = process.env.VLLM_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("VLLM_API_KEY is required for the configured local embedding endpoint");
  }

  let baseURL: string;
  try {
    baseURL = resolveAllowedVllmBaseUrl(configuredBaseURL).replace(/\/$/, "");
  } catch (error) {
    throw new Error(
      `VLLM_EMBEDDING_BASE_URL is not allowed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  return createOpenAI({
    apiKey,
    baseURL,
    headers: cmps01InternalAuthHeadersForUrl(baseURL),
  });
}

function createOpenRouterEmbeddingClient() {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;

  const referer =
    process.env.OPENROUTER_HTTP_REFERER?.trim() || process.env.BETTER_AUTH_URL?.trim() || undefined;

  const title = process.env.OPENROUTER_APP_TITLE?.trim() || "EduAI";

  return createOpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
    // OpenRouter attributes traffic by these headers; the referer is sent only
    // when this deployment actually has a public URL to claim.
    headers: referer ? { "X-Title": title, "HTTP-Referer": referer } : { "X-Title": title },
  });
}

function getLocalEmbeddingModel(settings: EffectiveEmbeddingSettings): ResolvedEmbeddingModel {
  const vllm = createVllmEmbeddingClient();
  if (vllm) {
    const modelId = settings.model || DEFAULT_OLLAMA_EMBEDDING_MODEL;
    logEmbeddingProvider("vllm-local", settings, modelId);
    return { model: vllm.embedding(modelId), kind: "vllm-local" };
  }

  const ollama = createOllamaEmbeddingClient();
  const modelId = settings.model || DEFAULT_OLLAMA_EMBEDDING_MODEL;
  logEmbeddingProvider("ollama-local", settings, modelId);
  return { model: ollama.embedding(modelId), kind: "ollama-local" };
}

function usesVllmEmbeddingEndpoint(): boolean {
  return Boolean(process.env.VLLM_EMBEDDING_BASE_URL?.trim());
}

/**
 * Resolve ingest chunks: preserve upload-path semantic chunks or fall back to sentence splitting.
 *
 * Upload-path semantic chunks run up to 1500 characters. A cloud model takes that
 * comfortably, but the local model (mxbai-embed-large, 512 tokens) rejects a dense
 * one — code-heavy slides, for example — with a context-window error on every
 * attempt (#1931). Pass `semanticMaxChunkSize` to re-split semantic chunks above
 * that width; leave it unset to keep them whole.
 */
export function resolveMaterialChunks(
  content: string,
  maxChunkSize: number = 800,
  overlap: number = 80,
  semanticMaxChunkSize?: number,
): string[] {
  if (content.includes(SEMANTIC_CHUNK_SEPARATOR)) {
    const semantic = content
      .split(SEMANTIC_CHUNK_SEPARATOR)
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.length > 0);
    return semanticMaxChunkSize === undefined
      ? semantic
      : enforceMaxChunkSize(semantic, semanticMaxChunkSize, overlap);
  }

  return generateChunks(content, maxChunkSize, overlap);
}

/**
 * Cloud embedding model for the configured dimension.
 * Resolution: OpenRouter → Google (3072 only) → OpenAI.
 */
function getCloudEmbeddingModel(settings: EffectiveEmbeddingSettings): ResolvedEmbeddingModel {
  const dimension = getExpectedEmbeddingDimension();

  if (dimension === 1024) {
    const openRouter = createOpenRouterEmbeddingClient();
    const modelId = settings.model || DEFAULT_OPENROUTER_OPENAI_MODEL;

    if (openRouter && modelId.startsWith("openai/")) {
      logEmbeddingProvider("openrouter", settings, modelId);
      return {
        model: openRouter.embedding(modelId, { dimensions: dimension }),
        kind: "openrouter",
      };
    }

    const openaiApiKey = process.env.OPENAI_API_KEY?.trim();
    const directModel =
      modelId === DEFAULT_OPENAI_EMBEDDING_MODEL || !modelId.startsWith("openai/")
        ? DEFAULT_OPENAI_EMBEDDING_MODEL
        : modelId.replace(/^openai\//, "");

    if (openaiApiKey) {
      logEmbeddingProvider("openai", settings, directModel);
      return {
        model: createOpenAI({ apiKey: openaiApiKey }).embedding(directModel, {
          dimensions: dimension,
        }),
        kind: "openai",
      };
    }

    if (openRouter) {
      logEmbeddingProvider("openrouter", settings, DEFAULT_OPENROUTER_OPENAI_MODEL);
      return {
        model: openRouter.embedding(DEFAULT_OPENROUTER_OPENAI_MODEL, { dimensions: dimension }),
        kind: "openrouter",
      };
    }

    throw new Error(
      "No cloud embedding provider configured for 1024-dim vectors. Set OPENROUTER_API_KEY or OPENAI_API_KEY, or use EMBEDDING_PROVIDER=local with Ollama.",
    );
  }

  const openRouter = createOpenRouterEmbeddingClient();
  if (openRouter) {
    const modelId =
      settings.model ||
      process.env.OPENROUTER_EMBEDDING_MODEL?.trim() ||
      DEFAULT_OPENROUTER_GEMINI_MODEL;
    logEmbeddingProvider("openrouter", settings, modelId);
    return { model: openRouter.embedding(modelId), kind: "openrouter" };
  }

  const googleApiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (googleApiKey) {
    logEmbeddingProvider("google", settings, "gemini-embedding-001");
    return {
      model: createGoogleGenerativeAI({ apiKey: googleApiKey }).embedding("gemini-embedding-001"),
      kind: "google",
    };
  }

  const openaiApiKey = process.env.OPENAI_API_KEY?.trim();
  if (openaiApiKey) {
    logEmbeddingProvider("openai", settings, DEFAULT_OPENAI_EMBEDDING_MODEL);
    return {
      model: createOpenAI({ apiKey: openaiApiKey }).embedding(DEFAULT_OPENAI_EMBEDDING_MODEL),
      kind: "openai",
    };
  }

  throw new Error(
    "No embedding provider configured. Set EMBEDDING_PROVIDER=local (Ollama), OPENROUTER_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, or OPENAI_API_KEY in apps/core/.env.",
  );
}

async function embedWithConfiguredProvider<T>(
  run: (model: EmbeddingModel<string>, signal: AbortSignal) => Promise<T>,
  courseId?: string,
  settingsSnapshot?: EffectiveEmbeddingSettings,
  requestOptions?: EmbeddingRequestOptions,
): Promise<T> {
  const settings = settingsSnapshot ?? (await loadEffectiveEmbeddingSettings(courseId));
  // A frozen re-embed snapshot can still name cloud after an admin turned it off.
  if (!settings.wantsLocal && !(await areCloudProvidersEnabled())) {
    throw new CloudEmbeddingsDisabledError();
  }
  const model = settings.wantsLocal
    ? getLocalEmbeddingModel(settings).model
    : getCloudEmbeddingModel(settings).model;

  try {
    return await retryTransientEmbeddingError(
      () => withEmbeddingRequestDeadline((signal) => run(model, signal), requestOptions?.signal),
      requestOptions?.signal,
      requestOptions?.retryBudget,
    );
  } catch (err) {
    if (settings.wantsLocal) {
      throw new Error(
        `Local embedding provider failed (${settings.model}). Index and query must use the same model space; fix the configured local embedding service or switch the course to cloud. ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    throw err;
  }
}

/**
 * Generate embeddings for multiple chunks (batched for large materials).
 */
export async function generateEmbeddings(
  chunks: string[],
  courseId?: string,
  settingsSnapshot?: EffectiveEmbeddingSettings,
  requestOptions?: EmbeddingRequestOptions,
): Promise<Array<{ embedding: number[]; content: string }>> {
  if (chunks.length === 0) return [];

  const settings = settingsSnapshot ?? (await loadEffectiveEmbeddingSettings(courseId));
  const batchSize = resolveEmbedManyBatchSize(settings.wantsLocal);
  const out: Array<{ embedding: number[]; content: string }> = [];

  for (let i = 0; i < chunks.length; i += batchSize) {
    const batch = chunks.slice(i, i + batchSize);
    const embeddings =
      settings.wantsLocal && !usesVllmEmbeddingEndpoint()
        ? await embedManyOllamaNative(settings.model, batch, requestOptions).catch((err) => {
            if (requestOptions?.signal?.aborted) {
              throw abortSignalReason(requestOptions.signal);
            }
            throw wrapLocalEmbeddingError(settings.model, err);
          })
        : await embedWithConfiguredProvider(
            async (model, abortSignal) => {
              const result = await embedMany({
                model,
                values: batch,
                abortSignal,
              });
              return result.embeddings;
            },
            courseId,
            settingsSnapshot,
            requestOptions,
          );

    if (embeddings.length !== batch.length) {
      throw new Error(
        `Embedding count mismatch in generateEmbeddings: got ${embeddings.length} vectors for ${batch.length} chunks`,
      );
    }

    for (let j = 0; j < embeddings.length; j++) {
      assertEmbeddingDimension(embeddings[j], "generateEmbeddings");
      out.push({ embedding: embeddings[j], content: batch[j] });
    }
  }

  return out;
}

/**
 * Generate a single embedding for a query (LRU-ish in-memory cache by normalized text).
 */
export async function generateEmbedding(
  query: string,
  courseId?: string,
  requestOptions?: EmbeddingRequestOptions,
): Promise<number[]> {
  const settings = await loadEffectiveEmbeddingSettings(courseId);
  const cacheKey = queryCacheKey(courseId, settings, query);
  const now = Date.now();
  pruneQueryEmbedCache();
  const hit = queryEmbedCache.get(cacheKey);
  if (hit && hit.expiresAt > now) {
    return hit.embedding;
  }

  const embedding =
    settings.wantsLocal && !usesVllmEmbeddingEndpoint()
      ? (
          await embedManyOllamaNative(settings.model, [query], requestOptions).catch((err) => {
            if (requestOptions?.signal?.aborted) {
              throw abortSignalReason(requestOptions.signal);
            }
            throw wrapLocalEmbeddingError(settings.model, err);
          })
        )[0]
      : settings.wantsLocal
        ? (await embedWithConfiguredProvider((model) => embed({ model, value: query }), courseId))
            .embedding
        : (
            await embedWithConfiguredProvider(
              (model, abortSignal) => embed({ model, value: query, abortSignal }),
              courseId,
              undefined,
              requestOptions,
            )
          ).embedding;

  assertEmbeddingDimension(embedding, "generateEmbedding");

  queryEmbedCache.set(cacheKey, {
    embedding,
    expiresAt: now + QUERY_EMBED_CACHE_TTL_MS,
  });
  pruneQueryEmbedCache();

  return embedding;
}

/**
 * A query vector from one provider would not match an index built by another (e.g. cloud
 * turned off, or the env default moved to local), so retrieval is skipped until re-embedded.
 */
async function isCourseIndexProviderMismatched(courseId: string): Promise<boolean> {
  const course = await loadCourseEmbeddingFields(courseId);
  const effective = resolveEffectiveEmbeddingSettings(course, await areCloudProvidersEnabled());
  if (!isIndexProviderMismatch(course, effective)) return false;
  if (!warnedMismatchedIndexCourses.has(courseId)) {
    warnedMismatchedIndexCourses.add(courseId);
    console.warn(
      "[embedding] course materials were indexed by a different embedding provider than queries now use; RAG is skipped until the course is re-embedded",
      {
        courseId,
        embeddedWithProvider: course?.embeddedWithProvider ?? null,
        queryProvider: effective.provider,
      },
    );
  }
  return true;
}

/**
 * Find relevant content using cosine similarity search.
 *
 * Resolution order for each tunable:
 *   1. Course-level setting (`ragTopK` / `ragSimilarityThreshold` on the Course row) — wins when non-null.
 *   2. Caller-supplied `limit` / `similarityThreshold` arguments.
 *   3. Global env default (`RAG_SIMILARITY_THRESHOLD`, falls back to 0.5).
 *
 * This lets individual courses be tuned independently without touching global config.
 *
 * `restrictToStudentVisible` (#839): when true (student callers), materials that
 * are hidden from students or scheduled for a future reveal are excluded from
 * retrieval, so chat can't surface content the student isn't meant to see yet.
 * Staff callers pass false and get everything.
 *
 * `retrievalOptions.categories` (#2387): when non-empty, only chunks of materials
 * in those categories are ranked, on both paths, so a search for solutions isn't
 * crowded out by lecture hits. It filters before ranking, never after. Omitted
 * or empty means no category filter, which is what every pre-#2387 caller gets.
 */
export async function findRelevantContent(
  userQuery: string,
  courseId: string,
  limit: number = 6,
  similarityThreshold?: number,
  restrictToStudentVisible: boolean = false,
  requestOptions?: EmbeddingRequestOptions,
  retrievalOptions?: { categories?: readonly MaterialCategory[] },
): Promise<
  // `materialId` is always set; it is typed optional so the many hand-built hits
  // that mock this function stay valid (#1963).
  Array<{
    content: string;
    similarity: number;
    materialTitle: string;
    materialId?: string;
    /** #1910: decides how a student turn may use the excerpt; always set, optional like `materialId`. */
    category?: MaterialCategory;
  }>
> {
  // Fetch per-course RAG overrides; both fields are nullable — null means "use default".
  const courseSettings = await getCourseRagSettings(courseId);
  const effectiveLimit = courseSettings?.ragTopK ?? limit;
  const threshold =
    courseSettings?.ragSimilarityThreshold ??
    similarityThreshold ??
    getDefaultRagSimilarityThreshold();

  if (await isCourseIndexProviderMismatched(courseId)) return [];

  const queryEmbedding = formatPgVectorLiteral(
    await generateEmbedding(userQuery, courseId, requestOptions),
  );

  // Canvas publish-aware gate (#777): hide unpublished / selectively excluded
  // Canvas materials from RAG for student callers, same as the REST route's
  // studentVisibilityWhere (courses.materials.$.ts) — staff bypass this, same
  // as every other student-visibility clause, so a material an instructor can
  // read directly is never invisible to that instructor in RAG.
  const canvasPublishFilter = restrictToStudentVisible
    ? Prisma.sql`
        AND cm."unpublishedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM canvas_material_exclusions cme
          WHERE cme."courseId" = cm."courseId" AND cme."canvasFileId" = cm."externalId"
        )
      `
    : Prisma.empty;

  // §839 student-visibility gate, injected into both retrieval paths. Empty for
  // staff callers so their retrieval is unchanged. #2061: a file under a topic
  // hidden from students is left out too — HIDDEN_TOPIC_WHERE in SQL. #1910:
  // quizzes never reach a student turn at all, released or not.
  const visibilityFilter = restrictToStudentVisible
    ? Prisma.sql`
        AND cm.category <> 'QUIZ'
        AND cm."visibleToStudents" = true
        AND (cm."availableAt" IS NULL OR cm."availableAt" <= NOW())
        AND NOT EXISTS (
          SELECT 1 FROM course_topic_sources cts
          JOIN course_topics ct ON ct.id = cts."topicId"
          WHERE cts."materialId" = cm.id
            AND ct."visibleToStudents" = false
            AND ct."deletedAt" IS NULL
            AND ct."reviewStatus" = 'ACCEPTED'
            AND ct.name <> ${FALLBACK_TOPIC_NAME}
        )
      `
    : Prisma.empty;

  // #2387: rank only the requested categories. Injected beside every
  // visibilityFilter site; the enum is compared as text so the bound values
  // need no cast.
  const categories = retrievalOptions?.categories ?? [];
  const categoryFilter =
    categories.length > 0
      ? Prisma.sql`AND cm.category::text IN (${Prisma.join([...categories])})`
      : Prisma.empty;

  // #940: ivfflat.probes is a session/transaction-scoped GUC, not an index
  // property. Prisma's PrismaClient pools connections, so a bare
  // `$executeRaw(SET ivfflat.probes = ...)` followed by a separate
  // `$queryRaw` is not guaranteed to land on the same physical connection.
  // `SET LOCAL` inside an explicit `$transaction` is — Prisma runs every
  // statement in an interactive/batched transaction over one reserved
  // connection — so the probes setting reliably applies to the query that
  // follows it and is automatically reset once the transaction ends.
  const probes = resolveIvfflatProbes();
  // Course filtering happens after the ANN scan. Iterative scanning asks
  // pgvector for additional lists until the filtered LIMIT is satisfied, up
  // to this bounded ceiling, so a large unrelated course cannot starve a
  // smaller course's nearest chunks from the candidate set. Only applied on
  // pgvector >= 0.8.0 — older extensions reject these GUCs outright, which
  // would abort the whole transaction and take RAG down silently.
  const supportsIterativeScan = await pgvectorSupportsIterativeScan();

  // Collapse every `SET LOCAL` into one `SELECT set_config(...)` round trip
  // instead of 2-3 separate statements, so a pooled connection is held for
  // fewer round trips per retrieval call under concurrent chat streams.
  const setConfigCalls = [Prisma.sql`set_config('ivfflat.probes', ${String(probes)}, true)`];
  if (supportsIterativeScan) {
    setConfigCalls.push(
      Prisma.sql`set_config('ivfflat.iterative_scan', 'relaxed_order', true)`,
      Prisma.sql`set_config('ivfflat.max_probes', ${String(IVFFLAT_ITERATIVE_MAX_PROBES)}, true)`,
    );
  }
  const applyIvfflatSettings = Prisma.sql`SELECT ${Prisma.join(setConfigCalls)}`;

  if (isHybridBm25Enabled()) {
    const alpha = getHybridAlpha();
    const bm25Weight = 1 - alpha;
    // Retrieve a wider semantic candidate pool before lexical reranking so BM25
    // can still change the final ordering without turning the ANN query back
    // into a full scan.
    const hybridCandidateLimit = Number(effectiveLimit) * 4;
    const lexicalCandidateLimit = Math.max(hybridCandidateLimit, Number(effectiveLimit));

    // pgvector can use an ANN index only when the index operator itself is the
    // ascending ORDER BY expression with a LIMIT. Keep that shape isolated in
    // a materialized CTE, then apply the similarity floor and hybrid reranking
    // to the resulting candidate set.
    const [, hybridResults] = await prisma.$transaction([
      prisma.$executeRaw(applyIvfflatSettings),
      prisma.$queryRaw<
        Array<{
          content: string;
          score: number;
          material_title: string;
          material_id: string;
          material_category: MaterialCategory;
        }>
      >`
        WITH vector_candidates AS MATERIALIZED (
          SELECT
            mc.content,
            mc.content_tsv,
            cm.title AS material_title,
            cm.id AS material_id,
            cm.category AS material_category,
            me.embedding <=> ${queryEmbedding}::vector AS distance
          FROM material_embeddings me
          JOIN material_chunks mc ON me."chunkId" = mc.id
          JOIN course_materials cm ON mc."materialId" = cm.id
          WHERE cm."courseId" = ${courseId}
            AND cm."deletedAt" IS NULL
            ${canvasPublishFilter}
            ${visibilityFilter}
            ${categoryFilter}
          ORDER BY me.embedding <=> ${queryEmbedding}::vector ASC
          LIMIT ${hybridCandidateLimit}
        ), lexical_candidates AS MATERIALIZED (
          SELECT
            mc.content,
            mc.content_tsv,
            cm.title AS material_title,
            cm.id AS material_id,
            cm.category AS material_category,
            me.embedding <=> ${queryEmbedding}::vector AS distance
          FROM material_chunks mc
          JOIN material_embeddings me ON me."chunkId" = mc.id
          JOIN course_materials cm ON mc."materialId" = cm.id
          WHERE cm."courseId" = ${courseId}
            AND cm."deletedAt" IS NULL
            ${canvasPublishFilter}
            ${visibilityFilter}
            ${categoryFilter}
            AND mc.content_tsv @@ plainto_tsquery('english', ${userQuery})
          ORDER BY ts_rank(mc.content_tsv, plainto_tsquery('english', ${userQuery})) DESC
          LIMIT ${lexicalCandidateLimit}
        ), candidate_chunks AS (
          SELECT content, content_tsv, material_title, material_id, material_category, distance
          FROM vector_candidates
          WHERE 1 - distance > ${threshold}
          UNION
          SELECT content, content_tsv, material_title, material_id, material_category, distance
          FROM lexical_candidates
        )
        SELECT
          content,
          material_title,
          material_id,
          material_category,
          (1 - distance) * ${alpha} +
          COALESCE(
            ts_rank(
              -- content_tsv is generated/stored and backed by the GIN index;
              -- avoid rebuilding a tsvector for every hybrid candidate.
              content_tsv,
              plainto_tsquery('english', ${userQuery})
            ),
            0
          ) * ${bm25Weight} AS score
        FROM candidate_chunks
        ORDER BY score DESC
        LIMIT ${Number(effectiveLimit)}
      `,
    ]);

    return hybridResults.map((r) => ({
      content: r.content,
      similarity: Number(r.score),
      materialTitle: r.material_title,
      materialId: r.material_id,
      category: r.material_category,
    }));
  }

  const [, results] = await prisma.$transaction([
    prisma.$executeRaw(applyIvfflatSettings),
    prisma.$queryRaw<
      Array<{
        content: string;
        similarity: number;
        material_title: string;
        material_id: string;
        material_category: MaterialCategory;
      }>
    >`
      WITH vector_candidates AS MATERIALIZED (
        SELECT
          mc.content,
          cm.title AS material_title,
          cm.id AS material_id,
          cm.category AS material_category,
          me.embedding <=> ${queryEmbedding}::vector AS distance
        FROM material_embeddings me
        JOIN material_chunks mc ON me."chunkId" = mc.id
        JOIN course_materials cm ON mc."materialId" = cm.id
        WHERE cm."courseId" = ${courseId}
          AND cm."deletedAt" IS NULL
          ${canvasPublishFilter}
          ${visibilityFilter}
          ${categoryFilter}
        ORDER BY me.embedding <=> ${queryEmbedding}::vector ASC
        LIMIT ${Number(effectiveLimit)}
      )
      SELECT
        content,
        1 - distance AS similarity,
        material_title,
        material_id,
        material_category
      FROM vector_candidates
      WHERE 1 - distance > ${threshold}
      ORDER BY distance ASC
      LIMIT ${Number(effectiveLimit)}
    `,
  ]);

  return results.map((result) => ({
    content: result.content,
    similarity: result.similarity,
    materialTitle: result.material_title,
    materialId: result.material_id,
    category: result.material_category,
  }));
}

/** Immutable job/owner token used to fence every durable re-embed write. */
export type ReEmbedLeaseFence = {
  jobId: string;
  leaseOwner: string;
};

export class ReEmbedInterruptedError extends Error {
  constructor() {
    super("Re-embed job lease is no longer owned by this worker");
    this.name = "ReEmbedInterruptedError";
  }
}

/**
 * Verify a durable lease on the transaction's own connection. The no-op
 * UPDATE obtains a row lock, preventing a successor claim from interleaving
 * with the destructive write. The final invocation catches expiry during a
 * long transaction and rolls back its vector/material changes.
 */
async function assertReEmbedLeaseInTransaction(
  tx: Prisma.TransactionClient,
  fence: ReEmbedLeaseFence,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE "course_re_embed_jobs"
    SET "updatedAt" = "updatedAt"
    WHERE id = ${fence.jobId}
      AND status = 'RUNNING'
      AND "leaseOwner" = ${fence.leaseOwner}
      AND "leaseExpiresAt" > clock_timestamp()
    RETURNING id
  `;
  if (rows.length !== 1) throw new ReEmbedInterruptedError();
}

async function runFencedReEmbedTransaction<T>(
  fence: ReEmbedLeaseFence,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
  transactionOptions?: { maxWait: number; timeout: number },
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await assertReEmbedLeaseInTransaction(tx, fence);
    const result = await callback(tx);
    await assertReEmbedLeaseInTransaction(tx, fence);
    return result;
  }, transactionOptions);
}

type ReEmbedMaterialStatusUpdate = {
  status: "PROCESSING" | "READY" | "FAILED";
  processedAt?: Date;
};

async function updateMaterialStatus(
  materialId: string,
  data: ReEmbedMaterialStatusUpdate,
  options?: {
    leaseFence?: ReEmbedLeaseFence;
    transactionOptions?: { maxWait: number; timeout: number };
  },
): Promise<void> {
  if (!options?.leaseFence) {
    await prisma.courseMaterial.update({ where: { id: materialId }, data });
    return;
  }

  await runFencedReEmbedTransaction(
    options.leaseFence,
    (tx) => tx.courseMaterial.update({ where: { id: materialId }, data }).then(() => undefined),
    options.transactionOptions,
  );
}

async function markCourseEmbedded(
  courseId: string,
  settingsSnapshot?: EffectiveEmbeddingSettings,
  leaseFence?: ReEmbedLeaseFence,
): Promise<void> {
  if (!settingsSnapshot) clearCourseEmbeddingSettingsCache(courseId);
  const settings = settingsSnapshot ?? (await loadEffectiveEmbeddingSettings(courseId));
  const data = {
    embeddedWithProvider: settings.provider,
    embeddedWithModel: settings.model,
    lastEmbeddedAt: new Date(),
  };
  if (leaseFence) {
    await runFencedReEmbedTransaction(leaseFence, (tx) =>
      tx.course.update({ where: { id: courseId }, data }).then(() => undefined),
    );
  } else {
    await prisma.course.update({ where: { id: courseId }, data });
  }
  clearCourseEmbeddingSettingsCache(courseId);
}

export type ReEmbedProgress = {
  total: number;
  processed: number;
  failed: string[];
  currentMaterialTitle?: string;
};

export type ReEmbedCourseMaterialsOptions = {
  onProgress?: (progress: ReEmbedProgress) => void | Promise<void>;
  /** Immutable effective settings captured when the durable job was created. */
  embeddingSettings?: EffectiveEmbeddingSettings;
  /** DB-atomic durable job/owner fence for all material and course writes. */
  leaseFence?: ReEmbedLeaseFence;
  /** Lease fence checked before starting or committing each material. */
  shouldContinue?: () => boolean | Promise<boolean>;
  /** Cancels in-flight provider requests when the job/request is abandoned. */
  signal?: AbortSignal;
};

async function assertReEmbedCanContinue(
  shouldContinue: ReEmbedCourseMaterialsOptions["shouldContinue"],
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw abortSignalReason(signal);
  if (shouldContinue && !(await shouldContinue())) {
    throw new ReEmbedInterruptedError();
  }
}

/**
 * Re-embed all materials for a course that have stored raw text.
 */
export async function reEmbedCourseMaterials(
  courseId: string,
  options?: ReEmbedCourseMaterialsOptions,
): Promise<{
  processed: number;
  failed: string[];
  total: number;
}> {
  const materials = await prisma.courseMaterial.findMany({
    where: { courseId, deletedAt: null, rawText: { not: null } },
    select: { id: true, rawText: true, title: true },
  });

  const eligible = materials.filter((m) => m.rawText?.trim());
  const failed: string[] = [];
  let processed = 0;

  // A concurrent worker must not let an older progress write overwrite a
  // newer one. Snapshot at transition time, then serialize the callback so
  // persistence observes non-decreasing completed counts. There is no single
  // current material under concurrency, so omit the title/count pairing.
  let progressQueue = Promise.resolve();
  const reportProgress = () => {
    const snapshot: ReEmbedProgress = {
      total: eligible.length,
      processed,
      failed: [...failed],
    };
    progressQueue = progressQueue
      .then(() => options?.onProgress?.(snapshot))
      .catch((err) => {
        console.error("[re-embed] progress write failed", providerErrorDiagnostic(err));
      });
    return progressQueue;
  };

  await reportProgress();

  // Bounded concurrency (#945): each material is fully independent (its own
  // transaction, its own row), so materials run concurrently up to
  // `reindexConcurrency()` in-flight at a time. Each task is individually
  // try/caught so one material's failure never cancels or blocks its siblings —
  // same isolation semantics as the previous serial for-loop.
  const limit = pLimit(reindexConcurrency());

  const materialResults = await Promise.allSettled(
    eligible.map((material) =>
      limit(async () => {
        await assertReEmbedCanContinue(options?.shouldContinue, options?.signal);
        const content = material.rawText!.trim();

        try {
          await updateMaterialStatus(
            material.id,
            { status: "PROCESSING" },
            {
              leaseFence: options?.leaseFence,
              transactionOptions: {
                maxWait: REINDEX_TRANSACTION_MAX_WAIT_MS,
                timeout: REINDEX_TRANSACTION_TIMEOUT_MS,
              },
            },
          );
          await processMaterialEmbeddings(material.id, content, {
            replace: true,
            // Throttled by REINDEX_CONCURRENCY above, not the upload slots.
            bypassEmbedSlot: true,
            transactionOptions: {
              maxWait: REINDEX_TRANSACTION_MAX_WAIT_MS,
              timeout: REINDEX_TRANSACTION_TIMEOUT_MS,
            },
            embeddingSettings: options?.embeddingSettings,
            leaseFence: options?.leaseFence,
            shouldContinue: options?.shouldContinue,
            signal: options?.signal,
          });
          await assertReEmbedCanContinue(options?.shouldContinue, options?.signal);
          await updateMaterialStatus(
            material.id,
            { status: "READY", processedAt: new Date() },
            {
              leaseFence: options?.leaseFence,
              transactionOptions: {
                maxWait: REINDEX_TRANSACTION_MAX_WAIT_MS,
                timeout: REINDEX_TRANSACTION_TIMEOUT_MS,
              },
            },
          );
          processed += 1;
        } catch (err) {
          if (err instanceof ReEmbedInterruptedError || options?.signal?.aborted) throw err;
          // A provider/material error can race a lease heartbeat failure.
          // Re-check before recording FAILED so an owner that has just been
          // fenced cannot write a terminal material state.
          await assertReEmbedCanContinue(options?.shouldContinue, options?.signal);
          failed.push(material.id);
          try {
            await updateMaterialStatus(
              material.id,
              { status: "FAILED" },
              {
                leaseFence: options?.leaseFence,
                transactionOptions: {
                  maxWait: REINDEX_TRANSACTION_MAX_WAIT_MS,
                  timeout: REINDEX_TRANSACTION_TIMEOUT_MS,
                },
              },
            );
          } catch (statusError) {
            if (statusError instanceof ReEmbedInterruptedError) throw statusError;
            console.error("[re-embed] failed to persist material failure", {
              courseId,
              materialId: material.id,
              error: providerErrorDiagnostic(statusError),
            });
          }
          console.error("[re-embed] material failed", {
            courseId,
            materialId: material.id,
            title: material.title,
            error: providerErrorDiagnostic(err),
          });
        }

        await reportProgress();
      }),
    ),
  );

  const interrupted = materialResults.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (interrupted) throw interrupted.reason;

  if (processed > 0 && failed.length === 0 && processed === eligible.length) {
    await assertReEmbedCanContinue(options?.shouldContinue, options?.signal);
    await markCourseEmbedded(courseId, options?.embeddingSettings, options?.leaseFence);
  }

  return { processed, failed, total: eligible.length };
}

export type ProcessMaterialEmbeddingsOptions = {
  /** Delete existing chunks only after new embeddings succeed, inside the same transaction. */
  replace?: boolean;
  /** Override interactive transaction limits for a bounded concurrent reindex. */
  transactionOptions?: { maxWait: number; timeout: number };
  /**
   * Skip the shared upload slots (#1876). Course re-embed is an admin-run job
   * throttled by its own `REINDEX_CONCURRENCY`; the slots exist for unplanned
   * bursts of uploads, and sharing them would silently cap that setting at
   * `MATERIAL_EMBED_MAX_CONCURRENT`.
   */
  bypassEmbedSlot?: boolean;
  /** Immutable settings used by a durable re-embed job. */
  embeddingSettings?: EffectiveEmbeddingSettings;
  /** DB-atomic durable job/owner fence for vector replacement writes. */
  leaseFence?: ReEmbedLeaseFence;
  /** Lease fence checked immediately before replacing stored vectors. */
  shouldContinue?: () => boolean | Promise<boolean>;
  /** Cancels the embedding provider request before the storage transaction. */
  signal?: AbortSignal;
};

/**
 * Insert one `material_embeddings` row per chunk using batched multi-row
 * INSERTs instead of one `$executeRaw` round trip per chunk (#943).
 *
 * Prisma's typed client can't write the `vector` column type directly, so
 * raw SQL is required; `Prisma.sql` + `Prisma.join` keep every value
 * (including the vector literal) bound as a parameter rather than
 * string-concatenated, and rows are chunked to
 * `MATERIAL_EMBEDDING_INSERT_BATCH_SIZE` and the dimension-aware payload cap
 * to keep synchronous query construction and bind payloads bounded.
 */
export async function insertMaterialEmbeddingsBatched(
  tx: Prisma.TransactionClient,
  chunksByIndex: Array<{ id: string }>,
  embeddings: Array<{ embedding: number[] }>,
): Promise<void> {
  if (chunksByIndex.length === 0) {
    return;
  }
  if (chunksByIndex.length !== embeddings.length) {
    throw new Error(
      `Embedding count mismatch in insertMaterialEmbeddingsBatched: got ${embeddings.length} vectors for ${chunksByIndex.length} chunks`,
    );
  }

  const rowLimit = resolveMaterialEmbeddingInsertBatchSize();
  for (let start = 0; start < chunksByIndex.length;) {
    const batch = [] as Array<{ chunk: { id: string }; embedding: number[] }>;
    let estimatedBytes = 0;
    while (start + batch.length < chunksByIndex.length && batch.length < rowLimit) {
      const index = start + batch.length;
      const embedding = embeddings[index].embedding;
      const rowBytes = embedding.length * 8 + 128;
      if (batch.length > 0 && estimatedBytes + rowBytes > MATERIAL_EMBEDDING_INSERT_MAX_BYTES)
        break;
      batch.push({ chunk: chunksByIndex[index], embedding });
      estimatedBytes += rowBytes;
    }

    const rows = batch.map(({ chunk, embedding }) => {
      const vectorLiteral = formatPgVectorLiteral(embedding);
      return Prisma.sql`(${randomUUID()}, ${chunk.id}, ${vectorLiteral}::vector, NOW())`;
    });

    await tx.$executeRaw`
      INSERT INTO material_embeddings (id, "chunkId", embedding, "createdAt")
      VALUES ${Prisma.join(rows)}
    `;
    start += batch.length;
  }
}

/**
 * Process and store embeddings for a course material (single transaction).
 */
/** Default cap on materials embedding at once in this process (#1876). */
export const MATERIAL_EMBED_DEFAULT_MAX_CONCURRENT = 4;
const MATERIAL_EMBED_MAX_CONCURRENT_CEILING = 32;

function materialEmbedMaxConcurrent(): number {
  const n = Number(process.env.MATERIAL_EMBED_MAX_CONCURRENT);
  return Number.isInteger(n) && n >= 1
    ? Math.min(n, MATERIAL_EMBED_MAX_CONCURRENT_CEILING)
    : MATERIAL_EMBED_DEFAULT_MAX_CONCURRENT;
}

let materialEmbedLimit: ReturnType<typeof pLimit> | undefined;

/**
 * Run one material's embedding requests in a shared slot (#1876).
 *
 * Every upload, retry, restore and sweep used to embed as soon as it was
 * extracted, so a burst — several instructors setting up courses at once —
 * sent that many simultaneous requests to the embedding service, which also
 * embeds every course-chat question. Materials beyond the cap wait here, in
 * arrival order, and run as slots free up; nothing fails for having waited.
 * Callers hold their extraction lease with `withLeaseHeartbeat` around
 * `processMaterialEmbeddings`, so a material waiting for a slot is not mistaken
 * for an abandoned one. Per process: `MATERIAL_EMBED_MAX_CONCURRENT`, default 4.
 */
export function runWithMaterialEmbedSlot<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  materialEmbedLimit ??= pLimit(materialEmbedMaxConcurrent());
  return materialEmbedLimit(async () => {
    // A job abandoned while it waited gives its slot straight back.
    if (signal?.aborted) throw abortSignalReason(signal);
    return run();
  });
}

/** Test-only: drop the shared limiter so the next call re-reads the cap. */
export function resetMaterialEmbedLimitForTests(): void {
  materialEmbedLimit = undefined;
}

export async function processMaterialEmbeddings(
  materialId: string,
  content: string,
  options?: ProcessMaterialEmbeddingsOptions,
): Promise<void> {
  const material = await prisma.courseMaterial.findUnique({
    where: { id: materialId },
    select: { courseId: true },
  });

  if (!material) {
    throw new Error(`Course material not found: ${materialId}`);
  }

  const settings =
    options?.embeddingSettings ?? (await loadEffectiveEmbeddingSettings(material.courseId));
  const { maxChunkSize, overlap } = resolveChunkParams(settings.wantsLocal);
  const chunks = resolveMaterialChunks(
    content,
    maxChunkSize,
    overlap,
    settings.wantsLocal ? maxChunkSize : undefined,
  );

  if (chunks.length === 0) {
    throw new Error("No content chunks generated");
  }

  const embed = () =>
    generateEmbeddings(chunks, material.courseId, settings, {
      signal: options?.signal,
      // Indexing always runs in a background job, never on a request (#1791),
      // so it can afford to wait out a provider rate limit instead of failing
      // the material terminally after ~1.5s.
      retryBudget: INDEXING_RETRY_BUDGET,
    });
  const embeddings = options?.bypassEmbedSlot
    ? await embed()
    : await runWithMaterialEmbedSlot(embed, options?.signal);

  await assertReEmbedCanContinue(options?.shouldContinue, options?.signal);

  const writeChunks = async (tx: Prisma.TransactionClient) => {
    if (options?.replace) {
      await tx.materialChunk.deleteMany({ where: { materialId } });
    }

    // #941: `content_tsv` is an `Unsupported("tsvector")` GENERATED column on
    // this model, so Prisma's generated client omits write helpers
    // (create/createMany/etc.) that would need to construct a full row shape
    // client-side — only reads and raw SQL remain available. Insert via
    // $executeRaw instead, following the same Prisma.sql/Prisma.join pattern
    // insertMaterialEmbeddingsBatched (above) already uses for the sibling
    // Unsupported("vector") column on MaterialEmbedding.
    const chunkRows = chunks.map(
      (chunkContent, i) =>
        Prisma.sql`(${randomUUID()}, ${materialId}, ${i}, ${chunkContent}, NOW())`,
    );
    await tx.$executeRaw`
      INSERT INTO material_chunks (id, "materialId", index, content, "createdAt")
      VALUES ${Prisma.join(chunkRows)}
    `;
    const createdChunks = await tx.materialChunk.findMany({
      where: { materialId },
      orderBy: { index: "asc" },
    });

    const chunksByIndex = [...createdChunks].sort((a, b) => a.index - b.index);

    await insertMaterialEmbeddingsBatched(tx, chunksByIndex, embeddings);
  };

  if (options?.leaseFence) {
    await runFencedReEmbedTransaction(options.leaseFence, writeChunks, options.transactionOptions);
  } else {
    await prisma.$transaction(writeChunks, options?.transactionOptions);
  }
}
