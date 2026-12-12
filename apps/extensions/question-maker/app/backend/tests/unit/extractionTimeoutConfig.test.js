import { afterEach, describe, expect, it, vi } from "vitest";

const extractionEnv = [
  "QM_EXTRACT_CHUNK_CHARS",
  "QM_EXTRACT_CONCURRENCY",
  "QM_EXTRACT_DEADLINE_MS",
  "QM_EXTRACT_PROVIDER_TIMEOUT_MS",
];

async function loadConfig(values = {}) {
  vi.resetModules();
  for (const name of extractionEnv) vi.stubEnv(name, values[name] ?? "");
  return (await import("../../src/config/settings.js")).config;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("question extraction timeout configuration (#2371)", () => {
  it("defaults to page-sized chunks, six at once, 120s per call and 270s overall", async () => {
    const config = await loadConfig();
    expect(config.qmExtractChunkChars).toBe(2_000);
    expect(config.qmExtractConcurrency).toBe(6);
    expect(config.qmExtractProviderTimeoutMs).toBe(120_000);
    expect(config.qmExtractDeadlineMs).toBe(270_000);
    // Prod Apache closes a QM request after 300s (ProxyTimeout 300).
    expect(config.qmExtractDeadlineMs).toBeLessThan(300_000);
  });

  it("keeps the shared AI per-call timeout separate from extraction's", async () => {
    vi.stubEnv("QM_AI_PROVIDER_TIMEOUT_MS", "17000");
    const config = await loadConfig({ QM_EXTRACT_PROVIDER_TIMEOUT_MS: "150000" });
    expect(config.qmExtractProviderTimeoutMs).toBe(150_000);
    expect(config.qmAiProviderTimeoutMs).toBe(17_000);
  });

  it("honors extraction overrides", async () => {
    const config = await loadConfig({
      QM_EXTRACT_CHUNK_CHARS: "3000",
      QM_EXTRACT_CONCURRENCY: "4",
      QM_EXTRACT_DEADLINE_MS: "240000",
    });
    expect(config.qmExtractChunkChars).toBe(3_000);
    expect(config.qmExtractConcurrency).toBe(4);
    expect(config.qmExtractDeadlineMs).toBe(240_000);
  });

  it.each(["", "0", "-1", "invalid"])(
    "uses finite defaults for invalid configuration %j",
    async (value) => {
      const config = await loadConfig(Object.fromEntries(extractionEnv.map((n) => [n, value])));
      expect(config.qmExtractChunkChars).toBe(2_000);
      expect(config.qmExtractConcurrency).toBe(6);
      expect(config.qmExtractProviderTimeoutMs).toBe(120_000);
      expect(config.qmExtractDeadlineMs).toBe(270_000);
    },
  );
});
