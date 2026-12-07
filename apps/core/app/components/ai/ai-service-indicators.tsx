/**
 * Core's AI-service status chips — a thin adapter over the shared `@eduai/ui`
 * AIServiceIndicators (issues #764, #1551), so Core, QuestionMaker, and AI Tutor
 * show the same two independent chips (Cloud / UBC-hosted) with the same
 * operational / degraded / outage health tiers. Polls `/api/ai-status` via the
 * shared `useAiServiceStatus` hook, which pauses in a hidden tab and shares one
 * request per tick (#1454); the server caches probes, so polling is cheap. Each
 * chip reflects only its own service state.
 *
 * The UBC chip opens a 72-hour history popover backed by
 * `/api/ai-status/history`, which reads the persisted sample table rather than
 * probing live — see the ai-status-probe cron job. History is fetched only
 * once the popover first opens: a panel nobody opens should cost nothing.
 *
 * Only staff (`showDetails`) get that history popover and server detail in tooltips;
 * students get a one-line status and no history fetch (#2214).
 */
import * as React from "react";
import {
  AIServiceIndicators as SharedAIServiceIndicators,
  AIServiceHistoryPanel,
  useAiServiceStatus,
  useHistoryOnOpen,
  type HistoryPayload,
  type ServiceState,
} from "@eduai/ui";

import { usePolicyGate } from "~/components/policy/policy-gate";

/** Matches AI Tutor and Question Maker: the snapshot only changes when the cron probe runs. */
const POLL_INTERVAL_MS = 300_000;

const STUDENT_STATUS_LINE = {
  operational: "Operational: working normally.",
  degraded: "Slower than usual: answers may take longer.",
  outage: "Unavailable right now. Try again later.",
  loading: "Checking…",
  unknown: "Status unknown right now.",
} satisfies Record<ServiceState, string>;

export function AIServiceIndicators({ showDetails = false }: { showDetails?: boolean }) {
  const cloudEnabled = usePolicyGate().isEnabled("ai.cloudProvidersEnabled");
  const { cloud, ubc, checkedAt, stale, refresh } = useAiServiceStatus({
    endpoint: "/api/ai-status",
    intervalMs: POLL_INTERVAL_MS,
  });

  const fetchHistory = React.useCallback(async (): Promise<HistoryPayload> => {
    const res = await fetch("/api/ai-status/history?hours=72");
    if (!res.ok) throw new Error(`Status history request failed: ${res.status}`);
    return (await res.json()) as HistoryPayload;
  }, []);

  // One request per deliberate open, even when every one of them fails — see
  // `useHistoryOnOpen` for the loop this replaced.
  const {
    data: history,
    loading,
    error,
    onOpenChange,
    refresh: refreshHistory,
  } = useHistoryOnOpen(fetchHistory);

  const panel = (
    <AIServiceHistoryPanel
      data={history}
      loading={loading}
      error={error}
      stale={stale}
      checkedAt={checkedAt}
      current={ubc}
      statusPageHref="/status"
      onRefresh={() => {
        refresh();
        refreshHistory();
      }}
    />
  );

  return (
    <span data-tour="ai-status" className="hidden sm:inline-flex">
      <SharedAIServiceIndicators
        cloud={showDetails ? cloud : { state: cloud.state }}
        // Hidden when an admin turned cloud off (#2275) or no cloud key is configured (`outage`).
        // While loading or unknown it still shows, so a slow or failed poll isn't silent.
        showCloud={cloudEnabled && cloud.state !== "outage"}
        cloudLabel="Managed cloud AI"
        ubc={showDetails ? ubc : { state: ubc.state }}
        ubcHistory={
          showDetails ? (
            panel
          ) : (
            <div role="status" className="w-64 space-y-0.5 text-sm">
              <div className="font-medium">UBC-hosted AI</div>
              <div>{STUDENT_STATUS_LINE[ubc.state]}</div>
            </div>
          )
        }
        onRefresh={refresh}
        onUbcOpenChange={showDetails ? onOpenChange : undefined}
      />
    </span>
  );
}
