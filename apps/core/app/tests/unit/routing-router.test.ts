import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  matchPhase1Rules: vi.fn(),
  pickModelForSpec: vi.fn(),
  isActiveChatModel: vi.fn(),
  predictTierKnn: vi.fn(),
  classifyPromptForTier: vi.fn(),
  tierFromLlmClassification: vi.fn(),
}));

vi.mock("~/lib/ai/routing/rules", async (importOriginal) => ({
  isWebLookupPrompt: (await importOriginal<typeof import("~/lib/ai/routing/rules")>())
    .isWebLookupPrompt,
  matchPhase1Rules: mocks.matchPhase1Rules,
}));

vi.mock("~/lib/ai/routing/tiers", () => ({
  pickModelForSpec: mocks.pickModelForSpec,
  isActiveChatModel: mocks.isActiveChatModel,
}));

vi.mock("~/lib/ai/routing/knn", () => ({
  predictTierKnn: mocks.predictTierKnn,
}));

vi.mock("~/lib/ai/routing/llm-classifier", () => ({
  classifyPromptForTier: mocks.classifyPromptForTier,
  tierFromLlmClassification: mocks.tierFromLlmClassification,
}));

vi.mock("~/lib/ai/routing/local-vllm", () => ({
  isLocalVllmRouting: () => false,
  normalizePickForLocalVllm: <T>(pick: T) => pick,
}));

import {
  resolveRoutedModel,
  resolveRoutedModelHybrid,
  resolveRoutedModelKnn,
  resolveRoutedModelLlm,
  resolveRoutedModelRules,
} from "~/lib/ai/routing/router";

const imageContext = { courseId: null, imagesPresent: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.matchPhase1Rules.mockReturnValue({
    rule: "rule6_default_tier_1_energy",
    pick: { kind: "exactTier", tier: 1, tieBreak: "energy" },
  });
  mocks.pickModelForSpec.mockImplementation(async (pick) => ({
    registryId: "vllm:qwen3.5-7b",
    tier: pick.kind === "exactTier" ? pick.tier : pick.minTier,
    routerTier: "TIER_1",
    estEnergyJoulesPerToken: 1,
    averageCarbonGramsPerToken: 1,
    supportsImages: true,
    supportsTools: true,
  }));
  mocks.predictTierKnn.mockResolvedValue({
    tier: 3,
    confidence: 0.9,
    neighbors: [],
    exemplarCount: 1,
  });
  mocks.classifyPromptForTier.mockResolvedValue({
    task: "chat",
    complexity: "high",
    confidence: 90, // llmRouteSchema is 0-100, not a 0-1 probability
  });
  mocks.tierFromLlmClassification.mockReturnValue(3);
});

describe("Auto never answers with the small 2B/tier-1 model (#2200)", () => {
  const textContext = { courseId: null, imagesPresent: false };

  it("raises a rules-mode tier-1 pick (the default rule) to tier 3 and flags it in telemetry", async () => {
    // beforeEach already wires matchPhase1Rules to rule6_default_tier_1_energy.
    const decision = await resolveRoutedModelRules("explain recursion", textContext);

    expect(decision.tier).toBe(3);
    expect(mocks.pickModelForSpec).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "exactTier", tier: 3 }),
    );
    expect(decision.features).toMatchObject({
      rule: "rule6_default_tier_1_energy",
      smallTierAnswerClamped: true,
    });
  });

  it("leaves an existing tier-3 escalation pick untouched", async () => {
    mocks.matchPhase1Rules.mockReturnValue({
      rule: "rule2b_debug_tier_3",
      pick: { kind: "exactTier", tier: 3, tieBreak: "carbon" },
    });

    const decision = await resolveRoutedModelRules("why does my loop crash", textContext);

    expect(decision.tier).toBe(3);
    expect(decision.features).toMatchObject({ smallTierAnswerClamped: false });
  });

  it("raises a kNN tier-1 vote to tier 3", async () => {
    mocks.predictTierKnn.mockResolvedValue({
      tier: 1,
      confidence: 0.9,
      neighbors: [],
      exemplarCount: 1,
    });

    const decision = await resolveRoutedModelKnn("what is a variable", textContext);

    expect(decision.tier).toBe(3);
    expect(decision.features).toMatchObject({ smallTierAnswerClamped: true });
  });

  it("raises the LLM classifier's small-tier verdict to tier 3 (the 2B stays a router, not an answerer)", async () => {
    mocks.tierFromLlmClassification.mockReturnValue(1);

    const decision = await resolveRoutedModelLlm("what is a variable", textContext);

    expect(decision.tier).toBe(3);
    expect(decision.features).toMatchObject({
      rule: "llm_classifier",
      smallTierAnswerClamped: true,
    });
  });
});

