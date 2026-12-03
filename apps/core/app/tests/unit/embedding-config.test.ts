import { describe, it, expect, afterEach } from "vitest";
import {
  DEFAULT_OLLAMA_EMBEDDING_MODEL,
  DEFAULT_OPENROUTER_OPENAI_MODEL,
  isAllowedEmbeddingModel,
  isEmbeddingIndexStale,
  isIndexProviderMismatch,
  parseEmbeddingSettingsUpdate,
  resolveEffectiveEmbeddingSettings,
  resolveEnvEmbeddingProvider,
  validateEmbeddingSettingsUpdate,
} from "~/lib/ai/embedding-config";

describe("resolveEffectiveEmbeddingSettings", () => {
  const originalProvider = process.env.EMBEDDING_PROVIDER;
  const originalModel = process.env.OLLAMA_EMBEDDING_MODEL;
  const originalVllmModel = process.env.VLLM_EMBEDDING_MODEL;

  afterEach(() => {
    if (originalProvider === undefined) delete process.env.EMBEDDING_PROVIDER;
    else process.env.EMBEDDING_PROVIDER = originalProvider;
    if (originalModel === undefined) delete process.env.OLLAMA_EMBEDDING_MODEL;
    else process.env.OLLAMA_EMBEDDING_MODEL = originalModel;
    if (originalVllmModel === undefined) delete process.env.VLLM_EMBEDDING_MODEL;
    else process.env.VLLM_EMBEDDING_MODEL = originalVllmModel;
  });

  it("uses server env when course overrides are null", () => {
    process.env.EMBEDDING_PROVIDER = "local";
    process.env.OLLAMA_EMBEDDING_MODEL = "mxbai-embed-large";

    const effective = resolveEffectiveEmbeddingSettings(
      {
        embeddingProvider: null,
        embeddingModel: null,
        embeddedWithProvider: null,
        embeddedWithModel: null,
        lastEmbeddedAt: null,
      },
      true,
    );

    expect(effective.provider).toBe("local");
    expect(effective.model).toBe(DEFAULT_OLLAMA_EMBEDDING_MODEL);
    expect(effective.wantsLocal).toBe(true);
    expect(effective.source.provider).toBe("env");
  });

  it("prefers course provider and model over env", () => {
    process.env.EMBEDDING_PROVIDER = "local";

    const effective = resolveEffectiveEmbeddingSettings(
      {
        embeddingProvider: "cloud",
        embeddingModel: DEFAULT_OPENROUTER_OPENAI_MODEL,
        embeddedWithProvider: null,
        embeddedWithModel: null,
        lastEmbeddedAt: null,
      },
      true,
    );

    expect(effective.provider).toBe("cloud");
    expect(effective.model).toBe(DEFAULT_OPENROUTER_OPENAI_MODEL);
    expect(effective.wantsLocal).toBe(false);
    expect(effective.source.provider).toBe("course");
    expect(effective.source.model).toBe("course");
  });

  it("prefers the CMPS OpenAI-compatible embedding model env var", () => {
    process.env.EMBEDDING_PROVIDER = "local";
    process.env.VLLM_EMBEDDING_MODEL = "mxbai-embed-large";
    process.env.OLLAMA_EMBEDDING_MODEL = "ollama-only-model";

    const effective = resolveEffectiveEmbeddingSettings(null, true);

    expect(effective.provider).toBe("local");
    expect(effective.model).toBe("mxbai-embed-large");
  });

  it("defaults to local when EMBEDDING_PROVIDER is unset", () => {
    delete process.env.EMBEDDING_PROVIDER;
    const effective = resolveEffectiveEmbeddingSettings(null, true);
    expect(effective.provider).toBe("local");
    expect(effective.cloudBlocked).toBeUndefined();
  });

  it("resolves a cloud course to the local model when cloud providers are off", () => {
    process.env.EMBEDDING_PROVIDER = "local";
    delete process.env.VLLM_EMBEDDING_MODEL;
    delete process.env.OLLAMA_EMBEDDING_MODEL;

    const effective = resolveEffectiveEmbeddingSettings(
      {
        embeddingProvider: "cloud",
        embeddingModel: DEFAULT_OPENROUTER_OPENAI_MODEL,
        embeddedWithProvider: null,
        embeddedWithModel: null,
        lastEmbeddedAt: null,
      },
      false,
    );

    expect(effective).toMatchObject({
      provider: "local",
      model: DEFAULT_OLLAMA_EMBEDDING_MODEL,
      wantsLocal: true,
      cloudBlocked: true,
      source: { provider: "course", model: "env" },
    });
  });

  it("resolves an env cloud default to local when cloud providers are off", () => {
    process.env.EMBEDDING_PROVIDER = "cloud";
    const effective = resolveEffectiveEmbeddingSettings(null, false);
    expect(effective.provider).toBe("local");
    expect(effective.cloudBlocked).toBe(true);
  });
});

