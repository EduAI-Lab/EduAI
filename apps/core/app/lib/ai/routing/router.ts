/**
 * Routing layer entrypoint — Phase 1 rules, Phase 3 kNN / hybrid / LLM classifier.
 *
 * - **`rules.ts`** — interpretable rule stack
 * - **`knn.ts`** — embedding kNN tier vote from seed exemplars
 * - **`carbon-policy.ts`** — greener / quality tie-break on tier pool
 * - **`tiers.ts`** — DB-backed model pick
 */

import type { JsonObject } from "~/lib/json-value";
import { isWebLookupPrompt, matchPhase1Rules, type Phase1RouterContext } from "./rules";
import { isActiveChatModel, pickModelForSpec, type TierModelRow, type PickSpec } from "./tiers";
import { isCodingQuestion } from "./coding-question";
import {
  parseCarbonPolicyByCourse,
  parseCarbonPolicyMode,
  resolveCarbonPolicyMode,
  tieBreakForTier,
} from "./carbon-policy";
import { predictTierKnn, type KnnTierPrediction } from "./knn";
import {
  classifyPromptForTier,
  tierFromLlmClassification,
  type LlmRouteClassification,
} from "./llm-classifier";
import { isLocalVllmRouting, normalizePickForLocalVllm } from "./local-vllm";
import { resolveAdhdAssistAutoModelId } from "~/lib/ai/adhd-assist";

export const ROUTER_VERSION_RULES = "v1-rules";
export const ROUTER_VERSION_KNN = "v2-knn";
export const ROUTER_VERSION_HYBRID = "v2-hybrid";
export const ROUTER_VERSION_LLM = "v2-llm";
export const ROUTER_VERSION_ASSIST = "v1-assist-pinned";
export const ROUTER_VERSION_CODING = "v1-coding-pinned";

/** @deprecated Use `ROUTER_VERSION_RULES` — kept for chat telemetry compatibility */
export const ROUTER_VERSION = ROUTER_VERSION_RULES;

export type RouterMode = "rules" | "knn" | "hybrid" | "llm";

export function parseRouterMode(raw: string | undefined): RouterMode {
  const v = raw?.trim().toLowerCase();
  if (v === "knn") {
    return "knn";
  }
  if (v === "hybrid") {
    return "hybrid";
  }
  if (v === "llm" || v === "classifier" || v === "auto-llm") {
    return "llm";
  }
  return "rules";
}

export function resolveRouterMode(): RouterMode {
  return parseRouterMode(process.env.ROUTER_MODE);
}

export function routerVersionForMode(mode: RouterMode): string {
  if (mode === "knn") {
    return ROUTER_VERSION_KNN;
  }
  if (mode === "hybrid") {
    return ROUTER_VERSION_HYBRID;
  }
  if (mode === "llm") {
    return ROUTER_VERSION_LLM;
  }
  return ROUTER_VERSION_RULES;
}

export type ResolveRouterOptions = {
  /** Per-request override (e.g. `model=auto-llm`). Wins over `ROUTER_MODE`. */
  modeOverride?: RouterMode;
};

/**
 * Extra signals for routing (chat passes these from RAG prefetch + message metadata).
 */
export type RouterInputContext = {
  courseId: string | null;
  adhdAssist?: boolean;
  /** Course code for carbon policy overrides (optional). */
  courseCode?: string | null;
  imagesPresent: boolean;
  messageTokenCount?: number;
  ragTopSimilarity?: number | null;
  ragChunkCount?: number | null;
  ragContextTokenEstimate?: number | null;
  courseRagNeeded?: boolean;
  /**
   * True when tool calls would actually be executable for this turn — see
   * `Phase1RouterContext.toolsEffectivelyAvailable` / `isEffectiveToolCallingAvailable`.
   * Omit (or leave `undefined`) to default to available, matching the
   * pre-existing behavior of callers that don't yet compute this (e.g. kNN/
   * hybrid/LLM-classifier request contexts that don't drive the web-lookup
   * rule directly).
   */
  toolsEffectivelyAvailable?: boolean;
};

export type RouterDecision = {
  modelId: string;
  tier: 1 | 2 | 3;
  /**
   * The feature vector this decision was made from. It is persisted to a `Json`
   * column and read back only by the routing analysis scripts, so its contract
   * is JSON's: rules add fields as they are added, and nothing in the request
   * path reads one by name.
   */
  features: JsonObject;
};

const carbonByCourse = () => parseCarbonPolicyByCourse(process.env.ROUTING_CARBON_MODE_BY_COURSE);