describe("image inputs after retiring the dedicated image-routing rule (capability constraint still enforced centrally)", () => {
  it("lets kNN choose the tier for image inputs", async () => {
    const decision = await resolveRoutedModelKnn("describe this image", imageContext);

    expect(mocks.predictTierKnn).toHaveBeenCalledWith("describe this image");
    expect(decision.tier).toBe(3);
    expect(decision.features).toMatchObject({
      rule: "knn_tier_vote",
      pickSource: "knn",
      imagesPresent: true,
    });
  });

  it("lets confident hybrid routing choose the kNN tier for image inputs", async () => {
    const decision = await resolveRoutedModelHybrid("describe this image", imageContext);

    expect(mocks.predictTierKnn).toHaveBeenCalledWith("describe this image");
    expect(decision.tier).toBe(3);
    expect(decision.features).toMatchObject({
      rule: "hybrid_knn_tier",
      pickSource: "knn",
      imagesPresent: true,
    });
  });

  it("passes image context to the classifier without overriding its tier", async () => {
    const decision = await resolveRoutedModelLlm("describe this image", imageContext);

    expect(mocks.classifyPromptForTier).toHaveBeenCalledWith("describe this image", imageContext);
    expect(decision.tier).toBe(3);
    expect(decision.features).toMatchObject({
      rule: "llm_classifier",
      pickSource: "llm",
      imagesPresent: true,
    });
  });

  it("passes RAG signals through to tierFromLlmClassification so it can de-escalate on strong retrieval", async () => {
    const ragContext = {
      courseId: "course-1",
      imagesPresent: false,
      ragTopSimilarity: 0.87,
      ragChunkCount: 3,
    };

    await resolveRoutedModelLlm("compare X and Y from the notes", ragContext);

    expect(mocks.tierFromLlmClassification).toHaveBeenCalledWith(expect.anything(), {
      ragTopSimilarity: 0.87,
      ragChunkCount: 3,
    });
  });

  it("requires supportsImages on every pick attempt (including the fallback) for image inputs, and never silently lands on a non-image-capable model", async () => {
    mocks.pickModelForSpec.mockImplementation(async (pick) => {
      // Simulate a pool where nothing in reach supports images (the seeded
      // local vLLM tiers default to supportsImages: false, per
      // prisma/seed.ts) — every pick attempt must ask for requireImages
      // and get refused rather than silently returning a text-only model.
      if (!pick.requireImages) {
        return {
          registryId: "vllm:qwen3.5-7b",
          tier: pick.kind === "exactTier" ? pick.tier : pick.minTier,
          routerTier: "TIER_1",
          estEnergyJoulesPerToken: 1,
          averageCarbonGramsPerToken: 1,
          supportsImages: false,
          supportsTools: true,
        };
      }
      return null;
    });

    await expect(resolveRoutedModelKnn("describe this image", imageContext)).rejects.toThrow(
      /image-capable model/i,
    );

    for (const call of mocks.pickModelForSpec.mock.calls) {
      expect(call[0]).toMatchObject({ requireImages: true });
    }
  });

  it("does not require supportsImages when no image is present", async () => {
    const decision = await resolveRoutedModelKnn("describe this text", {
      courseId: null,
      imagesPresent: false,
    });

    expect(decision.tier).toBe(3);
    for (const call of mocks.pickModelForSpec.mock.calls) {
      expect(call[0].requireImages).toBeFalsy();
    }
  });
});

