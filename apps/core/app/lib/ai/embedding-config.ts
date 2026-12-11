/** Shared embedding options for per-course settings (see docs/core/developer/architecture/rag-ai/embeddings.md). */

import { jsonObjectSchema } from "~/lib/json-value";
import type { JsonValue } from "~/lib/json-value";
import { asText } from "~/lib/json-value";

export type EmbeddingProviderSetting = "local" | "ollama" | "cloud";

export type CourseEmbeddingFields = {
  embeddingProvider: string | null;
  embeddingModel: string | null;
  embeddedWithProvider: string | null;
  embeddedWithModel: string | null;
  lastEmbeddedAt: Date | null;
};

export type EffectiveEmbeddingSettings = {
  provider: EmbeddingProviderSetting;
  model: string;
  wantsLocal: boolean;
  source: { provider: "course" | "env"; model: "course" | "env" };
  /** Cloud was requested but cloud providers are off (#2275), so this resolved to local. */
  cloudBlocked?: boolean;
};

export const DEFAULT_OLLAMA_EMBEDDING_MODEL = "mxbai-embed-large";
export const DEFAULT_OPENROUTER_OPENAI_MODEL = "openai/text-embedding-3-small";
export const DEFAULT_OPENAI_EMBEDDING_MODEL = "text-embedding-3-small";

export const ALLOWED_LOCAL_EMBEDDING_MODELS = [
  { id: DEFAULT_OLLAMA_EMBEDDING_MODEL, label: "mxbai-embed-large (UBC-hosted)" },
] as const;

export const ALLOWED_CLOUD_EMBEDDING_MODELS = [
  {
    id: DEFAULT_OPENROUTER_OPENAI_MODEL,
    label: "text-embedding-3-small via OpenRouter",
  },
  {
    id: DEFAULT_OPENAI_EMBEDDING_MODEL,
    label: "text-embedding-3-small (OpenAI direct)",
  },
] as const;

const LOCAL_PROVIDER_ALIASES = new Set(["local", "ollama"]);

export function normalizeEmbeddingProvider(
  value: string | null | undefined,
): EmbeddingProviderSetting | null {
  if (value == null || value.trim() === "") return null;
  const normalized = value.trim().toLowerCase();
  if (LOCAL_PROVIDER_ALIASES.has(normalized)) return "local";
  if (normalized === "cloud") return "cloud";
  return null;
}

export function resolveEnvEmbeddingProvider(): EmbeddingProviderSetting {
  return normalizeEmbeddingProvider(process.env.EMBEDDING_PROVIDER) === "cloud" ? "cloud" : "local";
}

export function resolveEnvEmbeddingModel(provider: EmbeddingProviderSetting): string {
  if (provider === "local") {
    return (
      process.env.VLLM_EMBEDDING_MODEL?.trim() ||
      process.env.OLLAMA_EMBEDDING_MODEL?.trim() ||
      DEFAULT_OLLAMA_EMBEDDING_MODEL
    );
  }
  return process.env.OPENROUTER_EMBEDDING_MODEL?.trim() || DEFAULT_OPENROUTER_OPENAI_MODEL;
}

/** `cloudAllowed` is the `ai.cloudProvidersEnabled` policy; when false, cloud resolves to local. */
export function resolveEffectiveEmbeddingSettings(
  course: CourseEmbeddingFields | null | undefined,
  cloudAllowed: boolean,
): EffectiveEmbeddingSettings {
  const courseProvider = normalizeEmbeddingProvider(course?.embeddingProvider);
  const requested = courseProvider ?? resolveEnvEmbeddingProvider();
  const cloudBlocked = requested === "cloud" && !cloudAllowed;
  const provider = cloudBlocked ? "local" : requested;

  const envModel = resolveEnvEmbeddingModel(provider);
  const courseModel = cloudBlocked ? null : course?.embeddingModel?.trim() || null;
  const model = courseModel || envModel;

  const settings: EffectiveEmbeddingSettings = {
    provider,
    model,
    wantsLocal: provider === "local",
    source: {
      provider: courseProvider ? "course" : "env",
      model: courseModel ? "course" : "env",
    },
  };
  if (cloudBlocked) settings.cloudBlocked = true;
  return settings;
}

/**
 * True when the course was indexed by a different provider than queries now use, so a query
 * vector would not match it. An index with no recorded provider is assumed to match what was
 * requested.
 */
