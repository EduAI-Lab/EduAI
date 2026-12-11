/**
 * Unit coverage for QM's dual-status hook (#764, #1551, #2275).
 *
 * The shared `@eduai/ui` polling loop is mocked so these tests drive QM's
 * fetcher directly. Both chips come from Core's snapshot via QM's proxy; QM
 * no longer reads a browser-cached cloud-key verdict (#2275).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { AiServiceStatusPair } from "@eduai/ui";

const testApiKey = vi.fn();
const getAiStatus = vi.fn();
const getValidation = vi.fn();

vi.mock("@/services/eduaiService", () => ({
  default: {
    testApiKey: (...args: unknown[]) => testApiKey(...args),
    getAiStatus: (...args: unknown[]) => getAiStatus(...args),
  },
}));

vi.mock("@/services/apiKeyStorage", () => ({
  apiKeyStorage: { getValidation: (...args: unknown[]) => getValidation(...args) },
}));

// Capture the fetcher QM injects so we can drive one probe cycle deterministically
// instead of leaning on the real polling loop's timers.
let capturedFetcher: ((signal: AbortSignal) => Promise<AiServiceStatusPair>) | undefined;
let capturedIntervalMs: number | undefined;
vi.mock("@eduai/ui", () => ({
  useAiServiceStatus: (opts: {
    fetcher: (signal: AbortSignal) => Promise<AiServiceStatusPair>;
    intervalMs?: number;
  }) => {
    capturedFetcher = opts.fetcher;
    capturedIntervalMs = opts.intervalMs;
    return {
      cloud: { state: "loading" as const },
      ubc: { state: "loading" as const },
      refresh: vi.fn(),
    };
  },
}));

import { useAiServicesStatus } from "@/hooks/useAiServicesStatus";

/** Mount the hook and return the fetcher it registered with the shared loop. */
function mountAndGetFetcher() {
  renderHook(() => useAiServicesStatus());
  if (!capturedFetcher) throw new Error("fetcher was not registered");
  return capturedFetcher;
}

