/**
 * @file Dual-loop AI tutor↔supervisor orchestrator for student-facing guidance.
 *
 * Responsibility: Drives the Socratic-tutoring pipeline. Picks the right prompt
 *   template per mode (teach/guide/custom), calls the EduAI chat endpoint as the
 *   "tutor", then optionally calls it again as the "supervisor" to review and
 *   either approve or revise the tutor's draft. Surfaces only safe responses
 *   (or a curated fallback) back to the student.
 * Callers: Route handlers in `server/src/routes/activities.js` and any other
 *   feature that needs an AI-mediated reply for a student message. Tests
 *   import `_testExports` for unit-level coverage of the pure helpers.
 * Gotchas:
 *   - Per-user provider API keys (apiKeys[provider]) are forwarded to EduAI on
 *     every request and never persisted server-side. The user's Core session
 *     cookie is forwarded as the `Cookie` header — both must be present or
 *     `callEduAI` throws.
 *   - Prompt templates `learning-prompt`, `exercise-prompt`, and
 *     `supervisor-prompt` MUST exist as `PromptTemplate` rows; missing rows
 *     throw and surface as a user-visible error in the catch blocks.
 *   - Supervisor returns JSON; we strip ```json fences then parse, with one
 *     retry on parse failure. After two parse failures we synthesize a
 *     conservative deny-verdict instead of crashing.
 *   - When the supervisor rejects, the next iteration receives server-authored
 *     generic feedback. Free-form supervisor text never reaches the tutor.
 *   - On exhaustion (max iterations w/o approval) we return a server-authored
 *     fallback rather than the latest unapproved tutor draft.
 *   - Iteration cap is configurable per AI model policy (1–5, see
 *     aiModelPolicy.js); supervisor loop is short-circuited when
 *     dualLoopEnabled is false.
 * Related: `aiModelPolicy.js` (iteration/model selection), `eduaiClient.js`
 *   (chat URL + HTTP), `eduaiAuth.js` (cookie extraction),
 *   `routes/activities.js` (HTTP entry points).
 */

import {
  buildSupervisorMaterialBlock,
  buildTutorMaterialBlock,
  EMPTY_COURSE_PASSAGES,
} from "./coursePassages.js";
import { randomUUID } from "crypto";
import { setTimeout as wait } from "node:timers/promises";
import { prisma } from "../config/database.js";
import { getEduAiCompletionUrl } from "./eduaiClient.js";
import { serviceAuthHeader } from "./systemSettings.js";
import { trimNonEmpty } from "../utils/coreCourseId.js";
import { DEFAULT_TUTOR_MODEL, loadProvidersWithCoreKey } from "./aiModelPolicy.js";

const SUPERVISOR_ERROR_MESSAGE =
  "AI study buddy encountered an issue reviewing the response. Please try again.";
const FALLBACK_MESSAGE =
  "I'm having trouble formulating a helpful response right now. Please try rephrasing your question, or ask your instructor for guidance.";
// Fixed text because the supervisor's own feedback may quote the answer key.
// Drafts are also rejected for contradicting the key (#2384), so ask the tutor
// to re-work the question rather than only rephrase.
const SUPERVISOR_REVISION_FEEDBACK =
  "Revise the response to stay more Socratic and avoid directly revealing the answer. Before you guide the student, re-check your reasoning on the question step by step, since your previous draft may have pointed toward a wrong answer.";
const GENERATION_ERROR_MESSAGE = "AI study buddy not available right now. Please try again later.";
const CORE_STORED_KEY = "__core_stored__";

function getModelProvider(modelId) {
  if (typeof modelId !== "string") return null;
  const provider = modelId.split(":", 1)[0]?.trim();
  return provider || null;
}

/**
 * UBC-hosted providers are served with the deployment's own key — Core injects
 * it from env (`resolveVllmApiKey`) and never needs the student's key — so a
 * BYOK key is not required for them (#1645). Every other provider is BYOK and
 * still requires the user's key. Mirrors Core's `PROVIDER_CONFIGS.requiresApiKey`
 * (`vllm`/`ollama` are `false`) and the client's `providerRequiresByokKey`.
 */
const SERVER_HOSTED_PROVIDERS = new Set(["vllm", "ollama"]);
function providerRequiresApiKey(provider) {
  return provider ? !SERVER_HOSTED_PROVIDERS.has(provider) : true;
}

/**
 * Associate BYOK secrets with their real provider. The legacy `apiKey` field
 * is intentionally scoped to the tutor model only; it must never be copied to
 * a supervisor request when policy selects another provider. Callers that
 * have both credentials may pass an `apiKeys` map (provider -> secret), while
 * `supervisorApiKey` is retained as a small compatibility escape hatch for
 * server-side callers.
 */
function resolveProviderApiKeys({
  apiKey,
  apiKeys,
  supervisorApiKey,
  tutorModelId,
  supervisorModelId,
}) {
  const keys = {};
  if (apiKeys && typeof apiKeys === "object" && !Array.isArray(apiKeys)) {
    for (const [provider, value] of Object.entries(apiKeys)) {
      if (typeof value === "string" && value.trim()) keys[provider] = value;
      else if (value && typeof value.apiKey === "string" && value.apiKey.trim()) {
        keys[provider] = value.apiKey;
      }
    }
  }

  const tutorProvider = getModelProvider(tutorModelId);
  const supervisorProvider = getModelProvider(supervisorModelId);
  if (tutorProvider && typeof apiKey === "string" && apiKey.trim()) {
    // The provider-labelled map is authoritative when present. The legacy
    // unlabelled key is only a fallback for callers that have one credential;
    // it is never inserted under any other provider name.
    if (!keys[tutorProvider]) keys[tutorProvider] = apiKey;
  }
  if (supervisorProvider && typeof supervisorApiKey === "string" && supervisorApiKey.trim()) {
    if (!keys[supervisorProvider]) keys[supervisorProvider] = supervisorApiKey;
  }

  return {
    tutorApiKey: tutorProvider ? keys[tutorProvider] || null : null,
    supervisorApiKey: supervisorProvider ? keys[supervisorProvider] || null : null,
    tutorProvider,
    supervisorProvider,
    // #1645: the complete provider -> secret map. Forwarded verbatim to Core so
    // its fleet-down fallback can pick ANY keyed BYOK provider, not just the one
    // backing the selected model.
    allKeys: keys,
  };
}