describe("isIndexProviderMismatch", () => {
  const course = (embeddingProvider: string | null, embeddedWithProvider: string | null) => ({
    embeddingProvider,
    embeddingModel: null,
    embeddedWithProvider,
    embeddedWithModel: embeddedWithProvider ? "some-model" : null,
    lastEmbeddedAt: null,
  });
  const originalProvider = process.env.EMBEDDING_PROVIDER;

  afterEach(() => {
    if (originalProvider === undefined) delete process.env.EMBEDDING_PROVIDER;
    else process.env.EMBEDDING_PROVIDER = originalProvider;
  });

  function mismatched(c: ReturnType<typeof course>, cloudAllowed: boolean) {
    return isIndexProviderMismatch(c, resolveEffectiveEmbeddingSettings(c, cloudAllowed));
  }

  it("matches a cloud index while cloud is on and queries use cloud", () => {
    expect(mismatched(course("cloud", "cloud"), true)).toBe(false);
  });

  it("flags a cloud index while cloud is off", () => {
    expect(mismatched(course(null, "cloud"), false)).toBe(true);
    expect(mismatched(course("local", "cloud"), false)).toBe(true);
  });

  it("flags a cloud index while cloud is on but the env default is local", () => {
    process.env.EMBEDDING_PROVIDER = "local";
    expect(mismatched(course(null, "cloud"), true)).toBe(true);
  });

  it("flags a local index once the course asks for cloud and cloud is on", () => {
    expect(mismatched(course("cloud", "local"), true)).toBe(true);
  });

  it("does not flag a local index that queries still use", () => {
    expect(mismatched(course("cloud", "local"), false)).toBe(false);
    expect(mismatched(course(null, "local"), false)).toBe(false);
  });

  it("assumes an unrecorded index matches the requested provider", () => {
    process.env.EMBEDDING_PROVIDER = "local";
    expect(mismatched(course("cloud", null), false)).toBe(true);
    expect(mismatched(course(null, null), false)).toBe(false);
    process.env.EMBEDDING_PROVIDER = "cloud";
    expect(mismatched(course(null, null), false)).toBe(true);
    expect(mismatched(course(null, null), true)).toBe(false);
  });
});

describe("isEmbeddingIndexStale", () => {
  it("returns false when nothing was indexed yet", () => {
    const effective = resolveEffectiveEmbeddingSettings(
      {
        embeddingProvider: "local",
        embeddingModel: DEFAULT_OLLAMA_EMBEDDING_MODEL,
        embeddedWithProvider: null,
        embeddedWithModel: null,
        lastEmbeddedAt: null,
      },
      true,
    );

    expect(
      isEmbeddingIndexStale(
        {
          embeddingProvider: "local",
          embeddingModel: DEFAULT_OLLAMA_EMBEDDING_MODEL,
          embeddedWithProvider: null,
          embeddedWithModel: null,
          lastEmbeddedAt: null,
        },
        effective,
      ),
    ).toBe(false);
  });

  it("returns true when indexed model differs from effective settings", () => {
    const course = {
      embeddingProvider: "local",
      embeddingModel: DEFAULT_OLLAMA_EMBEDDING_MODEL,
      embeddedWithProvider: "cloud",
      embeddedWithModel: DEFAULT_OPENROUTER_OPENAI_MODEL,
      lastEmbeddedAt: new Date(),
    };
    const effective = resolveEffectiveEmbeddingSettings(course, true);
    expect(isEmbeddingIndexStale(course, effective)).toBe(true);
  });
});

describe("parseEmbeddingSettingsUpdate", () => {
  it("accepts partial provider updates", () => {
    const parsed = parseEmbeddingSettingsUpdate({ embeddingProvider: "cloud" });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toEqual({ embeddingProvider: "cloud" });
    }
  });

  it("rejects unknown providers", () => {
    const parsed = parseEmbeddingSettingsUpdate({ embeddingProvider: "gemini" });
    expect(parsed.ok).toBe(false);
  });
});

describe("validateEmbeddingSettingsUpdate", () => {
  const base = {
    embeddingProvider: null,
    embeddingModel: null,
    embeddedWithProvider: null,
    embeddedWithModel: null,
    lastEmbeddedAt: null,
  };

  it("rejects disallowed models for the provider", () => {
    const result = validateEmbeddingSettingsUpdate(
      base,
      {
        embeddingProvider: "local",
        embeddingModel: "bad-model",
      },
      true,
    );
    expect(result.ok).toBe(false);
  });

  it("accepts allowed local models", () => {
    const result = validateEmbeddingSettingsUpdate(
      base,
      {
        embeddingProvider: "local",
        embeddingModel: DEFAULT_OLLAMA_EMBEDDING_MODEL,
      },
      true,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(isAllowedEmbeddingModel("local", result.value.embeddingModel!)).toBe(true);
    }
  });

  it("refuses switching a course to cloud while cloud providers are off", () => {
    const result = validateEmbeddingSettingsUpdate(base, { embeddingProvider: "cloud" }, false);
    expect(result).toEqual({
      ok: false,
      error: "Cloud embedding providers are turned off by your administrator",
    });
  });

  it("lets a course resubmit its existing cloud value while cloud providers are off", () => {
    const result = validateEmbeddingSettingsUpdate(
      { ...base, embeddingProvider: "cloud" },
      { embeddingProvider: "cloud", embeddingModel: null },
      false,
    );
    expect(result.ok).toBe(true);
  });
});

describe("resolveEnvEmbeddingProvider", () => {
  const original = process.env.EMBEDDING_PROVIDER;

  afterEach(() => {
    if (original === undefined) delete process.env.EMBEDDING_PROVIDER;
    else process.env.EMBEDDING_PROVIDER = original;
  });

  it("maps ollama alias to local", () => {
    process.env.EMBEDDING_PROVIDER = "ollama";
    expect(resolveEnvEmbeddingProvider()).toBe("local");
  });

  it("defaults to local when unset or unrecognised, cloud only when asked", () => {
    delete process.env.EMBEDDING_PROVIDER;
    expect(resolveEnvEmbeddingProvider()).toBe("local");
    process.env.EMBEDDING_PROVIDER = "openai";
    expect(resolveEnvEmbeddingProvider()).toBe("local");
    process.env.EMBEDDING_PROVIDER = "cloud";
    expect(resolveEnvEmbeddingProvider()).toBe("cloud");
  });
});
