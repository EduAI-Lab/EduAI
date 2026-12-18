import { describe, it, expect, vi } from "vitest";
import {
  buildOllamaModelCreatePayload,
  buildVllmModelCreatePayload,
  formatLocalModelSyncMessage,
  syncLocalModels,
  reconcileVllmModels,
} from "~/lib/ai/local-model-sync";
import type { AIModel } from "~/hooks/api/types";

const providerId = "p-ollama";

const existingModel: AIModel = {
  id: "m1",
  modelId: "llama3",
  name: "Llama3",
  description: "Existing",
  type: "CHAT",
  supportsImages: false,
  supportsTools: true,
  supportsStreaming: true,
  inputPricing: 0,
  outputPricing: 0,
  isActive: true,
  routerTier: null,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
  providerId,
  provider: {
    id: providerId,
    name: "ollama",
    displayName: "Ollama",
    description: "",
    requiresApiKey: false,
    isActive: true,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  },
};

describe("buildOllamaModelCreatePayload", () => {
  it("maps ollama model metadata into a create payload", () => {
    const payload = buildOllamaModelCreatePayload({
      name: "llava:latest",
      model: "llava:latest",
      size: 4_000_000_000,
      digest: "abc",
      modified_at: "2024-01-01",
      details: {},
    });

    expect(payload).toMatchObject({
      modelId: "llava:latest",
      supportsImages: true,
      supportsTools: true,
      inputPricing: 0,
      outputPricing: 0,
    });
    expect(payload.routerTier).toBeNull();
  });
});

describe("buildVllmModelCreatePayload", () => {
  it("maps vllm model id into a create payload", () => {
    const payload = buildVllmModelCreatePayload({
      id: "qwen2.5-7b-instruct",
      owned_by: "vllm",
    });

    expect(payload).toMatchObject({
      modelId: "qwen2.5-7b-instruct",
      name: "Qwen2.5 7b Instruct",
      supportsTools: false,
    });
    expect(payload.routerTier).toBeNull();
  });

  it("requires explicit tool evidence even for the managed Qwen3.8 alias", () => {
    const payload = buildVllmModelCreatePayload({ id: "qwen3.8-27b-instruct" });

    expect(payload).toMatchObject({
      modelId: "qwen3.8-27b-instruct",
      supportsTools: false,
      supportsImages: true,
    });
  });
});

describe("syncLocalModels", () => {
  it("creates only models that are not already registered", async () => {
    const onCreateModel = vi.fn().mockResolvedValue(undefined);

    const result = await syncLocalModels(
      [existingModel],
      providerId,
      [
        buildOllamaModelCreatePayload({
          name: "llama3",
          model: "llama3",
          size: 1,
          digest: "a",
          modified_at: "2024-01-01",
          details: {},
        }),
        buildOllamaModelCreatePayload({
          name: "mistral",
          model: "mistral",
          size: 1,
          digest: "b",
          modified_at: "2024-01-01",
          details: {},
        }),
      ],
      onCreateModel,
    );

    expect(result).toMatchObject({ created: 1, skipped: 1, failed: 0 });
    expect(onCreateModel).toHaveBeenCalledTimes(1);
    expect(onCreateModel).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "mistral", providerId }),
    );
  });
});

describe("formatLocalModelSyncMessage", () => {
  it("describes newly added models", () => {
    expect(
      formatLocalModelSyncMessage("Ollama", {
        created: 2,
        skipped: 1,
        failed: 0,
        createdNames: ["a", "b"],
      }),
    ).toBe("Ollama: added 2 model(s), 1 already registered.");
  });
});

// Only measured fields are writable by sync. Unknown models require an operator decision.
describe("verified fleet sync", () => {
  const caps = {
    type: "EMBEDDING" as const,
    supportsVideoInput: false,
    supportsImages: false,
    supportsStreaming: false,
  };
  it("corrects an existing embedding while leaving activation and prices alone", async () => {
    const patch = vi.fn();
    const result = await reconcileVllmModels(
      [
        {
          ...existingModel,
          supportsParallelTools: true,
          modelId: "mxbai-embed-large",
          isActive: false,
        },
      ],
      providerId,
      [{ id: "mxbai-embed-large", capabilities: caps }, { id: "custom" }],
      vi.fn(),
      patch,
    );
    expect(patch).toHaveBeenCalledExactlyOnceWith("m1", {
      ...caps,
      supportsParallelTools: false,
      supportsStructuredOutput: false,
      supportsReasoning: false,
      supportsAudioInput: false,
      supportsTools: false,
      routerTier: null,
    });
    expect(result).toContain("Needs review: custom");
  });
  it("creates an embedding without chat features and skips it on repeat sync", async () => {
    const create = vi.fn(),
      patch = vi.fn();
    const discovered = [{ id: "mxbai-embed-large", capabilities: caps }];
    await reconcileVllmModels([], providerId, discovered, create, patch);
    expect(create.mock.calls[0][0]).toMatchObject({
      ...caps,
      supportsParallelTools: false,
      supportsStructuredOutput: false,
      supportsReasoning: false,
      supportsAudioInput: false,
      supportsTools: false,
      routerTier: null,
    });
    await reconcileVllmModels(
      [{ ...existingModel, ...create.mock.calls[0][0] }],
      providerId,
      discovered,
      create,
      patch,
    );
    expect(create).toHaveBeenCalledOnce();
    expect(patch).not.toHaveBeenCalled();
  });
  // Sync writes models individually. A failed alias must not block the rest
  // of the fleet, and an inconclusive probe must not reclassify a saved row.
  it("reports failed writes separately from metadata-only updates", async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error("registration failed"));
    const patch = vi.fn();
    const result = await reconcileVllmModels(
      [existingModel],
      providerId,
      [
        { id: "unavailable", capabilities: caps },
        { id: existingModel.modelId, metadata: { supportsReasoning: true } },
      ],
      create,
      patch,
    );
    expect(patch).toHaveBeenCalledExactlyOnceWith(existingModel.id, { supportsReasoning: true });
    expect(result).toContain("1 updated");
    expect(result).toContain("Needs review: " + existingModel.modelId);
    expect(result).toContain("Failed: unavailable");
  });

  it("preserves chat tools and routing tiers", async () => {
    const patch = vi.fn();
    const chat = {
      ...caps,
      type: "CHAT" as const,
      supportsImages: true,
      supportsVideoInput: true,
      supportsStreaming: true,
    };
    await reconcileVllmModels(
      [{ ...existingModel, routerTier: "TIER_1" }],
      providerId,
      [{ id: "llama3", capabilities: chat }],
      vi.fn(),
      patch,
    );
    expect(patch).toHaveBeenCalledExactlyOnceWith("m1", chat);
  });
});