// #999/#1001: bound the complete EduAI call, including the one permitted
// retry, so a transient failure cannot turn into an unbounded wait.
const EDUAI_CALL_TIMEOUT_MS = Number(process.env.EDUAI_CALL_TIMEOUT_MS) || 45_000;
// #2028: one deadline for a whole study buddy turn (every tutor + supervisor
// call), kept under the client's 60s CHAT_TIMEOUT_MS so the server answers first.
const EDUAI_TURN_TIMEOUT_MS = Number(process.env.EDUAI_TURN_TIMEOUT_MS) || 50_000;
const EDUAI_RETRY_DELAY_MS = 250;
const EDUAI_MAX_ATTEMPTS = 2;
const TIMEOUT_MESSAGE = "The AI study buddy took too long to respond. Please try again.";
const SAFE_AI_ERROR_CODES = new Set(["TIMEOUT", "RATE_LIMITED"]);
const SAFE_AI_LOG_EVENTS = new Set([
  "missing_session_cookie",
  "missing_user_api_key",
  "invalid_model_id",
  "upstream_retry",
  "upstream_http_error",
  "unexpected_response_format",
  "call_timed_out",
  "call_failed",
  "supervisor_verdict_parse_failed",
  "supervisor_review_failed",
  "teach_response_failed",
  "guide_response_failed",
  "custom_response_failed",
  "guidance_route_failed",
  "custom_route_failed",
  "service_key_unset",
]);
const SAFE_AI_LOG_NUMBER_KEYS = [
  "status",
  "attempt",
  "maxAttempts",
  "durationMs",
  "timeoutMs",
  "retryAfter",
];
const SAFE_AI_LOG_IDENTIFIER_KEYS = ["requestId", "correlationId", "traceId"];
const SAFE_AI_LOG_TYPES = new Set([
  "array",
  "bigint",
  "boolean",
  "function",
  "null",
  "number",
  "object",
  "string",
  "symbol",
  "undefined",
]);
const SAFE_AI_LOG_MODES = new Set(["teach", "guide", "custom"]);

function normalizeDiagnosticIdentifier(value) {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > 128) return undefined;
  return /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(normalized) ? normalized : undefined;
}

function readHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name) || undefined;
  if (typeof headers !== "object") return undefined;

  const matchingKey = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
  return matchingKey ? headers[matchingKey] : undefined;
}

function getCorrelationMetadata(headers) {
  return {
    requestId: readHeader(headers, "x-request-id"),
    correlationId: readHeader(headers, "x-correlation-id"),
    traceId: readHeader(headers, "x-trace-id"),
  };
}

function getValueType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function sanitizeAiLogMetadata(metadata = {}) {
  const sanitized = {};

  for (const key of SAFE_AI_LOG_NUMBER_KEYS) {
    const value = metadata[key];
    if (Number.isInteger(value) && value >= 0) sanitized[key] = value;
  }

  for (const key of SAFE_AI_LOG_IDENTIFIER_KEYS) {
    const value = normalizeDiagnosticIdentifier(metadata[key]);
    if (value) sanitized[key] = value;
  }

  if (SAFE_AI_LOG_TYPES.has(metadata.responseType)) {
    sanitized.responseType = metadata.responseType;
  }
  if (SAFE_AI_LOG_TYPES.has(metadata.contentType)) {
    sanitized.contentType = metadata.contentType;
  }
  if (SAFE_AI_LOG_MODES.has(metadata.mode)) sanitized.mode = metadata.mode;
  if (SAFE_AI_ERROR_CODES.has(metadata.code)) sanitized.code = metadata.code;

  return sanitized;
}

function getResponseLogMetadata(response, metadata = {}) {
  return sanitizeAiLogMetadata({
    ...metadata,
    status: response?.status,
    ...getCorrelationMetadata(response?.headers),
  });
}

/**
 * Extract only diagnostics that are safe to log or return as correlation
 * metadata. Error messages, stacks, causes, response bodies, URLs, and
 * arbitrary properties are intentionally never copied.
 */
export function getSafeAiErrorMetadata(error, depth = 0) {
  const responseMetadata = sanitizeAiLogMetadata({
    status: error?.response?.status,
    ...getCorrelationMetadata(error?.response?.headers),
  });
  const directMetadata = sanitizeAiLogMetadata({
    status: error?.status,
    code: error?.code,
    retryAfter: error?.retryAfter,
    requestId: error?.requestId,
    correlationId: error?.correlationId,
    traceId: error?.traceId,
  });
  const causeMetadata =
    depth < 1 && error?.cause && error.cause !== error
      ? getSafeAiErrorMetadata(error.cause, depth + 1)
      : {};

  return sanitizeAiLogMetadata({
    ...causeMetadata,
    ...responseMetadata,
    ...directMetadata,
  });
}

/**
 * Emit one structured, allowlisted AI diagnostic event. The final allowlist
 * drops every field that could carry an error message, body, URL, or stack.
 */
export function logAiGuidanceEvent(level, event, metadata = {}) {
  const safeMetadata = sanitizeAiLogMetadata(metadata);
  const safeEvent = SAFE_AI_LOG_EVENTS.has(event) ? event : "unknown_event";
  const message = `[aiGuidance] ${safeEvent}`;

  if (level === "warn") {
    console.warn(message, safeMetadata);
  } else {
    console.error(message, safeMetadata);
  }

  return safeMetadata;
}

function resolveRetryDelayMs(retryAfter, remainingMs, nowMs = Date.now()) {
  const safeRemainingMs = Math.max(remainingMs, 0);
  let requestedDelayMs = EDUAI_RETRY_DELAY_MS;

  if (typeof retryAfter === "string") {
    const value = retryAfter.trim();

    if (/^-?\d+(?:\.\d+)?$/.test(value)) {
      requestedDelayMs = Number(value) * 1_000;
    } else {
      const retryAt = Date.parse(value);
      if (Number.isFinite(retryAt)) {
        requestedDelayMs = retryAt - nowMs;
      }
    }
  }

  return Math.min(Math.max(requestedDelayMs, 0), safeRemainingMs);
}

function isRetryableEduAiResponse(status, errorText) {
  if (status === 503) {
    return true;
  }

  if (status !== 429) {
    return false;
  }

  // /api/completion currently normalizes provider failures to 502, so a 429
  // here is normally proxy-level. Preserve one retry unless this is the known
  // Core application rate-limit payload, whose window is much longer than the
  // bounded backoff.
  try {
    const coreError = JSON.parse(errorText)?.error;
    return coreError !== "RATE_LIMITED" && coreError !== "Too Many Requests";
  } catch {
    return true;
  }
}

function eduAiErrorMessage(status, errorText) {
  let detail = "";
  try {
    const coreError = JSON.parse(errorText)?.error;
    if (typeof coreError === "string" && coreError.trim()) {
      detail = `: ${coreError.trim()}`;
    }
  } catch {
    // Non-JSON proxy responses keep the established status-only message.
  }
  return `AI API returned status ${status}${detail}`;
}

/**
 * #1757: how long Core asked us to wait, in seconds — its JSON `retryAfter`
 * when present, else the `Retry-After` header. Null when neither is a
 * positive whole number (an HTTP-date header is left to the generic wording).
 */
