// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  systemConfig: { findMany: vi.fn(), upsert: vi.fn() },
}));

vi.mock("~/lib/prisma.server", () => ({ default: prismaMock }));

import { POLICY_FLAGS, getPolicy, invalidatePolicyCache } from "~/lib/policy.server";
import { isCloudModelIdentifier, isCloudProvider } from "~/lib/ai/provider-types";
import {
  areCloudProvidersEnabled,
  filterCloudModels,
  getCloudServiceStatus,
  isModelBlockedByCloudPolicy,
} from "~/lib/ai/cloud-providers.server";

function persistCloudPolicy(value: boolean | null) {
  prismaMock.systemConfig.findMany.mockResolvedValue(
    value === null ? [] : [{ key: "policy.ai.cloudProvidersEnabled", value: String(value) }],
  );
}

describe("cloud provider classification", () => {
  it("treats only vLLM and Ollama as local", () => {
    expect(isCloudProvider("vllm")).toBe(false);
    expect(isCloudProvider("ollama")).toBe(false);
    for (const provider of ["openai", "google", "opencode", "bedrock"]) {
      expect(isCloudProvider(provider)).toBe(true);
    }
  });

  it("classifies provider:model identifiers and ignores Auto modes", () => {
    expect(isCloudModelIdentifier("google:gemini-2.5-flash")).toBe(true);
    expect(isCloudModelIdentifier("bedrock:meta.llama3-70b-instruct-v1:0")).toBe(true);
    expect(isCloudModelIdentifier("vllm:qwen3.5-2b-instruct")).toBe(false);
    expect(isCloudModelIdentifier("auto")).toBe(false);
    expect(isCloudModelIdentifier("auto-llm")).toBe(false);
  });
});

describe("cloud provider policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidatePolicyCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is off by default, including for installs with no persisted row", async () => {
    expect(POLICY_FLAGS["ai.cloudProvidersEnabled"].default).toBe(false);
    persistCloudPolicy(null);
    expect(await getPolicy("ai.cloudProvidersEnabled")).toBe(false);
    expect(await areCloudProvidersEnabled()).toBe(false);
  });

  it("blocks cloud models only while the switch is off", async () => {
    persistCloudPolicy(null);
    expect(await isModelBlockedByCloudPolicy("openai:gpt-4o-mini")).toBe(true);
    expect(await isModelBlockedByCloudPolicy("vllm:qwen3.5-2b-instruct")).toBe(false);

    invalidatePolicyCache();
    persistCloudPolicy(true);
    expect(await isModelBlockedByCloudPolicy("openai:gpt-4o-mini")).toBe(false);
  });

  it("filters cloud models out of a list while off", async () => {
    const models = [{ provider: "vllm" }, { provider: "google" }, { provider: "ollama" }];
    persistCloudPolicy(false);
    expect(await filterCloudModels(models, (m) => m.provider)).toEqual([
      { provider: "vllm" },
      { provider: "ollama" },
    ]);

    invalidatePolicyCache();
    persistCloudPolicy(true);
    expect(await filterCloudModels(models, (m) => m.provider)).toEqual(models);
  });

  it("reports the cloud chip as disabled while off, even with a key configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    persistCloudPolicy(null);
    const disabled = await getCloudServiceStatus();
    expect(disabled.enabled).toBe(false);
    expect(disabled.status.state).toBe("outage");

    invalidatePolicyCache();
    persistCloudPolicy(true);
    const enabled = await getCloudServiceStatus();
    expect(enabled).toEqual({
      enabled: true,
      status: expect.objectContaining({ state: "operational" }),
    });
  });
});
