// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidVllmBaseUrlError, resolveAllowedVllmBaseUrl } from "~/lib/ai/vllm-url.server";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VLLM_BASE_URL", "http://127.0.0.1:19101");
  vi.stubEnv("CMPS01_INTERNAL_BASE_URL", "");
  vi.stubEnv("VLLM_FLEET_CHAT_URLS", "");
  vi.stubEnv("VLLM_FLEET_HEAVY_URL", "");
  vi.stubEnv("VLLM_TRUSTED_BASE_URLS", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("production inference endpoint allowlist", () => {
  it("rejects an alternate endpoint until the deployment explicitly trusts it", () => {
    expect(() => resolveAllowedVllmBaseUrl("http://127.0.0.1:19102")).toThrow(
      InvalidVllmBaseUrlError,
    );
  });
  it.each(["http://127.0.0.1:19102", "http://127.0.0.1:19102/v1"])(
    "accepts the configured alternate base %s",
    (url) => {
      vi.stubEnv("VLLM_TRUSTED_BASE_URLS", "http://127.0.0.1:19102");
      expect(resolveAllowedVllmBaseUrl(url)).toBe(url);
      expect(resolveAllowedVllmBaseUrl()).toBe("http://127.0.0.1:19101");
    },
  );
  it.each([
    "http://127.0.0.1:19103",
    "http://127.0.0.1:19102/private",
    "http://127.0.0.1:2375",
    "http://169.254.169.254/latest/meta-data",
    "http://attacker.example:19102",
    "http://user:secret@127.0.0.1:19102",
    "http://127.0.0.1:19102?target=private",
  ])("continues rejecting unconfigured targets %s", (url) => {
    vi.stubEnv("VLLM_TRUSTED_BASE_URLS", "http://127.0.0.1:19102");
    expect(() => resolveAllowedVllmBaseUrl(url)).toThrow(InvalidVllmBaseUrlError);
  });
  it("preserves multiple explicitly configured bases", () => {
    vi.stubEnv("VLLM_TRUSTED_BASE_URLS", " http://127.0.0.1:19102/v1 , http://127.0.0.1:19103 ");
    expect(resolveAllowedVllmBaseUrl("http://127.0.0.1:19102")).toBe("http://127.0.0.1:19102");
    expect(resolveAllowedVllmBaseUrl("http://127.0.0.1:19103/v1")).toBe(
      "http://127.0.0.1:19103/v1",
    );
  });
});