function eduAiRetryAfterSeconds(errorText, retryAfterHeader) {
  let fromBody;
  try {
    fromBody = JSON.parse(errorText)?.retryAfter;
  } catch {
    fromBody = undefined;
  }
  for (const candidate of [fromBody, retryAfterHeader]) {
    const seconds = Number(candidate);
    if (Number.isInteger(seconds) && seconds > 0) return seconds;
  }
  return null;
}

/**
 * Single logical call to the EduAI chat completion endpoint. Transient 429 or
 * 503 responses receive one bounded retry within the existing timeout.
 *
 * Why both a cookie AND an apiKey: EduAI authenticates the *caller*
 * (this server, on behalf of a logged-in user) via the session cookie, but
 * the actual upstream LLM call is billed against the *user's* personal
 * provider key (OpenAI/Anthropic/Google). The provider key never lands in
 * our DB — it transits straight through to EduAI in the request body.
 */
async function callEduAI({
  systemPrompt,
  userMessage,
  modelId = null,
  cookie,
  userApiKey,
  // #1645: every BYOK secret the student holds (provider -> key), so Core can
  // fall back to another keyed provider when the UBC fleet is down. Falls back
  // to just the selected provider's `userApiKey` when omitted.
  providerApiKeys = null,
  // #1899: providers Core serves with the deployment's own key, so they need
  // no student key either.
  coreKeyedProviders = null,
  chatId = null,
  messageId = null,
  courseCode = null,
  // Core Course CUID (AI Tutor `course.coreOfferingId`). Send this for linked
  // offerings so a mismatched/stripped courseCode cannot yield COURSE_REQUIRED
  // (#657 / #1021). Note: Core still resolves `courseCode` first when both are
  // present (`effectiveCourseId = resolvedCourseId || courseId` in chat.ts) —
  // courseId is the fallback when code lookup fails, not a preferred override.
  courseId = null,
  // #2028: epoch-ms turn deadline; the call gets min(per-call limit, time left).
  turnDeadline = null,
  signal,
}) {
  const endpoint = getEduAiCompletionUrl();
  const model = modelId || process.env.EDUAI_MODEL || DEFAULT_TUTOR_MODEL;

  if (!cookie) {
    logAiGuidanceEvent("error", "missing_session_cookie");
    const error = new Error("Session cookie is required for EduAI calls");
    error.status = 401;
    throw error;
  }

  // Model IDs are namespaced "provider:model" (e.g. "google:gemini-2.5-flash");
  // the provider half indexes into the apiKeys map sent to EduAI.
  const [provider] = model.split(":");
  if (!provider) {
    logAiGuidanceEvent("error", "invalid_model_id");
    throw new Error("Invalid model ID format");
  }

  // #1645: a BYOK key is required only for BYOK providers. UBC-hosted models
  // (vllm/ollama) are served with the deployment key Core injects, so they may
  // proceed with no student key at all.
  if (providerRequiresApiKey(provider) && !userApiKey && !coreKeyedProviders?.has(provider)) {
    logAiGuidanceEvent("error", "missing_user_api_key");
    const error = new Error("API key is required");
    error.status = 400;
    throw error;
  }

  const userMessageId = messageId || randomUUID();
  // Forward EVERY held BYOK key, not only the selected provider's, so Core's
  // fleet-down fallback can switch to another keyed provider (#1645). The
  // selected provider's `userApiKey` is still included even if it wasn't in the
  // map. For UBC-hosted providers with no keys held at all this stays empty, so
  // Core falls through to its own deployment settings.
  const heldKeys = {};
  const storedProviders = new Set();
  if (providerApiKeys && typeof providerApiKeys === "object" && !Array.isArray(providerApiKeys)) {
    for (const [providerId, secret] of Object.entries(providerApiKeys)) {
      const value =
        typeof secret === "string"
          ? secret
          : secret && typeof secret === "object" && typeof secret.apiKey === "string"
            ? secret.apiKey
            : null;
      if (!value || !value.trim()) continue;
      if (value === CORE_STORED_KEY) storedProviders.add(providerId);
      else heldKeys[providerId] = value;
    }
  }
  if (
    typeof userApiKey === "string" &&
    userApiKey.trim() &&
    userApiKey !== CORE_STORED_KEY &&
    !heldKeys[provider]
  ) {
    heldKeys[provider] = userApiKey;
  } else if (userApiKey === CORE_STORED_KEY) {
    storedProviders.add(provider);
  }
  const apiKeys = {};
  for (const [providerId, secret] of Object.entries(heldKeys)) {
    apiKeys[providerId] = { apiKey: secret, isEnabled: true };
  }
  for (const storedProvider of storedProviders) {
    if (!apiKeys[storedProvider]) apiKeys[storedProvider] = { isEnabled: true };
  }

  // Same trim/omit helper as getCoreCourseId — keep one rule for whitespace.
  const trimmedCourseId = trimNonEmpty(courseId);
  const trimmedCourseCode = trimNonEmpty(courseCode);

  const requestBody = {
    messages: [{ id: userMessageId, role: "user", content: userMessage }],
    systemPrompt,
    model,
    apiKeys,
    streaming: false,
    routingContext: { feature: "tutor", jobType: "interactive" },
    // `undefined` is dropped by JSON.stringify, so an unlinked offering sends
    // no key at all rather than an explicit null Core would have to interpret.
    chatId: chatId || undefined,
    courseId: trimmedCourseId ?? undefined,
    courseCode: trimmedCourseCode ?? undefined,
  };

  // Core's mutation guard (`apps/core/app/root.tsx`) fails an unsafe-method
  // request that carries a cookie closed with CROSS_ORIGIN_MUTATION unless it
  // proves same-origin (Origin/Referer/Sec-Fetch-Site) or presents the service
  // key. A server-to-server `fetch` adds no Origin/Referer, so in a split-origin
  // topology the completion call is rejected before any model runs (#1647).
  // Send the service-key Bearer like the other `eduaiClient` reads do; keep the
  // cookie for user identity / rate-limiting. Omit the header when the key is
  // unset so same-origin dev stacks are unaffected.
  //
  // The Bearer is the env `EDUAI_API_KEY` — the only source Core's guard
  // validates against (`hasValidServiceKey` compares Core's own env key). A DB
  // admin override can't authenticate here because Core never sees it, so
  // `serviceAuthHeader` deliberately sends the shared env key (#1647 review).
  const authHeader = serviceAuthHeader();
  if (!authHeader.Authorization) {
    // No env service key. Same-origin dev stacks are fine (the guard
    // never triggers), but a split-origin deploy that reaches here will 403 at
    // Core's mutation guard — leave a breadcrumb so that misconfig is
    // diagnosable. The key itself is never logged.
    logAiGuidanceEvent("warn", "service_key_unset");
  }

  const callStartedAt = Date.now();
  const timeoutMs =
    turnDeadline == null
      ? EDUAI_CALL_TIMEOUT_MS
      : Math.min(EDUAI_CALL_TIMEOUT_MS, Math.max(turnDeadline - callStartedAt, 0));

  try {
    if (timeoutMs <= 0) {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    const deadline = callStartedAt + timeoutMs;
    // The same signal covers both attempts and the backoff, so the complete
    // logical call stays within `timeoutMs`.
    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);

    for (let attempt = 1; attempt <= EDUAI_MAX_ATTEMPTS; attempt += 1) {
      const attemptStartedAt = Date.now();
      const headers = {
        "Content-Type": "application/json",
        cookie,
      };
      // `Object.assign` (not spread) keeps the `no-conditional-empty-object-spread`
      // lint rule happy while still adding the Bearer only when a key exists.
      Object.assign(headers, authHeader);
      const response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody),
        signal: requestSignal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        const responseMetadata = getResponseLogMetadata(response, {
          attempt,
          maxAttempts: EDUAI_MAX_ATTEMPTS,
          durationMs: Date.now() - attemptStartedAt,
        });
        const shouldRetry =
          isRetryableEduAiResponse(response.status, errorText) && attempt < EDUAI_MAX_ATTEMPTS;

        if (shouldRetry) {
          logAiGuidanceEvent("warn", "upstream_retry", responseMetadata);
          const nowMs = Date.now();
          const remainingMs = Math.max(deadline - nowMs, 0);
          const retryDelayMs = resolveRetryDelayMs(
            response.headers.get("Retry-After"),
            remainingMs,
            nowMs,
          );
          await wait(retryDelayMs, undefined, { signal: requestSignal });
          requestSignal.throwIfAborted();
          if (Date.now() >= deadline) {
            throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
          }
          continue;
        }

        logAiGuidanceEvent("error", "upstream_http_error", responseMetadata);
        const error = new Error(eduAiErrorMessage(response.status, errorText));
        error.status = response.status;
        if (response.status === 429) {
          error.code = "RATE_LIMITED";
          const retryAfter = eduAiRetryAfterSeconds(errorText, response.headers.get("Retry-After"));
          if (retryAfter !== null) error.retryAfter = retryAfter;
        }
        error.requestId = responseMetadata.requestId;
        error.correlationId = responseMetadata.correlationId;
        error.traceId = responseMetadata.traceId;
        throw error;
      }

      const data = await response.json();
      if (data?.content && typeof data.content === "string") {
        return {
          message: data.content,
          chatId: data.chatId || chatId || null,
        };
      }

      const responseMetadata = getResponseLogMetadata(response, {
        attempt,
        maxAttempts: EDUAI_MAX_ATTEMPTS,
        durationMs: Date.now() - attemptStartedAt,
        responseType: getValueType(data),
        contentType: getValueType(data?.content),
      });
      logAiGuidanceEvent("error", "unexpected_response_format", responseMetadata);
      const error = new Error("Invalid response format from AI API");
      error.requestId = responseMetadata.requestId;
      error.correlationId = responseMetadata.correlationId;
      error.traceId = responseMetadata.traceId;
      throw error;
    }
  } catch (error) {
    if (signal?.aborted) {
      // The caller's own signal (not our timeout) fired — a genuine
      // cancellation, not a timeout. Rethrow as-is so the route layer can
      // detect `signal.aborted` and skip persistence/response-writing
      // instead of mapping it to a 504.
      throw error;
    }
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      logAiGuidanceEvent("error", "call_timed_out", {
        timeoutMs,
        durationMs: Date.now() - callStartedAt,
        ...getSafeAiErrorMetadata(error),
      });
      const timeoutError = new Error(TIMEOUT_MESSAGE);
      timeoutError.status = 504;
      timeoutError.code = "TIMEOUT";
      throw timeoutError;
    }
    logAiGuidanceEvent("error", "call_failed", {
      durationMs: Date.now() - callStartedAt,
      ...getSafeAiErrorMetadata(error),
    });
    throw error;
  }
}

