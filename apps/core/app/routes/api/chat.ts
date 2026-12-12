import type { JsonObject, JsonValue } from "~/lib/json-value";
import { parseJsonText } from "~/lib/json-value";
import type { Prisma, User } from "@prisma/client";
import { UserRole } from "@prisma/client";
import { randomUUID } from "crypto";
import { z, ZodError } from "zod";
import {
  createDataStreamResponse,
  formatDataStreamPart,
  jsonSchema,
  Output,
  StreamData,
  streamText,
  wrapLanguageModel,
} from "ai";
import {
  createAIProviderRegistry,
  listEnabledRegistryProviders,
  mergeLocalInferenceFromEnv,
  parseModelIdentifier,
} from "~/lib/ai/providers";
import {
  classifyProviderFailure,
  classifyPublicProviderError,
  createProviderFailure,
  isProviderAbortError,
  providerFailureBody,
  providerFailureHeaders,
  providerErrorDiagnostic,
  type ProviderFailure,
} from "~/lib/ai/provider-errors.server";
import {
  activeRouterVersion,
  parseRouterMode,
  resolveRoutedModel,
  resolveRoutedModelRules,
  ROUTER_VERSION_ASSIST,
  type RouterDecision,
  type RouterMode,
} from "~/lib/ai/routing/router";
import {
  AdmissionTimeoutError,
  acquireAiAdmission,
  admissionTimeoutResponse,
  withAdmissionRelease,
} from "~/lib/ai/admission.server";
import { registerActiveChatCancellation } from "~/lib/ai/active-chat-cancellations.server";
import {
  CLOUD_PROVIDERS_DISABLED_CODE,
  CLOUD_PROVIDERS_DISABLED_MESSAGE,
  isModelBlockedByCloudPolicy,
} from "~/lib/ai/cloud-providers.server";
import { createStreamFailure, raceStreamFailure, untilAborted } from "~/lib/ai/until-aborted";
import { streamErrorPartMiddleware } from "~/lib/ai/stream-error-part";
import {
  checkOutputSafety,
  OUTPUT_SAFETY_BLOCKED_REPLY,
  outputSafetyTransform,
  OutputSafetyBlockedError,
} from "~/lib/ai/output-safety";
import { isEffectiveToolCallingAvailable } from "~/lib/ai/routing/local-vllm";
import { isActiveAdminUser } from "~/lib/api-keys/access.server";
import { coalesceTokenUsage } from "~/lib/ai/routing/telemetry";
import { persistAiInteractionTelemetry } from "~/lib/ai/routing/telemetry.server";
import {
  FleetUnavailableError,
  resolveFleetHost,
  resolveFleetHostAfterFailure,
} from "~/lib/ai/routing/fleet/resolve-fleet";
import { createStreamStartupProbe } from "~/lib/ai/routing/fleet/probe-stream";
import {
  aiStreamFirstTokenTimeoutMs,
  aiStreamStallTimeoutMs,
  streamStallTimeoutMiddleware,
} from "~/lib/ai/stream-stall-timeout";
import { fleetRoutingEnabled } from "~/lib/ai/routing/fleet/registry";
import { buildFleetRouterFeatures, parseWorkloadFeature } from "~/lib/ai/routing/fleet/types";
import { parseJobType, type FleetPick } from "~/lib/ai/routing/fleet/types";
import {
  enableBedrockOnSettings,
  isClientRequestedBedrockModel,
  tryActivateBedrockOverflow,
  type BedrockOverflowActivation,
} from "~/lib/ai/routing/bedrock/overflow.server";
import {
  capMaxOutputTokensForPrompt,
  estimateTokensFromChars,
  estimateToolDefinitionTokens,
  estimateAdminToolStepReserve,
  getChatModelCapabilities,
  promptFitsContextWindow,
  resolveActiveChatModel,
  resolveMaxOutputTokens,
  resolveModelContextWindow,
  resolveSessionCharBudgetForModel,
} from "~/lib/ai/providers.server";
import { resolveToolMaxOutputTokens } from "~/lib/ai/resolve-tool-max-tokens";
import {
  composeSystemPrompt,
  resolveAdhdAssistAutoModelId,
  resolveEffectiveAdhdAssist,
  shouldUseRetainedAdhdAssistModel,
} from "~/lib/ai/adhd-assist";
import {
  buildCourseResponseStylePrompt,
  appendCourseStyleToSystemPrompt,
} from "~/lib/ai/response-style-tags";
import { buildRetrievalQuery, needsCourseRag } from "~/lib/ai/chat-intent";
import { capTokensForLongOutputIntent, didHitAppliedLongOutputCap } from "~/lib/ai/long-output-cap";
import {
  buildCourseScopePolicyPrompt,
  buildCourseScopeRedirectMessage,
  resolveCourseScopeVerdict,
  MAX_COURSE_SCOPE_HISTORY_TURNS,
  type CourseScopeConversationTurn,
  type CourseScopeContext,
  type CourseScopeVerdict,
} from "~/lib/ai/course-scope-guardrail";
import { buildChatToolRegistry, buildToolCallingSystemPrompt } from "~/lib/ai/chat-tools";
import {
  appendCustomInstructions,
  composeSecurityPrompt,
  filterIncomingClientMessages,
  sanitizeSystemPrompt,
} from "~/lib/ai/prompt-safety";
import {
  getProfileRequirements,
  resolveAdhdTurnProfile,
  userRequestedDiagram,
  type AdhdTurnProfile,
} from "~/lib/ai/adhd-turn-profile";
import {
  buildAdhdAssistStructuredResponseSchema,
  ensureAdhdAssistDiagram,
  isStructuredAdhdAssistCandidate,
  renderAdhdStructuredResponse,
  resolveRequestedAssistStageCount,
} from "~/lib/ai/adhd-structured-output";
import {
  auditAndMaybeRewrite,
  buildOverseenAssistantMessagesToPersist,
  emptyOversightAuditResult,
  forceDeterministicCompliance,
  isAdhdOversightDeterministicOnly,
  isAdhdOversightEnabled,
  type OversightMethod,
} from "~/lib/ai/adhd-oversight";
import { resolveEduaiDiagramTypeId } from "~/lib/ai/eduai-diagram-type";
import {
  resolveAdhdResponseWordCap,
  isProfileStructuralPass,
  computeAdhdResponseMetrics,
} from "~/lib/ai/adhd-metrics";
import { recordResponseComplianceEvent } from "~/lib/assistive-events.server";
import { classifyRagRetrievalError, findRelevantContent } from "~/lib/ai/embedding";
import {
  courseCodeLookupCandidates,
  pickCourseIdByCandidatePriority,
} from "~/lib/courses/course-code-candidates";
import { getCourseTopicNamesCached, type CourseTopicNames } from "~/lib/courses/server";
import {
  accessLevelFor,
  resolveCourseAccessWithCourse,
  type AccessLevel,
} from "~/lib/auth/course-access.server";
import { enforceAdminIfApiKey, requireServiceKey } from "~/lib/auth/guards.server";
import { isUbcEmail } from "~/lib/auth/ubc-email";
import { parseMessageAttachments, toModelMessage } from "~/lib/chat/chat-attachments";
import { CHAT_MAX_ATTACHMENT_CHARS_DEFAULT } from "~/lib/chat/attachment-types";
import {
  isIncompleteReply,
  withIncompleteReplyNote,
  withoutModelThinking,
  withoutSourceCitations,
} from "~/lib/chat/revive-message.server";
import { storeRegeneratedAssistVariant } from "~/lib/chat/assist-variant.server";
import { appendChatMessagesLocked } from "~/lib/chat/chat-message-writes.server";
import { titleFromFirstMessage } from "~/lib/chat/chat-title";
import { stripThinking, stripThinkingTransform } from "~/lib/ai/strip-thinking";
import { EmptyModelReplyError, emptyReplyTransform } from "~/lib/ai/empty-reply-guard";
import { checkRateLimit, getChatRateLimitConfig, parseEnvInt } from "~/lib/auth/rate-limit.server";
import { fireAndForget, logSecurityEvent } from "~/lib/logging.server";
import {
  ChatDailyLimitSettingsUnavailableError,
  consumeLocalChatDailyCap,
  refundLocalChatDailyCap,
} from "~/lib/chat-daily-limits.server";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";
import type { ActionFunctionArgs } from "react-router";
import {
  buildAdminSystemPrompt,
  buildInstructorSystemPrompt,
  chatbotTypeFromMode,
  createChatTools,
  isPrivilegedChatMode,
  parseChatMode,
  pickCoreAdminChatTools,
  type AdminChatToolRegistry,
} from "~/lib/agent-tools";
import prisma from "~/lib/prisma.server";
import { writeWithPreviewSession } from "~/lib/auth/student-preview-lease.server";
import { enqueueQuestionGeneration, isEnqueueRequested } from "~/lib/queue/chat-producer.server";
import { httpStatusForEnqueueError } from "~/lib/queue/errors.server";
import { QueueFullError } from "~/lib/queue/queue-stats.server";
import { chatApiDebug, chatApiReject, chatApiTrace } from "~/lib/chat-api-log";
import { clientApiKeysBodySchema, toUserProviderSettings } from "~/lib/chat-api-keys.schema";
import { getUserProviderSettings } from "~/lib/user-provider-settings.server";
import { getPolicy } from "~/lib/policy.server";
import { shouldInjectCourseRag, shouldPrefetchCourseRag } from "~/lib/ai/course-rag-policy";
import {
  buildCappedRagContextText,
  buildEmptyCourseRagBlock,
  selectCappedRagExcerpts,
  buildRagSystemBlock,
  capToolResultsInMessages,
  estimateMessageCharsForModel,
  extractMessageText,
  messageDisplayText,
  messageHasImageParts,
  LATEST_TURN_FOCUS_INSTRUCTION,
  MISSPELLING_TOLERANCE_INSTRUCTION,
  FINAL_ANSWER_ONLY_INSTRUCTION,
  SHORT_FIRST_ANSWER_INSTRUCTION,
  BROAD_QUESTION_INSTRUCTION,
  COURSE_CODE_INSTRUCTION,
  prepareBoundedSessionContext,
  resolveMaxContextMessages,
  resolveMaxDigestSourceMessages,
  HYBRID_RAG_MAX_CHUNKS,
  HYBRID_RAG_MAX_CONTEXT_CHARS,
  type HybridRagHit,
} from "~/lib/chat-rag";
import { getRoutingModelSettings } from "~/lib/routing-model-settings.server";
import {
  withResolvedModelMetadata,
  withCourseScopeRedirectMetadata,
  withAdhdAssistMetadata,
  withRagSourcesMetadata,
  withRagTopicsMetadata,
} from "~/lib/chat/chat-message-metadata";
import {
  learnerExcerptHeader,
  learnerTopicLabels,
  loadLearnerTopicsByMaterial,
  toLearnerRagHits,
  type LearnerTopicsByMaterial,
} from "~/lib/chat/learner-sources.server";
import {
  COURSE_MATERIALS_NO_COVERAGE_REPLY,
  isGeneralProgrammingQuestion,
  ragSourceLabels,
  resolveNoCoverageReason,
} from "~/lib/ai/course-grounding";
import { buildCourseStaffPrompt, buildCourseTutorPolicyPrompt } from "~/lib/ai/course-tutor-policy";
import { topSearchSimilarity, withNamedMaterialHits } from "~/lib/ai/named-material-hits.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { getExpiredPasswordRedirect } from "~/lib/auth/password-expiry.server";
import { buildPreviewChatHistory } from "~/lib/chat/student-preview-history";
import { resolvePreviewChatLimits } from "~/lib/chat/student-preview-limits.server";
import { studentPreviewChatCourse } from "~/lib/chat/student-preview-request.server";
import { canStartStudentPreview, hasStudentPreview } from "~/lib/courses/student-preview.server";
import {
  readBoundedChatJson,
  resolveChatInputLimits,
  validateChatBody,
} from "~/lib/chat-input.server";
import { ValidationError, withErrorResponse } from "~/lib/errors.server";

function autoRoutingHeaders(
  resolvedModelId: string,
  routingTier: 1 | 2 | 3 | null,
  wasAuto: boolean,
  routerVersion?: string | null,
  fleetServerId?: string | null,
) {
  const headers: Record<string, string> = {};
  headers["X-Routed-Model"] = resolvedModelId;
  if (wasAuto) {
    if (routingTier != null) {
      headers["X-Routing-Tier"] = String(routingTier);
    }
    headers["X-Router-Version"] = routerVersion ?? activeRouterVersion();
  }
  if (fleetServerId) {
    headers["X-Fleet-Server"] = fleetServerId;
  }
  return headers;
}

/** OpenAI-compatible local backends need explicit stream usage for token telemetry. */
function usageProviderOptions(providerId: string) {
  if (providerId === "vllm" || providerId === "ollama") {
    return {
      [providerId]: { streamOptions: { includeUsage: true } },
    } as const;
  }
  return undefined;
}

/**
 * The request fields this route reads by name, decoded once `validateChatBody`
 * has cleared the size limits. Every field is independently recoverable: a
 * client sending the wrong type for one field must not fail the whole turn, it
 * simply reads as absent, exactly as the hand-written checks did before.
 *
 * Fields the route inspects for *presence* (`adhdAssist`, `systemPrompt`) are
 * still read off the raw body, since "sent as null" and "not sent" differ there.
 */
const chatRequestSchema = z
  .object({
    model: z.string().optional().catch(undefined),
    courseId: z.string().optional().catch(undefined),
    courseCode: z.string().optional().catch(undefined),
    chatId: z.string().optional().catch(undefined),
    // Any non-string, like any string other than "admin", is a learning chat.
    chatMode: z.string().optional().catch(undefined),
    systemPrompt: z.string().optional().catch(undefined),
    proxyUser: z
      .object({
        provider: z.string().optional().catch(undefined),
        id: z.string().optional().catch(undefined),
        email: z.string().optional().catch(undefined),
      })
      .optional()
      .catch(undefined),
  })
  .passthrough();

/**
 * Token counts as the AI SDK and the OpenAI-compatible providers spell them.
 * `coalesceTokenUsage` picks between the spellings; this only has to decode the
 * vendor object into named numbers first, and read a missing or malformed count
 * as absent rather than dropping the whole usage report.
 */
const tokenUsageSchema = z
  .object({
    promptTokens: z.number().optional().catch(undefined),
    inputTokens: z.number().optional().catch(undefined),
    prompt_tokens: z.number().optional().catch(undefined),
    completionTokens: z.number().optional().catch(undefined),
    outputTokens: z.number().optional().catch(undefined),
    completion_tokens: z.number().optional().catch(undefined),
    totalTokens: z.number().optional().catch(undefined),
    total_tokens: z.number().optional().catch(undefined),
  })
  .catch({});

type ChatTokenUsage = z.infer<typeof tokenUsageSchema>;

/**
 * The registry keys models as `provider:model`. Splitting and rejoining proves
 * that shape to the type system without asserting it.
 */
function toRegistryModelId(modelId: string): RegistryModelId {
  const [providerId, ...rest] = modelId.split(":");
  return `${providerId}:${rest.join(":")}`;
}

type AutoRoutingDecision = {
  routeWithAuto: boolean;
  modeOverride?: RouterMode;
  requestedAuto: string | null;
};

function resolveAutoRouting(model: string | undefined): AutoRoutingDecision {
  if (model === undefined || model === "auto") {
    return { routeWithAuto: true, requestedAuto: model ?? "auto" };
  }
  if (model === "auto-llm") {
    return {
      routeWithAuto: true,
      modeOverride: "llm",
      requestedAuto: "auto-llm",
    };
  }
  return { routeWithAuto: false, requestedAuto: null };
}

const TOOL_MAX_STEPS = Math.min(32, Math.max(1, Number(process.env.CHAT_TOOL_MAX_STEPS) || 12));
/**
 * A chat turn as it travels through this route.
 *
 * The client payload, a revived DB row and an AI SDK response message all decode
 * into this envelope. Only the fields this route reads are named; everything else
 * a provider or client attaches passes through untouched, because the whole
 * message is what gets persisted and replayed to the model.
 */
const chatMessageSchema = z
  .object({
    id: z.string().optional(),
    role: z.string().optional(),
    content: z.unknown(),
    parts: z.unknown(),
  })
  .passthrough();

type ChatMessage = z.infer<typeof chatMessageSchema>;

/** An id or role that survives a round-trip: present, and not just whitespace. */
const presentTextSchema = z.string().trim().min(1);

const isPresentText = (value: string | undefined): value is string =>
  value !== undefined && presentTextSchema.safeParse(value).success;

type RegistryModelId = `${string}:${string}`;

type StoredMessageRecord = {
  messageId: string;
  role: string;
  content: Prisma.JsonValue;
};

type ProxyUserPayload = {
  provider?: string;
  id?: string;
  email?: string;
};

/**
 * Normalizes arbitrary incoming message payloads so downstream code can rely on
 * `id` and `role` being present. If a client omits `id`, we stamp one here so
 * the message can still be persisted and deduplicated.
 *
 * NOTE: Clients SHOULD generate a UUID v4 for every message (`message.id`) before
 * sending it. This enables optimistic UI updates and allows the server to
 * deduplicate retries safely.
 */
function normalizeMessage(message: ChatMessage): ChatMessage | null {
  if (!isPresentText(message.role)) {
    return null;
  }

  return isPresentText(message.id) ? message : { ...message, id: randomUUID() };
}

/**
 * Rehydrates a stored DB record back into the AI SDK-friendly envelope. The DB
 * always stores the original JSON, but `messageId`/`role` are kept separately as
 * an escape hatch if the payload ever changes shape.
 */
function reviveStoredMessage(record: StoredMessageRecord): ChatMessage {
  const stored = chatMessageSchema.safeParse(record.content);
  if (stored.success) {
    return {
      ...stored.data,
      id: presentTextSchema.safeParse(stored.data.id).success ? stored.data.id : record.messageId,
      role: presentTextSchema.safeParse(stored.data.role).success ? stored.data.role : record.role,
    };
  }

  return {
    id: record.messageId,
    role: record.role,
    content: "",
  };
}

/**
 * Appends previously unseen messages (by `id`) to the stored history slice.
 * This lets clients resend the latest user turn without worrying about the
 * server duplicating history.
 */
function mergeMessages(stored: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  if (incoming.length === 0) {
    return stored;
  }

  const seenIds = new Set(stored.map((message) => message.id).filter(isPresentText));

  const merged = [...stored];

  for (const message of incoming) {
    if (!isPresentText(message.id)) {
      continue;
    }
    if (seenIds.has(message.id)) {
      continue;
    }
    merged.push(message);
    seenIds.add(message.id);
  }

  return merged;
}

/** Cheap metrics for logs — do not print full `system` / messages (RAG can be huge). */
function llmPromptSizeHints(system: string | undefined, messages: ChatMessage[]) {
  const systemChars = system?.length ?? 0;
  let messageTextChars = 0;
  for (const m of messages) {
    // Count what the model actually receives (incl. tool-call/result payloads),
    // so this metric is not under-reported on tool-heavy turns (#260).
    messageTextChars += estimateMessageCharsForModel(m);
  }
  return {
    systemChars,
    messageCount: messages.length,
    messageTextChars,
  };
}

/**
 * Rough token estimate (chars/4) for a set of retrieved RAG chunks, used by
 * Phase 1 rule5's "long RAG context" threshold (rules.ts). Shared between
 * the router's own RAG prefetch (routerRagPrefetch, routeWithAuto only) and
 * the plain course-mode RAG path (courseRagHits, every course-scoped
 * request) so both surface the same field with the same formula.
 */
export function ragContextTokenEstimateForCourseRagHits(hits: HybridRagHit[]): number {
  return hits.reduce((acc, hit) => acc + Math.ceil(hit.content.length / 4), 0);
}

/** Serializes a message object to JSON, handling circular references. */
function serializeMessage(message: ChatMessage): Prisma.InputJsonValue {
  try {
    // SAFETY: a structured clone of an already-JSON-decoded message is plain
    // JSON data, so the clone is by construction a `Prisma.InputJsonValue`.
    return structuredClone(message) as Prisma.InputJsonValue;
  } catch {
    // A circular reference is the only way to get here; the JSON round-trip
    // drops it and returns plain JSON data, which needs no assertion.
    return JSON.parse(JSON.stringify(message));
  }
}

/**
 * Assistant content as the AI SDK writes it: already-plain text, or an array of
 * typed parts where only the `text` parts carry anything renderable.
 */
const assistantTextSchema = z.union([
  z.string(),
  z.array(z.unknown()).transform((parts) =>
    parts
      .flatMap((part) => {
        const textPart = z.object({ type: z.literal("text"), text: z.string() }).safeParse(part);
        return textPart.success ? [textPart.data.text] : [];
      })
      .join("\n"),
  ),
]);

/**
 * Pulls plain text out of AI-SDK `response.messages` (whose `content` is an
 * array of typed parts) as a fallback for when the `onFinish`/awaited `text`
 * field is empty. Keeps persisted assistant content as a string so chat history
 * restore renders real markdown instead of a blank bubble or raw JSON.
 */
