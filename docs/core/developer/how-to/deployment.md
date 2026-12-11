# EduAI deployment guide

Start here to choose a deployment path. The host procedures describe the checked-in templates and scripts. Check the target host's active release, service state, and effective schedules during deployment.

## Choose the right runbook

| Task | Runbook |
| --- | --- |
| Run a local stack | [Local development](#local-development) |
| Release to shared development (s378) | [s378 go-live runbook](../../../../infra/s378/GO-LIVE.md) |
| Release to production (s348) | [Production deployment and rollback](../../../../infra/production/README.md) |
| Prepare a production host | [Provisioning checklist](../../../../infra/production/PROVISIONING_CHECKLIST.md) and [privileged helper setup](../../../../infra/production/SUDOERS_SETUP.md) |
| Verify campus inference | [Inference fleet runbook](../../../../infra/inference/README.md) |
| Install and verify backup scripts | [Backup and scheduled maintenance runbook](../../../../infra/cron/README.md) |
| Verify Core authentication and administrator bootstrap | [Deployment safety](deployment-safety.md) |

## Operational contacts

- **IT — Ian Courtney** (`ian.courtney@ubc.ca`), for CMPS01, CMPS02, CMPS03, s348, and s378 host matters.
- **CTL — Michael Ogden** (`michael.ogden@ubc.ca`), for coordination of additional CTL and UBCV servers.

## Deployment contracts

The shared development and production templates run Core, the AI Tutor API, and the Question Maker API as systemd services. Apache serves the extension frontend builds and proxies API traffic. Core's SSR process drains requests for up to 25 seconds on shutdown. The shared Core service templates allow 45 seconds with `TimeoutStopSec`. The public origins and CORS settings must match the deployment environment. Core owns the shared session cookie. Use the deployment templates to configure its domain and public URL, the extension origins, and the shared server-side `EDUAI_API_KEY`. See [Core extension contracts](../reference/extension-contracts.md) and the [environment reference](../reference/environment.md).

## Source of truth and safe boundaries

Use the target environment's runbook and checked-in scripts for provisioning, migrations, builds, restarts, and rollback. The older `deploy.sh` files under Core and AI Tutor describe PM2 workflows. Use the systemd runbooks for s378 and production. Keep runtime secrets out of Git and configure credentials through the environment files named by those runbooks.

## Local development

Install dependencies from the monorepo root. Configure the values needed for local authentication and the features you plan to use, then start development services.

```bash
npm install
npm run dev
```

The install hook creates missing environment files and adds missing example keys to existing files. The development command starts PostgreSQL and Redis using `docker-compose.dev.yml`, then starts workspace dev scripts with Turborepo. Start Docker before running development on hosts where Docker does not start automatically. The default host ports are 54320 (Core PostgreSQL), 54321 (AI Tutor PostgreSQL), 55432 (Question Maker PostgreSQL), and 63790 (Core Redis). [Root environment overrides](../reference/environment.md#root-envexample) · [App settings](../reference/extension-environment.md)

## Shared development deployment

Use the [s378 runtime contract](../../../../infra/s378/GO-LIVE.md#runtime-contract) for the checkout, intended ports, and hostnames. The built extension frontends are served from disk by Apache.

### Local data services

See [s378 data services](../../../../infra/s378/GO-LIVE.md#docker-containers) for the data containers and [local development](#local-development) for workstation defaults.

### Required cross-service configuration

Use the [s378 environment procedure](../../../../infra/s378/GO-LIVE.md#environment-and-secrets) to set the Core URL, shared key, database settings, and public frontend URLs. Configure Canvas accounts separately using [local Canvas setup](local-canvas-setup.md).

## Shared development server (s378)

<a name="access-and-checkout"></a>
<a name="deploying-a-branch"></a>

### Access and releases

Follow the [host prerequisites](../../../../infra/s378/GO-LIVE.md#prerequisites) and [release procedure](../../../../infra/s378/GO-LIVE.md#canonical-deployment). The build script prepares the environment, generates Prisma clients, migrates, and builds before restarting services. Set the public frontend URLs before building.

<a name="canvas-credentials-qm--core-one-time"></a>

### Existing Question Maker Canvas data

For an old installation with Canvas tokens in Question Maker, follow the [Question Maker migration procedure](../../../../apps/extensions/question-maker/app/backend/README.md#adopting-an-existing-deployment). The migration reads legacy rows using the Question Maker key and encrypts copied records with Core's key. Check the dry run and retain the backup table while verifying the copied records.

<a name="process-management"></a>
<a name="shared-development-health-checks"></a>
<a name="service-operation-notes"></a>

### Check a shared development release

Follow the s378 [health and smoke checks](../../../../infra/s378/GO-LIVE.md#health-and-smoke-checks), [service operations](../../../../infra/s378/GO-LIVE.md#service-operations), and [failure and rollback steps](../../../../infra/s378/GO-LIVE.md#failure-handling-and-rollback).

### Verify Student Preview across subdomains

Core and AI Tutor share a signed 30-minute preview cookie. When they use separate subdomains, set Core's `COOKIE_DOMAIN` to a domain that covers both hosts. Give development and production distinct `COOKIE_PREFIX` values when they share that domain. A same-host deployment can leave `COOKIE_DOMAIN` unset.

Set Core's `VITE_AI_TUTOR_URL` to the public AI Tutor URL at build time. AI Tutor uses `VITE_CORE_URL` for the browser return link and `EDUAI_BASE_URL` to reach the Core API. Deploy both apps together if the preview session contract changes.

As an active instructor on a published course, open **View as student**, then **Preview AI Tutor**. Check that a published activity displays and a draft stays hidden. Exit preview in Core and verify that the next Tutor preview request is denied. Repeat on the public subdomains when the apps run on separate hosts.

## Inference fleet

Use the [inference fleet runbook](../../../../infra/inference/README.md) for endpoint and model configuration, and the [CMPS01 edge runbook](../../../../infra/cmps01/README.md) for host changes. Treat dated host snapshots as observations. Check authenticated service health and the models advertised by each host when releasing a change.

## Backups and scheduled work

Follow the [infra cron runbook](../../../../infra/cron/README.md) for backup installation, credentials, restore expectations, and local validation. Use the [Core cron guide](cron-jobs.md) for job status and controls. Before a migration, verify a recent usable backup and check the documented restore procedure.

### Async AI-job worker — currently disabled

Keep the BullMQ AI-job worker out of deployments. `npm run queue:worker` exits before initializing Prisma, Redis, or BullMQ, and `QUEUE_ENQUEUE_ENABLED` cannot enable chat enqueueing. Redis still backs chat and completion rate limiting. The scheduled maintenance worker is a different service. [Queue settings](../reference/environment.md#future-queue-settings) · [Production cron worker](../../../../infra/production/README.md#application-cron-worker)

### Apache reverse proxy

See [s378 static assets and web server](../../../../infra/s378/GO-LIVE.md#static-assets-and-web-server) and the [production prerequisites](../../../../infra/production/README.md#provisioning-prerequisites) for the target vhost templates and TLS setup.

### Campus inference

Use the [inference fleet runbook](../../../../infra/inference/README.md) to configure the authenticated inference edge and check its advertised model IDs.

### Smoke checks

Use the [s378 smoke checks](../../../../infra/s378/GO-LIVE.md#health-and-smoke-checks) or [production health checks](../../../../infra/production/README.md#health-checks). Check both local upstream health and the public HTTPS routes.

## Production deployment

Follow the [production release procedure](../../../../infra/production/README.md#release-procedure) to prepare the release directory, migrate, build, and activate it. Use the [frontend routing settings](../../../../infra/production/README.md#frontend-routing-environment-important) to align browser origins, proxy upstreams, and the cookie domain. Confirm DNS and TLS for all public vhosts at release time. Record the active release, commit, and UTC verification time. If checks fail, follow the [production rollback procedure](../../../../infra/production/README.md#rollback).

## Troubleshooting order

Identify the environment, deployed revision, and relevant service. Check the service journal and upstream health before checking public routing. Verify required settings without printing secrets, then check database connectivity and migrations. For inference issues, use the authenticated fleet checks. Record the observed failure and release revision in the handoff.