async function getPromptTemplateBySlug(slug) {
  return prisma.promptTemplate.findUnique({ where: { slug } });
}

/**
 * LLMs frequently wrap JSON output in ```json ... ``` fences despite explicit
 * "respond with JSON only" instructions. Stripping the fence before parsing
 * is cheaper and more reliable than retrying.
 */
function stripMarkdownFence(rawText) {
  let value = rawText.trim();
  if (value.startsWith("```")) {
    value = value
      .replace(/```json?\n?/g, "")
      .replace(/```/g, "")
      .trim();
  }
  return value;
}

/**
 * Reduce the supervisor response to the only decision the server trusts.
 * The supervisor sees hidden answer context, so none of its free-form output
 * may flow into tutor prompts, student responses, or persisted traces.
 */
function normalizeSupervisorVerdict(verdict) {
  const value = verdict && typeof verdict === "object" && !Array.isArray(verdict) ? verdict : {};
  return { approved: value.approved === true };
}

/**
 * Run the supervisor pass over a tutor draft and return a normalized verdict.
 *
 * Strategy: ask once, parse; on parse failure, ask again with the parse error
 * appended to the prompt so the model can self-correct. After two failed
 * parses we synthesize a conservative deny verdict (approved=false with a
 * generic safe response) — better to be vague than to leak the answer or
 * surface a 5xx to the student.
 */
/**
 * #2387: largest tutor or supervisor message that may carry course material.
 * Below Core's `/api/completion` per-message cap (32,768 characters) with room
 * for the supervisor's parse-retry suffix.
 */
const MODEL_MESSAGE_CHAR_LIMIT = 32_000;

