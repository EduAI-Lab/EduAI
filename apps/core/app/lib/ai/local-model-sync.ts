import type { OllamaModel, VllmModel } from "~/components/admin/model-form-dialog";
import type { AIModel } from "~/hooks/api/types";

/**
 * The registration body a discovered local model is created with. Every field
 * is filled in by the builders below, so this is the whole contract the caller
 * hands to `POST /api/ai-models` — not an open bag it has to inspect.
 */
export type LocalModelCreatePayload = LiteLlmCapabilities & {
  modelId: string;
  name: string;
  description: string;
  type: "CHAT" | "EMBEDDING";
  supportsVideoInput?: boolean;
  supportsImages: boolean;
  supportsTools: boolean;
  supportsStreaming: boolean;
  inputPricing: number;
  outputPricing: number;
  isActive: boolean;
  // Sync discovers and registers a model; it does not guess which Auto
  // routing tier (if any) that model should occupy — that is an admin
  // decision made afterward in the model edit dialog. Explicitly `null`
  // rather than omitted so a newly-synced model is never silently missing
  // this field from its create payload.
  routerTier: null;
};

/** A discovered model's fields plus the provider it was discovered under. */
export type LocalModelCreateRequest = LocalModelCreatePayload & {
  providerId: string;
};

export type LocalModelSyncResult = {
  created: number;
  skipped: number;
  failed: number;
  createdNames: string[];
};

/** Capabilities for campus vLLM models not described by `/v1/models`. */
export type LocalModelCapabilities = {
  supportsImages: boolean;
  supportsTools: boolean;
};

/** Defaults for manual registration. Live sync overrides these with observed support. */
export function vllmModelCapabilities(modelId: string): LocalModelCapabilities {
  const qwen38 = modelId.trim().toLowerCase() === "qwen3.8-27b-instruct";
  return { supportsImages: qwen38, supportsTools: false };
}

export function buildOllamaModelCreatePayload(ollama: OllamaModel): LocalModelCreatePayload {
  const modelId = ollama.name;
  const lower = modelId.toLowerCase();

  return {
    modelId,
    name: modelId.charAt(0).toUpperCase() + modelId.slice(1),
    description: `Local Ollama model: ${modelId}`,
    type: "CHAT",
    supportsImages: lower.includes("vision") || lower.includes("llava"),
    supportsTools: true,
    supportsStreaming: true,
    inputPricing: 0,
    outputPricing: 0,
    isActive: true,
    routerTier: null,
  };
}

/** Whitelisted proxy fields. Omitted fields preserve existing admin choices. */
export type LiteLlmCapabilities = {
  supportsTools?: boolean;
  supportsParallelTools?: boolean;
  supportsImages?: boolean;
  supportsStructuredOutput?: boolean;
  supportsReasoning?: boolean;
  supportsAudioInput?: boolean;
  contextWindowTokens?: number;
};

/** Evidence required for automatic registration. Missing evidence requires manual review. */
export type VerifiedCapabilities = LiteLlmCapabilities & {
  type: "CHAT" | "EMBEDDING";
  supportsImages: boolean;
  supportsVideoInput: boolean;
  supportsStreaming: boolean;
};

// An embedding cannot participate in chat routing or inherit chat-only flags.
const embeddingDefaults = {
  supportsTools: false,
  supportsParallelTools: false,
  supportsImages: false,
  supportsVideoInput: false,
  supportsStreaming: false,
  supportsStructuredOutput: false,
  supportsReasoning: false,
  supportsAudioInput: false,
  routerTier: null,
} as const;