function extractAssistantText(messages: ChatMessage[] | undefined): string {
  if (!messages?.length) return "";
  const collectText = (content: ChatMessage["content"]): string => {
    const text = assistantTextSchema.safeParse(content);
    return text.success ? text.data : "";
  };
  return messages
    .filter((m) => m.role === "assistant")
    .map((m) => collectText(m.content))
    .filter((t) => t.length > 0)
    .join("\n");
}

/** Prisma reports a unique-constraint collision as error code `P2002`. */
const prismaErrorSchema = z.object({ code: z.string() }).catch({ code: "" });

function isUniqueConstraintViolation(cause: unknown): boolean {
  return prismaErrorSchema.parse(cause).code === "P2002";
}

/**
 * Maps an external `(provider, id)` pair to an EduAI user, creating the user +
 * `ExternalUser` record when needed. The canonical EduAI email stays unchanged;
 * we only update the mapping's email for reference.
 *
 * SECURITY (#225 AUTH-01 / AUTH-03): the `(provider, externalUserId)` mapping
 * is the ONLY identity binding here. We never look up an *existing* EduAI
 * account by `proxyUser.email` and inherit its role — that let any delegating
 * caller impersonate an arbitrary instructor/admin merely by naming their
 * email. A brand-new mapping only ever creates a brand-new, least-privilege
 * STUDENT account, and only when the supplied email clears the same bar as
 * self-registration (a real UBC address, with `auth.allowPublicRegistration`
 * on); otherwise we fail closed instead of minting an unvetted account.
 */
async function resolveProxyUser(proxyUser: ProxyUserPayload): Promise<User> {
  const provider = proxyUser.provider?.trim().toLowerCase() || "aitutor";
  const externalUserId = proxyUser.id?.trim();

  if (!externalUserId) {
    throw new ValidationError("proxyUser.id is required", { status: 400 });
  }

  const rawEmail = proxyUser.email?.trim().toLowerCase();
  const suppliedEmail = rawEmail && rawEmail.includes("@") ? rawEmail : null;

  const existingMapping = await prisma.externalUser.findUnique({
    where: {
      provider_externalUserId: {
        provider,
        externalUserId,
      },
    },
    include: {
      user: true,
    },
  });

  if (existingMapping?.user) {
    if (!existingMapping.email && suppliedEmail) {
      await prisma.externalUser.update({
        where: { id: existingMapping.id },
        data: { email: suppliedEmail },
      });
    }
    return existingMapping.user;
  }

  if (!suppliedEmail || !isUbcEmail(suppliedEmail)) {
    throw new ValidationError(
      "proxyUser.email must be a verifiable UBC email address to create a new proxy identity",
      { status: 400 },
    );
  }
  if (!(await getPolicy("auth.allowPublicRegistration"))) {
    throw new ValidationError(
      "Cannot create a new proxy identity while public registration is disabled",
      { status: 400 },
    );
  }

  let user: User;
  try {
    user = await prisma.user.create({
      data: {
        email: suppliedEmail,
        name: suppliedEmail,
        role: UserRole.STUDENT,
        isActive: true,
      },
    });
  } catch (error: unknown) {
    if (isUniqueConstraintViolation(error)) {
      // The email already belongs to an existing EduAI account. Refuse to
      // bind an external identity onto it — that is exactly the AUTH-01
      // escalation path this fix closes. Typed so the route surfaces it as the
      // caller's 400 (a taken email), not a generic 500.
      throw new ValidationError("An EduAI account with this email already exists", { status: 400 });
    }
    throw error;
  }

  try {
    await prisma.externalUser.create({
      data: {
        provider,
        externalUserId,
        email: suppliedEmail,
        userId: user.id,
      },
    });
  } catch (error: unknown) {
    if (isUniqueConstraintViolation(error)) {
      const mapping = await prisma.externalUser.findUnique({
        where: {
          provider_externalUserId: {
            provider,
            externalUserId,
          },
        },
        include: { user: true },
      });
      if (mapping?.user) {
        return mapping.user;
      }
    }
    throw error;
  }

  return user;
}

/**
 * Free-form request context attached to a rejection or stream-error log line.
 * It is a `JsonObject` because every trace is serialized straight to stdout —
 * the same contract the router bags this file forwards already carry.
 */
type ChatTrace = JsonObject;

/**
 * Router and telemetry bags are logged verbatim and never interpreted, so one
 * JSON round-trip is what makes them JSON-shaped — no assertion required, and
 * anything unserializable is dropped here rather than at the log call.
 */
function asTrace<T extends object>(values: T): ChatTrace {
  return JSON.parse(JSON.stringify(values));
}

function formatStreamError(cause: unknown): string {
  return classifyPublicProviderError(cause, "stream").message;
}

function logStreamError(cause: unknown, trace: ChatTrace): void {
  console.error("[chat-api] stream error", {
    error: formatStreamError(cause),
    trace,
    diagnostic: providerErrorDiagnostic(cause),
  });
}

// `chatId` is a required, explicitly-typed parameter (not read out of the
// free-form `trace` bag) so a call site that forgets to pass it is a compile
// error, not a silently-missing X-Chat-Id header on a future gate (#1621
// review) — pass `null` explicitly for the rare case there's genuinely no
// chat yet.
function rejectProviderFailure(
  failure: ProviderFailure,
  chatId: string | null,
  trace: ChatTrace,
): Response {
  const headers = providerFailureHeaders(failure);
  // Surface the chat id back to the client (X-Chat-Id, read in onResponse)
  // even on a provider failure, so a retry continues the same thread instead
  // of spawning another orphaned "New conversation" row (#1561).
  if (chatId) {
    headers["X-Chat-Id"] = chatId;
  }
  return chatApiReject(failure.status, providerFailureBody(failure), trace, headers);
}

// #2263: unprobed providers (Ollama) fail after the 200 is sent, so this body arrives as a stream
// error part; fleet vLLM fails in the startup probe and gets it as a JSON rejection instead.
function providerStreamErrorMessage(provider: string, cause: unknown, trace: ChatTrace): string {
  logStreamError(cause, trace);
  if (cause instanceof EmptyModelReplyError) {
    return JSON.stringify({
      error: cause.message,
      code: "EMPTY_MODEL_REPLY",
      retryable: true,
      provider,
    });
  }
  // #2338: outputSafetyTransform raises this when a live-streamed reply trips
  // the output safety check mid-stream. Shown verbatim — not a machine code,
  // so chat-error-copy.ts's generic fallback prints it as-is rather than the
  // provider-down "something went wrong on our side" message, which would be
  // misleading (the model didn't fail; the reply was disallowed).
  if (cause instanceof OutputSafetyBlockedError) {
    return JSON.stringify({
      error: OUTPUT_SAFETY_BLOCKED_REPLY,
      code: "CONTENT_BLOCKED",
      retryable: false,
      provider,
    });
  }
  return JSON.stringify(providerFailureBody(classifyProviderFailure(provider, cause)));
}

/**
 * Review #2338: the non-streaming `response.messages?.length` branch persists
 * the provider's own structured messages directly (`content` can be a plain
 * string or an array of typed parts), bypassing the plain-string `text` that
 * `enforceOutputSafety` already swaps — and checking each message's own raw
 * content independently (as an earlier version of this fix did) can disagree
 * with that verdict: a reasoning model's un-stripped `<think>` block can trip
 * a per-message check the stripped `text` never saw, or the
 * reconstructed-print-output check (which needs the whole combined text to
 * see a word spelled across many prints) can trip on `text` while each
 * message's own fragment of that code looks harmless in isolation. Callers
 * decide the verdict once, on the same stripped text already checked, and
 * apply that one verdict to every persisted message uniformly instead.
 */
function applyOutputSafetyVerdict(blocked: boolean, message: ChatMessage): ChatMessage {
  if (!blocked) return message;
  return { ...message, content: OUTPUT_SAFETY_BLOCKED_REPLY };
}

function isClientAbort(cause: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return isProviderAbortError(cause);
}

/** Empty response when the client cancelled (e.g. stop button / fetch abort). */
function clientAbortResponse(): Response {
  return new Response(null, { status: 499 });
}

/**
 * POST /api/chat
 *
 * Accepts the latest chat turns, reconstructs server-side history, optionally
 * applies proxy delegation, and returns either a streaming response or a
 * regular JSON payload. Message persistence happens automatically so clients no
 * longer need to resend the full transcript.
 *
 * NOTE:
 * - Chat IDs are strictly server-generated (CUID).
 * - Message IDs should be client-generated (UUID v4) for best results.
 */
const previewMessagesSchema = z
  .array(
    z.object({
      role: z.enum(["user", "assistant"]),
      content: z.string().trim().min(1),
    }),
  )
  .min(1)
  .max(25)
  .refine(
    (messages) =>
      messages.every(
        (message, index) => message.role === (index % 2 === 0 ? "user" : "assistant"),
      ) && messages.at(-1)?.role === "user",
  );