describe("Assist Auto routing", () => {
  it("pins non-image Assist Auto to the cmps02 27B model", async () => {
    const decision = await resolveRoutedModel("explain photosynthesis", {
      courseId: "course-1",
      imagesPresent: false,
      adhdAssist: true,
    });

    expect(decision.modelId).toBe("vllm:qwen3.8-27b-instruct");
    expect(decision.features).toMatchObject({
      rule: "assist_auto_retained_model",
      assistAutoPinned: true,
    });
    expect(mocks.matchPhase1Rules).not.toHaveBeenCalled();
    expect(mocks.pickModelForSpec).not.toHaveBeenCalled();
  });

  it("does not pin image Assist Auto away from image-capable routing", async () => {
    const decision = await resolveRoutedModel("describe this image", {
      courseId: null,
      imagesPresent: true,
      adhdAssist: true,
    });

    expect(decision.features).not.toMatchObject({ assistAutoPinned: true });
    expect(mocks.matchPhase1Rules).toHaveBeenCalled();
  });
});

describe("Coding questions in course chat (#2238)", () => {
  const coding = "Write a Java program that prints the numbers 1 to 10";
  const courseContext = { courseId: "course-1", imagesPresent: false };

  beforeEach(() => {
    vi.stubEnv("CODING_AUTO_MODEL", "vllm:qwen3.8-27b-instruct");
    mocks.isActiveChatModel.mockResolvedValue(true);
    return () => vi.unstubAllEnvs();
  });

  it("pins a coding question to CODING_AUTO_MODEL", async () => {
    const decision = await resolveRoutedModel(coding, courseContext);

    expect(decision.modelId).toBe("vllm:qwen3.8-27b-instruct");
    expect(decision.features).toMatchObject({
      routerVersion: "v1-coding-pinned",
      rule: "coding_auto_pinned",
      codingAutoPinned: true,
    });
    expect(mocks.isActiveChatModel).toHaveBeenCalledWith("vllm:qwen3.8-27b-instruct");
    expect(mocks.pickModelForSpec).not.toHaveBeenCalled();
  });

  it("routes normally when CODING_AUTO_MODEL is unset", async () => {
    vi.stubEnv("CODING_AUTO_MODEL", "");
    const decision = await resolveRoutedModel(coding, courseContext);

    expect(decision.features).not.toMatchObject({ codingAutoPinned: true });
    expect(mocks.matchPhase1Rules).toHaveBeenCalled();
    expect(mocks.isActiveChatModel).not.toHaveBeenCalled();
  });

  it("falls back to normal routing when the coding model is inactive", async () => {
    mocks.isActiveChatModel.mockResolvedValue(false);
    const decision = await resolveRoutedModel(coding, courseContext);

    expect(decision.features).not.toMatchObject({ codingAutoPinned: true });
    expect(mocks.matchPhase1Rules).toHaveBeenCalled();
  });

  it.each([
    ["a non-coding question", "What is polymorphism in Java?", courseContext],
    ["a chat outside a course", coding, { courseId: null, imagesPresent: false }],
    ["a message with images", coding, { courseId: "course-1", imagesPresent: true }],
  ])("does not pin %s", async (_label, prompt, context) => {
    const decision = await resolveRoutedModel(prompt, context);

    expect(decision.features).not.toMatchObject({ codingAutoPinned: true });
  });

  it("leaves a web-search request with code to the tool-capable rules", async () => {
    const webCoding =
      "search the web for why my code throws NullPointerException: ```java\nint[] a = new int[5];\na[5] = 1;\n```";
    const decision = await resolveRoutedModel(webCoding, courseContext);

    expect(decision.features).not.toMatchObject({ codingAutoPinned: true });
    expect(mocks.matchPhase1Rules).toHaveBeenCalled();
  });

  it("still pins a web-search coding request when tools can't run", async () => {
    const webCoding = "search the web for why this throws: ```java\nint[] a = new int[5];\n```";
    const decision = await resolveRoutedModel(webCoding, {
      ...courseContext,
      toolsEffectivelyAvailable: false,
    });

    expect(decision.features).toMatchObject({ codingAutoPinned: true });
  });

  it("falls back to normal routing when the coding-model lookup fails", async () => {
    mocks.isActiveChatModel.mockRejectedValue(new Error("db down"));
    const decision = await resolveRoutedModel(coding, courseContext);

    expect(decision.features).not.toMatchObject({ codingAutoPinned: true });
    expect(mocks.matchPhase1Rules).toHaveBeenCalled();
  });

  it("leaves Assist Auto on its own pinned model", async () => {
    const decision = await resolveRoutedModel(coding, { ...courseContext, adhdAssist: true });

    expect(decision.features).toMatchObject({ rule: "assist_auto_retained_model" });
    expect(mocks.isActiveChatModel).not.toHaveBeenCalled();
  });
});

