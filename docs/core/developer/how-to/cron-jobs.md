# Cron Jobs

Operational reference for EduAI's scheduled jobs: how to read them, run them, change when they fire, and add new ones.

**Related docs**
- Data lifecycle spec (retention schedules, shell script bodies): [`cron-job-data-lifecycle-spec.md`](../specs/cron-job-data-lifecycle-spec.md)
- Local dry-run testing: [`server-backup-cron-local-testing.md`](server-backup-cron-local-testing.md)
- Infra scripts: [`README.md`](../../../../infra/cron/README.md)

---

## Job layers

EduAI schedules work through Core and through the extension servers:

| Layer | Where it runs | Managed by | Can trigger from admin panel? |
|---|---|---|---|
| **Infra shell scripts** | Spawned by a Core process (the dedicated cron worker, or a web server) | Core's `node-cron` scheduler + a Postgres execution lease | Yes |
| **Core handlers** | Inside the dedicated Core cron worker | Same scheduler; `execution: "CORE"` in the registry | Yes |
| **Extension in-process jobs** | Inside the AI Tutor and Question Maker Node servers | Each extension's own scheduler | No (external) |

The admin panel at **Admin → Cron Jobs** lists Core-managed and extension-managed jobs. Triggering an infra job records an admin run for the dedicated worker; it is dispatched during the next reconciliation cycle under `eduai-cron`. Extension-managed jobs show an "External" badge and cannot be triggered from Core.

---

## Cron expression syntax

A cron expression has five space-separated fields:

```
┌─── minute        (0–59)
│  ┌─── hour          (0–23)
│  │  ┌─── day of month  (1–31)
│  │  │  ┌─── month        (1–12)
│  │  │  │  ┌─── day of week   (0–6, Sunday = 0)
│  │  │  │  │
M  H  D  Mo W
```

### Special characters

| Character | Meaning | Example |
|---|---|---|
| `*` | Every valid value | `* * * * *` — every minute |
| `,` | List of values | `0,30 * * * *` — at :00 and :30 each hour |
| `-` | Range | `0 9-17 * * *` — every hour 09:00–17:00 |
| `/` | Step | `*/15 * * * *` — every 15 minutes |

### Common patterns

| Expression | Meaning |
|---|---|
| `0 2 * * *` | Daily at 02:00 UTC |
| `45 2 * * *` | Daily at 02:45 UTC |
| `0 9 1 * *` | Monthly on the 1st at 09:00 UTC |
| `0 9 * * 1` | Weekly on Monday at 09:00 UTC |
| `*/30 * * * *` | Every 30 minutes |
| `0 */6 * * *` | Every 6 hours (at :00) |
| `0 4 * * 1-5` | Weekdays at 04:00 UTC |

Core's scheduler uses UTC. The AI Tutor and Question Maker schedulers use their process time zone.

---

## Disk usage alerts (#1869)