async function callSupervisor({
  studentMessage,
  visibleContext,
  hiddenContext,
  // #2387: course-material blocks, passed beside the contexts rather than
  // inside them because the contexts are copied into the stored trace.
  tutorMaterialBlock = "",
  supervisorMaterialBlock = "",
  tutorResponse,
  supervisorModelId,
  cookie,
  userApiKey,
  providerApiKeys = null,
  coreKeyedProviders = null,
  courseCode = null,
  courseId = null,
  turnDeadline = null,
  signal,
}) {
  const template = await getPromptTemplateBySlug("supervisor-prompt");
  if (!template) {
    throw new Error("Supervisor prompt template not configured");
  }

  const buildUserMessage = (parseErrorDetails = null) => {
    // The supervisor sees the tutor's course material as part of what the
    // tutor saw, and the solutions only in the hidden section.
    const compose = (tutorBlock, supervisorBlock) => `VISIBLE STUDENT CONTEXT:
${tutorBlock ? `${visibleContext}\n\n${tutorBlock}` : visibleContext}

HIDDEN REVIEW CONTEXT (NOT FOR TUTOR):
${supervisorBlock ? `${hiddenContext}\n\n${supervisorBlock}` : hiddenContext}

LATEST STUDENT MESSAGE:
${studentMessage}

TUTOR DRAFT RESPONSE:
${tutorResponse}`;
    // #2387: the material blocks must never push the supervisor's message past
    // Core's per-message cap, which would fail a turn that worked before. Drop
    // the tutor's copy first (the supervisor already has the draft), then the
    // solutions, ending at exactly today's message.
    const withBoth = compose(tutorMaterialBlock, supervisorMaterialBlock);
    const withSolutions = compose("", supervisorMaterialBlock);
    const base =
      withBoth.length <= MODEL_MESSAGE_CHAR_LIMIT
        ? withBoth
        : withSolutions.length <= MODEL_MESSAGE_CHAR_LIMIT
          ? withSolutions
          : compose("", "");

    if (!parseErrorDetails) return base;
    return `${base}

YOUR PREVIOUS RESPONSE WAS NOT VALID JSON.
PARSE ERROR: ${parseErrorDetails}
RESPOND WITH ONLY VALID JSON.`;
  };

  const attemptParse = async (parseErrorDetails = null) => {
    const result = await callEduAI({
      systemPrompt: template.systemPrompt,
      userMessage: buildUserMessage(parseErrorDetails),
      modelId: supervisorModelId,
      cookie,
      userApiKey,
      providerApiKeys,
      coreKeyedProviders,
      courseCode,
      courseId,
      turnDeadline,
      signal,
    });

    try {
      const verdict = JSON.parse(stripMarkdownFence(result.message));
      return { ok: true, verdict: normalizeSupervisorVerdict(verdict) };
    } catch (parseError) {
      return { ok: false, parseError };
    }
  };

  const first = await attemptParse();
  if (first.ok) {
    return { ...first.verdict, parseFailed: false };
  }

  const second = await attemptParse(first.parseError?.message || "Invalid JSON");
  if (second.ok) {
    return { ...second.verdict, parseFailed: false };
  }

  logAiGuidanceEvent("error", "supervisor_verdict_parse_failed", {
    attempt: 2,
    maxAttempts: 2,
    ...getSafeAiErrorMetadata(second.parseError),
  });
  return {
    approved: false,
    parseFailed: true,
  };
}

/**
 * Substitute well-known placeholder tokens in a stored prompt template.
 * Tokens (`[INSERT TOPIC HERE]`, `[ENTER TOPIC]`, `[ENTER KNOWLEDGE LEVEL]`)
 * are a contract with the prompt-template authoring UI — keep in sync if
 * either side changes.
 */
function buildSystemPrompt(templateContent, context = {}) {
  let systemPrompt =
    templateContent ||
    "You are a helpful teaching assistant who guides students toward understanding without revealing answers directly.";

  if (context.topic) {
    systemPrompt = systemPrompt.replace(/\[INSERT TOPIC HERE\]/g, context.topic);
    systemPrompt = systemPrompt.replace(/\[ENTER TOPIC\]/g, context.topic);
  }

  if (context.knowledgeLevel) {
    systemPrompt = systemPrompt.replace(/\[ENTER KNOWLEDGE LEVEL\]/g, context.knowledgeLevel);
  }

  return systemPrompt;
}

function buildTeachUserMessage({ topicName, message, hints }) {
  const topicText = topicName ? `Topic: ${topicName}\n\n` : "";
  const hintsText = formatActivityHints(hints);
  return `${topicText}${hintsText ? `${hintsText}\n\n` : ""}Student request: ${message}`;
}

// Read from the stored activity config, never the client payload.
function getActivityHints(activity) {
  const hints = activity?.config?.hints;
  if (!Array.isArray(hints)) return [];
  return hints.filter((hint) => typeof hint === "string" && hint.trim()).map((h) => h.trim());
}

function formatActivityHints(hints) {
  if (!Array.isArray(hints) || hints.length === 0) return "";
  const lines = hints.map((hint) => `- ${hint}`).join("\n");
  return `Instructor-provided hints (use these to nudge the student; the student may already have revealed them):\n${lines}`;
}

/**
 * Format the testable question bank as a supervisor-only context block.
 * Answers and choices are included so the supervisor can verify the tutor
 * never reveals them. Returns an empty string when the list is empty.
 */
function buildQuestionBankContext(questions) {
  if (!Array.isArray(questions) || questions.length === 0) return "";

  const lines = [
    "Course Testable Question Bank (supervisor reference only — do not reveal to student):",
  ];
  questions.forEach((q, i) => {
    lines.push(`${i + 1}. [${q.type}, ${q.difficulty}] ${q.content}`);
    if (Array.isArray(q.choices) && q.choices.length > 0) {
      const choiceStr = q.choices.map((c) => `${c.letter}. ${c.text}`).join(", ");
      lines.push(`   Choices: ${choiceStr}`);
    }
    if (q.answer) {
      lines.push(`   Answer: ${q.answer}`);
    }
  });
  return lines.join("\n");
}

/**
 * Render a guide-mode user message: the question, MCQ options (if any), the
 * student's current answer, and the student's natural-language ask. The
 * tutor sees the answer choices but NOT the answer key — that lives in the
 * supervisor's hidden context only.
 */
function buildGuideUserMessage(activity, { message, studentAnswer }) {
  const config = activity.config || {};
  const questionType = config.questionType || "MCQ";
  const question = config.question || activity.instructionsMd || "No question text provided.";

  let base = `Question: ${question}`;
  // The tutor can't see the image, only the instructor's description of it.
  if (config.figure?.alt) base += `\n\nFigure shown with the question: ${config.figure.alt}`;
  if (questionType === "MCQ") {
    // Tolerate two historical shapes: `options: [...]` and `options: { choices: [...] }`.
    const options = Array.isArray(config.options)
      ? config.options
      : config.options && Array.isArray(config.options.choices)
        ? config.options.choices
        : [];

    if (options.length > 0) {
      base += "\n\nOptions:\n";
      options.forEach((option, idx) => {
        const letter = String.fromCharCode(65 + idx);
        base += `${letter}. ${option}\n`;
      });
    }
  }

  if (studentAnswer !== null && studentAnswer !== undefined && String(studentAnswer).length > 0) {
    // Numeric answers are MCQ option indices; map to A/B/C/... letters.
    const answerText =
      typeof studentAnswer === "number"
        ? String.fromCharCode(65 + studentAnswer)
        : String(studentAnswer);
    base += `\n\nStudent answer: ${answerText}`;
  }

  const hintsText = formatActivityHints(getActivityHints(activity));
  if (hintsText) base += `\n\n${hintsText}`;

  base += `\n\nStudent request: ${message}`;
  return base;
}

/**
 * Render the answer key block for the supervisor's hidden context.
 * This text is supervisor-only — the tutor must never see the correct answer
 * for guide-mode questions or it will reveal it.
 */