function buildPhase1Context(prompt: string, ctx: RouterInputContext): Phase1RouterContext {
  return {
    prompt: prompt.trim(),
    courseId: ctx.courseId,
    ragTopSimilarity: ctx.ragTopSimilarity,
    ragChunkCount: ctx.ragChunkCount,
    ragContextTokenEstimate: ctx.ragContextTokenEstimate,
    courseRagNeeded: ctx.courseRagNeeded,
    toolsEffectivelyAvailable: ctx.toolsEffectivelyAvailable,
  };
}

function tierFromRow(row: TierModelRow | null, fallback: 1 | 2 | 3): 1 | 2 | 3 {
  if (!row) {
    return fallback;
  }
  const t = row.tier;
  if (t === 1 || t === 2 || t === 3) {
    return t;
  }
  return fallback;
}

function pickSpecFromTier(
  tier: 1 | 2 | 3,
  ctx: RouterInputContext,
  ruleOverride?: PickSpec,
): PickSpec {
  if (ruleOverride) {
    return ruleOverride;
  }
  const policy = resolveCarbonPolicyMode({
    globalMode: parseCarbonPolicyMode(process.env.ROUTING_CARBON_MODE),
    courseCode: ctx.courseCode,
    byCourse: carbonByCourse(),
  });
  const tieBreak = tieBreakForTier(tier, policy);
  return { kind: "exactTier", tier, tieBreak };
}

/**
 * Tier 1 (the 2B model) is never used to *answer* Auto turns — in testing it
 * mixed invented facts (wrong figures, fabricated steps) into otherwise
 * correct course-material answers even when a rule/classifier judged it
 * "good enough" for the prompt (#2200, originally raised as #2052). This
 * applies uniformly to every mode (rules/kNN/hybrid/LLM-classifier) since
 * they all funnel through `finalizePick`. The 2B keeps its other job as the
 * LLM-classifier's own routing call (`llm-classifier.ts`'s `classifierModelId`)
 * — that call picks a tier, it doesn't answer the student.
 */
function clampAutoAnswerTier(pick: PickSpec) {
  if (pick.kind === "exactTier" && pick.tier === 1) {
    return { pick: { ...pick, tier: 3 } satisfies PickSpec, clamped: true };
  }
  return { pick, clamped: false };
}

async function finalizePick(
  pick: PickSpec,
  meta: {
    routerVersion: string;
    rule: string;
    mode: RouterMode;
    knn?: KnnTierPrediction | null;
    llm?: LlmRouteClassification | null;
    phaseCtx: Phase1RouterContext;
    context: RouterInputContext;
    pickSource: "rules" | "knn" | "hybrid" | "llm";
  },
): Promise<RouterDecision> {
  const { pick: answerTierPick, clamped: smallTierAnswerClamped } = clampAutoAnswerTier(pick);

  // Image-bearing requests must only land on an image-capable model,
  // regardless of which rule/mode produced the pick — applied here rather
  // than in each rule so kNN/hybrid/LLM-classifier picks are covered too.
  const imageConstrainedPick: PickSpec = meta.context.imagesPresent
    ? { ...answerTierPick, requireImages: true }
    : answerTierPick;
  const normalizedPick = normalizePickForLocalVllm(imageConstrainedPick);
  let fallbackUsed = false;
  let picked: TierModelRow | null = await pickModelForSpec(normalizedPick);

  if (!picked) {
    fallbackUsed = true;
    // Preserve `requireTools` from the original pick so a fallback can't
    // silently drop back to a tool-less tier: a rule that escalated
    // specifically for tool capability (e.g. rule2_web_lookup_tools_tier_3)
    // must still fail closed (or pick a genuinely tool-capable model) rather
    // than quietly landing on a model without tools.
    const requireTools =
      normalizedPick.kind === "minTier" ? normalizedPick.requireTools : undefined;
    picked = await pickModelForSpec(
      normalizePickForLocalVllm({
        kind: "exactTier",
        tier: isLocalVllmRouting() ? 3 : 2,
        requireTools,
        requireImages: meta.context.imagesPresent,
        tieBreak: "carbon",
      }),
    );
  }

  let modelId: string;
  let tier: 1 | 2 | 3;

  if (picked) {
    modelId = picked.registryId;
    tier = tierFromRow(
      picked,
      normalizedPick.kind === "exactTier" ? normalizedPick.tier : isLocalVllmRouting() ? 3 : 2,
    );
  } else if (meta.context.imagesPresent) {
    throw new Error(
      "Auto routing has no active image-capable model in its routing tiers. Enable an image-capable tiered model in Admin → AI Models.",
    );
  } else {
    throw new Error(
      "Auto routing has no active model in its routing tiers. Enable a tiered model in Admin → AI Models.",
    );
  }

  const features: JsonObject = {
    routerVersion: meta.routerVersion,
    routerMode: meta.mode,
    pickSource: meta.pickSource,
    rule: meta.rule,
    pick: normalizedPick,
    promptLength: meta.phaseCtx.prompt.length,
    imagesPresent: meta.context.imagesPresent,
    messageTokenCount: meta.context.messageTokenCount ?? null,
    ragTopSimilarity: meta.phaseCtx.ragTopSimilarity ?? null,
    ragChunkCount: meta.phaseCtx.ragChunkCount ?? null,
    ragContextTokenEstimate: meta.phaseCtx.ragContextTokenEstimate ?? null,
    courseRagNeeded: meta.phaseCtx.courseRagNeeded ?? false,
    carbonPolicy: resolveCarbonPolicyMode({
      globalMode: parseCarbonPolicyMode(process.env.ROUTING_CARBON_MODE),
      courseCode: meta.context.courseCode,
      byCourse: carbonByCourse(),
    }),
    chosenRegistryId: modelId,
    chosenTierFromDb: picked?.tier ?? null,
    // True when the rule/knn/hybrid/llm pick named tier 1 (the 2B model) and
    // was raised to tier 3 here — see `clampAutoAnswerTier`. Lets the
    // telemetry analysis distinguish "the rule stack picked tier 3" from
    // "tier 1 was picked but never allowed to answer" (#2200).
    smallTierAnswerClamped,
    fallbackUsed,
    // A decision that never ran the kNN or the LLM classifier records nothing
    // for it, rather than recording zeroes that would read as real measurements.
    knnTier: meta.knn?.tier,
    knnConfidence: meta.knn?.confidence,
    knnTopNeighbor: meta.knn ? (meta.knn.neighbors[0]?.prompt ?? null) : undefined,
    knnTopSimilarity: meta.knn ? (meta.knn.neighbors[0]?.similarity ?? null) : undefined,
    knnExemplarCount: meta.knn?.exemplarCount,
    llmTask: meta.llm?.task,
    llmComplexity: meta.llm?.complexity,
    llmConfidence: meta.llm?.confidence,
  };

  return { modelId, tier, features };
}

