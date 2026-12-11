import { afterEach, describe, expect, it, vi } from "vitest";

const generationEnv = ["QM_GENERATE_PROVIDER_TIMEOUT_MS", "QM_GENERATE_DEADLINE_MS"];

async function loadConfig(values = {}) {
  vi.resetModules();
  for (const name of generationEnv) vi.stubEnv(name, values[name] ?? "");
  return (await import("../../src/config/settings.js")).config;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("question generation timeout configuration", () => {
  it("defaults to 120s per call and 240s overall, below the 300s proxy limit", async () => {
    const config = await loadConfig();
    expect(config.qmGenerateProviderTimeoutMs).toBe(120_000);
    expect(config.qmGenerateDeadlineMs).toBe(240_000);
    expect(config.qmGenerateDeadlineMs).toBeLessThan(300_000);
  });

  it("honors independent generation overrides without changing other AI budgets", async () => {
    vi.stubEnv("QM_AI_PROVIDER_TIMEOUT_MS", "17000");
    vi.stubEnv("QM_AI_OPERATION_DEADLINE_MS", "80000");
    const config = await loadConfig({
      QM_GENERATE_PROVIDER_TIMEOUT_MS: "150000",
      QM_GENERATE_DEADLINE_MS: "270000",
    });
    expect(config.qmGenerateProviderTimeoutMs).toBe(150_000);
    expect(config.qmGenerateDeadlineMs).toBe(270_000);
    expect(config.qmAiProviderTimeoutMs).toBe(17_000);
    expect(config.qmAiOperationDeadlineMs).toBe(80_000);
  });

  it.each(["", "0", "-1", "invalid"])(
    "uses finite defaults for invalid configuration %j",
    async (value) => {
      const config = await loadConfig({
        QM_GENERATE_PROVIDER_TIMEOUT_MS: value,
        QM_GENERATE_DEADLINE_MS: value,
      });
      expect(config.qmGenerateProviderTimeoutMs).toBe(120_000);
      expect(config.qmGenerateDeadlineMs).toBe(240_000);
    },
  );
});