function formatAnswerKey(activity, studentAnswer) {
  const config = activity.config || {};
  const questionType = config.questionType || "MCQ";

  if (questionType === "MCQ") {
    const correctIndex = config.answer?.correctIndex;
    const options = Array.isArray(config.options)
      ? config.options
      : config.options && Array.isArray(config.options.choices)
        ? config.options.choices
        : [];

    if (typeof correctIndex === "number") {
      const label = String.fromCharCode(65 + correctIndex);
      const answerText = options[correctIndex] ? `${label}. ${options[correctIndex]}` : label;
      return `Correct answer: ${answerText}`;
    }
  }

  if (
    questionType === "SHORT_TEXT" &&
    typeof config.answer?.text === "string" &&
    config.answer.text.trim()
  ) {
    return `Correct answer: ${config.answer.text.trim()}`;
  }

  if (studentAnswer !== null && studentAnswer !== undefined && String(studentAnswer).length > 0) {
    return `Student submitted answer: ${String(studentAnswer)}`;
  }

  return "Correct answer: unavailable";
}

function buildTeachSupervisorContexts({ topicName, knowledgeLevel, message, hints }) {
  const visibleContext = buildTeachUserMessage({ topicName, message, hints });
  const hiddenContext = `${visibleContext}\n\nKnowledge level: ${knowledgeLevel}\n\nThis is a teaching exchange. The tutor should stay concise, encouraging, and avoid doing the student’s thinking for them.`;
  return { visibleContext, hiddenContext };
}

/**
 * Build the visible/hidden context pair for guide-mode supervision. The
 * hidden block injects the answer key — only the supervisor sees this; the
 * tutor receives `visibleContext` (plus optional supervisor feedback).
 */
function buildGuideSupervisorContexts(activity, { knowledgeLevel, message, studentAnswer }) {
  const visibleContext = buildGuideUserMessage(activity, { message, studentAnswer });
  const hiddenContext = `${visibleContext}\n\nKnowledge level: ${knowledgeLevel}\n\nANSWER KEY FOR SUPERVISOR ONLY:\n${formatAnswerKey(
    activity,
    studentAnswer,
  )}`;
  return { visibleContext, hiddenContext };
}

/**
 * The dual-loop driver: ask the tutor, ask the supervisor, repeat up to N
 * times if the supervisor rejects, otherwise short-circuit on first approval
 * or fall back to the supervisor's safe response on exhaustion.
 *
 * Why a `trace` object: every iteration's draft + verdict is captured so the
 * route handler can persist it for instructor review of model behavior.
 *
 * Returned shape always includes a `finalOutcome` discriminator:
 *   - 'single_pass'  — dual-loop disabled, tutor draft returned as-is
 *   - 'approved'     — supervisor approved within iteration budget
 *   - 'safe_fallback'— iterations exhausted (or the turn deadline hit after at
 *                      least one reviewed draft), returning supervisor safe text
 *   - 'error'        — set by callers on thrown errors (see catch blocks)
 *
 * #2028: a timeout before any draft was reviewed rethrows the 504.
 */
async function supervisedGenerate(generateFn, context) {
  let currentChatId = context.chatId;
  const trace = {
    tutorModelId: context.tutorModelId,
    supervisorModelId: context.supervisorModelId,
    visibleContext: context.visibleContext,
    hiddenContext: context.hiddenContext,
    iterations: [],
    dualLoopEnabled: context.dualLoopEnabled,
    maxSupervisorIterations: context.maxSupervisorIterations,
  };

  // Dual-loop disabled: skip supervision entirely (admin policy override).
  if (!context.dualLoopEnabled) {
    const tutorResult = await generateFn(currentChatId || null, false);
    currentChatId = tutorResult.chatId || currentChatId;
    trace.iterations.push({
      iteration: 1,
      tutorDraft: tutorResult.message,
      supervisorVerdict: null,
    });
    return {
      message: tutorResult.message,
      chatId: currentChatId,
      trace: {
        ...trace,
        finalOutcome: "single_pass",
        finalResponse: tutorResult.message,
        iterationCount: 1,
      },
    };
  }

  const safeFallback = (turnDeadlineReached = false) => {
    const fallbackTrace = {
      ...trace,
      finalOutcome: "safe_fallback",
      finalResponse: FALLBACK_MESSAGE,
      iterationCount: trace.iterations.length,
    };
    if (turnDeadlineReached) fallbackTrace.turnDeadlineReached = true;
    return { message: FALLBACK_MESSAGE, chatId: currentChatId, trace: fallbackTrace };
  };
  // Rejected drafts are never shown, so once one pass was reviewed the best
  // reply left at the deadline is the same fallback as running out of passes.
  const isTurnTimeout = (error) => error?.code === "TIMEOUT" && trace.iterations.length > 0;

  for (let iteration = 0; iteration < context.maxSupervisorIterations; iteration += 1) {
    const isRevision = iteration > 0;
    let tutorResult;
    try {
      tutorResult = await generateFn(currentChatId, isRevision, context.lastFeedback);
    } catch (tutorError) {
      if (isTurnTimeout(tutorError)) return safeFallback(true);
      throw tutorError;
    }
    currentChatId = tutorResult.chatId || currentChatId;

    const traceIteration = {
      iteration: iteration + 1,
      tutorDraft: tutorResult.message,
      supervisorVerdict: null,
    };

    try {
      const verdict = await callSupervisor({
        studentMessage: context.originalStudentMessage,
        visibleContext: context.visibleContext,
        hiddenContext: context.hiddenContext,
        tutorMaterialBlock: context.tutorMaterialBlock,
        supervisorMaterialBlock: context.supervisorMaterialBlock,
        tutorResponse: tutorResult.message,
        supervisorModelId: context.supervisorModelId,
        cookie: context.cookie,
        userApiKey: context.supervisorApiKey,
        providerApiKeys: context.providerApiKeys,
        coreKeyedProviders: context.coreKeyedProviders,
        courseCode: context.courseCode,
        courseId: context.courseId,
        turnDeadline: context.turnDeadline,
        signal: context.signal,
      });

      traceIteration.supervisorVerdict = verdict;
      trace.iterations.push(traceIteration);

      if (verdict.approved) {
        return {
          message: tutorResult.message,
          chatId: currentChatId,
          trace: {
            ...trace,
            finalOutcome: "approved",
            finalResponse: tutorResult.message,
            iterationCount: trace.iterations.length,
          },
        };
      }

      // Carry feedback into next iteration; generateFn prepends it as
      // `[SUPERVISOR FEEDBACK: ...]` to the user message.
      context.lastFeedback = SUPERVISOR_REVISION_FEEDBACK;
    } catch (supervisorError) {
      if (isTurnTimeout(supervisorError)) return safeFallback(true);
      logAiGuidanceEvent(
        "error",
        "supervisor_review_failed",
        getSafeAiErrorMetadata(supervisorError),
      );
      throw new Error(SUPERVISOR_ERROR_MESSAGE, { cause: supervisorError });
    }
  }

  return safeFallback();
}