export function isIndexProviderMismatch(
  course: CourseEmbeddingFields | null | undefined,
  effective: EffectiveEmbeddingSettings,
): boolean {
  const indexed = normalizeEmbeddingProvider(course?.embeddedWithProvider);
  if (indexed) return indexed !== effective.provider;
  return effective.cloudBlocked === true;
}

export function isAllowedEmbeddingModel(
  provider: EmbeddingProviderSetting,
  model: string,
): boolean {
  const allowed =
    provider === "local" ? ALLOWED_LOCAL_EMBEDDING_MODELS : ALLOWED_CLOUD_EMBEDDING_MODELS;
  return allowed.some((entry) => entry.id === model);
}

export function isEmbeddingIndexStale(
  course: CourseEmbeddingFields,
  effective: EffectiveEmbeddingSettings,
): boolean {
  if (!course.embeddedWithModel && !course.embeddedWithProvider) {
    return false;
  }
  const indexedProvider =
    normalizeEmbeddingProvider(course.embeddedWithProvider) ?? course.embeddedWithProvider;
  return indexedProvider !== effective.provider || course.embeddedWithModel !== effective.model;
}

export type EmbeddingSettingsUpdate = {
  embeddingProvider: string | null;
  embeddingModel: string | null;
};

export function parseEmbeddingSettingsUpdate(
  body: JsonValue,
): { ok: true; value: Partial<EmbeddingSettingsUpdate> } | { ok: false; error: string } {
  const record = jsonObjectSchema.safeParse(body);
  if (!record.success) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const hasProvider = "embeddingProvider" in record.data;
  const hasModel = "embeddingModel" in record.data;

  if (!hasProvider && !hasModel) {
    return { ok: false, error: "Provide embeddingProvider and/or embeddingModel" };
  }

  const value: Partial<EmbeddingSettingsUpdate> = {};

  if (hasProvider) {
    const raw = record.data.embeddingProvider;
    const rawProvider = asText(raw);
    if (raw === null || raw === "") {
      value.embeddingProvider = null;
    } else if (rawProvider !== null) {
      if (normalizeEmbeddingProvider(rawProvider) == null) {
        return {
          ok: false,
          error: "embeddingProvider must be local, ollama, cloud, or null",
        };
      }
      const provider = rawProvider.trim().toLowerCase();
      value.embeddingProvider = provider === "ollama" ? "local" : provider;
    } else {
      return { ok: false, error: "embeddingProvider must be a string or null" };
    }
  }

  if (hasModel) {
    const raw = record.data.embeddingModel;
    const rawModel = asText(raw);
    if (raw === null || raw === "") {
      value.embeddingModel = null;
    } else if (rawModel !== null) {
      value.embeddingModel = rawModel.trim();
    } else {
      return { ok: false, error: "embeddingModel must be a string or null" };
    }
  }

  return { ok: true, value };
}

export function validateEmbeddingSettingsUpdate(
  current: CourseEmbeddingFields,
  update: Partial<EmbeddingSettingsUpdate>,
  cloudAllowed: boolean,
): { ok: true; value: EmbeddingSettingsUpdate } | { ok: false; error: string } {
  const nextProvider =
    update.embeddingProvider !== undefined ? update.embeddingProvider : current.embeddingProvider;
  const nextModel =
    update.embeddingModel !== undefined ? update.embeddingModel : current.embeddingModel;

  // Resubmitting a course's existing cloud value is allowed; switching to cloud is not.
  if (
    !cloudAllowed &&
    normalizeEmbeddingProvider(nextProvider) === "cloud" &&
    normalizeEmbeddingProvider(current.embeddingProvider) !== "cloud"
  ) {
    return { ok: false, error: "Cloud embedding providers are turned off by your administrator" };
  }

  const effective = resolveEffectiveEmbeddingSettings(
    { ...current, embeddingProvider: nextProvider, embeddingModel: nextModel },
    // Validate the model against the provider actually saved, not the blocked fallback.
    true,
  );

  if (nextModel && !isAllowedEmbeddingModel(effective.provider, nextModel)) {
    return {
      ok: false,
      error: `Model "${nextModel}" is not allowed for provider "${effective.provider}"`,
    };
  }

  return {
    ok: true,
    value: {
      embeddingProvider: nextProvider,
      embeddingModel: nextModel,
    },
  };
}