`disk-usage-check` is a Core-handler job that runs every 30 minutes in the cron worker. It reads disk usage on the **host the worker runs on**, so each server (s378, s348) watches its own disk. It needs no shell script and no host `mail`: alerts go out through Core's SMTP mailer, because the hosts can't send mail (#1874).

| Usage | What happens |
|---|---|
| Below **Warn at** (default 85%) | Nothing. The run message shows the current usage. |
| At or above Warn at | An Admin → Logs entry (`HOST`, `DISK_USAGE_WARNING`) and an email to every active admin, at most once a day. |
| At or above **Critical at** (default 95%) | A `DISK_USAGE_CRITICAL` entry and email right away, even if a warning went out today. The run also shows as **Error** until space is freed. |

**Delivery rules** (#1992 review):
- The "already alerted today" record is the Admin → Logs entry, and it is written only **after** at least one email was delivered. Until then every run tries again.
- If **sending fails** (SMTP down, bad credentials), the run is marked **Error** and retried every 30 minutes, but the failure is logged as one `DISK_USAGE_ALERT_UNDELIVERED` entry a day, not one per recipient per run, so an outage does not fill the disk being watched.
- If **mail is not set up** (no `SMTP_HOST`, or no active admin and no `DISK_ALERT_EMAILS`), one `DISK_USAGE_ALERT_UNSENT` entry is logged a day and the run is **not** failed, because only configuring mail fixes it. A critical disk still fails the run.
- Postgres sits on the same disk, so on a full disk these entries may not be writable. The process that runs the check also remembers them in memory, so admins still get at most one email a day. A worker restart, or a **Run now** served by a different process, starts without that memory and can send one more email while the disk is full. A state file would not help, since it could not be written either.
- **Warn at** is capped at **Critical at** if it is set higher.

Both thresholds are settings on the job in Admin → Cron Jobs. To test it on a server, lower **Warn at** below the current usage, click **Run now**, check the email and Admin → Logs, then reset the setting. `DISK_ALERT_PATHS` and `DISK_ALERT_EMAILS` are in `docs/core/developer/reference/environment.md`.

## API usage report (#2039)

`api-usage-report` is a Core-handler job that runs daily at 15:00 UTC (08:00 Pacific in summer). It looks at the last 24 hours of requests made with the keys of people an administrator gave API access (Admin → API Access), and:

- On a day with no such use, does nothing; the run message says so.
- Otherwise emails a summary to `API_USAGE_REPORT_EMAILS`, or to every active admin when that is unset: each person's requests and tokens against their daily limits, requests refused for being over a limit, requests turned away because the models were busy, and their purpose. A request is charged an estimate when it starts, replaced by the provider's count when one arrives, so aborted and failed calls still count.
- Flags **heavy use**: at or above **Heavy use at** (default 80%) of either daily limit, or any request refused for being over a limit. Busy refusals (`503`) are shown but are not heavy use, since they can happen at any level of use. Heavy use leads the email and is written to Admin → Logs (`API`, `API_ACCESS_HEAVY_USE`).
- Fails the run when every email fails to send, so the next run tries again. Mail that isn't set up is noted in the run message but doesn't fail the run.

Old request records are deleted by the log-retention sweep, on the audit-log window (Admin → Settings).

---

## Viewing job status

Go to **Admin → Cron Jobs**. The panel shows:

- **Schedule** — the cron expression and its human-readable label. A yellow "custom" badge appears when the schedule has been overridden via the admin panel.
- **Script** — the shell script name (blank for extension-managed jobs).
- **Last run** — timestamp of the most recent execution.
- **Duration** — wall time of that run.
- **Status** — `Success`, `Error`, `Running` (pulsing), `Never run`, or `External`.

The panel uses the shared cron-status poller: it refreshes every 15 seconds while jobs are active and backs off to 30 seconds when idle. The sidebar and admin page share this same source, so they cannot start competing polling loops.

Click **History** on any row to see the last 10 runs with status, duration, and output message.

---

## Modifying a schedule

### Infra shell-script jobs

Schedule changes are stored in the database and picked up by the dedicated cron worker during its next 30-second reconciliation cycle. No web-server restart is needed; the worker owns scheduling independently of web requests.

Click **Edit** next to any infra job's schedule to open the schedule editor. Enter a valid 5-field cron expression; the human-readable label auto-fills for common patterns (daily, weekly, monthly) and can be edited freely.

Saving the schedule updates the database. The worker applies the change during its next 30-second reconciliation cycle, so no deployment or server restart is needed. A yellow "custom" badge appears on the row.

To restore the original schedule, re-open the editor and click **Reset to default**.

### Extension jobs

Extension jobs do not have an Edit button. To change when they fire:

- **AI Tutor:** `apps/extensions/ai-tutor/server/src/jobs/scheduler.js`
- **Question Maker:** `apps/extensions/question-maker/app/backend/src/jobs/scheduler.js`

Update the cron expression there and redeploy the extension server.

---

## Triggering a job manually

From the admin panel, click **Run now** on any infra job. The run is recorded in `cron_job_runs` and the status refreshes live.

From the command line (as `eduai-cron`):
```bash
sudo -u eduai-cron /opt/eduai/cron/backup-nightly.sh
```

This direct invocation creates its own audit row and execution lease. The lease owner, heartbeat, expiry, and timestamps are generated by PostgreSQL; the default lifetime is 10 minutes (`CRON_STANDALONE_LEASE_MS` in `/etc/eduai/cron.env`). If the start row cannot be inserted, the script exits before doing work. `cron_finish` and `cron_fail` only terminalize a `RUNNING` row while the same owner still holds an unexpired lease, and clear all lease columns when they succeed. Set the lease longer than the slowest direct run.
Scripts launched by Core receive `CORE_CRON_RUN_ID` and skip this path because Core owns their lease and final status.

## Execution safety and crash recovery

The Core web process starts a scheduler for shell-script jobs at startup when `CRON_WEB_SCHEDULER` is enabled. The production template disables the web scheduler and uses the dedicated cron worker. Core handler jobs are always scheduled by the dedicated worker. When multiple processes schedule the same expression, PostgreSQL grants one live execution lease per job.

The child renews its lease while it runs. If a process crashes, the lease expires. Server startup or the next trigger changes the expired attempt to `ERROR` and creates one successor.
The expired row remains in history. An old process cannot renew or finish a run after its owner token or lease expires.

Core retains at most `CRON_OUTPUT_MAX_BYTES` of combined stdout and stderr (64 KiB by default).
If a script exceeds the cap, Core sends `SIGTERM`, escalates to `SIGKILL` after five seconds if needed, and records a redacted output-limit error. Set `CRON_RUN_LEASE_MS` and `CRON_OUTPUT_MAX_BYTES` in `apps/core/.env`; see `docs/core/developer/reference/environment.md` for valid ranges.

---

## Adding a new cron job

### 1. Write the shell script

Place it in `infra/cron/`. Follow the pattern of existing scripts:

```bash
#!/usr/bin/env bash
# /opt/eduai/cron/my-new-job.sh
set -euo pipefail
source /opt/eduai/cron/lib.sh

log "=== my-new-job: start ==="
# ... do work ...
log "=== my-new-job: complete ==="
```

`lib.sh` provides `log()`, `die()`, and the `psql_core` / `psql_tutor` / `psql_qm` helpers. See the spec for full details.

### 2. Register it in Core

Add an entry to `KNOWN_CRON_JOBS` in `apps/core/app/lib/db.cron-jobs.server.ts`:

```ts
{
  name: "my-new-job",          // unique key; matches jobName in cron_job_runs
  description: "What it does",
  schedule: "0 5 * * *",
  scheduleLabel: "Daily at 05:00 UTC",
  script: "my-new-job.sh",     // "" for an extension job; execution: "CORE" for an in-process handler
},
```

The full `KnownCronJob` shape is `{ name, description, schedule, scheduleLabel, script, execution?: "SCRIPT" | "CORE", triggerEnabled?: boolean }`. `execution` defaults to `SCRIPT`; `triggerEnabled` defaults to true.

The cron worker discovers it during the next 30-second reconciliation cycle. The job will appear in the admin panel, can be triggered manually (and dispatched under `eduai-cron`), and has its schedule editable via the UI.

### 3. Deploy

```bash
# Copy scripts
sudo cp infra/cron/my-new-job.sh /opt/eduai/cron/
sudo chown eduai-cron:eduai-cron /opt/eduai/cron/my-new-job.sh
sudo chmod 750 /opt/eduai/cron/my-new-job.sh

# Smoke test
sudo -u eduai-cron /opt/eduai/cron/my-new-job.sh
```

### Adding an extension in-process job

If the job runs inside an extension server (no shell script):

1. Add the job logic in the extension's scheduler.
2. Register it in `KNOWN_CRON_JOBS` with `triggerEnabled: false` and `script: ""`:

```ts
{
  name: "my-extension-job",
  description: "Runs inside the extension server",
  schedule: "0 3 * * *",
  scheduleLabel: "Daily at 03:00 (extension server time zone)",
  script: "",
  triggerEnabled: false,
},
```

---

## Checking logs

### Admin panel run history

Click **History** on any row. Shows the last 10 runs stored in `cron_job_runs` (only captures runs that go through Core's trigger mechanism or are manually started from the panel).

### Server log

All infra jobs append to `/var/log/eduai/cron.log`:
```bash
tail -100 /var/log/eduai/cron.log
```

The data lifecycle log (deletions, audit trail) is separate:
```bash
tail -100 /var/log/eduai/data-lifecycle.log
```

Log rotation keeps both files for up to 3 years. See spec Section 7 for the logrotate config.

### Database

Query run history directly:
```sql
-- Last 20 runs across all jobs
SELECT "jobName", status, "startedAt", "finishedAt", message
FROM cron_job_runs
ORDER BY "startedAt" DESC
LIMIT 20;

-- All runs for a specific job
SELECT * FROM cron_job_runs
WHERE "jobName" = 'backup-nightly'
ORDER BY "startedAt" DESC;

-- Any job still marked RUNNING (may indicate a stuck run)
SELECT * FROM cron_job_runs WHERE status = 'RUNNING';
```

---

## Current job registry

These are repository defaults. Admin overrides, the services enabled on a host, and the live schedule require verification in the target environment. See the [Core job registry](../../../../apps/core/app/lib/db.cron-jobs.server.ts).

| Job | Schedule | Type | Purpose |
|---|---|---|---|
| `ai-status-probe` | every `AI_STATUS_POLL_MINUTES` minutes (default 15) | Core handler (`execution: "CORE"`) | Sample UBC fleet health per model and store a status history point for the AI status indicators |
| `disk-usage-check` | `*/30 * * * *` (every 30 minutes) | Core handler (`execution: "CORE"`) | Log and email the admins when this server's disk passes **Warn at** (85%) or **Critical at** (95%); both admin-editable. See [Disk usage alerts](#disk-usage-alerts-1869) |
| `backup-nightly` | `0 2 * * *` (02:00 UTC) | Infra | pg_dump all three databases |
| `backup-offsite` | `45 2 * * *` (02:45 UTC) | Infra | Sync dumps to off-site storage |
| `backup-rotate` | `15 3 * * *` (03:15 UTC) | Infra | Delete local dumps past retention window |
| `cleanup-invitations` | `30 3 * * *` (03:30 UTC) | Infra | Delete revoked/expired invitations past a 30-day grace period |
| `notify-api-key-expiry` | `0 4 * * *` (04:00 UTC) | Core handler (`execution: "CORE"`) | Email users whose provider API keys expire in 7 days |
| `notify-invitation-expiry` | `30 4 * * *` (04:30 UTC) | Core handler (`execution: "CORE"`) | Email pending invitees before their invitation expires; lead time derived from `INVITE_EXPIRY_HOURS` |
| `purge-deleted-materials` | `0 5 * * *` (05:00 UTC) | Core handler (`execution: "CORE"`) | Permanently delete course materials soft-deleted more than `retainDays` days ago (default 90, admin-editable), with their chunks and embeddings, skipping rows under a live extraction lease or updated within the last hour (a Canvas re-sync restore in flight); one `MATERIAL_PURGED` audit entry per material, written in the same transaction as its delete so a failed audit write rolls the delete back and fails the run |
| `api-usage-report` | `0 15 * * *` (15:00 UTC) | Core handler | Email a daily API usage report and flag heavy use. See [API usage report](#api-usage-report-2039) |
| `help-docs-reindex` | `30 5 * * *` (05:30 UTC) | Core handler (`execution: "CORE"`) | Re-embed the help assistant's user-guide corpus (`help_doc_chunks`) when the corpus hash changed — a guide edit shipped in a deploy, or a different embedding provider/model/dimension. A no-op otherwise. The first question after a deploy also builds an empty index on demand, so this job only keeps a stale index from lingering (#1819) |
| `ai-tutor-reconcile` | `0 2 * * *` (02:00 in the process timezone) | Extension | Reconcile stale Core course anchors and Tutor enrollment mirrors |
| `qm-reconcile` | `0 2 * * *` (02:00 in the process timezone) | Extension | Reconcile stale Core course anchors and linked question references |

### Per-job settings

A job can declare tunable settings on its `KNOWN_CRON_JOBS` entry (`settings: [{ key, label, description, type: "int", min, max, default }]`). The code default applies until an admin saves a value on `/admin/cron-jobs` ("Edit settings"), which is stored in `cron_job_settings` (`CronJobSetting`, one row per `jobName` + `key`); "Reset to default" deletes the row. Handlers read the effective value with `getCronJobSetting(jobName, key)` at the start of each run, so changes apply on the next run without a restart. A stored value that is not an integer inside `min`–`max` is ignored with a warning and the default is used. Every change is audited as `CRON_SETTING_UPDATED` / `CRON_SETTING_RESET`.

For data lifecycle jobs (user expiry, course deletion, etc.) see the [spec](../specs/cron-job-data-lifecycle-spec.md) — those scripts are defined there and are not yet registered in `KNOWN_CRON_JOBS`.

## Scheduler worker deployment

For host setup, follow the [production worker runbook](../../../../infra/production/README.md#application-cron-worker) or [s378 installation](../../../../infra/s378/GO-LIVE.md#one-time-host-installation). Run one dedicated worker per environment with `npm run cron:worker -w edu-ai` (`apps/core/scripts/cron-worker.ts`). It calls `refreshCronSchedules()` at startup and again every 30 seconds, and stops the scheduler cleanly on `SIGINT`/`SIGTERM`. Monitor the process and its `[cron-worker]` logs; restart it if it exits unexpectedly.

**Core web servers can also start an in-process scheduler.** The production unit sets `CRON_WEB_SCHEDULER=false` and delegates scheduling to the dedicated worker. `entry.server.tsx` calls `startCoreServerRuntime()` during module startup (before the first HTTP request), which runs `ensureCronSchedulerRunning()` — reaping expired leases and registering a `node-cron` timer for every `KNOWN_CRON_JOBS` entry that has a `script` **and is not `execution: "CORE"`**. Extension-managed jobs (empty `script`) and CORE jobs are both skipped. A failed init retries every 5 s rather than silently disabling cron.

That is deliberate and safe: **the database lease prevents double execution, and the CORE skip prevents wrong-mode execution.** Every replica may hold a timer for the same SCRIPT expression, but Postgres grants exactly one live `RUNNING` row per job (a partial unique index), so losing replicas reuse the winner's run id and never spawn a second child process. CORE jobs are excluded from web replicas entirely, because their `script` field is the placeholder `"Core handler"` — a web replica dispatching one would run `bash ./Core handler` and fail the run. Scheduled work therefore does not depend on web traffic, and the dedicated worker is the only process that executes CORE handlers.

In an environment with no worker running (typical local development), a manually triggered run is recorded but never dispatched; its lease is reclaimed by the next `reapExpiredCronRuns()` sweep.