/** Phase 1 rule-based routing (unchanged behaviour). */
export async function resolveRoutedModelRules(
  prompt: string,
  context: RouterInputContext,
): Promise<RouterDecision> {
  const phaseCtx = buildPhase1Context(prompt, context);
  const match = matchPhase1Rules(phaseCtx);

  return finalizePick(match.pick, {
    routerVersion: ROUTER_VERSION_RULES,
    rule: match.rule,
    mode: "rules",
    knn: null,
    phaseCtx,
    context,
    pickSource: "rules",
  });
}

/** Phase 3 kNN tier + carbon policy model pick. */
export async function resolveRoutedModelKnn(
  prompt: string,
  context: RouterInputContext,
): Promise<RouterDecision> {
  const phaseCtx = buildPhase1Context(prompt, context);
  const match = matchPhase1Rules(phaseCtx);

  const knn = await predictTierKnn(prompt);
  const pick = pickSpecFromTier(knn.tier, context);

  return finalizePick(pick, {
    routerVersion: ROUTER_VERSION_KNN,
    rule: "knn_tier_vote",
    mode: "knn",
    knn,
    phaseCtx,
    context,
    pickSource: "knn",
  });
}

/**
 * Hybrid: rules when kNN confidence is low; otherwise kNN tier + carbon policy.
 */
export async function resolveRoutedModelHybrid(
  prompt: string,
  context: RouterInputContext,
): Promise<RouterDecision> {
  const phaseCtx = buildPhase1Context(prompt, context);
  const match = matchPhase1Rules(phaseCtx);

  const knn = await predictTierKnn(prompt);
  const minSim = Number(process.env.ROUTING_KNN_MIN_SIM ?? "0.55");
  const useKnn = knn.confidence >= minSim;

  if (useKnn) {
    const pick = pickSpecFromTier(knn.tier, context);
    return finalizePick(pick, {
      routerVersion: ROUTER_VERSION_HYBRID,
      rule: "hybrid_knn_tier",
      mode: "hybrid",
      knn,
      phaseCtx,
      context,
      pickSource: "knn",
    });
  }

  return finalizePick(match.pick, {
    routerVersion: ROUTER_VERSION_HYBRID,
    rule: match.rule,
    mode: "hybrid",
    knn,
    phaseCtx,
    context,
    pickSource: "rules",
  });
}

