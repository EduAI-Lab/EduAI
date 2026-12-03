/**
 * Dual AI-service status for the header chips (issues #764, #1551, #2275).
 * Feeds the shared `@eduai/ui` AIServiceIndicators.
 *
 * Both chips come from Core's shared status snapshot via QM's own
 * `GET /api/eduai/ai-status` backend proxy, the same source Core's and AI
 * Tutor's header chips read:
 *   - cloud: Core's verdict on the deployment's cloud keys, and `cloudEnabled`
 *     (false hides the chip). QM no longer stores or checks cloud keys itself
 *     (#2275), so a browser-cached verdict could never turn green again.
 *   - ubc:   Core's DB-backed fleet snapshot; `checkedAt` / `stale` describe it.
 *
 * The poll / abort / last-known retention loop is the shared `useAiServiceStatus`
 * hook (#1551 unification); QM injects its own `fetcher` so a 401 reads as
 * "sign in" rather than an outage.
 */
import { useCallback } from "react";
import { useAiServiceStatus, type AiServiceStatusPair, type ServiceStatus } from "@eduai/ui";
import eduaiService from "../services/eduaiService";

const SIGN_IN_REQUIRED: ServiceStatus = {
  state: "unknown",
  detail: "Sign in to Core to see AI status.",
};
const UBC_UNAVAILABLE: ServiceStatus = {
  state: "unknown",
  detail: "UBC-hosted AI status unavailable.",
};
const CLOUD_UNAVAILABLE: ServiceStatus = {
  state: "unknown",
  detail: "Cloud AI status unavailable.",
};

/**
 * On a 401 (no/expired Core session) both chips render `unknown` with a
 * sign-in prompt rather than `outage`. Any other failure (network, 5xx, proxy
 * misconfiguration) also renders `unknown`: QM cannot tell those apart from
 * here, and guessing "outage" would be a false diagnosis.
 */
async function fetchCoreStatus(signal: AbortSignal): Promise<AiServiceStatusPair> {
  try {
    const data = await eduaiService.getAiStatus(signal);
    return {
      cloud: data?.cloud ?? CLOUD_UNAVAILABLE,
      ubc: data?.ubc ?? UBC_UNAVAILABLE,
      checkedAt: data?.checkedAt ?? null,
      stale: data?.stale ?? true,
      cloudEnabled: data?.cloudEnabled ?? true,
    };
  } catch (err: any) {
    if (err?.response?.status === 401) {
      return { cloud: SIGN_IN_REQUIRED, ubc: SIGN_IN_REQUIRED, checkedAt: null, stale: true };
    }
    return { cloud: CLOUD_UNAVAILABLE, ubc: UBC_UNAVAILABLE, checkedAt: null, stale: true };
  }
}

/** Matches Core/AI Tutor's shared-snapshot cadence. */
const QM_POLL_INTERVAL_MS = 300_000;

export function useAiServicesStatus() {
  // Forward the poll's signal so refresh / unmount / timeout tears down a
  // wedged request instead of letting it overwrite newer state (#1551).
  const fetcher = useCallback((signal: AbortSignal) => fetchCoreStatus(signal), []);

  return useAiServiceStatus({ fetcher, intervalMs: QM_POLL_INTERVAL_MS });
}

export default useAiServicesStatus;