/**
 * Adapter that closes over per-mode prompt + user-message builders and hands
 * them to `supervisedGenerate`. Each public `generate*Response` function
 * funnels through here so the dual-loop semantics are identical across modes.
 */
async function generateWithSupervisor({
  systemPrompt,
  buildUserMessage,
  originalStudentMessage,
  visibleContext,
  hiddenContext,
  tutorModelId,
  supervisorModelId,
  dualLoopEnabled,
  maxSupervisorIterations,
  cookie,
  apiKey,
  apiKeys,
  supervisorApiKey,
  chatId,
  messageId,
  courseCode,
  courseId = null,
  // #2387: this turn's course passages, fetched once by the route.
  coursePassages = EMPTY_COURSE_PASSAGES,
  signal,
}) {
  const turnDeadline = Date.now() + EDUAI_TURN_TIMEOUT_MS;
  // Built once so every draft and check in the loop sees the same material.
  // Kept out of visibleContext/hiddenContext, which the stored trace copies.
  const tutorMaterialBlock = buildTutorMaterialBlock(coursePassages.tutor);
  const supervisorMaterialBlock = buildSupervisorMaterialBlock(coursePassages.supervisor);
  const effectiveTutorModelId = tutorModelId || process.env.EDUAI_MODEL || DEFAULT_TUTOR_MODEL;
  const effectiveSupervisorModelId =
    supervisorModelId || process.env.EDUAI_MODEL || DEFAULT_TUTOR_MODEL;
  const resolvedKeys = resolveProviderApiKeys({
    apiKey,
    apiKeys,
    supervisorApiKey,
    tutorModelId: effectiveTutorModelId,
    supervisorModelId: effectiveSupervisorModelId,
  });
  // #1899: Core serves a provider it holds a deployment key for, so a student
  // without a key of their own can still use it. Ask Core only when a key is
  // missing, so a student who brings their own key costs no extra catalog read.
  const missingKey = (provider, key) => providerRequiresApiKey(provider) && !key;
  const tutorKeyMissing = missingKey(resolvedKeys.tutorProvider, resolvedKeys.tutorApiKey);
  const coreCatalog =
    tutorKeyMissing || missingKey(resolvedKeys.supervisorProvider, resolvedKeys.supervisorApiKey)
      ? await loadProvidersWithCoreKey()
      : new Set();
  // A Core outage is not the student's missing key; say so instead of a 400.
  if (tutorKeyMissing && coreCatalog === null) {
    const error = new Error("AI models are temporarily unavailable. Please try again.");
    error.status = 503;
    throw error;
  }
  const coreKeyedProviders = coreCatalog ?? new Set();
  const keyAvailable = (provider, key) =>
    !missingKey(provider, key) || coreKeyedProviders.has(provider);

  // #1645: BYOK providers still require the student's key; UBC-hosted tutor
  // models (vllm/ollama) proceed with the deployment key Core injects.
  if (!keyAvailable(resolvedKeys.tutorProvider, resolvedKeys.tutorApiKey)) {
    const error = new Error("API key is required for the selected tutor provider");
    error.status = 400;
    throw error;
  }

  // A supervisor request is an independent provider call. It is available when
  // its provider has its own credential OR is UBC-hosted (server key). For a
  // BYOK supervisor provider with no key we skip that stage rather than
  // relabelling the tutor secret and sending it to the wrong upstream.
  const supervisionAvailable = keyAvailable(
    resolvedKeys.supervisorProvider,
    resolvedKeys.supervisorApiKey,
  );
  const context = {
    originalStudentMessage,
    visibleContext,
    hiddenContext,
    tutorMaterialBlock,
    supervisorMaterialBlock,
    tutorModelId: effectiveTutorModelId,
    supervisorModelId: effectiveSupervisorModelId,
    cookie,
    userApiKey: resolvedKeys.tutorApiKey,
    supervisorApiKey: resolvedKeys.supervisorApiKey,
    providerApiKeys: resolvedKeys.allKeys,
    coreKeyedProviders,
    chatId,
    dualLoopEnabled: dualLoopEnabled && supervisionAvailable,
    maxSupervisorIterations,
    lastFeedback: null,
    courseCode,
    courseId,
    turnDeadline,
    signal,
  };

  const generateFn = async (currentChatId, isRevision, lastFeedback) => {
    // On revision passes we inline the supervisor's feedback so the tutor
    // can self-correct without us mutating its system prompt.
    const compose = (materialBlock) => {
      const base = materialBlock ? `${materialBlock}\n\n${buildUserMessage()}` : buildUserMessage();
      return isRevision && lastFeedback
        ? `[SUPERVISOR FEEDBACK: ${lastFeedback}]\n\n${base}`
        : base;
    };
    // #2387: the student's message has no length limit, so the material block
    // is dropped when it would push this message over Core's per-message cap.
    const withMaterial = compose(tutorMaterialBlock);
    const userMessage =
      withMaterial.length <= MODEL_MESSAGE_CHAR_LIMIT ? withMaterial : compose("");

    return callEduAI({
      systemPrompt,
      userMessage,
      modelId: effectiveTutorModelId,
      cookie,
      userApiKey: resolvedKeys.tutorApiKey,
      providerApiKeys: resolvedKeys.allKeys,
      coreKeyedProviders,
      chatId: currentChatId,
      // Each revision needs a fresh messageId so EduAI doesn't dedupe it as
      // the same turn; only the original turn reuses the caller's messageId.
      messageId: isRevision ? randomUUID() : messageId,
      courseCode,
      courseId,
      turnDeadline,
      signal,
    });
  };

  return supervisedGenerate(generateFn, context);
}

/**
 * Teach mode — open-ended exposition on a topic. Uses `learning-prompt`.
 * Supervisor sees a hidden context augmented with the student's knowledge
 * level so it can flag tutoring that's pitched too high or too low.
 */