/** Build a new provider entry. Existing activation and chat tiers are never reset by sync. */
export function buildVllmModelCreatePayload(vllm: VllmModel): LocalModelCreatePayload {
  const capabilities = vllmModelCapabilities(vllm.id);
  const embedding = vllm.capabilities?.type === "EMBEDDING" || vllm.id === "mxbai-embed-large";
  const displayName = vllm.id
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

  const payload: LocalModelCreatePayload = {
    ...vllm.capabilities,
    modelId: vllm.id,
    name: displayName,
    description: `Local vLLM model: ${vllm.id}`,
    type: embedding ? "EMBEDDING" : "CHAT",
    supportsImages:
      !embedding && (vllm.capabilities?.supportsImages ?? capabilities.supportsImages),
    supportsVideoInput: embedding ? false : vllm.capabilities?.supportsVideoInput,
    // Tool routing requires explicit positive evidence even on familiar aliases.
    supportsTools: !embedding && vllm.capabilities?.supportsTools === true,
    supportsStreaming: !embedding && (vllm.capabilities?.supportsStreaming ?? true),

    inputPricing: 0,
    outputPricing: 0,
    isActive: true,
    routerTier: null,
  };
  if (embedding) Object.assign(payload, embeddingDefaults);
  return payload;
}

export function formatLocalModelSyncMessage(
  providerLabel: string,
  result: LocalModelSyncResult,
): string {
  if (result.created === 0 && result.failed === 0) {
    return `${providerLabel}: all ${result.skipped} discovered model(s) were already registered.`;
  }

  const parts = [`${providerLabel}: added ${result.created} model(s)`];
  if (result.skipped > 0) parts.push(`${result.skipped} already registered`);
  if (result.failed > 0) parts.push(`${result.failed} failed`);
  return `${parts.join(", ")}.`;
}

export async function syncLocalModels(
  existingModels: AIModel[],
  providerId: string,
  payloads: LocalModelCreatePayload[],
  onCreateModel: (data: LocalModelCreateRequest) => Promise<void>,
): Promise<LocalModelSyncResult> {
  const existingIds = new Set(
    existingModels.filter((model) => model.providerId === providerId).map((model) => model.modelId),
  );

  const result: LocalModelSyncResult = {
    created: 0,
    skipped: 0,
    failed: 0,
    createdNames: [],
  };

  for (const payload of payloads) {
    const modelId = String(payload.modelId ?? "");
    if (!modelId || existingIds.has(modelId)) {
      result.skipped++;
      continue;
    }

    try {
      await onCreateModel({ ...payload, providerId });
      result.created++;
      result.createdNames.push(String(payload.name ?? modelId));
      existingIds.add(modelId);
    } catch {
      result.failed++;
    }
  }

  return result;
}

/**
 * Reconcile one audited inventory through the admin create and patch APIs.
 * A metadata-only update to an existing chat model can count as both updated
 * and needing review. A failed write leaves earlier successful writes intact.
 * Preserve operator-managed fields. Only embeddings must leave the chat routing pool.
 */
export async function reconcileVllmModels(
  existing: AIModel[],
  providerId: string,
  discovered: VllmModel[],
  create: (data: LocalModelCreateRequest) => Promise<void>,
  patch: (id: string, changes: Partial<LocalModelCreatePayload>) => Promise<void>,
) {
  const registered = new Map(
    existing.filter((m) => m.providerId === providerId).map((m) => [m.modelId, m]),
  );
  const review: string[] = [];
  const failed: string[] = [];
  let added = 0,
    updated = 0,
    unchanged = 0;
  for (const model of discovered) {
    const caps = model.capabilities;
    const previous = registered.get(model.id);
    // A Hub outage must not prevent metadata updates for known chat entries.
    // Partial evidence cannot create an entry or change an existing model type.
    if (!caps) review.push(model.id);
    if (!caps && (!model.metadata || previous?.type !== "CHAT")) continue;
    try {
      if (!previous) {
        await create({ ...buildVllmModelCreatePayload(model), providerId });
        added++;
        continue;
      }
      const changes =
        caps?.type === "EMBEDDING" ? { ...caps, ...embeddingDefaults } : (caps ?? model.metadata!);

      if (
        Object.entries(changes).every(([key, value]) => previous[key as keyof AIModel] === value)
      ) {
        unchanged++;
        continue;
      }
      await patch(previous.id, changes);
      updated++;
    } catch {
      failed.push(model.id);
    }
  }
  const parts = [
    "vLLM: added " + added + " model(s)",
    updated + " updated",
    unchanged + " unchanged",
  ];
  if (review.length) parts.push("Needs review: " + review.join(", "));
  if (failed.length) parts.push("Failed: " + failed.join(", "));
  return parts.join(". ");
}