describe("requireTools is preserved through the fallback pick (#1403 review)", () => {
  const toolsContext = { courseId: null, imagesPresent: false };

  it("carries requireTools into the fallback exactTier pick when the primary minTier pick fails", async () => {
    mocks.matchPhase1Rules.mockReturnValue({
      rule: "rule2_web_lookup_tools_tier_3",
      pick: {
        kind: "minTier",
        minTier: 3,
        requireTools: true,
        tieBreak: "carbon",
      },
    });

    mocks.pickModelForSpec.mockImplementation(async (pick) => {
      // Primary minTier pick (requireTools: true) fails — nothing tool-capable at
      // tier >= 3. The fallback exactTier attempt must still ask for requireTools
      // rather than silently accepting a tool-less model.
      if (pick.kind === "minTier") return null;
      if (pick.requireTools) return null;
      return {
        registryId: "vllm:qwen3.5-32b",
        tier: pick.tier,
        routerTier: "TIER_1",
        estEnergyJoulesPerToken: 1,
        averageCarbonGramsPerToken: 1,
        supportsImages: false,
        supportsTools: false,
      };
    });

    await expect(resolveRoutedModelRules("search the web please", toolsContext)).rejects.toThrow(
      /no active model/i,
    );

    // Every fallback attempt must have asked for requireTools: true — never
    // silently drop back to a tool-less tier.
    const fallbackCalls = mocks.pickModelForSpec.mock.calls.filter(
      ([pick]) => pick.kind === "exactTier",
    );
    expect(fallbackCalls.length).toBeGreaterThan(0);
    for (const [pick] of fallbackCalls) {
      expect(pick).toMatchObject({ requireTools: true });
    }
  });

  it("fallback succeeds with a tool-capable model when one exists at the fallback tier", async () => {
    mocks.matchPhase1Rules.mockReturnValue({
      rule: "rule2_web_lookup_tools_tier_3",
      pick: {
        kind: "minTier",
        minTier: 3,
        requireTools: true,
        tieBreak: "carbon",
      },
    });

    mocks.pickModelForSpec.mockImplementation(async (pick) => {
      if (pick.kind === "minTier") return null;
      if (pick.requireTools) {
        return {
          registryId: "vllm:qwen3.5-32b",
          tier: pick.tier,
          routerTier: "TIER_1",
          estEnergyJoulesPerToken: 1,
          averageCarbonGramsPerToken: 1,
          supportsImages: false,
          supportsTools: true,
        };
      }
      return null;
    });

    const decision = await resolveRoutedModelRules("search the web please", toolsContext);
    expect(decision.modelId).toBe("vllm:qwen3.5-32b");
    expect(decision.features.fallbackUsed).toBe(true);
  });

  it("does not require tools on the fallback when the primary pick didn't request them", async () => {
    mocks.matchPhase1Rules.mockReturnValue({
      rule: "rule6_default_tier_1_energy",
      pick: { kind: "exactTier", tier: 1, tieBreak: "energy" },
    });

    mocks.pickModelForSpec.mockResolvedValueOnce(null).mockResolvedValueOnce({
      registryId: "vllm:qwen3.5-7b",
      tier: 2,
      routerTier: "TIER_2",
      estEnergyJoulesPerToken: 1,
      averageCarbonGramsPerToken: 1,
      supportsImages: false,
      supportsTools: false,
    });

    const decision = await resolveRoutedModelRules("explain recursion", toolsContext);
    expect(decision.modelId).toBe("vllm:qwen3.5-7b");

    const fallbackCall = mocks.pickModelForSpec.mock.calls[1][0];
    expect(fallbackCall.requireTools).toBeUndefined();
  });
});