describe("useAiServicesStatus", () => {
  beforeEach(() => {
    testApiKey.mockReset();
    getAiStatus.mockReset().mockResolvedValue({
      cloud: { state: "operational" },
      ubc: { state: "operational", detail: "UBC-hosted AI · Online." },
      checkedAt: "2026-09-19T00:00:00.000Z",
      stale: false,
    });
    getValidation.mockReset().mockReturnValue({ valid: true, validatedAt: null, error: null });
    capturedFetcher = undefined;
    capturedIntervalMs = undefined;
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("registers a 5-minute poll interval with the shared hook", () => {
    renderHook(() => useAiServicesStatus());
    expect(capturedIntervalMs).toBe(300_000);
  });

  describe("cloud status (Core's verdict on the deployment keys, #2275)", () => {
    it("passes through Core's cloud verdict and cloudEnabled", async () => {
      getAiStatus.mockResolvedValue({
        cloud: { state: "operational", detail: "Cloud AI · Keys configured." },
        cloudEnabled: true,
        ubc: { state: "operational" },
        checkedAt: null,
        stale: false,
      });

      const result = await mountAndGetFetcher()(new AbortController().signal);

      expect(result.cloud).toEqual({ state: "operational", detail: "Cloud AI · Keys configured." });
      expect(result.cloudEnabled).toBe(true);
    });

    it("passes through cloudEnabled: false so the chip is hidden", async () => {
      getAiStatus.mockResolvedValue({
        cloud: { state: "outage", detail: "Turned off by an administrator." },
        cloudEnabled: false,
        ubc: { state: "operational" },
      });

      const { cloudEnabled } = await mountAndGetFetcher()(new AbortController().signal);

      expect(cloudEnabled).toBe(false);
    });

    it("ignores a stale cached cloud verdict in browser storage", async () => {
      getValidation.mockReturnValue({ valid: true, validatedAt: null, error: null });
      getAiStatus.mockResolvedValue({
        cloud: { state: "outage", detail: "Cloud AI · No keys configured." },
        cloudEnabled: true,
        ubc: { state: "operational" },
      });

      const { cloud } = await mountAndGetFetcher()(new AbortController().signal);

      expect(cloud.state).toBe("outage");
      expect(getValidation).not.toHaveBeenCalled();
      expect(testApiKey).not.toHaveBeenCalled();
    });

    it("renders cloud 'unknown' when Core omits it or the proxy fails", async () => {
      getAiStatus.mockResolvedValue({ ubc: { state: "operational" } });
      expect((await mountAndGetFetcher()(new AbortController().signal)).cloud.state).toBe(
        "unknown",
      );

      getAiStatus.mockRejectedValue(new Error("network down"));
      expect((await mountAndGetFetcher()(new AbortController().signal)).cloud.state).toBe(
        "unknown",
      );
    });

    it("asks the user to sign in on a 401, for both chips", async () => {
      const err: any = new Error("Unauthorized");
      err.response = { status: 401 };
      getAiStatus.mockRejectedValue(err);

      const { cloud, ubc } = await mountAndGetFetcher()(new AbortController().signal);

      expect(cloud.detail).toMatch(/sign in to core/i);
      expect(ubc.detail).toMatch(/sign in to core/i);
    });
  });

  describe("UBC status (read from Core's shared snapshot via the QM proxy)", () => {
    it("passes through the proxy's ubc/checkedAt/stale verbatim on success", async () => {
      getAiStatus.mockResolvedValue({
        cloud: { state: "outage" },
        ubc: { state: "operational", detail: "UBC-hosted AI · Online." },
        checkedAt: "2026-09-19T01:23:00.000Z",
        stale: false,
      });
      const fetcher = mountAndGetFetcher();

      const result = await fetcher(new AbortController().signal);

      expect(result.ubc).toEqual({ state: "operational", detail: "UBC-hosted AI · Online." });
      expect(result.checkedAt).toBe("2026-09-19T01:23:00.000Z");
      expect(result.stale).toBe(false);
    });

    it("passes through Core's own non-operational verdict verbatim (not just the operational case)", async () => {
      // Distinct from the 401/unreachable cases below: this is Core successfully
      // answering with a real down/unknown verdict, not a failure of the QM→Core
      // leg itself. The hook's whole job here is "pass through whatever Core
      // says" — proving that for only `operational` would leave a special-cased
      // passthrough (e.g. one that silently mangled every other state) undetected.
      getAiStatus.mockResolvedValue({
        cloud: { state: "operational" },
        ubc: { state: "outage", detail: "UBC-hosted AI · Fleet degraded." },
        checkedAt: "2026-09-19T02:00:00.000Z",
        stale: true,
      });
      const fetcher = mountAndGetFetcher();

      const result = await fetcher(new AbortController().signal);

      expect(result.ubc).toEqual({
        state: "outage",
        detail: "UBC-hosted AI · Fleet degraded.",
      });
      expect(result.checkedAt).toBe("2026-09-19T02:00:00.000Z");
      expect(result.stale).toBe(true);
    });

    it("renders 'unknown' with a sign-in prompt on a 401 from the proxy, not 'outage'", async () => {
      const err: any = new Error("Unauthorized");
      err.response = { status: 401 };
      getAiStatus.mockRejectedValue(err);
      const fetcher = mountAndGetFetcher();

      const { ubc, stale } = await fetcher(new AbortController().signal);

      expect(ubc.state).toBe("unknown");
      expect(ubc.detail).toMatch(/sign in to core/i);
      expect(stale).toBe(true);
    });

    it("renders 'unknown' (not 'outage') when the proxy is unreachable for any other reason", async () => {
      getAiStatus.mockRejectedValue(new Error("network down"));
      const fetcher = mountAndGetFetcher();

      const { ubc } = await fetcher(new AbortController().signal);

      expect(ubc.state).toBe("unknown");
    });

    it("forwards the poll's AbortSignal to the proxy call (cancellation contract)", async () => {
      const fetcher = mountAndGetFetcher();
      const signal = new AbortController().signal;

      await fetcher(signal);

      expect(getAiStatus).toHaveBeenCalledWith(signal);
    });

    it("never calls the deleted UBC live probe (forceProvider: 'vllm')", async () => {
      const fetcher = mountAndGetFetcher();

      await fetcher(new AbortController().signal);

      const vllmCall = testApiKey.mock.calls.find((c) => c[1]?.forceProvider === "vllm");
      expect(vllmCall).toBeUndefined();
    });
  });
});