export async function generateTeachResponse({
  activity,
  topicName,
  knowledgeLevel,
  message,
  tutorModelId = null,
  supervisorModelId = null,
  dualLoopEnabled = true,
  maxSupervisorIterations = 3,
  cookie,
  apiKey,
  apiKeys,
  supervisorApiKey,
  chatId = null,
  messageId = null,
  courseCode = null,
  courseId = null,
  testableQuestions = [],
  coursePassages = EMPTY_COURSE_PASSAGES,
  signal,
}) {
  try {
    const template = await getPromptTemplateBySlug("learning-prompt");
    if (!template) {
      throw new Error("Learning prompt template missing");
    }

    const resolvedTopicName = topicName || activity.mainTopic?.name || "the subject";
    const hints = getActivityHints(activity);
    const baseUserMessage = buildTeachUserMessage({
      topicName: resolvedTopicName,
      message,
      hints,
    });
    const { visibleContext, hiddenContext: baseHiddenContext } = buildTeachSupervisorContexts({
      topicName: resolvedTopicName,
      knowledgeLevel,
      message,
      hints,
    });
    const questionBankContext = buildQuestionBankContext(testableQuestions);
    const hiddenContext = questionBankContext
      ? `${baseHiddenContext}\n\n${questionBankContext}`
      : baseHiddenContext;

    return generateWithSupervisor({
      systemPrompt: buildSystemPrompt(template.systemPrompt, {
        topic: resolvedTopicName,
        knowledgeLevel,
      }),
      buildUserMessage: () => baseUserMessage,
      originalStudentMessage: message,
      visibleContext,
      hiddenContext,
      tutorModelId,
      supervisorModelId,
      dualLoopEnabled,
      maxSupervisorIterations,
      cookie,
      apiKey,
      apiKeys,
      supervisorApiKey,
      chatId,
      messageId,
      courseCode,
      courseId,
      coursePassages,
      signal,
    });
  } catch (error) {
    logAiGuidanceEvent("error", "teach_response_failed", getSafeAiErrorMetadata(error));
    return {
      message: GENERATION_ERROR_MESSAGE,
      chatId,
      trace: {
        tutorModelId,
        supervisorModelId,
        iterations: [],
        finalOutcome: "error",
        finalResponse: GENERATION_ERROR_MESSAGE,
        iterationCount: 0,
      },
    };
  }
}

/**
 * Guide mode — Socratic help on a graded activity. Uses `exercise-prompt`.
 * Supervisor receives the answer key in its hidden context and is expected
 * to reject any draft that reveals it.
 */
export async function generateGuideResponse({
  activity,
  knowledgeLevel,
  message,
  studentAnswer,
  tutorModelId = null,
  supervisorModelId = null,
  dualLoopEnabled = true,
  maxSupervisorIterations = 3,
  cookie,
  apiKey,
  apiKeys,
  supervisorApiKey,
  chatId = null,
  messageId = null,
  courseCode = null,
  courseId = null,
  testableQuestions = [],
  coursePassages = EMPTY_COURSE_PASSAGES,
  signal,
}) {
  try {
    const template = await getPromptTemplateBySlug("exercise-prompt");
    if (!template) {
      throw new Error("Exercise prompt template missing");
    }

    const baseUserMessage = buildGuideUserMessage(activity, { message, studentAnswer });
    const { visibleContext, hiddenContext: baseHiddenContext } = buildGuideSupervisorContexts(
      activity,
      { knowledgeLevel, message, studentAnswer },
    );
    const questionBankContext = buildQuestionBankContext(testableQuestions);
    const hiddenContext = questionBankContext
      ? `${baseHiddenContext}\n\n${questionBankContext}`
      : baseHiddenContext;

    return generateWithSupervisor({
      systemPrompt: buildSystemPrompt(template.systemPrompt, {
        topic: activity.mainTopic?.name || "the subject",
        knowledgeLevel,
      }),
      buildUserMessage: () => baseUserMessage,
      originalStudentMessage: message,
      visibleContext,
      hiddenContext,
      tutorModelId,
      supervisorModelId,
      dualLoopEnabled,
      maxSupervisorIterations,
      cookie,
      apiKey,
      apiKeys,
      supervisorApiKey,
      chatId,
      messageId,
      courseCode,
      courseId,
      coursePassages,
      signal,
    });
  } catch (error) {
    logAiGuidanceEvent("error", "guide_response_failed", getSafeAiErrorMetadata(error));
    return {
      message: GENERATION_ERROR_MESSAGE,
      chatId,
      trace: {
        tutorModelId,
        supervisorModelId,
        iterations: [],
        finalOutcome: "error",
        finalResponse: GENERATION_ERROR_MESSAGE,
        iterationCount: 0,
      },
    };
  }
}

/**
 * Custom mode — instructor-authored prompt overrides the default templates.
 * Throws if `activity.customPrompt` is empty (caller should not have routed
 * here without one). Reuses guide-mode supervisor contexts because custom
 * prompts almost always wrap a graded question.
 */
export async function generateCustomResponse({
  activity,
  topicName,
  knowledgeLevel,
  message,
  studentAnswer,
  tutorModelId = null,
  supervisorModelId = null,
  dualLoopEnabled = true,
  maxSupervisorIterations = 3,
  cookie,
  apiKey,
  apiKeys,
  supervisorApiKey,
  chatId = null,
  messageId = null,
  courseCode = null,
  courseId = null,
  testableQuestions = [],
  coursePassages = EMPTY_COURSE_PASSAGES,
  signal,
}) {
  try {
    if (!activity.customPrompt) {
      throw new Error("No custom prompt configured for this activity");
    }

    const resolvedTopicName = topicName || activity.mainTopic?.name || "the subject";
    const baseUserMessage = buildGuideUserMessage(activity, { message, studentAnswer });
    const { visibleContext, hiddenContext: baseHiddenContext } = buildGuideSupervisorContexts(
      activity,
      { knowledgeLevel, message, studentAnswer },
    );
    const questionBankContext = buildQuestionBankContext(testableQuestions);
    const hiddenContext = questionBankContext
      ? `${baseHiddenContext}\n\n${questionBankContext}`
      : baseHiddenContext;

    return generateWithSupervisor({
      systemPrompt: buildSystemPrompt(activity.customPrompt, {
        topic: resolvedTopicName,
        knowledgeLevel,
      }),
      buildUserMessage: () => baseUserMessage,
      originalStudentMessage: message,
      visibleContext,
      hiddenContext,
      tutorModelId,
      supervisorModelId,
      dualLoopEnabled,
      maxSupervisorIterations,
      cookie,
      apiKey,
      apiKeys,
      supervisorApiKey,
      chatId,
      messageId,
      courseCode,
      courseId,
      coursePassages,
      signal,
    });
  } catch (error) {
    logAiGuidanceEvent("error", "custom_response_failed", getSafeAiErrorMetadata(error));
    return {
      message: GENERATION_ERROR_MESSAGE,
      chatId,
      trace: {
        tutorModelId,
        supervisorModelId,
        iterations: [],
        finalOutcome: "error",
        finalResponse: GENERATION_ERROR_MESSAGE,
        iterationCount: 0,
      },
    };
  }
}

// Exposed for unit testing only — not part of the public API.
export const _testExports = {
  resolveRetryDelayMs,
  stripMarkdownFence,
  normalizeSupervisorVerdict,
  buildSystemPrompt,
  buildTeachUserMessage,
  buildGuideUserMessage,
  getActivityHints,
  formatActivityHints,
  formatAnswerKey,
  buildTeachSupervisorContexts,
  buildGuideSupervisorContexts,
  buildQuestionBankContext,
};
