/**
 * Development-only worker for eduai-ai-status.service. Use Core's environment
 * and lease tracking without starting unrelated cron jobs on the development host.
 */
import { refreshCronSchedules } from "../app/lib/cron-scheduler.server";

// The 30-second loop picks up schedule overrides and manual requests. The cron
// expression controls sampling, so opening the status page never triggers a probe.
// Schedule the next read only after the previous one finishes. If reading overrides
// fails, let systemd restart us instead of silently keeping an obsolete schedule.
async function reconcile(): Promise<void> {
  await refreshCronSchedules("ai-status-probe");
  setTimeout(() => void reconcile(), 30_000);
}

await reconcile();