/**
 * P3 LLM classifier: dedicated tier-1 router call, then carbon-aware model pick.
 */
export async function resolveRoutedModelLlm(
  prompt: string,
  context: RouterInputContext,
): Promise<RouterDecision> {
  const phaseCtx = buildPhase1Context(prompt, context);
  const match = matchPhase1Rules(phaseCtx);

  // Tier-3 escalation rules win over the classifier (same stack as P1).
  const rulePick = match.pick;
  if (
    (rulePick.kind === "exactTier" && rulePick.tier === 3) ||
    (rulePick.kind === "minTier" && rulePick.minTier === 3)
  ) {
    return finalizePick(rulePick, {
      routerVersion: ROUTER_VERSION_LLM,
      rule: match.rule,
      mode: "llm",
      knn: null,
      llm: null,
      phaseCtx,
      context,
      pickSource: "rules",
    });
  }

  let classification: LlmRouteClassification;

  try {
    classification = await classifyPromptForTier(prompt, context);
    const tier = tierFromLlmClassification(classification, {
      ragTopSimilarity: context.ragTopSimilarity,
      ragChunkCount: context.ragChunkCount,
    });
    const pick = pickSpecFromTier(tier, context);

    return finalizePick(pick, {
      routerVersion: ROUTER_VERSION_LLM,
      rule: "llm_classifier",
      mode: "llm",
      knn: null,
      llm: classification,
      phaseCtx,
      context,
      pickSource: "llm",
    });
  } catch (err) {
    const decision = await finalizePick(match.pick, {
      routerVersion: ROUTER_VERSION_LLM,
      rule: "llm_classifier_fallback_rules",
      mode: "llm",
      knn: null,
      llm: null,
      phaseCtx,
      context,
      pickSource: "rules",
    });
    decision.features.classifierError = err instanceof Error ? err.message : String(err);
    return decision;
  }
}

function resolveMode(options?: ResolveRouterOptions): RouterMode {
  if (options?.modeOverride) {
    return options.modeOverride;
  }
  return resolveRouterMode();
}

/**
 * Choose `provider:modelId` for Auto mode.
 * - `model=auto` → `ROUTER_MODE` env (default rules)
 * - `model=auto-llm` → LLM classifier (P3)
 */
export async function resolveRoutedModel(
  prompt: string,
  context: RouterInputContext,
  options?: ResolveRouterOptions,
): Promise<RouterDecision> {
  // Keep Assist Auto independent of the normal quality/energy tier rules. The
  // retained model provides the context capacity required by the Assist
  // diagram and oversight paths; direct model selections remain unchanged.
  if (context.adhdAssist && !context.imagesPresent) {
    const modelId = resolveAdhdAssistAutoModelId();
    return {
      modelId,
      tier: 3,
      features: {
        routerVersion: ROUTER_VERSION_ASSIST,
        rule: "assist_auto_retained_model",
        mode: "assist-pinned",
        assistAutoPinned: true,
        assistAutoModel: modelId,
      },
    };
  }

  // #2238: coding questions in course chat go to the larger model when one is
  // configured and active; otherwise they fall through to the normal tiers.
  // A "search the web" request keeps the tool-capable pick when tools can run.
  const codingModelId = process.env.CODING_AUTO_MODEL?.trim();
  const wantsWebTools =
    (context.toolsEffectivelyAvailable ?? true) && isWebLookupPrompt(prompt.toLowerCase());
  if (
    codingModelId &&
    context.courseId &&
    !context.imagesPresent &&
    !wantsWebTools &&
    isCodingQuestion(prompt) &&
    // A failed lookup falls through to the normal tiers instead of failing the turn.
    (await isActiveChatModel(codingModelId).catch(() => false))
  ) {
    return {
      modelId: codingModelId,
      tier: 3,
      features: {
        routerVersion: ROUTER_VERSION_CODING,
        rule: "coding_auto_pinned",
        mode: "coding-pinned",
        codingAutoPinned: true,
        codingAutoModel: codingModelId,
      },
    };
  }

  const mode = resolveMode(options);
  if (mode === "llm") {
    return resolveRoutedModelLlm(prompt, context);
  }
  if (mode === "knn") {
    return resolveRoutedModelKnn(prompt, context);
  }
  if (mode === "hybrid") {
    return resolveRoutedModelHybrid(prompt, context);
  }
  return resolveRoutedModelRules(prompt, context);
}

/** Version string stored on telemetry for the active mode. */
export function activeRouterVersion(mode?: RouterMode): string {
  return routerVersionForMode(mode ?? resolveRouterMode());
}