export async function action({ request }: ActionFunctionArgs) {
  const previewCourseId = studentPreviewChatCourse(request);
  // Declared outside the error boundary (assigned deep inside it, below) so the
  // boundary's `headers` thunk can still echo X-Chat-Id when an exception outside
  // the explicit provider-failure gates fires after the user's message has
  // already been persisted (#1621 review) — otherwise the client can't resume the
  // same thread on retry even though nothing was lost server-side.
  let chat: Awaited<ReturnType<typeof prisma.chat.findFirst>> = null;
  // #2324: true once this request has created a brand-new chat row with no
  // messages yet. If the turn then fails before any message is persisted
  // (e.g. Auto routing has no model to answer with), the student is left
  // looking at an empty "New conversation" in their history for a send that
  // never produced anything — delete it rather than leave that litter.
  let chatCreatedFresh = false;
  return withErrorResponse(
    async () => {
      const requestStartMs = Date.now();
      const activeRequestId = request.headers.get("X-EduAI-Request-Id")?.trim() || null;
      try {
        const { response: apiKeyGuard, session: apiKeySession } =
          await enforceAdminIfApiKey(request);
        if (apiKeyGuard) return apiKeyGuard;

        let session = apiKeySession ?? (await getRequestSession(request));
        let isServiceKeyCaller = false;
        if (!session?.user) {
          const serviceKeyError = await requireServiceKey(request);
          if (serviceKeyError) return serviceKeyError;
          isServiceKeyCaller = true;
          // SAFETY: a service-key caller has no database session, so this stands in
          // for one. Only `session.user.{id,role}` is read past this point, and both
          // are set here; the assertion just borrows the session type's shape.
          session = {
            user: { id: "service", name: "Service", role: "ADMIN" },
          } as typeof session;
        }

        if (!session?.user) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        // Capture the login before any asynchronous model work. A permanent learner ID is shared across previews.
        const previewWriter = session.user.isTestStudent
          ? { sessionId: session.session.id, testUserId: session.user.id }
          : null;
        if (previewCourseId) {
          if (
            isServiceKeyCaller ||
            apiKeySession ||
            !(await hasStudentPreview(request, session.session.id)) ||
            (await getExpiredPasswordRedirect(session.user.id)) ||
            !(await canStartStudentPreview(session.user.id, previewCourseId))
          ) {
            return Response.json({ error: "Student preview is unavailable" }, { status: 403 });
          }
        }
        const chatInputLimits = resolveChatInputLimits();
        const bodyResult = await readBoundedChatJson(request, chatInputLimits.maxBodyBytes);
        if (!bodyResult.ok) {
          return new Response(JSON.stringify({ error: bodyResult.error }), {
            status: bodyResult.status,
            headers: { "Content-Type": "application/json" },
          });
        }
        let input = bodyResult.body;
        if (previewCourseId) {
          const previewInput = z.object({ messages: previewMessagesSchema }).safeParse(input);
          if (!previewInput.success) {
            return Response.json({ error: "Invalid preview conversation" }, { status: 400 });
          }
          const limits = resolvePreviewChatLimits(chatInputLimits);
          const messages = previewInput.data.messages;
          const question = messages[messages.length - 1].content;
          if (question.length > limits.messageChars) {
            return Response.json(
              {
                error: `Use ${limits.messageChars} characters or fewer for this question.`,
                code: "PREVIEW_QUESTION_TOO_LONG",
              },
              { status: 422 },
            );
          }
          input = {
            courseId: previewCourseId,
            streaming: false,
            messages: buildPreviewChatHistory(messages.slice(0, -1), question, limits).map(
              (message) => ({
                ...message,
                id: crypto.randomUUID(),
              }),
            ),
          };
        }
        const validationResult = validateChatBody(input, chatInputLimits);
        if (!validationResult.ok) {
          return new Response(JSON.stringify({ error: validationResult.error }), {
            status: validationResult.status,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = validationResult.body;
        const request_ = chatRequestSchema.parse(body);
        const rawMessages: JsonValue[] = validationResult.messages;
        let model = request_.model?.trim();
        if (model === "") {
          model = undefined;
        }

        // Bedrock is overflow-only (#1441). A client-supplied bedrock:* model
        // would bypass both the local-capacity gate and the global cost cap.
        if (isClientRequestedBedrockModel(model)) {
          return new Response(
            JSON.stringify({
              error:
                'Provider "bedrock" is not directly selectable. It is used only as an overflow target.',
              code: "BEDROCK_NOT_SELECTABLE",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        if (model === "auto-hybrid") {
          return new Response(
            JSON.stringify({
              error: "Unsupported routing model",
              details:
                'The legacy "auto-hybrid" mode is disabled. Select Auto or Auto (rules) in chat.',
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        const routingModelSettings =
          model === undefined || model === "auto" || model === "auto-llm"
            ? await getRoutingModelSettings()
            : null;
        if (model === undefined && routingModelSettings) {
          model = routingModelSettings.autoLlmEnabled
            ? "auto-llm"
            : routingModelSettings.autoRulesEnabled
              ? "auto"
              : undefined;
        }

        if (
          (model === "auto-llm" && !routingModelSettings?.autoLlmEnabled) ||
          (model === "auto" && !routingModelSettings?.autoRulesEnabled)
        ) {
          return new Response(
            JSON.stringify({
              error: "Routing model disabled",
              details: "The selected Auto routing mode is disabled in Admin → AI Models.",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        if (model === undefined) {
          return new Response(
            JSON.stringify({
              error: "Missing model",
              details:
                "Enable an Auto routing mode in Admin → AI Models or send a concrete provider:modelId.",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        const autoRouting = resolveAutoRouting(model);
        const routeWithAuto = autoRouting.routeWithAuto;
        const courseId = request_.courseId;
        const courseCode = request_.courseCode;
        // #1246: re-generate the last turn's response under a different ADHD Assist
        // policy for in-place preview (toggling Assist swaps content, not just
        // styling). Always non-streaming and adds no rows (with `persistVariant` it
        // replaces the latest reply, #2212) — it requires
        // an existing owned chatId (validated below) and reuses that chat's normal
        // course/RAG/model context, just with `adhdAssist` overridden for this call.
        const regenerateOnly = body.regenerateOnly === true;
        // #2212: a committed Assistive Mode toggle stores the variant over the latest reply.
        const persistRegeneratedVariant = regenerateOnly && body.persistVariant === true;
        const streaming = regenerateOnly
          ? false
          : body.streaming === undefined
            ? true
            : Boolean(body.streaming);
        const forceHybridRag = body.forceHybridRag === true;
        const chatId = request_.chatId;
        const chatMode = parseChatMode(request_.chatMode);
        const expectedChatbotType = chatbotTypeFromMode(chatMode);
        const jobType = parseJobType(body.routingContext);

        if (regenerateOnly && !chatId) {
          return new Response(
            JSON.stringify({ error: "regenerateOnly requires an existing chatId" }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        chatApiTrace("request received", {
          chatMode,
          chatbotType: expectedChatbotType,
          jobType,
          chatId: chatId ?? null,
          model: model ?? null,
          courseCode: courseCode ?? null,
          courseId: courseId ?? null,
          messageCount: rawMessages.length,
          streaming,
          userId: session.user.id,
          userRole: session.user.role,
        });
        const proxyUserPayload: ProxyUserPayload | null = request_.proxyUser ?? null;
        const workloadFeature = parseWorkloadFeature(body.routingContext);

        const hasAdhdAssistField = Object.prototype.hasOwnProperty.call(body, "adhdAssist");
        const adhdAssist = body.adhdAssist === true;

        const hasSystemPromptField = Object.prototype.hasOwnProperty.call(body, "systemPrompt");
        let trimmedSystemPrompt: string | null = null;
        // A persisted variant uses the chat's stored prompt, never the client's (#2212).
        if (persistRegeneratedVariant) {
          trimmedSystemPrompt = null;
        } else if (request_.systemPrompt !== undefined) {
          trimmedSystemPrompt = sanitizeSystemPrompt(request_.systemPrompt);
        } else if (body.systemPrompt === null) {
          trimmedSystemPrompt = null;
        }

        let actingUser = session.user;
        if (proxyUserPayload) {
          if (!apiKeySession) {
            return new Response(
              JSON.stringify({ error: "proxyUser requires admin API key access" }),
              {
                status: 403,
                headers: { "Content-Type": "application/json" },
              },
            );
          }

          try {
            const proxyUser = await resolveProxyUser(proxyUserPayload);
            actingUser = {
              ...actingUser,
              id: proxyUser.id,
              email: proxyUser.email,
              name: proxyUser.name,
              role: proxyUser.role,
            };
          } catch (error) {
            console.error("Failed to resolve proxy user:", error);
            // Only the deliberate validation failures are the caller's fault and
            // carry a client-safe message (400). A DB/transport failure must not
            // leak its message — rethrow it to the boundary mapper, which returns
            // the uniform generic 500 and logs the outage.
            if (!(error instanceof ValidationError)) throw error;
            return chatApiReject(
              400,
              {
                error: "Failed to resolve proxy user",
                details: error.message,
              },
              { chatMode, userId: actingUser.id },
            );
          }
        }

        if (
          chatMode === "admin" &&
          (isServiceKeyCaller ||
            actingUser.role !== UserRole.ADMIN ||
            // Re-check isActive against the DB (#1571): a deactivated admin's live
            // session must not retain admin chat-tools access until it expires.
            !(await isActiveAdminUser(actingUser.id)))
        ) {
          return new Response(JSON.stringify({ error: "Forbidden" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }

        // #987/#1113: meter every authenticated caller before provider work. The
        // acting user is final here, so approved proxy traffic remains per-user
        // while direct service-key traffic shares a stable non-secret bucket.
        const { limit: chatRateLimit, windowMs: chatRateWindowMs } = getChatRateLimitConfig();
        const rateLimit = await checkRateLimit(
          `chat:${actingUser.id}`,
          chatRateLimit,
          chatRateWindowMs,
        );
        if (rateLimit.limited) {
          const requestContext = getRequestContext(request);
          fireAndForget(
            logSecurityEvent({
              ...getActorContext({ id: actingUser.id, role: actingUser.role }),
              ...requestContext,
              actionCode: "RATE_LIMIT_EXCEEDED",
              outcome: "DENIED",
              entityType: "Chat",
              details: { userId: actingUser.id },
            }),
          );
          return chatApiReject(
            429,
            { error: "RATE_LIMITED", retryAfter: rateLimit.retryAfter },
            { chatMode, userId: actingUser.id },
            { "Retry-After": String(rateLimit.retryAfter) },
          );
        }

        // The client's turns enter the route here: decode each one, then normalize
        // what decoded. Anything that is not a message-shaped object is dropped.
        // A persisted variant regenerates the stored last user turn, never client text (#2212).
        const normalizedIncomingMessages = filterIncomingClientMessages(
          (persistRegeneratedVariant ? [] : rawMessages).flatMap((raw) => {
            const decoded = chatMessageSchema.safeParse(raw);
            if (!decoded.success) return [];
            const normalized = normalizeMessage(decoded.data);
            return normalized === null ? [] : [normalized];
          }),
        );
        let latestRawUserMessage = extractMessageText(normalizedIncomingMessages.at(-1));

        // #1902: validate attachments on the client's turns before anything is
        // persisted. Image attachments are skipped here and fall through to the
        // Course Chat image guard below (#1266 is unchanged).
        const maxAttachmentChars = parseEnvInt(
          process.env.CHAT_MAX_ATTACHMENT_CHARS,
          CHAT_MAX_ATTACHMENT_CHARS_DEFAULT,
        );
        for (const message of normalizedIncomingMessages) {
          const attachments = parseMessageAttachments(message, maxAttachmentChars);
          if (!attachments.ok) {
            return new Response(
              JSON.stringify({ error: attachments.error, code: attachments.code }),
              { status: attachments.status, headers: { "Content-Type": "application/json" } },
            );
          }
        }

        // Resolve course code to internal ID when needed.
        // Prefer exact match; fall back to common whitespace variants because
        // callers (e.g. QM before coreCourseId pass-through) sometimes send
        // "COSC121" while Core stores "COSC 121". Prefer courseId when available.
        // Single findMany keeps candidate priority without N round-trips; case is
        // insensitive so "cosc121" still resolves.
        let resolvedCourseId: string | null = null;
        if (courseCode && !courseId) {
          try {
            const candidates = courseCodeLookupCandidates(courseCode);
            if (candidates.length > 0) {
              const rows = await prisma.course.findMany({
                where: {
                  code: { in: candidates, mode: "insensitive" },
                  deletedAt: null,
                },
                select: { id: true, code: true },
              });
              resolvedCourseId = pickCourseIdByCandidatePriority(candidates, rows);
            }
          } catch (e) {
            console.error("Failed to resolve course by code", e);
          }
        }

        // Load the owned chat up front so a follow-up turn that sends a `chatId`
        // but no `courseId`/`courseCode` can inherit the course from the persisted
        // chat row, instead of failing COURSE_REQUIRED below (#685 review).
        // (`chat` itself is declared above the try block — see the comment there.)
        if (chatId) {
          chat = await prisma.chat.findFirst({
            where: { id: chatId, userId: actingUser.id },
          });
          if (!chat) {
            return new Response(
              JSON.stringify({
                error: "Chat not found",
                chatDeleted: true,
              }),
              {
                status: 410,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
          if (chat.chatbotType && chat.chatbotType !== expectedChatbotType) {
            return new Response(
              JSON.stringify({
                error: "Chatbot type mismatch",
                chatDeleted: true,
              }),
              {
                status: 410,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
        }

        // A persisted chat is pinned to its course. If a follow-up turn explicitly
        // names a *different* course, reject — silently switching would split the
        // chat's RAG context and message history across courses (#685 review).
        const requestedCourseId = courseId || resolvedCourseId || null;
        if (chat?.courseId && requestedCourseId && requestedCourseId !== chat.courseId) {
          return new Response(JSON.stringify({ error: "COURSE_MISMATCH" }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          });
        }

        const effectiveCourseId = courseId || resolvedCourseId || chat?.courseId || null;

        // #657: the global "general assistant" chat was removed — every interactive
        // chat is now course-scoped. Server-to-server callers (admin API key /
        // ai-tutor proxy) and platform admins in admin chatMode may still omit a course.
        const isApiKeyCaller = isServiceKeyCaller;
        // #1659 review: instructor mode always needs a course — unlike admin, it
        // has no meaningful "no course" session — so it does NOT get the
        // isApiKeyCaller exemption learning mode gets. Without this, a
        // service-key caller could send chatMode "instructor" with no course and
        // skip straight past the instructor RBAC check below (which only runs
        // inside `if (effectiveCourseId)`), landing on the no-course tool stub
        // instead of ever being denied for lacking a real course relationship.
        const courseRequired =
          chatMode === "admin" ? false : chatMode === "instructor" ? true : !isApiKeyCaller;
        if (!effectiveCourseId && courseRequired) {
          return new Response(JSON.stringify({ error: "COURSE_REQUIRED" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        let effectiveCourseCode = courseCode ?? null;
        if (!effectiveCourseCode && effectiveCourseId) {
          try {
            const course = await prisma.course.findUnique({
              where: { id: effectiveCourseId },
              select: { code: true },
            });
            effectiveCourseCode = course?.code ?? null;
          } catch (e) {
            console.error("Failed to resolve course code by id", e);
          }
        }

        // §10 (#302): course-scoped chats require course access for the acting
        // user. Students need an active enrollment AND a published course; an
        // inactive enrollment blocks new chats but never own-history reads
        // (GET /api/chats/:chatId is ownership-scoped and unaffected).
        // Hoisted so the web-tools gate (below) can read the caller's course access
        // level — null for general (non-course) chats.
        let courseAccess: AccessLevel | null = null;
        let effectiveCourse: {
          name: string;
          code: string;
          description: string | null;
          responseStyleTags: string[];
          aiInstructions: string | null;
          courseTopics: string[];
          suggestedTopics: string[];
          courseScopeGuardrailEnabled: boolean;
        } | null = null;
        if (effectiveCourseId) {
          // Wide row on purpose: the prompt context below reads `name`, `code`,
          // `description`, `responseStyleTags`, `aiInstructions` and
          // `courseScopeGuardrailEnabled` — all outside GATE_COURSE_SELECT.
          const { course, access } = await resolveCourseAccessWithCourse(
            actingUser,
            effectiveCourseId,
          );
          if (!course) {
            return new Response(JSON.stringify({ error: "COURSE_NOT_FOUND" }), {
              status: 404,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (!access || ((previewCourseId || access.level === "student") && !course.isPublished)) {
            return new Response(JSON.stringify({ error: "Forbidden" }), {
              status: 403,
              headers: { "Content-Type": "application/json" },
            });
          }
          // #1659: instructor mode is scoped to ONE published course the caller
          // actually teaches — reusing the same access decision every other
          // course-scoped route uses, rather than a bespoke ownership check.
          // access.level === "instructor" already means "an active INSTRUCTOR
          // enrollment on courseId" (course-access.server.ts), so an ADMIN or
          // UNIT_ADMIN without a real enrollment on this course is denied here
          // too — they have /admin/chat for platform-wide ops instead.
          if (chatMode === "instructor" && (access.level !== "instructor" || !course.isPublished)) {
            return new Response(JSON.stringify({ error: "Forbidden" }), {
              status: 403,
              headers: { "Content-Type": "application/json" },
            });
          }
          courseAccess = previewCourseId ? accessLevelFor("student") : access;
          // Layer A's policy prompt is injected for every course turn (including
          // admin preview), so topics are loaded unconditionally here — gating
          // this fetch the same way the classifier is gated below previously left
          // admin preview rendering "Topics: none listed" even though the policy
          // block was injected. See #1152 review (yta3216). A student's prompt
          // lists only the topics shown to students (#2002).
          let courseTopics: CourseTopicNames = { accepted: [], suggested: [] };
          try {
            courseTopics = await getCourseTopicNamesCached(
              effectiveCourseId,
              courseAccess.level === "student",
            );
          } catch (error) {
            console.warn("[course-scope] failed to load course topics", error);
          }
          effectiveCourse = {
            name: course.name,
            code: course.code,
            description: course.description ?? null,
            responseStyleTags: course.responseStyleTags ?? [],
            aiInstructions: course.aiInstructions ?? null,
            courseTopics: courseTopics.accepted,
            suggestedTopics: courseTopics.suggested,
            // Defaulted off (was on) for easier testing
            courseScopeGuardrailEnabled: course.courseScopeGuardrailEnabled ?? false,
          };
          effectiveCourseCode = course.code;
        }

        // §19 (#1606): a custom system prompt no longer REPLACES the EduAI base
        // prompt for browser callers — it is appended as a subordinate block, so a
        // learner can express a preference without deleting the assistant's
        // identity, the instructor's configured response style, or the
        // course-scope guardrail.
        //
        // Replace stays on the sessionless service-key path only
        // (`isServiceKeyCaller`). Those callers are already ephemeral and skip
        // course-scope, so replace and the rest of that contract stay aligned.
        // An admin API-key session is a real persisted chat — it layers, same as
        // a browser. A Bearer header on a real user session does NOT flip this
        // either; that hybrid used to replace the base while still persisting
        // to the learner chat.
        //
        // AI Tutor and Question Maker do not use this route. They POST to
        // /api/completion, which has no EduAI course default and uses the
        // supplied systemPrompt as-is.
        const replacesBasePrompt = isServiceKeyCaller;

        // #914 producer (guarded, off by default): when QUEUE_ENQUEUE_ENABLED and the
        // request opts in with `enqueue: true`, push the work onto the AI-job queue and
        // return a durable job id instead of streaming. Placed after the same course
        // access gate as sync chat so an enqueue can never bypass authz. Normal chat
        // skips this entirely; the dispatch worker (#168) drains it later.
        // Queue workers do not carry a browser lease; handle preview turns inline instead.
        if (!previewCourseId && !previewWriter && isEnqueueRequested()) {
          try {
            const { jobId, queuePosition, queueDepth } = await enqueueQuestionGeneration({
              body,
              messages: rawMessages,
              userId: actingUser.id,
              courseId: effectiveCourseId ?? undefined,
              requestedModel: model,
            });
            // 202 carries a live position/depth snapshot (#915); the client polls
            // the status endpoint (#917) for fresher values.
            return new Response(JSON.stringify({ jobId, queuePosition, queueDepth }), {
              status: 202,
              headers: { "Content-Type": "application/json" },
            });
          } catch (error) {
            // Queue saturated (#915): an honest rate signal, not a failure — 429
            // with Retry-After so the client backs off and retries.
            if (error instanceof QueueFullError) {
              return chatApiReject(
                429,
                {
                  error: "AI job queue is full",
                  details: error.message,
                  retryAfterSeconds: error.retryAfterSeconds,
                },
                { chatMode, userId: actingUser.id },
                { "Retry-After": String(error.retryAfterSeconds) },
              );
            }
            // Invalid payload is the caller's fault (400); Redis/DB outages are 503
            // (#1112) — never mask an infra outage as a client error.
            const status = httpStatusForEnqueueError(error);
            // Only enqueue failures with a recognised shape are answered here. A
            // 500 from the classifier means the throw was something unexpected (a
            // Prisma fault, a programming error), which must escape to
            // `withErrorResponse` so it takes the uniform `{ error: "CODE" }`
            // envelope and the structured 5xx log — answering it locally would
            // skip both, the exact gap the #1560 sweep closes.
            if (status === 500) throw error;
            const isValidationError = error instanceof ZodError;
            return chatApiReject(
              status,
              {
                error: isValidationError
                  ? "Invalid AI job payload"
                  : status === 503
                    ? "Queue unavailable"
                    : "Failed to enqueue AI job",
                // Only a validation failure carries client-safe field detail; an
                // infra/transport error's message must not reach the client.
                details: error instanceof ZodError ? error.flatten() : undefined,
              },
              { chatMode, userId: actingUser.id },
            );
          }
        }

        // §839: students must not see materials that are hidden or scheduled for a
        // future reveal — exclude them from RAG retrieval. Staff (and service/admin
        // callers, whose level is never "student") retrieve everything.
        const restrictRagToStudentVisible = courseAccess?.level === "student";
        // #1963: the same caller never sees a course file name in chat; their
        // turn carries the accepted topics a retrieved file belongs to instead.
        const isLearnerTurn = restrictRagToStudentVisible;

        // Service-key (server-to-server) callers — e.g. the Question Maker proxy —
        // are stateless and have no real User row, so persisting a Chat would violate
        // chats_userId_fkey (P2003). Skip all chat/message persistence for them and
        // run the model against the incoming messages only.
        const ephemeral = isServiceKeyCaller || Boolean(previewCourseId);

        const createThread = (data: Prisma.ChatUncheckedCreateInput) =>
          previewWriter
            ? writeWithPreviewSession(previewWriter, (tx) => tx.chat.create({ data }))
            : prisma.chat.create({ data });

        // A new chat is titled from its first user message (#2302).
        const autoTitle = titleFromFirstMessage(
          messageDisplayText(normalizedIncomingMessages.find((m) => m.role === "user")),
        );

        // Persist any system-prompt change onto the chat loaded above.
        // regenerateOnly is a read-only content preview (#1246) — must never write
        // any field onto the chat, not just adhdAssist (review on #1365).
        if (hasSystemPromptField && !ephemeral && !regenerateOnly) {
          if (chat) {
            if (chat.systemPrompt !== trimmedSystemPrompt) {
              chat = await prisma.chat.update({
                where: { id: chat.id },
                data: { systemPrompt: trimmedSystemPrompt },
              });
            }
          } else if (trimmedSystemPrompt) {
            chat = await createThread({
              userId: actingUser.id,
              chatbotType: expectedChatbotType,
              courseId: effectiveCourseId,
              systemPrompt: trimmedSystemPrompt,
              adhdAssist,
              title: autoTitle,
            });
          }
        }

        // Backfill course context onto an existing chat that was created before a
        // course was selected (e.g. user picked the course mid-conversation).
        if (
          !ephemeral &&
          !regenerateOnly &&
          chat &&
          effectiveCourseId &&
          chat.courseId !== effectiveCourseId &&
          !chat.courseId
        ) {
          chat = await prisma.chat.update({
            where: { id: chat.id },
            data: { courseId: effectiveCourseId },
          });
        }

        // regenerateOnly always sets adhdAssist to request a one-off override — must
        // never persist it as the chat's new stored default (#1246).
        if (
          !ephemeral &&
          !regenerateOnly &&
          hasAdhdAssistField &&
          chat &&
          chat.adhdAssist !== adhdAssist
        ) {
          chat = await prisma.chat.update({
            where: { id: chat.id },
            data: { adhdAssist },
          });
        }

        const shouldCreateChat =
          normalizedIncomingMessages.length > 0 || Boolean(trimmedSystemPrompt);

        if (!chat && !shouldCreateChat) {
          return new Response(
            JSON.stringify({
              chatId: null,
              systemPrompt: trimmedSystemPrompt ?? null,
              adhdAssist,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        if (!chat && shouldCreateChat && !ephemeral) {
          chat = await createThread({
            userId: actingUser.id,
            chatbotType: expectedChatbotType,
            courseId: effectiveCourseId,
            systemPrompt: trimmedSystemPrompt,
            adhdAssist,
            title: autoTitle,
          });
          chatCreatedFresh = true;
        }

        // Stateless callers get an in-memory chat stub (id: null) so downstream code
        // can read systemPrompt/adhdAssist without persisting anything.
        if (ephemeral && !chat) {
          // SAFETY: a stateless turn has no chat row, so this stub stands in for
          // one. `id: null` marks it as unpersisted, and downstream code reads only
          // the five fields set here; the assertion borrows the row type's shape.
          chat = {
            id: null,
            userId: actingUser.id,
            courseId: effectiveCourseId,
            systemPrompt: trimmedSystemPrompt,
            adhdAssist,
          } as NonNullable<typeof chat>;
        }

        if (process.env.CHAT_API_DEBUG === "1") {
          console.log("[chat-api] adhdAssist", { adhdAssist, chatId: chat?.id });
        }

        if (!chat) {
          return new Response(JSON.stringify({ error: "Unable to resolve chat context" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        // Computed here (before any assistant message can be persisted below) so
        // every persisted assistant turn is tagged with the Assist mode that was
        // actually in effect for it (#1671) — not recomputed further down, where
        // an early-return path (e.g. the course-scope guardrail redirect) would
        // read it before it existed.
        const effectiveAdhdAssist = resolveEffectiveAdhdAssist({
          hasField: hasAdhdAssistField,
          bodyValue: adhdAssist,
          chatValue: chat.adhdAssist,
        });

        // Fetch only the slice of history we plan to send back to the LLM. Stateless
        // callers have no persisted history (and a null chat id), so skip the query.
        const maxContextMessages = resolveMaxContextMessages();
        // The load ceiling is a memory-safety bound, not the real context cap (the
        // token budget is — #1639). Count the full stored history so any turns older
        // than the loaded slice are disclosed in the digest marker rather than
        // silently dropped before the digest ever sees them (#1643).
        const [totalStoredCount, recentMessageRecords] =
          ephemeral || !chat.id
            ? [0, []]
            : await Promise.all([
                prisma.chatMessage.count({ where: { chatId: chat.id } }),
                prisma.chatMessage.findMany({
                  where: { chatId: chat.id },
                  orderBy: { position: "desc" },
                  take: maxContextMessages,
                }),
              ]);

        // A chat created before its first question (a saved system prompt) is titled
        // when that question arrives. Only with no stored messages: the client sends
        // just the latest message, which isn't an older chat's first question (#2302).
        if (!ephemeral && !regenerateOnly && !chat.title && autoTitle && totalStoredCount === 0) {
          await prisma.chat.update({ where: { id: chat.id }, data: { title: autoTitle } });
          chat = { ...chat, title: autoTitle };
        }

        const storedMessages = recentMessageRecords.reverse().map((record) =>
          reviveStoredMessage({
            messageId: record.messageId,
            role: record.role,
            content: record.content,
          }),
        );

        // A failed turn's partial can still land while its user message, or a partial, is latest (#2269).
        const latestStored = storedMessages.at(-1);
        const lateReplyMayLand =
          latestStored !== undefined &&
          (latestStored.role === "user" || isIncompleteReply(latestStored));

        // Turns older than the verbatim window still carry content a "summarize
        // everything" request needs. Load that older span (bounded, memory-safe) and
        // pass its extracted text to the digest so its old/middle topics are
        // summarized rather than disclosed only as a count (#1643). Only the turns
        // beyond even this span stay a bare count.
        const olderTurnsBeyondWindow = Math.max(0, totalStoredCount - storedMessages.length);
        let priorOlderEntries: { role: string; text: string }[] = [];
        let loadedOlderCount = 0;
        if (olderTurnsBeyondWindow > 0 && chat.id && !ephemeral) {
          const olderRecords = await prisma.chatMessage.findMany({
            where: { chatId: chat.id },
            orderBy: { position: "desc" },
            skip: storedMessages.length,
            take: resolveMaxDigestSourceMessages(),
            select: { messageId: true, role: true, content: true },
          });
          loadedOlderCount = olderRecords.length;
          priorOlderEntries = olderRecords
            .reverse()
            .map((record) => {
              const revived = reviveStoredMessage({
                messageId: record.messageId,
                role: record.role,
                content: record.content,
              });
              // #1963: the digest must not hand a student's model a file name either.
              // Stripped before whitespace is collapsed: citations are line-shaped.
              const unthought = withIncompleteReplyNote(withoutModelThinking(revived));
              const message = isLearnerTurn ? withoutSourceCitations(unthought) : unthought;
              return {
                role: record.role,
                text: extractMessageText(message).replace(/\s+/g, " ").trim(),
              };
            })
            .filter((entry) => entry.text.length > 0);
        }

        chatApiDebug("chat history loaded", {
          chatId: chat.id,
          storedCount: storedMessages.length,
          priorOlderLoaded: priorOlderEntries.length,
          incomingCount: normalizedIncomingMessages.length,
        });

        // The reply being replaced is captured now, so a newer one is never overwritten (#2212).
        let regenerateTargetRowId: string | null = null;
        if (persistRegeneratedVariant) {
          const latestRecord = recentMessageRecords.at(-1);
          let lastUserIndex = storedMessages.length - 1;
          while (lastUserIndex >= 0 && storedMessages[lastUserIndex].role !== "user") {
            lastUserIndex--;
          }
          if (latestRecord?.role !== "assistant" || lastUserIndex < 0) {
            return new Response(JSON.stringify({ error: "NOTHING_TO_REGENERATE" }), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            });
          }
          regenerateTargetRowId = latestRecord.id;
          storedMessages.splice(lastUserIndex + 1);
          latestRawUserMessage = extractMessageText(storedMessages[lastUserIndex]);
        }

        // The user turn this request answers; a cut-off reply to it is saved tied to it (#2269).
        const lastIncoming = normalizedIncomingMessages.at(-1);
        const turnUserMessageId =
          lastIncoming?.role === "user" && isPresentText(lastIncoming.id) ? lastIncoming.id : null;
        // A retry leaves the saved partial out of the model's history; it is deleted when the new reply is saved.
        const cutOffReply = storedMessages.at(-1);
        if (
          turnUserMessageId &&
          cutOffReply &&
          isIncompleteReply(cutOffReply) &&
          storedMessages.at(-2)?.id === turnUserMessageId
        ) {
          storedMessages.pop();
        }

        const mergedMessages = mergeMessages(storedMessages, normalizedIncomingMessages);
        const trimmedMessages =
          mergedMessages.length > maxContextMessages
            ? mergedMessages.slice(-maxContextMessages)
            : mergedMessages;
        // #1963: what the model is given back of this history on a student's turn.
        // #2269: a cut-off reply goes back with a note, so the model doesn't take it as finished.
        const modelHistory = isLearnerTurn
          ? trimmedMessages.map((message) =>
              withIncompleteReplyNote(withoutSourceCitations(withoutModelThinking(message))),
            )
          : trimmedMessages.map((message) =>
              withIncompleteReplyNote(withoutModelThinking(message)),
            );

        // Older turns cut before the digest sees them as *content*: those beyond the
        // digest-source span (loaded above into priorOlderEntries) plus those the
        // tail-slice dropped. The digest folds this into its omission marker so
        // nothing is lost silently (#1643); the span it loaded is summarized, not
        // merely counted. storedMessages omits the current incoming turn(s), so the
        // loaded count can never exceed the stored total.
        const priorOmittedCount =
          Math.max(0, olderTurnsBeyondWindow - loadedOlderCount) +
          (mergedMessages.length - trimmedMessages.length);

        chatApiDebug("chat history merged", {
          mergedCount: mergedMessages.length,
          trimmedCount: trimmedMessages.length,
          maxContextMessages,
          totalStoredCount,
          priorOmittedCount,
        });

        // Cap oversized tool results (#260), then digest older turns when the thread
        // exceeds the char budget (#259). Budget accounting counts tool payloads.
        let modelMessages = prepareBoundedSessionContext(
          capToolResultsInMessages(modelHistory.map(toModelMessage)),
          {
            priorOmittedCount,
            priorOlderEntries,
          },
        );

        if (mergedMessages.length === 0) {
          return new Response(
            JSON.stringify({
              chatId: chat?.id ?? null,
              systemPrompt: trimmedSystemPrompt ?? chat?.systemPrompt ?? null,
              adhdAssist: chat?.adhdAssist ?? adhdAssist,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        if (!routeWithAuto && !model) {
          return new Response(JSON.stringify({ error: "Missing required fields" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        const lastUserMessageForRouting = [...trimmedMessages]
          .reverse()
          .find((m) => m.role === "user");
        const lastUserMessageTextForRouting = extractMessageText(lastUserMessageForRouting);
        // Check every incoming turn, not just the last: an image attachment on an
        // earlier client turn would otherwise be persisted and sent to the model.
        const imagesPresent =
          messageHasImageParts(lastUserMessageForRouting) ||
          normalizedIncomingMessages.some((m) => messageHasImageParts(m));
        // Scan from the end for the last user-role index directly, instead of
        // relying on the reverse().find() above returning the same object
        // reference as trimmedMessages — a lastIndexOf reference lookup would
        // silently return -1 if that upstream logic ever switched to
        // .map()/clone. (Array.prototype.findLastIndex needs ES2023 lib, not
        // available under this project's ES2022 tsconfig target.)
        let lastUserMessageIndex = -1;
        for (let i = trimmedMessages.length - 1; i >= 0; i--) {
          if (trimmedMessages[i].role === "user") {
            lastUserMessageIndex = i;
            break;
          }
        }
        // Bound to the last MAX_COURSE_SCOPE_HISTORY_TURNS messages *before*
        // mapping/extracting text: course-scope-guardrail.ts only keeps the final
        // few turns anyway, so materializing/extracting text for the entire prior
        // chat history on every turn (unbounded for a long conversation) was
        // wasted work on the critical path.
        const recentCourseScopeConversation: CourseScopeConversationTurn[] =
          lastUserMessageIndex > 0
            ? trimmedMessages
                .slice(0, lastUserMessageIndex)
                .slice(-MAX_COURSE_SCOPE_HISTORY_TURNS)
                .flatMap((message): CourseScopeConversationTurn[] => {
                  const role = message.role;
                  return role === "user" || role === "assistant"
                    ? [{ role, content: extractMessageText(message) }]
                    : [];
                })
                .filter((turn) => turn.content.trim().length > 0)
            : [];
        let previousUserTurnText: string | null = null;
        for (let i = lastUserMessageIndex - 1; i >= 0; i--) {
          if (trimmedMessages[i].role === "user") {
            previousUserTurnText = extractMessageText(trimmedMessages[i]);
            break;
          }
        }
        const retrievalQuery = buildRetrievalQuery(
          lastUserMessageTextForRouting,
          previousUserTurnText,
        );
        const hasCourse = Boolean(effectiveCourseId);
        const courseRagNeeded = needsCourseRag(lastUserMessageTextForRouting, hasCourse);
        const courseScopeContext: CourseScopeContext | null = effectiveCourse
          ? {
              courseName: effectiveCourse.name,
              courseCode: effectiveCourse.code,
              courseDescription: effectiveCourse.description,
              courseTopics: effectiveCourse.courseTopics,
              suggestedTopics: effectiveCourse.suggestedTopics,
              aiInstructions: effectiveCourse.aiInstructions,
            }
          : null;

        // Course Chat does not expose student image uploads. Reject crafted
        // image-bearing browser turns explicitly instead of retaining a hidden
        // multimodal path that the supported product cannot produce.
        // Admin/service-key integrations retain the existing multimodal routing.
        // Instructor mode is deliberately NOT exempted here (unlike the other
        // admin/instructor checks in this file, #1659 review): its tool registry
        // and UI have no image affordance, so falling through to the default
        // course-chat image rejection is the correct behavior, not a gap.
        if (imagesPresent && courseScopeContext && !isServiceKeyCaller && chatMode !== "admin") {
          return new Response(
            JSON.stringify({
              error: "IMAGE_MESSAGE_UNSUPPORTED",
              message: "Ask AI does not support image messages.",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        // Kick off the course-scope classifier alongside the RAG prefetch below so
        // its round-trip to the tier-1 vLLM host overlaps instead of adding serial
        // latency. Web-app chat only (#skip for admin/instructor preview and
        // service-key callers — AI Tutor/Question Maker — per design; QM's
        // generation-style prompts would false-positive against an "off-topic"
        // gate, and instructor mode is course ops, not student tutoring).
        // #1938: the platform switch is the `chat.courseScopeGuardrailEnabled`
        // admin policy (a cached read), checked inside the promise so it still
        // overlaps the prefetch; off resolves to no verdict, i.e. Layer A only.
        // A failed policy read fails open the same way. The catch also keeps
        // the promise handled when the turn returns early before awaiting it.
        const courseScopeCheckPromise: Promise<CourseScopeVerdict | null> | null =
          effectiveCourse?.courseScopeGuardrailEnabled &&
          courseScopeContext &&
          !isServiceKeyCaller &&
          !isPrivilegedChatMode(chatMode)
            ? getPolicy("chat.courseScopeGuardrailEnabled")
                .then((platformOn) =>
                  platformOn
                    ? resolveCourseScopeVerdict({
                        message: lastUserMessageTextForRouting,
                        context: courseScopeContext,
                        recentConversation: recentCourseScopeConversation,
                      })
                    : null,
                )
                .catch((err) => {
                  console.warn("[course-scope] policy read failed; failing open", err);
                  return null;
                })
            : null;

        // §1298: `getPolicy` is a cached DB read keyed only on a static flag name —
        // it does not depend on, and is not depended on by, the model-capability
        // lookup or course-RAG fetch performed below in each branch. Kicked off
        // here (before Auto routing) rather than later so the routing decision
        // itself can gate the web-lookup escalation rule on *effective* tool
        // availability (#1403 review: a rule that escalates to a "tool-capable"
        // tier without checking `VLLM_CHAT_TOOLS`/`chat.webToolsEnabled` picks a
        // tier the caller can't actually call tools on). We only block on it
        // once, right before routing needs the resolved boolean; the admin
        // branch never reads `webToolsEnabled` itself but the promise is already
        // settled for free by the time any branch reaches its own await.
        const webToolsEnabledPromise = getPolicy("chat.webToolsEnabled");

        let ragTopSimilarity: number | null = null;
        let ragChunkCount: number | null = null;
        let ragContextTokenEstimate: number | null = null;
        let ragLatencyMs: number | null = null;
        let routerRagPrefetch: HybridRagHit[] | null = null;

        if (routeWithAuto && effectiveCourseId && lastUserMessageTextForRouting.trim().length > 0) {
          const ragStartedAt = Date.now();
          try {
            routerRagPrefetch = await findRelevantContent(
              retrievalQuery,
              effectiveCourseId,
              HYBRID_RAG_MAX_CHUNKS,
              undefined,
              restrictRagToStudentVisible,
              { signal: request.signal },
            );
            ragChunkCount = routerRagPrefetch.length;
            ragTopSimilarity = routerRagPrefetch[0]?.similarity ?? null;
            ragContextTokenEstimate = ragContextTokenEstimateForCourseRagHits(routerRagPrefetch);
          } catch (err) {
            chatApiDebug("Router RAG prefetch failed", { err: formatStreamError(err) });
          } finally {
            ragLatencyMs = Date.now() - ragStartedAt;
          }
        }

        let wasAuto = false;
        let routingTier: 1 | 2 | 3 | null = null;
        let routerContext: ChatTrace | null = null;
        let resolvedRouterVersion: string | null = null;

        if (routeWithAuto) {
          // Admin/instructor mode never registers web tools (buildChatToolRegistry /
          // webToolsEnabled are learning-only — see the admin/instructor branch
          // below), so tool-capable web-lookup escalation only makes sense for
          // learning chat. Mirrors `useToolCalling`'s gate later in this function
          // (`supportsTools && !effectiveForceHybridRag`) without needing to
          // know the picked model yet: vLLM forces the tool-less hybrid path
          // unless `VLLM_CHAT_TOOLS=1`, regardless of which tier gets picked.
          const toolsEffectivelyAvailable =
            !isPrivilegedChatMode(chatMode) &&
            (await webToolsEnabledPromise) &&
            isEffectiveToolCallingAvailable();
          const routingContext = {
            courseId: effectiveCourseId,
            courseCode: effectiveCourseCode,
            imagesPresent,
            ragTopSimilarity,
            ragChunkCount,
            ragContextTokenEstimate,
            courseRagNeeded,
            toolsEffectivelyAvailable,
            adhdAssist: chatMode !== "admin" && effectiveAdhdAssist,
          };
          let decision: RouterDecision;
          try {
            decision = await resolveRoutedModel(
              lastUserMessageTextForRouting,
              routingContext,
              autoRouting.modeOverride ? { modeOverride: autoRouting.modeOverride } : undefined,
            );
          } catch (error) {
            const fallbackReason = formatStreamError(error);
            chatApiDebug("Auto routing failed; falling back to rules", {
              err: fallbackReason,
              requestedAuto: autoRouting.requestedAuto,
            });
            try {
              decision = await resolveRoutedModelRules(
                lastUserMessageTextForRouting,
                routingContext,
              );
              decision.features.fallbackReason = fallbackReason;
            } catch (fallbackError) {
              // #2324: the rules fallback above calls the same `finalizePick` /
              // `pickModelForSpec` as every other routing mode, so it fails for
              // the same reason the first attempt did (e.g. no active model is
              // tagged with a router tier). Left uncaught, this crashed every
              // single Auto turn with a bare 500 regardless of which Auto mode
              // was selected — reusing MODEL_UNAVAILABLE here instead gives the
              // student the existing "provider is down" copy (chat-error-copy.ts)
              // and gives an admin a greppable, specific server log line instead
              // of a stack trace with no request context.
              if (chatCreatedFresh && chat?.id) {
                // Best-effort: a chat created fresh for this turn has no
                // messages yet, so deleting it can't lose anything. Guarded
                // by `messages: none` in case a concurrent request on the
                // same chat somehow raced a message in first.
                await prisma.chat
                  .deleteMany({ where: { id: chat.id, messages: { none: {} } } })
                  .catch(() => {});
              }
              return chatApiReject(
                503,
                {
                  error: "No model is available for Auto routing right now.",
                  code: "MODEL_UNAVAILABLE",
                },
                {
                  chatMode,
                  userId: actingUser.id,
                  requestedAuto: autoRouting.requestedAuto,
                  routingFailure: formatStreamError(fallbackError),
                },
              );
            }
          }
          model = decision.modelId;
          wasAuto = true;
          routingTier = decision.tier;
          routerContext = {
            ...decision.features,
            requestedAuto: autoRouting.requestedAuto,
          };
          const declaredRouterVersion = z.string().safeParse(decision.features.routerVersion);
          resolvedRouterVersion = declaredRouterVersion.success
            ? declaredRouterVersion.data
            : activeRouterVersion(
                autoRouting.modeOverride ?? parseRouterMode(process.env.ROUTER_MODE),
              );
          chatApiDebug("Auto routing resolved model", {
            resolvedModelId: decision.modelId,
            routingTier: decision.tier,
            rule: decision.features.rule,
            requestedAuto: autoRouting.requestedAuto,
          });
        }

        const requestedModelId = model!;
        const pinAssistModel = shouldUseRetainedAdhdAssistModel({
          adhdAssist: effectiveAdhdAssist,
          imagesPresent,
          chatMode: chatMode === "admin" ? "admin" : "learning",
          routeWithAuto,
        });
        const retainedAssistModelId = resolveAdhdAssistAutoModelId();
        if (pinAssistModel && requestedModelId !== retainedAssistModelId) {
          model = retainedAssistModelId;
          wasAuto = true;
          routingTier = 3;
          routerContext = {
            ...routerContext,
            requestedModelId,
            rule: "assist_explicit_retained_model",
            mode: "assist-pinned",
            assistAutoPinned: true,
            assistAutoModel: model,
          };
          resolvedRouterVersion = ROUTER_VERSION_ASSIST;
          chatApiDebug("Assist pinned explicit model to retained model", {
            requestedModelId,
            resolvedModelId: model,
          });
        }

        let resolvedModelId = model!;
        const initialParsedModel = parseModelIdentifier(resolvedModelId);
        if (!initialParsedModel) {
          return new Response(
            JSON.stringify({
              error:
                "Invalid model id. Use provider:modelId (e.g. vllm:qwen3.5-2b-instruct). Check Admin → AI Models.",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        // #2275: cloud providers stay off unless an admin allows them (PIA).
        if (await isModelBlockedByCloudPolicy(resolvedModelId)) {
          return chatApiReject(
            403,
            { error: CLOUD_PROVIDERS_DISABLED_MESSAGE, code: CLOUD_PROVIDERS_DISABLED_CODE },
            { chatMode, userId: actingUser.id },
          );
        }
        let parsedModel = initialParsedModel;
        let telemetryServerId: string | null = null;

        // Auto routing already enforces `requireImages` centrally (finalizePick
        // in router.ts). An explicitly-chosen model (`routeWithAuto === false`,
        // e.g. admin/service-key callers picking a specific provider:modelId)
        // bypassed that check entirely — an image-bearing request could
        // silently reach a text-only model (seeded vLLM tiers default to
        // `supportsImages: false`) with no error. Reject loudly instead of
        // falling back silently, matching Auto routing's fail-closed behavior.
        if (imagesPresent && !routeWithAuto) {
          const activeModel = await resolveActiveChatModel(resolvedModelId);
          if (!activeModel?.supportsImages) {
            return new Response(
              JSON.stringify({
                error: "IMAGE_MODEL_UNSUPPORTED",
                message: `Model "${resolvedModelId}" does not support image inputs. Choose an image-capable model or use Auto routing.`,
              }),
              {
                status: 400,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
        }

        // Charge the resolved provider:model, not Auto. Skip unpersisted regenerateOnly
        // previews so a content preview does not spend a daily token. Recorded
        // so a later Bedrock overflow (admission timeout / fleet exhaustion) can
        // refund this charge — that turn ends up running on cloud, not local.
        let localDailyCapCharge: { userId: string; reservationToken: string } | null = null;
        if (!regenerateOnly || persistRegeneratedVariant) {
          let dailyCap;
          try {
            dailyCap = await consumeLocalChatDailyCap({
              userId: actingUser.id,
              role: actingUser.role ?? undefined,
              model: resolvedModelId,
            });
            // #1547 review: reservationToken is only present when this call
            // actually charged (checkRateLimit's contract) — checking for it
            // specifically, rather than just truthy `dailyCap`, means a refund
            // is never attempted for a charge that never happened (dailyCap is
            // also truthy, just with `limited: true`, when the cap was already
            // exhausted — but that path returns 429 below before this variable
            // is ever read again).
            if (dailyCap?.reservationToken) {
              localDailyCapCharge = {
                userId: actingUser.id,
                reservationToken: dailyCap.reservationToken,
              };
            }
          } catch (error) {
            if (error instanceof ChatDailyLimitSettingsUnavailableError) {
              return chatApiReject(
                503,
                {
                  error: "Daily message limits could not be loaded. Please try again shortly.",
                },
                { chatMode, userId: actingUser.id },
              );
            }
            throw error;
          }
          if (dailyCap?.limited) {
            const requestContext = getRequestContext(request);
            fireAndForget(
              logSecurityEvent({
                ...getActorContext({ id: actingUser.id, role: actingUser.role }),
                ...requestContext,
                actionCode: "RATE_LIMIT_EXCEEDED",
                outcome: "DENIED",
                entityType: "Chat",
                details: { userId: actingUser.id, scope: "daily" },
              }),
            );
            return chatApiReject(
              429,
              { error: "RATE_LIMITED", retryAfter: dailyCap.retryAfter },
              { chatMode, userId: actingUser.id },
              { "Retry-After": String(dailyCap.retryAfter) },
            );
          }
        }

        // Persist the user's message(s) now — the request has already cleared
        // every structural/content validation gate above (course-scope image
        // support, model image-capability), so anything that fails from here on
        // (fleet/provider availability, the model call itself) is an
        // infrastructure failure, not a bad request. A provider/availability
        // failure must not silently discard what the user typed and leave
        // behind an empty, unrecoverable "New conversation" row (#1561).
        const existingMessageIds = new Set(
          storedMessages.map((message) => message.id).filter(isPresentText),
        );
        /**
         * Course materials that reached the model this turn, shown under the reply
         * from this list rather than from the model's own "(Source: …)" text
         * (#1936). Null on turns with no course retrieval (general chat, admin and
         * instructor modes); the tool path adds getInformation results as they land.
         * Declared ahead of appendMessages, which reads it on every persist.
         */
        let turnRagSources: string[] | null = null;

        /** The accepted topics a student's turn also shows (#1963); null on every other turn. */
        let turnRagTopics: string[] | null = null;

        /** A reply's "Based on" materials (#2304), plus a student's topics. */
        const turnSourcesAnnotation = (): {
          ragSources: string[] | null;
          ragTopics?: string[] | null;
        } =>
          isLearnerTurn
            ? { ragSources: turnRagSources, ragTopics: turnRagTopics }
            : { ragSources: turnRagSources };

        // Only a turn whose user message is already stored can have a saved partial reply (#2269).
        const retriedTurnUserId =
          turnUserMessageId && existingMessageIds.has(turnUserMessageId) ? turnUserMessageId : null;

        let regeneratedVariantApplied = false;
        /**
         * Appends messages. `onlyAfterUserId` saves them only while that user message,
         * or a partial reply to it, is still the chat's latest row (#2269).
         */
        const appendMessages = async (
          messages: ChatMessage[],
          { onlyAfterUserId }: { onlyAfterUserId?: string } = {},
        ) => {
          // Stateless callers never persist messages (no chat row / no real user).
          // regenerateOnly is a read-only content preview (#1246) — it never adds
          // rows, and only replaces the latest reply when committed (#2212).
          if (ephemeral || !chat?.id) return;
          if (regenerateOnly && !persistRegeneratedVariant) return;
          if (!messages.length) return;

          const rows: Prisma.ChatMessageCreateManyInput[] = [];
          const regeneratedReplies: JsonValue[] = [];

          for (const message of messages) {
            if (!isPresentText(message.role) || !isPresentText(message.id)) {
              continue;
            }

            if (existingMessageIds.has(message.id)) {
              continue;
            }

            const assistantMessage =
              message.role === "assistant"
                ? withAdhdAssistMetadata(
                    withResolvedModelMetadata(
                      withoutModelThinking(message),
                      resolvedModelId,
                      wasAuto,
                    ),
                    effectiveAdhdAssist,
                  )
                : null;
            const withSources =
              assistantMessage && turnRagSources !== null
                ? withRagSourcesMetadata(assistantMessage, turnRagSources)
                : assistantMessage;
            const messageToPersist = withSources
              ? turnRagTopics !== null
                ? withRagTopicsMetadata(withSources, turnRagTopics)
                : withSources
              : message;

            if (regenerateOnly) {
              if (assistantMessage)
                regeneratedReplies.push(parseJsonText(JSON.stringify(messageToPersist)) ?? null);
              continue;
            }

            rows.push({
              chatId: chat!.id,
              messageId: message.id,
              role: message.role,
              content: serializeMessage(messageToPersist),
            });

            existingMessageIds.add(message.id);
          }

          if (regeneratedReplies.length > 0 && regenerateTargetRowId) {
            regeneratedVariantApplied = await storeRegeneratedAssistVariant({
              chatId: chat.id,
              expectedRowId: regenerateTargetRowId,
              regenerated: regeneratedReplies,
              adhdAssist: effectiveAdhdAssist,
            });
          }

          if (rows.length === 0) return;
          const replacesPartial =
            retriedTurnUserId !== null && rows.some((row) => row.role === "assistant");
          const startsTurn = lateReplyMayLand && rows.some((row) => row.role === "user");
          // Otherwise a late partial for an older turn already sees a newer row and is skipped.
          if (!previewWriter && !replacesPartial && !startsTurn && !onlyAfterUserId) {
            await prisma.chatMessage.createMany({ data: rows, skipDuplicates: true });
            return;
          }
          await appendChatMessagesLocked({
            previewWriter,
            chatId: chat.id,
            rows,
            replacePartialOf: replacesPartial ? retriedTurnUserId : null,
            onlyAfterUserId,
          });
        };

        // Persist only client-authored turns (user messages) that remain in the
        // bounded model context. The assistant reply is owned by `onFinish`/the
        // awaited path below, which stores it once under a server id. Clients resend
        // their whole `useChat` transcript every turn, and their assistant copies
        // carry client-generated ids that never match the server id — persisting
        // those here is what duplicated history on restore. Discarding incoming
        // turns that were already trimmed from this request also prevents a caller
        // from turning a single bounded POST into an unbounded storage write.
        const persistableMessageIds = new Set(
          trimmedMessages.map((message) => message.id).filter(isPresentText),
        );
        await appendMessages(
          normalizedIncomingMessages.filter(
            (message) =>
              message.role !== "assistant" &&
              isPresentText(message.id) &&
              persistableMessageIds.has(message.id),
          ),
        );

        // Shared trace fields for the provider/model-availability gates below —
        // each only varies by `stage`, and building it here means chatId can't
        // be forgotten at a future gate the way a hand-copied literal could.
        const providerGateTrace = (stage: string) =>
          asTrace({
            chatMode,
            userId: actingUser.id,
            model: resolvedModelId,
            stage,
          });

        let fleetPick: FleetPick | null = null;
        if (parsedModel.providerId === "vllm" && fleetRoutingEnabled()) {
          try {
            fleetPick = await resolveFleetHost({
              jobType,
              resolvedModelId,
              affinityKey: isServiceKeyCaller
                ? (chat?.id ?? undefined)
                : (chat?.id ?? actingUser.id),
            });
            if (fleetPick) {
              chatApiTrace("fleet host selected", {
                fleetServerId: fleetPick.serverId,
                fleetReason: fleetPick.reason,
                jobType,
                model: resolvedModelId,
              });
            }
          } catch (err) {
            if (err instanceof FleetUnavailableError) {
              return rejectProviderFailure(
                createProviderFailure(parsedModel.providerId, "MODEL_UNAVAILABLE"),
                chat?.id ?? null,
                providerGateTrace("fleet-resolution"),
              );
            }
            throw err;
          }
        }

        routerContext = asTrace({
          ...routerContext,
          ...buildFleetRouterFeatures(workloadFeature, fleetPick),
        });

        // Service key callers (AI Tutor, QM) have no real User row to look up DB
        // settings for (actingUser.id is the synthetic "service" id), so they
        // must still pass apiKeys in the body, same as before the DB migration.
        // Regular users' keys are always loaded from the DB.
        let providerSettingsBase: Awaited<ReturnType<typeof getUserProviderSettings>>;
        let validatedApiKeys: ReturnType<typeof mergeLocalInferenceFromEnv>;
        if (isServiceKeyCaller) {
          if (!z.record(z.string(), z.unknown()).safeParse(body.apiKeys).success) {
            return new Response(JSON.stringify({ error: "Missing required fields" }), {
              status: 400,
              headers: { "Content-Type": "application/json" },
            });
          }
          const apiKeysParsed = clientApiKeysBodySchema.safeParse(body.apiKeys);
          if (!apiKeysParsed.success) {
            return new Response(
              JSON.stringify({
                error: "Invalid apiKeys",
                details: apiKeysParsed.error.flatten(),
              }),
              {
                status: 400,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
          providerSettingsBase = toUserProviderSettings(apiKeysParsed.data);
          validatedApiKeys = mergeLocalInferenceFromEnv(
            providerSettingsBase,
            resolvedModelId,
            fleetPick?.baseUrl,
          );
        } else {
          providerSettingsBase = await getUserProviderSettings(actingUser.id);
          validatedApiKeys = mergeLocalInferenceFromEnv(
            providerSettingsBase,
            resolvedModelId,
            fleetPick?.baseUrl,
          );
        }

        if (!validatedApiKeys[parsedModel.providerId]?.isEnabled) {
          const isServerManagedProvider =
            parsedModel.providerId === "vllm" || parsedModel.providerId === "ollama";
          return rejectProviderFailure(
            createProviderFailure(
              parsedModel.providerId,
              isServerManagedProvider ? "PROVIDER_UNAVAILABLE" : "INVALID_PROVIDER_CONFIG",
            ),
            chat?.id ?? null,
            providerGateTrace("provider-configuration"),
          );
        }

        let registry = createAIProviderRegistry(validatedApiKeys);
        const enabledProviders = listEnabledRegistryProviders(validatedApiKeys);

        if (!enabledProviders.includes(parsedModel.providerId)) {
          const isServerManagedProvider =
            parsedModel.providerId === "vllm" || parsedModel.providerId === "ollama";
          return rejectProviderFailure(
            createProviderFailure(
              parsedModel.providerId,
              isServerManagedProvider ? "PROVIDER_UNAVAILABLE" : "INVALID_PROVIDER_CONFIG",
            ),
            chat?.id ?? null,
            providerGateTrace("provider-registry"),
          );
        }

        // Course-scope guardrail: resolve the classifier promise kicked off
        // earlier (alongside the RAG prefetch) and short-circuit before touching
        // the fleet admission slot, energy sidecar, or streamText() at all.
        /**
         * Answer the turn with server-written text instead of a model call — the
         * course-scope redirect and the no-coverage reply (#1936). Runs before the
         * fleet admission slot, energy sidecar, or streamText() are touched.
         */
        const respondWithFixedAssistantText = async (
          text: string,
          message: ChatMessage,
          extraJson: {
            courseScopeRedirect?: true;
            ragSources?: string[] | null;
            ragTopics?: string[] | null;
          },
        ) => {
          await appendMessages([message]);
          // Emit the same routing/admission headers as every other
          // createDataStreamResponse return in this route so a fixed turn's
          // client model badge/routing telemetry isn't blank — that read as an
          // indistinguishable-from-failure routing gap otherwise.
          const fixedHeaders: Record<string, string> = {};
          Object.assign(
            fixedHeaders,
            autoRoutingHeaders(resolvedModelId, routingTier, wasAuto, resolvedRouterVersion),
          );
          if (chat?.id) {
            fixedHeaders["X-Chat-Id"] = chat.id;
          }
          if (streaming) {
            return createDataStreamResponse({
              headers: fixedHeaders,
              execute: (dataStream) => {
                dataStream.write(formatDataStreamPart("text", text));
                const { ragSources, ragTopics } = extraJson;
                if (ragSources || ragTopics) {
                  dataStream.writeMessageAnnotation({
                    ...(ragSources && { ragSources }),
                    ...(ragTopics && { ragTopics }),
                  });
                }
                dataStream.write(formatDataStreamPart("finish_message", { finishReason: "stop" }));
              },
            });
          }
          return new Response(
            JSON.stringify({
              content: text,
              ...(persistRegeneratedVariant && { applied: regeneratedVariantApplied }),
              model,
              finishReason: "stop",
              courseCode: effectiveCourseCode,
              chatId: chat?.id,
              ...extraJson,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json", ...fixedHeaders },
            },
          );
        };

        const courseScopeVerdict = courseScopeCheckPromise ? await courseScopeCheckPromise : null;
        if (courseScopeVerdict?.blocked) {
          const redirectText = buildCourseScopeRedirectMessage(effectiveCourse?.name ?? null);
          chatApiDebug("Course scope guardrail redirected turn", {
            chatId: chat.id,
            courseId: effectiveCourseId,
            confidence: courseScopeVerdict.classification?.confidence ?? null,
          });
          return respondWithFixedAssistantText(
            redirectText,
            withCourseScopeRedirectMetadata({
              id: randomUUID(),
              role: "assistant",
              content: redirectText,
            }),
            // Parity with the persisted message (withCourseScopeRedirectMetadata)
            // and the history-restore path (courseScopeRedirectFromMessage): the
            // non-streaming response previously carried no redirect marker even
            // though no model actually ran to produce `content`.
            { courseScopeRedirect: true },
          );
        }

        const lastUserMessage = [...trimmedMessages]
          .reverse()
          .find((message) => message.role === "user");
        const userQuestion = extractMessageText(lastUserMessage);

        let aiModel;
        try {
          aiModel = registry.languageModel(toRegistryModelId(resolvedModelId));
        } catch (err: unknown) {
          return rejectProviderFailure(
            classifyProviderFailure(parsedModel.providerId, err),
            chat?.id ?? null,
            providerGateTrace("model-resolution"),
          );
        }

        const resolvedSystemPrompt =
          trimmedSystemPrompt ?? sanitizeSystemPrompt(chat.systemPrompt) ?? null;

        let streamConfig;
        let supportsTools: boolean;
        let useToolCalling: boolean;
        let toolMaxTokens: number | undefined;
        let courseRagHits: HybridRagHit[] = [];
        /** The hits that fit the prompt (#1936) — what the model sees, after the caps. */
        let courseRagExcerpts: HybridRagHit[] = [];
        let courseRagContextText = "";
        let learnerTopicsByMaterial: LearnerTopicsByMaterial = new Map();
        let courseRagInject = false;
        let effectiveForceHybridRag = forceHybridRag;
        // Set in both branches below once `webToolsEnabledPromise` resolves; read
        // later (outside the branch) for debug logging and the
        // X-Web-Tools-Enabled response header.
        let webToolsEnabled: boolean;
        /** Admin's desired completion cap, re-applied after composeSecurityPrompt expands `system`. */
        let adminDesiredMaxOutput: number | undefined;

        // Model-derived inputs for the token-based history budget (#1639), set in
        // both the admin and non-admin branches so the digest triggers on the actual
        // context window — everything sharing it (system + RAG + tool schemas +
        // reserved output) is reserved before history — instead of a fixed char cap.
        let budgetContextWindow: number | undefined;
        let budgetFillRatio: number | null = null;
        let budgetToolCount = 0;
        let budgetReserveToolSteps = false;
        let budgetToolResultCap: number | undefined;

        if (isPrivilegedChatMode(chatMode)) {
          const rbacUser = {
            id: actingUser.id,
            role: actingUser.role,
          };

          const tools = createChatTools(
            {
              user: rbacUser,
              effectiveCourseId,
              effectiveCourseCode,
              restrictToStudentVisible: restrictRagToStudentVisible,
              adminWriteConfirmation: {
                chatId: chat.id,
                turnId: crypto.randomUUID(),
                latestUserMessage: latestRawUserMessage || null,
              },
            },
            chatMode,
          );

          // #1659: instructor mode's route gate above guarantees effectiveCourse
          // is set (a course is required, and it was just resolved) — the
          // fallbacks here are defensive only, never expected to be exercised.
          const buildDefaultSystemPrompt = () =>
            chatMode === "instructor"
              ? buildInstructorSystemPrompt({
                  courseName: effectiveCourse?.name ?? effectiveCourseCode ?? "your course",
                  courseCode: effectiveCourse?.code ?? effectiveCourseCode ?? "",
                  customPrompt: resolvedSystemPrompt,
                })
              : buildAdminSystemPrompt({
                  customPrompt: resolvedSystemPrompt,
                });

          // Admin/instructor mode never reads `webToolsEnabled`, but we still must observe
          // the same rejection semantics as the original serial `await getPolicy`
          // — so it is awaited alongside the model lookup rather than left to
          // float as an unhandled rejection. Both promises were already in
          // flight before this branch started, so this await is effectively free.
          let activeChatModel: Awaited<ReturnType<typeof resolveActiveChatModel>>;
          [webToolsEnabled, activeChatModel] = await Promise.all([
            webToolsEnabledPromise,
            resolveActiveChatModel(model),
          ]);
          supportsTools = activeChatModel?.supportsTools ?? false;
          const contextWindow = resolveModelContextWindow(
            activeChatModel?.maxTokens,
            parsedModel.providerId,
          );
          // 16k windows: tool schemas + multi-step list payloads leave little room.
          // Cap completion aggressively; mid-turn tool results are reserved separately.
          const desiredMaxOutput = Math.min(
            resolveMaxOutputTokens(activeChatModel?.maxTokens, parsedModel.providerId),
            contextWindow <= 16_384 ? 512 : Number.POSITIVE_INFINITY,
          );

          // #1665 review: the full admin registry is 63 tool() entries —
          // estimateToolDefinitionTokens(63) alone (~26.7k tokens) already
          // exceeds the seeded 16k vLLM admin model's context window, and still
          // eats most of a 32k window once system prompt/history/reserve are
          // added. Below that, send only ADMIN_CORE_TOOL_NAMES — the same
          // read+common-write set the default admin system prompt already
          // documents to the model (chat-mode.ts) — so small-context admin chat
          // stays usable instead of unconditionally failing ADMIN_CONTEXT_TOO_LARGE.
          // Larger-context models (OpenAI/Gemini rows) keep the full registry.
          // #1659 review: this trim is admin-specific — instructor mode's own
          // 4-tool registry is already far smaller than the 63-tool admin one
          // this exists to shrink, so it is left untouched here.
          // SAFETY: `pickCoreAdminChatTools` only ever runs when chatMode is
          // literally "admin" (the `&&` short-circuits first), so `tools` is
          // provably `AdminChatToolRegistry` there even though its static type —
          // inferred from createChatTools' mode-generic return — is the union
          // across all three chat modes.
          const effectiveAdminTools =
            chatMode === "admin" && contextWindow <= 32_768
              ? pickCoreAdminChatTools(tools as AdminChatToolRegistry)
              : tools;

          const toolResultCapChars = contextWindow <= 16_384 ? 1_200 : 3_000;

          // History is trimmed by the token-based budget at the unified recompute
          // after composeSecurityPrompt (#1639), once the final system prompt + tool
          // schemas are known. Admin reserves the ~17 tool JSON schemas + mid-turn
          // tool-step payloads, replacing the old fixed 0.12/0.25 char fractions.
          adminDesiredMaxOutput = desiredMaxOutput;
          budgetContextWindow = contextWindow;
          budgetFillRatio = activeChatModel?.contextFillRatio ?? null;
          budgetToolCount = Object.keys(tools).length;
          budgetReserveToolSteps = true;
          budgetToolResultCap = toolResultCapChars;

          chatApiTrace("model capability check", {
            chatMode,
            model,
            supportsTools,
            contextWindow,
            desiredMaxOutput,
            dbMaxTokens: activeChatModel?.maxTokens ?? null,
            chatId: chat?.id ?? null,
          });

          if (!supportsTools) {
            return chatApiReject(
              400,
              {
                error:
                  chatMode === "instructor"
                    ? "This course assistant requires a tool-capable model, which isn't configured yet. Ask an admin to enable one in Admin → AI Models, or add your own provider key in chat settings."
                    : "Admin chat requires a model with tool support. Select a tool-capable model in Admin → AI Models.",
                code: "ADMIN_TOOLS_REQUIRED",
              },
              { model, chatId: chat?.id ?? null },
            );
          }

          useToolCalling = true;

          const adminMaxSteps =
            contextWindow <= 16_384 ? Math.min(TOOL_MAX_STEPS, 6) : TOOL_MAX_STEPS;

          // Provisional maxTokens — final cap runs after composeSecurityPrompt below
          // so the security block and tool schemas are included in the budget.
          streamConfig = {
            model: aiModel,
            messages: modelMessages,
            temperature: 0.2,
            maxTokens: desiredMaxOutput,
            maxSteps: adminMaxSteps,
            tools: effectiveAdminTools,
            toolCallStreaming: streaming && parsedModel.providerId !== "vllm",
            system: buildDefaultSystemPrompt(),
          };
        } else {
          // §1431 dependency graph: `webToolsEnabledPromise` (kicked off before the
          // admin/non-admin branch), `getChatModelCapabilities(model)`, and the
          // course-RAG fetch are mutually independent — none consumes another's
          // result, they only share inputs (`model`, `effectiveCourseId`,
          // `retrievalQuery`) that were already resolved earlier in the request. The
          // original code awaited them one at a time, serializing three
          // network/DB round trips into TTFB. We now fire all three at once and
          // await together.
          //
          // Error-handling parity:
          //   - `getPolicy` (webToolsEnabledPromise) has no local try/catch — a
          //     rejection must still propagate to the outer request handler
          //     exactly as the original serial `await` would. It is included in
          //     `Promise.all` (not `allSettled`) so first-rejection-wins behavior
          //     is preserved.
          //   - `getChatModelCapabilities` already catches its own errors
          //     internally and resolves with a safe fallback — it never rejects.
          //   - The course-RAG fetch must not reject the whole batch (that would
          //     mask getPolicy failures and lose parallel progress). It catches
          //     locally and returns `{ error }` so the consumer can fail closed
          //     with 503 (#225 RAG-01/RAG-02) instead of treating retrieval
          //     outages as zero hits.
          type CourseRagPrefetchResult =
            | { hits: HybridRagHit[]; error?: undefined }
            | { hits: []; error: unknown };
          const courseRagPromise = (async (): Promise<CourseRagPrefetchResult> => {
            if (!(shouldPrefetchCourseRag(hasCourse) && effectiveCourseId)) {
              return { hits: [] };
            }
            if (routerRagPrefetch) {
              return { hits: routerRagPrefetch };
            }
            const ragStartedAt = Date.now();
            try {
              const hits = await findRelevantContent(
                retrievalQuery,
                effectiveCourseId,
                HYBRID_RAG_MAX_CHUNKS,
                undefined,
                restrictRagToStudentVisible,
                { signal: request.signal },
              );
              ragLatencyMs = Date.now() - ragStartedAt;
              return { hits };
            } catch (error) {
              ragLatencyMs = Date.now() - ragStartedAt;
              console.error("Error prefetching course RAG context:", error);
              return { hits: [], error };
            }
          })();

          let modelCapabilities: Awaited<ReturnType<typeof getChatModelCapabilities>>;
          let courseRagResult: Awaited<typeof courseRagPromise>;
          [webToolsEnabled, modelCapabilities, courseRagResult] = await Promise.all([
            webToolsEnabledPromise,
            getChatModelCapabilities(model),
            courseRagPromise,
          ]);

          const toolRetrievedHits: HybridRagHit[] = [];
          const tools = buildChatToolRegistry({
            effectiveCourseId,
            webToolsEnabled,
            restrictToStudentVisible: restrictRagToStudentVisible,
            // #1936/#1963: the turn's source list comes from here, not from the
            // model's text. A student's result is relabelled with topics before
            // the model or their browser sees it; staff keep file titles.
            onMaterialsRetrieved: async (hits) => {
              if (turnRagSources !== null) {
                toolRetrievedHits.push(...hits);
                turnRagSources = ragSourceLabels([...courseRagExcerpts, ...toolRetrievedHits]);
              }
              if (!isLearnerTurn || !effectiveCourseId) return null;
              const topicsByMaterial = await loadLearnerTopicsByMaterial(effectiveCourseId, hits);
              const topics = turnRagTopics;
              if (topics !== null) {
                for (const name of learnerTopicLabels(hits, topicsByMaterial)) {
                  if (!topics.includes(name)) topics.push(name);
                }
              }
              return toLearnerRagHits(hits, topicsByMaterial);
            },
          });
          supportsTools = modelCapabilities.supportsTools;
          effectiveForceHybridRag =
            forceHybridRag ||
            (parsedModel.providerId === "vllm" && process.env.VLLM_CHAT_TOOLS !== "1");
          useToolCalling = supportsTools && !effectiveForceHybridRag;
          toolMaxTokens = resolveToolMaxOutputTokens(modelCapabilities.maxTokens);

          // Token-based history budget inputs (#1639); the digest recompute after
          // composeSecurityPrompt uses the final system prompt (RAG already folded
          // into `system` on this path, so it is counted via systemChars — not
          // reserved twice). Small vLLM windows keep a tighter verbatim tail.
          budgetContextWindow = resolveModelContextWindow(
            modelCapabilities.maxTokens,
            parsedModel.providerId,
          );
          budgetFillRatio = modelCapabilities.contextFillRatio ?? null;
          budgetToolCount = useToolCalling ? Object.keys(tools).length : 0;
          budgetReserveToolSteps = useToolCalling;

          const courseStyleBlock = effectiveCourse
            ? buildCourseResponseStylePrompt(
                effectiveCourse.responseStyleTags,
                effectiveCourse.aiInstructions,
              )
            : "";
          // Layer A: always-on course-scope policy prompt. Stays in effect even
          // when an instructor disables the stricter Layer B classifier for the
          // course, so course chat still behaves like course chat. Service-key
          // callers (AI Tutor/Question Maker) are exempt — their generation-style
          // prompts aren't scoped to "this course" the way browser chat is.
          const courseScopePolicyBlock =
            courseScopeContext && !isServiceKeyCaller
              ? buildCourseScopePolicyPrompt(courseScopeContext)
              : "";

          const eduAiCourseDefaultPrompt = `You are EduAI, a helpful AI assistant for students and faculty at UBC Okanagan (UBCO).

    IMPORTANT: You have access to the full conversation history in the messages array. When users ask about previous messages or context, refer to the conversation history provided to you. DO NOT claim you cannot remember past messages.

    ${LATEST_TURN_FOCUS_INSTRUCTION}

    ${MISSPELLING_TOLERANCE_INSTRUCTION}

    ${FINAL_ANSWER_ONLY_INSTRUCTION}

    ${SHORT_FIRST_ANSWER_INSTRUCTION}

    ${BROAD_QUESTION_INSTRUCTION}

    ${effectiveCourseId && !isServiceKeyCaller ? COURSE_CODE_INSTRUCTION : ""}

    ${effectiveCourseCode ? `Current course context: ${effectiveCourseCode} (UBCO). Do not ask the user for the course code if it's provided.` : ""}
    Be helpful, conversational, and accurate. Use markdown for formatting. For mathematical expressions, use LaTeX delimiters: inline math with $$...$$ and display math with $$...$$ on its own line.`;

          // An attached file may be what the student is asking about.
          const conversationHasAttachments = trimmedMessages.some(
            (message) =>
              Array.isArray(message.experimental_attachments) &&
              message.experimental_attachments.length > 0,
          );
          // #1918/#1909: students get the tutor rules on every path. They sit
          // before the course style so course staff can loosen them, but move
          // after a saved system prompt so it cannot override them.
          const usesCourseTutorPolicy = isLearnerTurn && !isServiceKeyCaller;
          // #2278: staff get full solutions instead of the tutor rules.
          const isCourseStaffTurn =
            !isServiceKeyCaller &&
            // Same line as materialGateFor: every non-student level is staff (admins, unit admins too).
            courseAccess != null &&
            courseAccess.level !== "student";
          const layerCoursePrompt = (basePrompt: string, webSearch: boolean) => {
            const tutorRules = usesCourseTutorPolicy
              ? buildCourseTutorPolicyPrompt({ webSearch })
              : isCourseStaffTurn
                ? buildCourseStaffPrompt()
                : "";
            // Sessionless service-key prompts still REPLACE the base:
            // structured JSON generation cannot carry a tutor persona
            // above it. Admin API-key and browser sessions layer (#1606).
            if (replacesBasePrompt) {
              return appendCourseStyleToSystemPrompt(
                resolvedSystemPrompt ?? basePrompt,
                courseStyleBlock,
              );
            }
            // Base, rules, course style, then a saved prompt (#1606). With a saved
            // prompt the rules move after it so it can't override them, and the
            // course style follows them again so staff can still loosen them.
            const rulesLast = Boolean(resolvedSystemPrompt) && Boolean(tutorRules);
            const layered = appendCustomInstructions(
              appendCourseStyleToSystemPrompt(
                [basePrompt, rulesLast ? "" : tutorRules].filter(Boolean).join("\n\n"),
                courseStyleBlock,
              ),
              resolvedSystemPrompt,
            );
            return rulesLast
              ? appendCourseStyleToSystemPrompt(`${layered}\n\n${tutorRules}`, courseStyleBlock)
              : layered;
          };

          const defaultCourseSystemPrompt = [
            layerCoursePrompt(eduAiCourseDefaultPrompt, false),
            courseScopePolicyBlock,
          ]
            .filter(Boolean)
            .join("\n\n");

          if (shouldPrefetchCourseRag(hasCourse) && effectiveCourseId) {
            // #225 RAG-01/RAG-02: an exception during retrieval means the
            // embedding path failed (stale dimension vs. corpus, or provider
            // down) — never treat it like a legitimate zero-hit result. Any
            // failed course prefetch must fail closed: prompts that the intent
            // heuristic skips (e.g. "Explain polymorphism") can still inject
            // via strong similarity when retrieval succeeds, so gating 503 on
            // courseRagNeeded would still answer ungrounded. Deliberately
            // skipped retrieval never enters the promise body (see
            // shouldPrefetchCourseRag).
            if (courseRagResult.error !== undefined) {
              return chatApiReject(
                503,
                {
                  error:
                    "Course materials could not be searched right now. Please try again shortly.",
                  code: classifyRagRetrievalError(courseRagResult.error),
                },
                { chatMode, userId: actingUser.id, chatId: chat?.id ?? null },
              );
            }
            courseRagHits = courseRagResult.hits;
            // #2278: "Assignment 2" names a file the similarity search misses.
            if (courseAccess) {
              courseRagHits = await withNamedMaterialHits(
                userQuestion,
                effectiveCourseId,
                courseRagHits,
                courseAccess,
              ).catch((error) => {
                console.warn("[course-rag] named material lookup failed", error);
                return courseRagHits;
              });
            }
            courseRagInject = shouldInjectCourseRag({
              hasCourse,
              courseRagNeeded,
              hits: courseRagHits,
            });
            if (courseRagInject && courseRagHits.length > 0) {
              if (isLearnerTurn) {
                learnerTopicsByMaterial = await loadLearnerTopicsByMaterial(
                  effectiveCourseId,
                  courseRagHits,
                );
              }
              // #1963: a student's excerpts are headed by topic, so their prompt
              // carries no file title for the model to repeat. Selection and the
              // context use the same header so they budget the same text.
              const excerptHeader = isLearnerTurn
                ? learnerExcerptHeader(learnerTopicsByMaterial)
                : undefined;
              courseRagExcerpts = selectCappedRagExcerpts(
                courseRagHits,
                HYBRID_RAG_MAX_CHUNKS,
                HYBRID_RAG_MAX_CONTEXT_CHARS,
                excerptHeader,
              );
              courseRagContextText = buildCappedRagContextText(
                courseRagHits,
                HYBRID_RAG_MAX_CHUNKS,
                HYBRID_RAG_MAX_CONTEXT_CHARS,
                excerptHeader,
              );
            }
          }

          if (effectiveCourseId) {
            turnRagSources = ragSourceLabels(courseRagExcerpts);
            turnRagTopics = isLearnerTurn
              ? learnerTopicLabels(courseRagExcerpts, learnerTopicsByMaterial)
              : null;

            // #1936: when retrieval can't support a course question — nothing came
            // back on the opening question, or the question names an item ("Lab 15")
            // none of the excerpts the model would see mentions — reply with fixed
            // text rather than let the model fill the gap. Skipped where something
            // else could hold the answer: service-key callers (AI Tutor / Question
            // Maker) keep their own handling, an attached file may answer it, and
            // the tool loop can search again or go to the web.
            const noCoverageEligible =
              !isServiceKeyCaller && !conversationHasAttachments && !useToolCalling;
            const noCoverageIsFollowUp = trimmedMessages.some(
              (message) => message.role === "assistant",
            );
            const noCoverageReason = resolveNoCoverageReason({
              eligible: noCoverageEligible,
              tutorPolicy: usesCourseTutorPolicy,
              courseRagNeeded,
              isFollowUp: noCoverageIsFollowUp,
              question: userQuestion,
              excerpts: courseRagExcerpts,
            });
            // #2239: measure how often the general-CS skip actually fires, next
            // to the no-coverage logging below, so prod can tell whether it's
            // rare (safe) or common (worth tightening further).
            if (
              noCoverageEligible &&
              !noCoverageIsFollowUp &&
              courseRagExcerpts.length === 0 &&
              isGeneralProgrammingQuestion(userQuestion)
            ) {
              console.info("[course-grounding] general-CS skip of the no-coverage reply", {
                chatId: chat.id,
                courseId: effectiveCourseId,
              });
            }
            if (noCoverageReason) {
              // Always on (not debug-gated) so prod can count how often this fires.
              console.info("[course-grounding] materials do not cover turn", {
                chatId: chat.id,
                courseId: effectiveCourseId,
                reason: noCoverageReason,
                ragChunkCount: courseRagHits.length,
              });
              // No model ran, so the turn should not spend the local daily cap.
              if (localDailyCapCharge) {
                await refundLocalChatDailyCap(localDailyCapCharge);
                localDailyCapCharge = null;
              }
              // No material answered this turn, whatever retrieval returned.
              turnRagSources = [];
              turnRagTopics = isLearnerTurn ? [] : null;
              return respondWithFixedAssistantText(
                COURSE_MATERIALS_NO_COVERAGE_REPLY,
                {
                  id: randomUUID(),
                  role: "assistant",
                  content: COURSE_MATERIALS_NO_COVERAGE_REPLY,
                },
                turnSourcesAnnotation(),
              );
            }
          }

          if (!useToolCalling) {
            if (courseRagInject && courseRagContextText) {
              streamConfig = {
                model: aiModel,
                messages: modelMessages,
                temperature: 0.6,
                maxTokens: 8192,
                system: `${defaultCourseSystemPrompt}

    ${buildRagSystemBlock(courseRagContextText, { tutorPolicy: usesCourseTutorPolicy, allowGeneralCsCarveOut: !isServiceKeyCaller })}`,
              };
            } else if (courseRagInject && !resolvedSystemPrompt) {
              // Default tutor chat: tell the student materials were empty.
              // Skip this refusal when a custom systemPrompt is set (extensions /
              // structured generation) — otherwise JSON/variant generation fails.
              streamConfig = {
                model: aiModel,
                messages: modelMessages,
                temperature: 0.6,
                maxTokens: 8192,
                system: `${defaultCourseSystemPrompt}

    ${buildEmptyCourseRagBlock({ tutorPolicy: usesCourseTutorPolicy })}`,
              };
            } else {
              streamConfig = {
                model: aiModel,
                messages: modelMessages,
                temperature: 0.6,
                maxTokens: 8192,
                system: defaultCourseSystemPrompt,
              };
            }
          } else {
            const eduAiToolBasePrompt = `You are EduAI, a helpful AI assistant for students and faculty at UBC Okanagan (UBCO).

    IMPORTANT: You have access to the full conversation history in the messages array. When users ask about previous messages or context, refer to the conversation history provided to you. DO NOT claim you cannot remember past messages.

    ${LATEST_TURN_FOCUS_INSTRUCTION}

    ${MISSPELLING_TOLERANCE_INSTRUCTION}

    ${FINAL_ANSWER_ONLY_INSTRUCTION}

    ${SHORT_FIRST_ANSWER_INSTRUCTION}

    ${BROAD_QUESTION_INSTRUCTION}${
      effectiveCourseId && !isServiceKeyCaller
        ? `

    ${COURSE_CODE_INSTRUCTION}`
        : ""
    }`;

            const baseSystemPrompt = [
              layerCoursePrompt(eduAiToolBasePrompt, webToolsEnabled),
              courseScopePolicyBlock,
            ]
              .filter(Boolean)
              .join("\n\n");

            let toolSystemPrompt = buildToolCallingSystemPrompt({
              basePrompt: baseSystemPrompt,
              courseCode: effectiveCourseCode ?? undefined,
              webToolsEnabled,
              hasPreloadedRag: Boolean(courseRagContextText),
            });

            if (courseRagContextText) {
              toolSystemPrompt = `${toolSystemPrompt}

    ${buildRagSystemBlock(courseRagContextText, { toolPath: true, tutorPolicy: usesCourseTutorPolicy, allowGeneralCsCarveOut: !isServiceKeyCaller })}`;
            } else if (courseRagInject && !resolvedSystemPrompt) {
              toolSystemPrompt = `${toolSystemPrompt}

    ${buildEmptyCourseRagBlock({ tutorPolicy: usesCourseTutorPolicy })}`;
            }

            streamConfig = {
              model: aiModel,
              messages: modelMessages,
              temperature: 0.6,
              maxTokens: toolMaxTokens,
              maxSteps: TOOL_MAX_STEPS,
              tools,
              toolCallStreaming: streaming,
              system: toolSystemPrompt,
            };
          }
        }

        const lastUserText = extractMessageText(
          [...trimmedMessages].reverse().find((message) => message.role === "user"),
        );

        const maxTokensBeforeLongOutputCap = streamConfig.maxTokens;
        const longOutputCap = capTokensForLongOutputIntent({
          prompt: lastUserText,
          currentMaxTokens: streamConfig.maxTokens,
          adhdAssist: effectiveAdhdAssist,
        });

        streamConfig.maxTokens = longOutputCap.maxTokens;

        let longOutputCapApplied =
          longOutputCap.isLongOutputIntent &&
          longOutputCap.maxTokens < maxTokensBeforeLongOutputCap;
        const didHitLongOutputCap = (usage: ChatTokenUsage): boolean => {
          const completionTokens = coalesceTokenUsage(usage).completionTokens;

          return didHitAppliedLongOutputCap({
            capApplied: longOutputCapApplied,
            maxTokens: streamConfig.maxTokens,
            completionTokens,
          });
        };

        const priorAssistantText = extractMessageText(
          [...trimmedMessages].reverse().find((message) => message.role === "assistant"),
        );

        let adhdProfile: AdhdTurnProfile | undefined;
        let adhdProfileRequirements: ReturnType<typeof getProfileRequirements> | undefined;

        if (effectiveAdhdAssist) {
          adhdProfile = resolveAdhdTurnProfile({
            userText: lastUserText,
            priorAssistantText,
          });
          adhdProfileRequirements = getProfileRequirements(adhdProfile);
        }

        // Mutable: a Bedrock overflow (see applyBedrockOverflow below) clears both
        // flags once streamConfig.model switches away from the vLLM Qwen3.5 fleet.
        // The custom Bedrock provider has no object-generation mode (see
        // BedrockChatLanguageModel.defaultObjectGenerationMode), so keeping either
        // flag set would send an unsupported experimental_output request and/or
        // route a plain Bedrock text response through the structured-JSON
        // render/reject path, which always fails and 500s the request.
        let structuredAssistOutput = isStructuredAdhdAssistCandidate({
          modelIdentifier: resolvedModelId,
          adhdAssist: effectiveAdhdAssist,
          imagesPresent,
          chatMode: chatMode === "admin" ? "admin" : "learning",
          profile: adhdProfile,
          toolsEnabled: useToolCalling,
        });
        const requestedAssistStageCount = resolveRequestedAssistStageCount(lastUserText);
        let structuredOutput = structuredAssistOutput
          ? Output.object({
              schema: jsonSchema(
                buildAdhdAssistStructuredResponseSchema(
                  requestedAssistStageCount,
                  requestedAssistStageCount && requestedAssistStageCount > 2
                    ? "process-flow"
                    : resolveEduaiDiagramTypeId({ userText: lastUserText }),
                ) as unknown as Parameters<typeof jsonSchema>[0],
              ),
            })
          : undefined;

        streamConfig.system = composeSecurityPrompt(
          composeSystemPrompt(streamConfig.system ?? "", {
            adhdAssist: effectiveAdhdAssist,
            profile: adhdProfile,
          }),
        );

        if (structuredAssistOutput) {
          const stageInstruction = requestedAssistStageCount
            ? `Supply exactly ${requestedAssistStageCount} ordered stages.`
            : "Supply 3-5 ordered stages.";
          streamConfig.system = `${streamConfig.system}\n\nSTRUCTURED ASSIST OUTPUT:\nReturn only the requested JSON object. Put the complete explanation in answer. ${stageInstruction} The application will render the Step ladder and diagram from those exact stages. Do not omit the final stage.`;
        }

        // Token-based history budget (#1639): now that the final system prompt (RAG
        // + security + ADHD blocks) and tool schemas are known, digest older turns so
        // the assembled input fits within `ratio × contextWindow`. Everything else
        // sharing the input allowance is reserved first; history takes the rest.
        // Runs for every mode with a resolved window — the fixed-char default at the
        // early call above is only a fallback when the window is unknown.
        if (budgetContextWindow != null) {
          const budgetSystemChars = z.string().safeParse(streamConfig.system).success
            ? String(streamConfig.system).length
            : 0;
          const historyCharBudget = resolveSessionCharBudgetForModel({
            contextWindow: budgetContextWindow,
            perModelRatio: budgetFillRatio,
            systemChars: budgetSystemChars,
            toolCount: budgetToolCount,
            reserveToolSteps: budgetReserveToolSteps,
          });
          modelMessages = prepareBoundedSessionContext(
            capToolResultsInMessages(modelHistory.map(toModelMessage), budgetToolResultCap),
            {
              charBudget: historyCharBudget,
              recentCount: budgetContextWindow <= 16_384 ? 3 : undefined,
              digestMaxChars: budgetToolResultCap,
              priorOmittedCount,
              priorOlderEntries,
            },
          );
          streamConfig.messages = modelMessages;
        }

        // Re-cap the completion after composeSecurityPrompt so the security block +
        // tool JSON schemas are inside the budget (the old flat 512 under-counted
        // ~17 admin tools and blew 16k windows: ContextWindowExceededError). Applied
        // to every mode so output always fits `contextWindow − input`; only
        // admin/instructor hard-reject an over-budget prompt — their tool schemas
        // can be unshrinkable, whereas other modes have already had history
        // digested to fit.
        if (budgetContextWindow != null) {
          const parsedStreamMaxTokens = z.number().safeParse(streamConfig.maxTokens);
          const desiredMaxOutput =
            adminDesiredMaxOutput ??
            (parsedStreamMaxTokens.success ? parsedStreamMaxTokens.data : 256);
          const systemChars = z.string().safeParse(streamConfig.system).success
            ? String(streamConfig.system).length
            : 0;
          let messageChars = 0;
          for (const message of modelMessages) {
            messageChars += estimateMessageCharsForModel(message);
          }
          const declaredTools = z.record(z.string(), z.unknown()).safeParse(streamConfig.tools);
          const toolCount = declaredTools.success ? Object.keys(declaredTools.data).length : 0;
          const toolDefinitionTokens = estimateToolDefinitionTokens(toolCount);
          const toolStepReserve = budgetReserveToolSteps
            ? estimateAdminToolStepReserve(budgetContextWindow)
            : 0;
          const estimatedInputTokens =
            estimateTokensFromChars(systemChars + messageChars) +
            toolDefinitionTokens +
            toolStepReserve;

          const contextFitMaxTokens = capMaxOutputTokensForPrompt({
            contextWindow: budgetContextWindow,
            estimatedInputTokens,
            desiredMaxOutput,
            toolDefinitionTokens: 0,
            safetyBuffer: 512,
            minOutput: 256,
          });

          if (isPrivilegedChatMode(chatMode)) {
            streamConfig.maxTokens = contextFitMaxTokens;
            if (longOutputCap.isLongOutputIntent) {
              const adminContextMaxTokens = streamConfig.maxTokens;
              streamConfig.maxTokens = Math.min(adminContextMaxTokens, longOutputCap.maxTokens);
              longOutputCapApplied = streamConfig.maxTokens < adminContextMaxTokens;
            }
          } else {
            // Non-admin/instructor already applied the long-output cap earlier;
            // only tighten the completion so it still fits the window after
            // history was digested — never loosen it, so the long-output
            // flag/value are left intact.
            const current = parsedStreamMaxTokens.success ? parsedStreamMaxTokens.data : 0;
            streamConfig.maxTokens = Math.min(current, contextFitMaxTokens);
          }

          chatApiTrace("max output tokens capped", {
            chatMode,
            contextWindow: budgetContextWindow,
            estimatedInputTokens,
            toolCount,
            toolDefinitionTokens,
            toolStepReserve,
            desiredMaxOutput,
            effectiveMaxTokens: streamConfig.maxTokens,
            systemChars,
            messageChars,
          });

          // Final fit check for EVERY mode: history has already been digested toward
          // the budget and the completion capped into the remaining space, so if the
          // prompt still does not fit, the fixed prompt itself (system + RAG + tool
          // schemas + the irreducible current turn) exceeds the window. Fail closed
          // with a clear 400 rather than send an over-context request the provider
          // would reject with a raw ContextWindowExceededError (#1643).
          if (
            !promptFitsContextWindow({
              contextWindow: budgetContextWindow,
              estimatedInputTokens,
              maxOutputTokens: streamConfig.maxTokens,
              safetyBuffer: 256,
            })
          ) {
            if (isPrivilegedChatMode(chatMode)) {
              return chatApiReject(
                400,
                {
                  error: `${chatMode === "instructor" ? "Course assistant" : "Admin chat"} prompt (system + ${toolCount} tools + history) is too large for this model's ${budgetContextWindow}-token context window. Pick a larger-context tool-capable model, start a new chat, or shorten the custom system prompt.`,
                  code: "ADMIN_CONTEXT_TOO_LARGE",
                  estimatedInputTokens,
                  contextWindow: budgetContextWindow,
                  toolCount,
                },
                { model, chatId: chat?.id ?? null },
              );
            }
            return chatApiReject(
              400,
              {
                error: `This conversation is too long for the selected model's ${budgetContextWindow}-token context window. Start a new chat or pick a model with a larger context window.`,
                code: "CONTEXT_TOO_LARGE",
                estimatedInputTokens,
                contextWindow: budgetContextWindow,
              },
              { model, chatId: chat?.id ?? null },
            );
          }
        }

        const streamStartedAt = Date.now();
        // True when course material reached the model this turn: either a tool
        // (RAG / web) ran — set by onStepFinish below — or hybrid/preloaded RAG
        // context was injected straight into the system prompt with no tool call.
        // Either path means a Sources footer should be expected (citation compliance).
        let adhdToolsUsed = Boolean(courseRagContextText);
        const needsOversight =
          !isPrivilegedChatMode(chatMode) &&
          effectiveAdhdAssist &&
          isAdhdOversightEnabled() &&
          (adhdProfileRequirements?.runDean ?? true);
        const adhdWordCap =
          adhdProfileRequirements?.wordCap ?? resolveAdhdResponseWordCap(lastUserText);

        const logResponseCompliance = (
          assistantText: string,
          extras?: {
            finishReason?: string | null;
            promptTokens?: number;
            completionTokens?: number;
            oversightRewritten?: boolean;
            oversightMethod?: OversightMethod;
            preStructuralPass?: boolean;
            oversightDurationMs?: number;
            oversightPromptTokens?: number;
            oversightCompletionTokens?: number;
            responseProfile?: AdhdTurnProfile;
            profileStructuralPass?: boolean;
          },
        ) => {
          // regenerateOnly is a read-only content preview (#1246) — never logs
          // compliance telemetry for a toggled-preview turn.
          if (regenerateOnly || previewCourseId || previewWriter) return;
          const trimmed = assistantText?.trim();
          if (!trimmed) return;
          const metrics = computeAdhdResponseMetrics(trimmed, {
            wordCap: adhdWordCap,
          });
          const profileStructuralPass =
            adhdProfile != null
              ? isProfileStructuralPass(metrics, adhdProfile, trimmed)
              : undefined;
          void recordResponseComplianceEvent({
            userId: actingUser.id,
            chatId: chat!.id,
            adhdAssist: effectiveAdhdAssist,
            assistantText: trimmed,
            extras: {
              model,
              wordCap: adhdWordCap,
              durationMs: Date.now() - streamStartedAt,
              finishReason: extras?.finishReason ?? null,
              promptTokens: extras?.promptTokens,
              completionTokens: extras?.completionTokens,
              oversightRewritten: extras?.oversightRewritten,
              oversightMethod: extras?.oversightMethod,
              preStructuralPass: extras?.preStructuralPass,
              oversightDurationMs: extras?.oversightDurationMs,
              oversightPromptTokens: extras?.oversightPromptTokens,
              oversightCompletionTokens: extras?.oversightCompletionTokens,
              responseProfile: adhdProfile,
              profileStructuralPass,
              toolsUsed: adhdToolsUsed,
            },
          }).catch((err) => {
            console.error("[assistive-events] response_compliance log failed", err);
          });
        };

        /**
         * Swap a finished assistant reply for a safe refusal when it (or what
         * its generated code would actually print, joined — #2296) trips the
         * output safety check. Call this on the final text before it is
         * persisted or returned: for the three paths that compute the full
         * reply before sending it, the swap happens before the student ever
         * sees it; for live token streaming, the stream has already reached
         * the client by the time this runs, so the swap only keeps the
         * disallowed text out of what gets saved and reused as later context.
         */
        const enforceOutputSafety = (assistantText: string): string => {
          const verdict = checkOutputSafety(assistantText);
          if (!verdict.blocked) return assistantText;
          console.warn("[output-safety] blocked a reply", {
            chatId: chat?.id,
            reason: verdict.reason,
          });
          return OUTPUT_SAFETY_BLOCKED_REPLY;
        };

        chatApiDebug("Starting LLM stream", {
          chatMode,
          model,
          supportsTools,
          courseRagNeeded,
          courseRagInject,
          ragTopSimilarity: topSearchSimilarity(courseRagHits),
          ragChunkCount: courseRagHits.length,
          webToolsEnabled,
          forceHybridRag: effectiveForceHybridRag,
          approach: useToolCalling ? "tool_calling" : "hybrid_rag",
          toolMaxTokens: useToolCalling ? toolMaxTokens : undefined,
          longOutputIntent: longOutputCap.isLongOutputIntent,
          effectiveMaxTokens: streamConfig.maxTokens,
          adhdOversight: needsOversight,
          ...llmPromptSizeHints(streamConfig.system, modelMessages),
        });
        const streamTrace = {
          chatMode,
          model,
          chatId: chat.id,
          supportsTools,
          providerId: parsedModel.providerId,
        };

        const applyBedrockOverflow = async (overflow: BedrockOverflowActivation) => {
          // This turn is landing on Bedrock (cloud), not the local model it was
          // reserved against — refund that reservation so it does not count
          // toward the user's local daily cap. Awaited (#1547 review): a
          // fire-and-forget refund let a very-fast follow-up request from the
          // same user observe the still-charged bucket before the refund landed,
          // occasionally 429ing a request that should have been allowed.
          if (localDailyCapCharge) {
            await refundLocalChatDailyCap(localDailyCapCharge);
            localDailyCapCharge = null;
          }
          resolvedModelId = overflow.resolvedModelId;
          const nextParsed = parseModelIdentifier(resolvedModelId);
          if (!nextParsed) {
            throw new Error(`Invalid Bedrock overflow model id: ${resolvedModelId}`);
          }
          parsedModel = nextParsed;
          model = resolvedModelId;
          telemetryServerId = overflow.serverId;
          fleetPick = null;
          validatedApiKeys = enableBedrockOnSettings(validatedApiKeys);
          registry = createAIProviderRegistry(validatedApiKeys);
          aiModel = registry.languageModel(toRegistryModelId(resolvedModelId));
          streamConfig.model = aiModel;
          routerContext = {
            ...routerContext,
            bedrockOverflow: true,
          };
          // The custom Bedrock provider does not support constrained/object output
          // (no object-generation mode). Fall back to plain text on Bedrock rather
          // than sending an unsupported experimental_output request or routing a
          // Bedrock text response through the structured-JSON render/reject path.
          if (structuredAssistOutput) {
            structuredAssistOutput = false;
            structuredOutput = undefined;
            chatApiTrace("bedrock overflow cleared structured Assist output", {
              resolvedModelId,
            });
          }
        };

        const needsAdmission =
          parsedModel.providerId === "vllm" || parsedModel.providerId === "ollama";
        let admissionRelease: (() => void) | null = null;
        const streamAbortController = new AbortController();
        const abortStreamFromRequest = () => streamAbortController.abort();
        if (request.signal.aborted) abortStreamFromRequest();
        else request.signal.addEventListener("abort", abortStreamFromRequest, { once: true });
        let unregisterCancellation: (() => void) | undefined;
        const cleanupStreamCancellation = () => {
          unregisterCancellation?.();
          unregisterCancellation = undefined;
          request.signal.removeEventListener("abort", abortStreamFromRequest);
        };
        if (activeRequestId) {
          unregisterCancellation = registerActiveChatCancellation(
            session.user.id,
            activeRequestId,
            () => {
              streamAbortController.abort();
            },
          );
        }
        const releaseAdmission = (keepCancellation = false) => {
          if (admissionRelease) {
            admissionRelease();
            admissionRelease = null;
          }
          if (!keepCancellation) cleanupStreamCancellation();
        };
        let admissionWaitedMs = 0;
        if (needsAdmission) {
          try {
            const slot = await acquireAiAdmission(streamAbortController.signal);
            admissionRelease = slot.release;
            admissionWaitedMs = slot.waitedMs;
          } catch (err) {
            if (isClientAbort(err, streamAbortController.signal)) {
              releaseAdmission();
              return clientAbortResponse();
            }
            if (err instanceof AdmissionTimeoutError) {
              const overflow = await tryActivateBedrockOverflow({
                userId: actingUser.id,
              });
              if (overflow) {
                await applyBedrockOverflow(overflow);
                chatApiTrace("bedrock overflow after admission timeout", {
                  resolvedModelId,
                  serverId: overflow.serverId,
                });
              } else {
                releaseAdmission();
                return admissionTimeoutResponse();
              }
            } else {
              releaseAdmission();
              throw err;
            }
          }
        }
        const admissionHeaders = (): Record<string, string> =>
          admissionWaitedMs > 0 ? { "X-Admission-Wait-Ms": String(admissionWaitedMs) } : {};

        /** Headers for the non-streaming JSON turn: content type, admission, fleet. */
        const jsonResponseHeaders = () => {
          const headers: Record<string, string> = {};
          headers["Content-Type"] = "application/json";
          Object.assign(headers, admissionHeaders());
          const fleetServerId = telemetryServerId ?? fleetPick?.serverId;
          if (fleetServerId) {
            headers["X-Fleet-Server"] = fleetServerId;
          }
          return headers;
        };

        const persistTurnTelemetry = async (params: {
          responseText: string;
          usage:
            | {
                promptTokens?: number;
                completionTokens?: number;
                totalTokens?: number;
              }
            | undefined;
          finishReason: string;
        }) => {
          // An unpersisted regenerateOnly preview (#1246) never persists
          // routing/sustainability telemetry; a persisted variant is a real reply (#2212).
          // Synthetic turns are not learner telemetry; do not enqueue a delayed write under a reusable ID.
          if (previewWriter || (regenerateOnly && !persistRegeneratedVariant)) return;
          await persistAiInteractionTelemetry({
            userId: actingUser.id,
            courseId: effectiveCourseId,
            resolvedModelId,
            query: lastUserMessageTextForRouting,
            responseText: params.responseText,
            usage: params.usage,
            finishReason: params.finishReason,
            durationMs: Date.now() - requestStartMs,
            wasAuto,
            routingTier,
            routerVersion: wasAuto ? resolvedRouterVersion : null,
            routerFeatures: routerContext,
            serverId: telemetryServerId ?? fleetPick?.serverId ?? null,
            chatId: chat?.id ?? null,
          });
        };

        /**
         * Saves the partial reply of a turn that failed mid-stream, marked
         * incomplete (#2269) by default. Pass `{ incomplete: false }` for a
         * deliberate, complete refusal (#2338 review) — an output-safety trip
         * isn't a partial the client should offer to continue/regenerate.
         */
        const persistIncompleteReply = async (
          partialText: string,
          finishReason: string,
          { incomplete = true }: { incomplete?: boolean } = {},
        ) => {
          if (!stripThinking(partialText).trim()) return;
          try {
            const metadata: JsonObject = { finishReason, incomplete };
            if (turnUserMessageId) metadata.replyTo = turnUserMessageId;
            // Skipped if a retry or a newer turn already follows its user message.
            await appendMessages(
              [{ id: randomUUID(), role: "assistant", content: partialText, metadata }],
              { onlyAfterUserId: turnUserMessageId ?? undefined },
            );
          } catch (err) {
            console.error("[chat-api] failed to persist incomplete assistant message", err);
          }
        };

        const fleetStreamProbeMs = parseEnvInt(process.env.FLEET_STREAM_PROBE_MS, 10_000);
        // Probe every fleet vLLM turn (streaming, non-streaming, and oversight) so
        // connection/startup failures throw from runStreamText and Slice 2 can retry.
        // Mid-stream / post-soft-timeout failures after the probe settles are not retried.
        let shouldProbeFleetStream = Boolean(fleetPick) && parsedModel.providerId === "vllm";

        const runStreamText = async () => {
          const probe = shouldProbeFleetStream
            ? createStreamStartupProbe({ timeoutMs: fleetStreamProbeMs })
            : null;
          const streamData = streaming && !needsOversight ? new StreamData() : null;
          // Rejects with a provider error raised inside this run's stream: the
          // result promises then never settle (#2009), so the non-streaming
          // waits below race this to fail at once instead of hanging.
          const streamFailure = createStreamFailure();
          let streamErrored = false;
          // Set alongside streamErrored so onFinish can special-case an
          // OutputSafetyBlockedError (#2338 review) rather than treating it
          // like any other mid-stream failure.
          let outputSafetyTripped = false;
          // Guards persistOutputSafetyRefusal below against running twice —
          // it's called from onError (always) and, if onFinish still manages
          // to fire too (see that function), from there as well.
          let outputSafetyPersisted = false;
          /**
           * Review #2338 round 4 (evanbones): calling `stopStream()` (below,
           * in outputSafetyTransform) terminates the AI SDK's stitchable
           * stream immediately. For a reply that trips in its first step, the
           * SDK's own event-processor `flush` — the thing that normally
           * invokes `onFinish` — sees zero recorded steps and returns before
           * ever calling it, so the `onFinish` branch that used to persist
           * this refusal never runs: no assistant message, no telemetry row.
           * Persisting here, from `onError` (which the SDK always calls for
           * an in-band `error` part, independent of whether flush later
           * decides to call `onFinish`), doesn't depend on that internal
           * flush behavior at all. The flag makes this safe to also call from
           * `onFinish` for the rarer case where an earlier step already
           * completed before the trip (recordedSteps non-empty, so `onFinish`
           * still fires) — second call is a no-op.
           */
          const persistOutputSafetyRefusal = async (finishReason: string) => {
            if (outputSafetyPersisted) return;
            outputSafetyPersisted = true;
            await persistIncompleteReply(OUTPUT_SAFETY_BLOCKED_REPLY, finishReason, {
              incomplete: false,
            });
            await persistTurnTelemetry({
              responseText: OUTPUT_SAFETY_BLOCKED_REPLY,
              usage: undefined,
              finishReason,
            });
          };
          // A stall aborts the whole turn (tools, later steps); kept apart from
          // streamAbortController, which means the client cancelled.
          const stallAbortController = new AbortController();

          // The AI SDK returns synchronously, but several compatible adapters and
          // long-standing route tests return a promise. Normalizing both shapes
          // here also keeps rejected/aborted startup promises inside the existing
          // retry and AbortError handling path.
          const result = await streamText({
            // SAFETY: `streamConfig` is assembled field by field above out of the
            // AI SDK's own values (model, messages, tools, sampling settings); the
            // assertion only re-states that assembly, which the accumulating object
            // type cannot carry on its own.
            ...(streamConfig as Parameters<typeof streamText>[0]),
            // A connection dropped mid-reply reaches onError instead of erroring the response body.
            // Stall timeout is local-only: cloud reasoning models can pause long between chunks.
            model: wrapLanguageModel({
              model: streamConfig.model,
              middleware: [
                streamErrorPartMiddleware,
                ...(parsedModel.providerId === "vllm" || parsedModel.providerId === "ollama"
                  ? [
                      streamStallTimeoutMiddleware(
                        aiStreamStallTimeoutMs(),
                        aiStreamFirstTokenTimeoutMs(),
                        (error) => stallAbortController.abort(error),
                      ),
                    ]
                  : []),
              ],
            }),
            experimental_output: structuredOutput,
            // #2296/#2338: outputSafetyTransform must run after stripThinkingTransform
            // so it only ever checks the visible (post-<think>) text. Review
            // (#2338): only wired up for the pure live-streaming path. The
            // oversight, structured-Assist, and non-streaming paths below all
            // read the fully materialized result themselves and call
            // checkOutputSafety directly on the complete text — adding this
            // transform there too meant it always tripped first, on the same
            // text, and its `error` part surfaced as a generic provider
            // failure (and a spurious vLLM-fleet "unhealthy host" retry)
            // instead of the refusal those paths already produce correctly.
            experimental_transform: [
              stripThinkingTransform(),
              emptyReplyTransform(),
              ...(streaming && !needsOversight && !structuredAssistOutput
                ? [outputSafetyTransform()]
                : []),
            ],
            providerOptions: usageProviderOptions(parsedModel.providerId),
            abortSignal: AbortSignal.any([
              streamAbortController.signal,
              stallAbortController.signal,
            ]),
            onChunk: probe
              ? () => {
                  probe.hooks.signalReady();
                }
              : undefined,
            onStepFinish: ({ toolCalls, toolResults }) => {
              probe?.hooks.signalReady();
              if ((toolCalls?.length ?? 0) > 0 || (toolResults?.length ?? 0) > 0) {
                adhdToolsUsed = true;
              }
            },
            onFinish:
              needsOversight || structuredAssistOutput
                ? undefined
                : async ({ text, usage, finishReason, response }) => {
                    probe?.hooks.signalReady();
                    if (!streaming) {
                      return;
                    }
                    if (streamErrored) {
                      if (outputSafetyTripped) {
                        // #2338 review round 4: onError already persisted the
                        // refusal (and its telemetry) — see
                        // persistOutputSafetyRefusal above for why this can't
                        // wait for onFinish. This call is only a safety net
                        // for the rare case onFinish still fires (an earlier
                        // step already completed before the trip); the flag
                        // inside makes it a no-op when onError already ran.
                        await persistOutputSafetyRefusal(String(finishReason ?? "error"));
                        return;
                      }
                      // A mid-stream abort for any other reason must still not
                      // persist the raw partial text unchecked.
                      const normalizedUsage = coalesceTokenUsage(tokenUsageSchema.parse(usage));
                      await persistIncompleteReply(
                        enforceOutputSafety(text || extractAssistantText(response?.messages)),
                        String(finishReason ?? "error"),
                      );
                      await persistTurnTelemetry({
                        responseText: text ?? "",
                        usage: {
                          promptTokens: normalizedUsage.promptTokens ?? undefined,
                          completionTokens: normalizedUsage.completionTokens ?? undefined,
                          totalTokens: normalizedUsage.totalTokens ?? undefined,
                        },
                        finishReason: String(finishReason ?? "stop"),
                      });
                      // onError already closed StreamData and sent the error part; a failed turn saves no reply.
                      return;
                    }
                    const normalizedUsage = coalesceTokenUsage(tokenUsageSchema.parse(usage));
                    await persistTurnTelemetry({
                      responseText: text ?? "",
                      usage: {
                        promptTokens: normalizedUsage.promptTokens ?? undefined,
                        completionTokens: normalizedUsage.completionTokens ?? undefined,
                        totalTokens: normalizedUsage.totalTokens ?? undefined,
                      },
                      finishReason: String(finishReason ?? "stop"),
                    });
                    logResponseCompliance(text, {
                      finishReason,
                      promptTokens: usage?.promptTokens,
                      completionTokens: usage?.completionTokens,
                    });
                    streamData?.appendMessageAnnotation({
                      hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                      ...turnSourcesAnnotation(),
                    });
                    void streamData?.close();
                    const assistantText = enforceOutputSafety(
                      text || extractAssistantText(response?.messages),
                    );
                    if (assistantText) {
                      await appendMessages([
                        {
                          id: randomUUID(),
                          role: "assistant",
                          content: assistantText,
                          metadata: {
                            finishReason,
                            hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                          },
                        },
                      ]).catch((err) => {
                        console.error(
                          "[chat-api] failed to persist streaming assistant message",
                          err,
                        );
                      });
                    }
                  },
            onError: async ({ error }) => {
              streamErrored = true;
              if (error instanceof OutputSafetyBlockedError) {
                outputSafetyTripped = true;
                // Review #2338 round 4: must happen here, not only in
                // onFinish — see persistOutputSafetyRefusal's comment above.
                await persistOutputSafetyRefusal("content-filter");
              }
              logStreamError(error, streamTrace);
              probe?.hooks.signalError(error);
              // A stalled tool turn can report more than one error; the first one closes StreamData.
              void streamData?.close().catch(() => {});
              streamFailure.fail(error instanceof Error ? error : new Error(String(error)));
            },
          });

          if (probe) {
            // streamText() sets up the request lazily: onChunk/onStepFinish only
            // fire once something actually reads the stream. Downstream code
            // doesn't start reading until after this function returns, so without
            // a reader here the probe always falls through to its timeout —
            // it has nothing to be signaled by. Pump a tee'd branch of the
            // stream (fullStream tees a fresh, independent branch per access, so
            // this doesn't steal chunks from the real consumer) purely to drive
            // onChunk while we wait; discard its output. The reader is
            // startup-only: it's canceled as soon as the probe settles so it
            // doesn't keep the tee buffering/consuming for the whole generation.
            const reader = result.fullStream.getReader();
            const pump = (async () => {
              try {
                while (true) {
                  const { done } = await reader.read();
                  if (done) break;
                  // draining only; onChunk/onStepFinish above do the signaling.
                }
              } catch (error) {
                // A rejected probe reader can occur before the SDK emits onError.
                // Surface it immediately so fleet retry does not wait for timeout.
                probe.hooks.signalError(error);
              }
            })();
            try {
              await probe.wait();
            } finally {
              // A tee branch's cancel promise does not settle until its sibling
              // branch also finishes or cancels. Register cancellation, but do not
              // await that promise here: the sibling is the response stream and
              // cannot start until runStreamText returns.
              void reader.cancel().catch(() => {});
              void pump;
            }
          }
          return { result, streamData, streamFailed: streamFailure.failed };
        };

        let result;
        let resultFailed: Promise<never> = new Promise<never>(() => {});
        let liveStreamData: StreamData | null = null;
        let fleetRetry = false;
        try {
          ({
            result,
            streamData: liveStreamData,
            streamFailed: resultFailed,
          } = await runStreamText());
        } catch (error) {
          if (isClientAbort(error, streamAbortController.signal)) {
            releaseAdmission();
            return clientAbortResponse();
          }

          // Slice 2: one inference retry on an alternate healthy fleet host.
          if (fleetPick && parsedModel.providerId === "vllm") {
            const failedPick = fleetPick;
            try {
              const nextPick = await resolveFleetHostAfterFailure({
                failedPick,
                resolvedModelId,
                jobType,
                error,
                affinityKey: isServiceKeyCaller
                  ? (chat?.id ?? undefined)
                  : (chat?.id ?? actingUser.id),
              });
              if (nextPick) {
                fleetPick = nextPick;
                validatedApiKeys = mergeLocalInferenceFromEnv(
                  providerSettingsBase,
                  resolvedModelId,
                  nextPick.baseUrl,
                );
                registry = createAIProviderRegistry(validatedApiKeys);
                aiModel = registry.languageModel(toRegistryModelId(resolvedModelId));
                streamConfig.model = aiModel;
                console.log("[fleet] retry attempt", {
                  from: failedPick.serverId,
                  to: nextPick.serverId,
                  model: resolvedModelId,
                });
                chatApiTrace("fleet retry host selected", {
                  fleetServerId: nextPick.serverId,
                  fleetReason: nextPick.reason,
                  previousServerId: failedPick.serverId,
                  fleetRetryAttempt: true,
                });
                ({
                  result,
                  streamData: liveStreamData,
                  streamFailed: resultFailed,
                } = await runStreamText());
                // #876 success marker — only after the alternate attempt succeeds.
                fleetRetry = true;
                routerContext = {
                  ...routerContext,
                  ...buildFleetRouterFeatures(workloadFeature, fleetPick),
                  fleetRetry: true,
                };
                console.log("[fleet] fleetRetry: true", {
                  from: failedPick.serverId,
                  to: nextPick.serverId,
                  model: resolvedModelId,
                });
              } else {
                const overflow = await tryActivateBedrockOverflow({
                  userId: actingUser.id,
                });
                if (!overflow) {
                  throw error;
                }
                await applyBedrockOverflow(overflow);
                shouldProbeFleetStream = false;
                // The local slot is no longer needed, but the request-specific
                // cancellation handle must survive while the Bedrock fallback
                // stream is running.
                releaseAdmission(true);
                chatApiTrace("bedrock overflow after fleet exhausted", {
                  resolvedModelId,
                  serverId: overflow.serverId,
                  previousServerId: failedPick.serverId,
                });
                ({
                  result,
                  streamData: liveStreamData,
                  streamFailed: resultFailed,
                } = await runStreamText());
              }
            } catch (retryError) {
              releaseAdmission();
              if (isClientAbort(retryError, streamAbortController.signal)) {
                return clientAbortResponse();
              }
              logStreamError(retryError, streamTrace);
              return rejectProviderFailure(
                classifyProviderFailure(parsedModel.providerId, retryError),
                streamTrace.chatId,
                { ...streamTrace, stage: "stream-startup", fleetRetry },
              );
            }
          } else {
            releaseAdmission();
            logStreamError(error, streamTrace);
            return rejectProviderFailure(
              classifyProviderFailure(parsedModel.providerId, error),
              streamTrace.chatId,
              {
                ...streamTrace,
                stage: "stream-startup",
              },
            );
          }
        }

        if (needsOversight) {
          let draft = "";
          let finalText = "";
          let usage: Awaited<typeof result.usage> | undefined;
          let finishReason: Awaited<typeof result.finishReason> | undefined;
          let sources: Awaited<typeof result.sources> | undefined;
          let reasoning: Awaited<typeof result.reasoning> | undefined;
          let response: Awaited<typeof result.response> | undefined;
          let oversightStage: "provider" | "application" = "provider";

          try {
            // `consumeStream` is an SDK convenience, not part of every compatible
            // provider result. The result promises below are sufficient when it is
            // absent.
            await result.consumeStream?.();

            // These never settle after an abort (#2009); the race turns that hang
            // into an AbortError, which the catch below treats as a client abort.
            const consumed = await untilAborted(
              raceStreamFailure(resultFailed, [
                result.text,
                result.usage,
                result.finishReason,
                result.sources,
                result.reasoning,
                result.response,
              ]),
              streamAbortController.signal,
            );
            const text = stripThinking(consumed[0] ?? "");
            usage = consumed[1];
            finishReason = consumed[2];
            sources = consumed[3];
            reasoning = consumed[4];
            response = consumed[5];

            const providerDraft = (text ?? "").trim();
            const structuredDraft = structuredAssistOutput
              ? renderAdhdStructuredResponse({
                  text: providerDraft,
                  userText: lastUserText,
                })
              : null;
            // A structured Assist candidate must never fall back to raw JSON or
            // provider Markdown before Dean sees the draft. If constrained
            // decoding was ignored or malformed, fail closed rather than letting
            // the oversight model audit a response outside the canonical shape.
            if (structuredAssistOutput && !structuredDraft) {
              throw new Error("Provider returned invalid structured Assist output");
            }
            draft = structuredDraft ?? providerDraft;
            if (structuredDraft) {
              chatApiDebug("Rendered constrained Assist response", {
                model: resolvedModelId,
                stageCount: (structuredDraft.match(/^\d+\./gm) ?? []).length,
              });
            }
            const audited = draft
              ? await auditAndMaybeRewrite({
                  draft,
                  model: aiModel,
                  wordCap: adhdWordCap,
                  profile: adhdProfile ?? "full_tutoring",
                  userText: lastUserText,
                  priorAssistantText,
                  toolsUsed: adhdToolsUsed,
                  onlyDeterministic: isAdhdOversightDeterministicOnly(),
                })
              : emptyOversightAuditResult();
            oversightStage = "application";

            finalText = enforceOutputSafety(
              structuredAssistOutput
                ? ensureAdhdAssistDiagram({
                    text: audited.text || draft,
                    userText: lastUserText,
                  })
                : audited.text || draft,
            );
            const normalizedOversightUsage = coalesceTokenUsage(tokenUsageSchema.parse(usage));
            // Both helpers no-op internally for an unpersisted regenerateOnly preview (#1246).
            await persistTurnTelemetry({
              responseText: finalText,
              usage: {
                promptTokens: normalizedOversightUsage.promptTokens ?? undefined,
                completionTokens: normalizedOversightUsage.completionTokens ?? undefined,
                totalTokens: normalizedOversightUsage.totalTokens ?? undefined,
              },
              finishReason: String(finishReason ?? "stop"),
            });
            logResponseCompliance(finalText, {
              finishReason,
              promptTokens: usage?.promptTokens,
              completionTokens: usage?.completionTokens,
              oversightRewritten: audited.rewritten,
              oversightMethod: audited.method,
              preStructuralPass: audited.beforeMetrics.structuralPass,
              oversightDurationMs: audited.oversightDurationMs,
              oversightPromptTokens: audited.oversightUsage?.promptTokens,
              oversightCompletionTokens: audited.oversightUsage?.completionTokens,
            });

            const persistOverseenAssistantMessages = async (text: string) => {
              const toPersist = buildOverseenAssistantMessagesToPersist(response?.messages, text);

              const messagesWithMetadata: ChatMessage[] = toPersist.map((message) => ({
                ...chatMessageSchema.parse(message),
                metadata: {
                  finishReason,
                  hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                },
              }));

              if (messagesWithMetadata.length > 0) {
                await appendMessages(messagesWithMetadata);
              }
            };

            if (streaming) {
              const headers: Record<string, string> = {};
              headers["Content-Encoding"] = "none";
              headers["Transfer-Encoding"] = "chunked";
              headers["Connection"] = "keep-alive";
              if (chat?.id) {
                headers["X-Chat-Id"] = chat.id;
              }
              headers["X-Web-Tools-Enabled"] = webToolsEnabled ? "1" : "0";
              if (ragLatencyMs !== null) {
                headers["X-RAG-Latency-Ms"] = String(ragLatencyMs);
              }
              Object.assign(
                headers,
                autoRoutingHeaders(
                  resolvedModelId,
                  routingTier,
                  wasAuto,
                  resolvedRouterVersion,
                  telemetryServerId ?? fleetPick?.serverId ?? null,
                ),
              );

              await persistOverseenAssistantMessages(finalText);

              releaseAdmission();
              return createDataStreamResponse({
                headers: { ...headers, ...admissionHeaders() },
                execute: (dataStream) => {
                  if (finalText) {
                    dataStream.write(formatDataStreamPart("text", finalText));
                  }

                  dataStream.writeMessageAnnotation({
                    hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                    ragLatencyMs,
                    ...turnSourcesAnnotation(),
                  });

                  dataStream.write(
                    formatDataStreamPart("finish_message", {
                      finishReason: finishReason ?? "stop",
                    }),
                  );
                },
              });
            }

            await persistOverseenAssistantMessages(finalText);

            releaseAdmission();
            const responseHeaders = jsonResponseHeaders();
            if (ragLatencyMs !== null) {
              responseHeaders["X-RAG-Latency-Ms"] = String(ragLatencyMs);
            }
            return new Response(
              JSON.stringify({
                content: finalText,
                ...(persistRegeneratedVariant && { applied: regeneratedVariantApplied }),
                model,
                usage,
                finishReason,
                hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                sources: sources || [],
                ...turnSourcesAnnotation(),
                reasoning,
                responseId: response?.id,
                courseCode: effectiveCourseCode,
                chatId: chat?.id,
                ragTopSimilarity: topSearchSimilarity(courseRagHits),
                ragChunkCount: courseRagHits.length,
                ragContextTokenEstimate: ragContextTokenEstimateForCourseRagHits(courseRagHits),
                ragLatencyMs,
              }),
              {
                status: 200,
                headers: responseHeaders,
              },
            );
          } catch (error) {
            releaseAdmission();
            if (isClientAbort(error, streamAbortController.signal)) {
              return clientAbortResponse();
            }
            if (oversightStage === "provider") {
              logStreamError(error, streamTrace);
              return rejectProviderFailure(
                classifyProviderFailure(parsedModel.providerId, error),
                streamTrace.chatId,
                { ...streamTrace, stage: "oversight-provider" },
              );
            }
            console.error("Error in ADHD oversight response:", providerErrorDiagnostic(error));
            return new Response(
              JSON.stringify({
                error: "Failed to generate overseen response",
                code: "ADHD_OVERSIGHT_FAILED",
              }),
              {
                status: 500,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
        }

        // Structured Assist output must be normalized before either response mode
        // is sent. When oversight is disabled there is no later application pass
        // to turn the provider's JSON into the learner-facing Markdown contract.
        if (structuredAssistOutput) {
          let providerResultResolved = false;
          try {
            await result.consumeStream?.();
            // These never settle after an abort (#2009); see untilAborted.
            const [rawText, usage, finishReason, sources, reasoning, response] = await untilAborted(
              raceStreamFailure(resultFailed, [
                result.text,
                result.usage,
                result.finishReason,
                result.sources,
                result.reasoning,
                result.response,
              ]),
              streamAbortController.signal,
            );
            // An orphan `</think>` survives the stream transform; see stripThinking.
            const text = stripThinking(rawText ?? "");
            providerResultResolved = true;

            const renderedText = renderAdhdStructuredResponse({
              text: text ?? "",
              userText: lastUserText,
            });
            // A structured Assist candidate must never fall back to raw provider
            // JSON/Markdown when constrained decoding is ignored or malformed.
            // Without oversight there is no later application pass to restore the
            // canonical ladder/diagram contract, so reject the result instead.
            const compliantText = renderedText
              ? forceDeterministicCompliance(renderedText, {
                  wordCap: adhdWordCap,
                  profile: adhdProfile ?? "full_tutoring",
                  requireDiagram: userRequestedDiagram(lastUserText),
                  expectSources: adhdToolsUsed,
                  userText: lastUserText,
                })
              : null;
            if (!compliantText) {
              throw new Error("Provider returned invalid structured Assist output");
            }
            const normalizedText = enforceOutputSafety(compliantText);

            const messagesToPersist = buildOverseenAssistantMessagesToPersist(
              response?.messages,
              normalizedText,
            ).map((message) => ({
              ...chatMessageSchema.parse(message),
              metadata: {
                finishReason,
                hitLongOutputCap: didHitLongOutputCap(usage),
              },
            }));
            if (messagesToPersist.length > 0) {
              await appendMessages(messagesToPersist);
            }

            const normalizedUsage = coalesceTokenUsage(tokenUsageSchema.parse(usage));
            await persistTurnTelemetry({
              responseText: normalizedText,
              usage: {
                promptTokens: normalizedUsage.promptTokens ?? undefined,
                completionTokens: normalizedUsage.completionTokens ?? undefined,
                totalTokens: normalizedUsage.totalTokens ?? undefined,
              },
              finishReason: String(finishReason ?? "stop"),
            });
            logResponseCompliance(normalizedText, {
              finishReason,
              promptTokens: usage?.promptTokens,
              completionTokens: usage?.completionTokens,
            });

            if (streaming) {
              const headers = {
                "Content-Encoding": "none",
                "Transfer-Encoding": "chunked",
                Connection: "keep-alive",
                "X-Web-Tools-Enabled": webToolsEnabled ? "1" : "0",
                ...autoRoutingHeaders(
                  resolvedModelId,
                  routingTier,
                  wasAuto,
                  resolvedRouterVersion,
                  fleetPick?.serverId ?? null,
                ),
              } satisfies Record<string, string>;
              if (chat?.id) Object.assign(headers, { "X-Chat-Id": chat.id });
              void liveStreamData?.close();
              releaseAdmission();
              return createDataStreamResponse({
                headers: { ...headers, ...admissionHeaders() },
                execute: (dataStream) => {
                  dataStream.write(formatDataStreamPart("text", normalizedText));
                  dataStream.writeMessageAnnotation({
                    hitLongOutputCap: didHitLongOutputCap(usage),
                    ...turnSourcesAnnotation(),
                  });
                  dataStream.write(
                    formatDataStreamPart("finish_message", {
                      finishReason: finishReason ?? "stop",
                    }),
                  );
                },
              });
            }

            releaseAdmission();
            const responseHeaders = jsonResponseHeaders();
            return new Response(
              JSON.stringify({
                content: normalizedText,
                ...(persistRegeneratedVariant && { applied: regeneratedVariantApplied }),
                model,
                usage,
                finishReason,
                hitLongOutputCap: didHitLongOutputCap(usage),
                sources: sources || [],
                ...turnSourcesAnnotation(),
                reasoning,
                responseId: response?.id,
                courseCode,
                chatId: chat?.id,
                ragTopSimilarity: topSearchSimilarity(courseRagHits),
                ragChunkCount: courseRagHits.length,
                ragContextTokenEstimate: ragContextTokenEstimateForCourseRagHits(courseRagHits),
              }),
              {
                status: 200,
                headers: responseHeaders,
              },
            );
          } catch (error) {
            releaseAdmission();
            if (isClientAbort(error, request.signal)) {
              return clientAbortResponse();
            }
            if (!providerResultResolved) {
              logStreamError(error, streamTrace);
              return rejectProviderFailure(
                classifyProviderFailure(parsedModel.providerId, error),
                streamTrace.chatId,
                { ...streamTrace, stage: "structured-provider" },
              );
            }
            console.error(
              "Error rendering structured Assist response:",
              providerErrorDiagnostic(error),
            );
            return new Response(
              JSON.stringify({
                error: "Failed to render structured Assist response",
              }),
              {
                status: 500,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
        }

        if (streaming) {
          const headers: Record<string, string> = {};
          headers["Content-Encoding"] = "none";
          headers["Transfer-Encoding"] = "chunked";
          headers["Connection"] = "keep-alive";
          Object.assign(headers, admissionHeaders());
          if (ragLatencyMs !== null) {
            headers["X-RAG-Latency-Ms"] = String(ragLatencyMs);
          }
          if (chat?.id) {
            headers["X-Chat-Id"] = chat.id;
          }
          headers["X-Web-Tools-Enabled"] = webToolsEnabled ? "1" : "0";
          Object.assign(
            headers,
            autoRoutingHeaders(
              resolvedModelId,
              routingTier,
              wasAuto,
              resolvedRouterVersion,
              telemetryServerId ?? fleetPick?.serverId ?? null,
            ),
          );
          // `admissionRelease` is cleared below so outer error paths cannot release
          // a slot after ownership transfers to the response body. Capture the
          // acquired callback by value first: closing over `releaseAdmission()` here
          // would read the now-null mutable variable and leak every completed
          // streaming turn until AI_MAX_INFLIGHT is exhausted.
          const acquiredAdmissionRelease = admissionRelease;
          const release = () => {
            acquiredAdmissionRelease?.();
            cleanupStreamCancellation();
          };
          admissionRelease = null;
          const dataStreamOptions: Parameters<typeof result.toDataStreamResponse>[0] = {
            headers,
            // HTTP status/headers are immutable after this 200 stream begins.
            // Publish the same stable provider body through the AI SDK's stream
            // error channel instead of pretending a late failure can be a 502.
            getErrorMessage: (error) =>
              providerStreamErrorMessage(parsedModel.providerId, error, streamTrace),
          };
          if (liveStreamData) {
            dataStreamOptions.data = liveStreamData;
          }
          return withAdmissionRelease(
            result.toDataStreamResponse(dataStreamOptions),
            release,
            streamAbortController.signal,
          );
        } else {
          let providerResultResolved = false;
          try {
            // Some compatible providers expose only the result promises and omit
            // this optional SDK convenience method.
            await result.consumeStream?.();

            // These never settle after an abort (#2009); see untilAborted.
            const [rawText, usage, finishReason, sources, reasoning, response] = await untilAborted(
              raceStreamFailure(resultFailed, [
                result.text,
                result.usage,
                result.finishReason,
                result.sources,
                result.reasoning,
                result.response,
              ]),
              streamAbortController.signal,
            );
            // An orphan `</think>` survives the stream transform; see stripThinking.
            // #2296: swapped for a safe refusal before it's persisted or returned
            // below — the full non-streaming response isn't sent until later in
            // this block, so a blocked reply here never reaches the client. The
            // response.messages branch just below persists the provider's own
            // messages directly; review (#2338) found checking each message's
            // own raw content independently could disagree with this verdict
            // (see applyOutputSafetyVerdict above), so the single verdict
            // computed here is what's applied to every persisted message too.
            const strippedText = stripThinking(rawText ?? "");
            const safetyVerdict = checkOutputSafety(strippedText);
            if (safetyVerdict.blocked) {
              console.warn("[output-safety] blocked a reply", {
                chatId: chat?.id,
                reason: safetyVerdict.reason,
              });
            }
            const text = safetyVerdict.blocked ? OUTPUT_SAFETY_BLOCKED_REPLY : strippedText;
            providerResultResolved = true;

            if (response?.messages?.length) {
              const assistantMessages: ChatMessage[] = response.messages
                .filter((message) => message.role === "assistant")
                .map((message) => applyOutputSafetyVerdict(safetyVerdict.blocked, message))
                .map((message) => ({
                  ...chatMessageSchema.parse(message),
                  metadata: {
                    finishReason,
                    hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                  },
                }));

              await appendMessages(assistantMessages);
            } else {
              const assistantText = text || extractAssistantText(response?.messages);
              if (assistantText) {
                await appendMessages([
                  {
                    id: randomUUID(),
                    role: "assistant",
                    content: assistantText,
                    metadata: {
                      finishReason,
                      hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                    },
                  },
                ]);
              }
            }

            const normalizedUsage = coalesceTokenUsage(tokenUsageSchema.parse(usage));
            // Both helpers no-op internally for an unpersisted regenerateOnly preview (#1246).
            await persistTurnTelemetry({
              responseText: text ?? "",
              usage: {
                promptTokens: normalizedUsage.promptTokens ?? undefined,
                completionTokens: normalizedUsage.completionTokens ?? undefined,
                totalTokens: normalizedUsage.totalTokens ?? undefined,
              },
              finishReason: String(finishReason ?? "stop"),
            });
            // The streaming `onFinish` hook bails out on non-streaming turns, so
            // without this the baseline and prompt-only eval arms (which post
            // `streaming: false` and skip the Dean) record no compliance row at all.
            logResponseCompliance(text ?? "", {
              finishReason,
              promptTokens: usage?.promptTokens,
              completionTokens: usage?.completionTokens,
            });

            releaseAdmission();
            const responseHeaders = jsonResponseHeaders();
            if (ragLatencyMs !== null) {
              responseHeaders["X-RAG-Latency-Ms"] = String(ragLatencyMs);
            }
            return new Response(
              JSON.stringify({
                content: text,
                ...(persistRegeneratedVariant && { applied: regeneratedVariantApplied }),
                model,
                usage,
                finishReason,
                hitLongOutputCap: didHitLongOutputCap(tokenUsageSchema.parse(usage)),
                sources: sources || [],
                ...turnSourcesAnnotation(),
                reasoning,
                responseId: response?.id,
                courseCode: effectiveCourseCode,
                chatId: chat?.id,
                ragTopSimilarity: topSearchSimilarity(courseRagHits),
                ragChunkCount: courseRagHits.length,
                ragContextTokenEstimate: ragContextTokenEstimateForCourseRagHits(courseRagHits),
                ragLatencyMs,
              }),
              {
                status: 200,
                headers: responseHeaders,
              },
            );
          } catch (error) {
            releaseAdmission();
            if (isClientAbort(error, streamAbortController.signal)) {
              return clientAbortResponse();
            }
            if (!providerResultResolved) {
              logStreamError(error, streamTrace);
              return rejectProviderFailure(
                classifyProviderFailure(parsedModel.providerId, error),
                streamTrace.chatId,
                { ...streamTrace, stage: "non-streaming-provider" },
              );
            }
            console.error("[chat-api] non-streaming response finalization failed", {
              trace: streamTrace,
              diagnostic: providerErrorDiagnostic(error),
            });
            return new Response(
              JSON.stringify({
                error: "Failed to finalize non-streaming response",
              }),
              {
                status: 500,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
        }
      } catch (error) {
        // A client hang-up is not a server failure and has its own 499-style
        // response, so it is still answered here rather than mapped.
        if (isClientAbort(error, request.signal)) {
          return clientAbortResponse();
        }
        // Everything else escapes to `withErrorResponse`, which owns the status,
        // the uniform `{ error: "CODE" }` envelope and the structured 5xx log —
        // a hand-written body here would skip both (#1560). The `X-Chat-Id`
        // echo the retry path depends on (#1621) is preserved by the `headers`
        // thunk on the boundary below, which reads the same `chat` binding.
        console.error("Chat API error:", providerErrorDiagnostic(error));
        throw error;
      }
    },
    {
      request,
      // The user's message may already be persisted onto `chat` by the time an
      // unhandled exception reaches the boundary (#1621 review) — echo its id so
      // a client retry continues that thread instead of spawning another one.
      headers: () => ({ "X-Chat-Id": chat?.id }),
    },
  );
}
