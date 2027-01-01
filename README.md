# EduAI

## OpenAPI documentation

The [OpenAPI guide](docs/openapi/README.md) links the Core, AI Tutor and Question Maker contracts and explains validation and local previews. Publish only the public bundle at `/api-docs/`.

Monorepo for the EduAI platform — a suite of AI-powered educational tools built for UBC course delivery.

Core keeps a course's test student locked until AI Tutor confirms cleanup for the same preview session. If one lease throws during cleanup, Core processes the remaining leases before reporting the failed run. Core excludes this learner from roster sync, staff chat lists and participant counts without removing it from course access. Interactive Student Preview remains gated pending cross-app verification. See [Student Preview provisioning](docs/ENVIRONMENT.md#student-preview-provisioning).

When interactive Student Preview is enabled, the instructor confirms the browser-wide switch on Core before entering the ordinary course page. Core labels the tab and provides an **Exit preview** link while the test student is active. AI Tutor uses that same learner session for published lessons, answers and platform AI. If the instructor's password expires during preview, Core blocks further preview reads and writes. Practice work stays out of staff submissions, analytics and AI oversight, even before cleanup.

See the [instructor walkthrough](docs/USER_GUIDE.md#preview-a-course-as-a-student) for entry, exit and logout, and the [browser test inventory](TESTS.md#student-preview) for the isolated Core/Tutor/Question Maker checks.

## Repository structure

Quick map of the monorepo. For the full layout, Core internals, routes, schema, and RBAC, see [`docs/ARCHITECTURE.md` §7](docs/ARCHITECTURE.md#7-codebase-walkthrough-where-to-look).

```text
EduAI/
├── apps/
│   ├── core/                        # EduAI — RAG chat platform and central API
│   └── extensions/
│       ├── ai-tutor/                # AI Tutor — two-agent tutoring with hierarchical course content
│       │   └── server/              # AI Tutor Express/Prisma backend (session validated via Core)
│       ├── question-maker/          # Question Maker — question bank authoring, Canvas integration
│       │   └── app/
│       │       ├── backend/         # Question Maker Express/Prisma API
│       │       └── frontend/        # Question Maker Vite/React frontend
│       └── example-extension/       # Minimal Express extension demonstrating Core auth patterns (dev reference)
├── packages/
│   ├── ui/                          # @eduai/ui — shared shadcn component library + design system components
│   └── types/                       # @eduai/types — shared UserRole/EnrollmentRole, typed-error hierarchy, Canvas material types, JSON value types
├── eduai-design-system/             # Design system bundle (typography, guidelines, Figma exports). Colour tokens here are superseded by packages/ui/src/styles/base.css
├── infra/
│   ├── aws-bedrock-guardrails/      # CDK stack and verification guidance for the Bedrock guardrails boundary
│   ├── cmps01/                      # CMPS01 inference host notes and implementation procedure
│   ├── cron/                        # Server backup + data-lifecycle scripts (pg_dump, off-site sync, rotation, stale-record cleanup) + cron.env config
│   ├── inference/                   # Shared inference-fleet contract and CMPS host runbooks
│   ├── production/                  # Production provisioning, release, service, and rollback runbooks
│   └── s378/                        # Shared development-server go-live and systemd runbook
├── tools/
│   └── energy-meter/                # GPU/CPU energy sidecar for URA research telemetry (cmps01)
├── tests/
│   ├── e2e/                         # Full-platform Playwright suites (Core + both extensions)
│   └── models/                      # PICT combinatorial models (.pict) + committed .cases.json
├── docker/                          # Dockerfiles for the containerized test suites and the pinned PICT image
├── scripts/                         # Repo-level setup, perf, PICT, and audit utilities
├── docs/                            # System-wide architecture and planning docs
│   ├── rag-ai/                      # EduAI chat, RAG, embeddings, model/fleet routing, and performance
│   ├── implementations/             # schema-design, planned-core-tests, …
│   ├── operations/                  # Dev-server Discord bot, production deployment plan, course-staff runbooks
│   ├── perf/                        # Pinned before/after API, page-vitals, and code-quality baselines
│   └── use-cases/                   # Per-role actor scenarios for each app
├── turbo.json                       # Turborepo task pipeline configuration
├── lefthook.yml                     # Git hooks (oxfmt + oxlint on staged files)
├── docker-compose.dev.yml           # Dev-only Postgres + Redis containers (apps run on the host)
├── docker-compose.test.yml          # Containerized unit/integration suites
├── docker-compose.e2e.yml           # Containerized end-to-end stack
├── docs/deprecated/CHANGELOG.md     # Historical changelog (archived)
├── TESTS.md                         # Canonical test inventory across all apps
└── .gitignore
```

## Apps

### [EduAI](apps/core/)

Under **Admin → AI Management**, inspect live model locations and capabilities before enabling a model. **Sync vLLM models** checks the fleet and pauses writes when discovery is incomplete. See [fleet operations](docs/rag-ai/VLLM.md) and [development status monitoring](infra/development/README.md).

RAG-powered chat platform and the central API layer for the EduAI ecosystem. Handles AI provider routing, course-aware retrieval, auth, account-level Assistive Mode (`data-assistive` gating), and exposes the API that AI Tutor and Question Maker integrate with.

Core and its extensions use the shared EduAI graduation-cap mark for in-app branding and browser-tab favicons. The canonical SVG assets live in each app's `public/` directory so they remain available to static hosting and deployments.

Core's admin list endpoints (`/api/users`, `/api/courses`, `/api/ai-models`, `/api/ai-providers`) require `page` and `pageSize` on every request and answer `400 PAGINATION_REQUIRED` without them, returning a `{ data, total, page, pageSize }` envelope. `/api/users` and `/api/courses` also take `?ids=a,b,c` (max 200, mutually exclusive with paging) to resolve a known set without page-looping, plus `?search=`. `/api/courses` additionally accepts repeatable `?status=` (published|draft), `?term=<code>::<year>`, and `?department=` filters that narrow the complete role-scoped dataset before pagination (never just the current page), and a role-scoped `GET /api/courses/facets` returns the status/term/department option values for the caller's whole accessible set. See [`docs/EXTENSION_ONBOARDING.md`](docs/EXTENSION_ONBOARDING.md) for the full contract and the consumer-migration checklist.

To discover which AI models are usable rather than to administer them, use `GET /api/models` instead of `/api/ai-models`. It needs no pagination, accepts the same credentials as `POST /api/completion` (admin `x-api-key`, an ordinary session, or the `Bearer` service key), and returns `{ models: [{ id, provider, name, supportsTools, supportsImages, maxTokens }] }` where `id` is the `provider:modelId` string to pass as `model`.

Course-scoped browser lists — roster, chat transcripts, course/unit chat lists, and materials — page via an optional cursor "load more" contract instead: `?cursor=`/`?limit=` (both optional, defaults apply), answering a resource-keyed envelope (`{ enrollments, nextCursor, total }`, `{ chats, nextCursor }`, `{ materials, nextCursor }`; `nextCursor: null` once exhausted). This is separate from the admin-list contract above and does not require the query params. The one external dependency, AI Tutor's `enrollmentSync.js` reading `/api/courses/:id/enrollments` via the service key, is unaffected — that path still returns every row unpaged.
A course may have **several instructors of record**, and every surface that shows a course shows all of them. `GET /api/courses/:id` and the course list both return an `instructors` array (id, name, email, `isPrimary`) resolved from the active `INSTRUCTOR` enrollments, alongside the single `instructor` field kept for existing consumers — `Course.instructorId` names only the course *head*. Instructor emails are redacted for student audiences, matching the TA roster; the `service` audience used by AI Tutor and Question Maker is unchanged, so their read-through mappers (which copy a fixed field list) are unaffected.

Core conversations are pinned to a single course so their history and RAG context cannot mix across courses. Selecting another course from an existing conversation starts a fresh chat with that course selected.

Async AI jobs expose `GET /api/ai-jobs/:jobId` for owner-scoped status polling. The response includes a live `queuePosition` and an advisory time-to-completion `etaSeconds` derived from worker-sized waves and recent completions in the job's persisted pool; the estimate is null until that pool has usable timing history.

Course enrollment pickers use the paginated `/api/users` contract with a managed `courseId`, `role=STUDENT`, `isActive=true`, and `exclude=enrolled` or `exclude=ta`. This narrowly scoped mode is available to course managers only, filters candidates on the server, and does not expose the general user directory.

**Adding and removing instructors:** `Enrollment` carries any number of active `INSTRUCTOR` rows per course and `resolveCourseAccess` resolves access from those rows, not from `Course.instructorId` — that column names only the course *head*. Adding an instructor (`POST /api/courses/:id/enrollments` with `role: "INSTRUCTOR"`, rank >= 3) never deactivates another, and removing one is refused with `409 INSTRUCTOR_FLOOR_VIOLATION` if it would leave the course with none. Removing the head hands that column to the longest-standing remaining instructor. The instructor picker searches the whole staff set — an ADMIN or UNIT_ADMIN account can hold a course `INSTRUCTOR` enrollment — via `/api/users?courseId=&exclude=instructor`, which is pinned to `role=ADMIN,UNIT_ADMIN,INSTRUCTOR&isActive=true` and gated at rank >= 3 so it cannot become a platform user directory. Creating a course uses the same staff set: the create-course instructor select, `createCourse` validation and the admin chat `create_course` tool all read `INSTRUCTOR_CANDIDATE_ROLES` (`apps/core/app/lib/rbac/instructor-candidates.ts`), so an ADMIN or UNIT_ADMIN can be made a new course's instructor directly. See [`docs/operations/MULTI_INSTRUCTOR_ENROLLMENT.md`](docs/operations/MULTI_INSTRUCTOR_ENROLLMENT.md) for the operational procedure, including what an enrollment does *not* grant an ADMIN account.

**Help assistant ("Penny", #1816):** one floating assistant, mounted once in `CoreAppShell`, answers two kinds of question in one thread: platform how-to questions from the role-scoped user guide (`docs/USER_GUIDE.md`, `docs/INSTRUCTOR_ONBOARDING.md`), and, on a course page, questions about that course's materials. It answers only from that material; with nothing to ground in it returns a fixed sentence and never calls the model. Retrieval is fail-closed: a search outage answers `503 retrieval_unavailable`, never "not documented". The docs corpus lives in its own `help_doc_chunks` pgvector table, indexed section by section through the manifest in `apps/core/app/lib/assistant/help-docs/manifest.ts`; every citation links to `/help/guide/:pageId`, and a guide section added without a manifest entry fails `help-docs.manifest.test.ts`. The `help-docs-reindex` cron job (and the first question after a deploy) rebuilds the index when a guide or the embedding model changes. Endpoints: `POST /api/assistant/ask` (10/min); `GET`/`POST`/`DELETE /api/assistant/settings`, `POST /api/assistant/settings/reset` and `POST /api/assistant/settings/models` for the user's own provider, model and write-only key; and `GET`/`PATCH /api/admin/assistant-settings` (ADMIN only). The assistant ships **off**: turn it on under Admin → Settings ("Help assistant"), and tune it under Admin → AI Models. The `ai.platformEnabled` policy flag is a kill switch that stops it for every role, administrators included. Instructors can opt a course out from the course's search-tuning settings. Key resolution is pasted → saved → platform (`OPENAI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` / configured vLLM or Ollama), and the assistant never accepts a pasted key. Retrieval drops guide chunks below a cosine similarity of `HELP_DOCS_SIMILARITY_THRESHOLD` (default `0.35`). The guide index is embedded with the platform embedding provider, so with `EMBEDDING_PROVIDER=local` Ollama must be running with `mxbai-embed-large` before Penny can answer. See [`docs/implementations/ai-help-assistant-brief.md`](docs/implementations/ai-help-assistant-brief.md) for the full contract.

### [AI Tutor](apps/extensions/ai-tutor/)

AI tutoring platform with a two-agent supervisor system (primary tutor + pedagogical reviewer). Manages course hierarchies (CourseOffering → Module → Lesson → Activity) and student/instructor/TA roles.

Instructors can add a course topic directly from the Add Activity modal; the topic is created in the Core-synchronized course topic list.

### [Question Maker](apps/extensions/question-maker/)

The question composer uses Core's current fleet snapshot for both its start screen and in-flow UBC status indicators. A failed legacy connection probe alone does not imply an outage or a VPN requirement.

Full-stack tool for building course question banks and assessments. Supports AI-assisted question authoring, OCR upload, Canvas import/export, and assessment variant workflows.

Question authoring surfaces let instructors expand an explicit “Add topic” control when they need to create a Core-synchronized course topic. Authoring toasts appear in the top-right and can be dismissed.

AI question generation uses the processed course files linked to the selected primary and secondary topics. Every selected topic must be synchronized with Core and have usable files; missing or unauthorized material stops generation. In the AI composer, **Save** saves selected drafts and keeps the composer open, while **Save and Exit** saves the selection and returns to the course. Saved drafts leave the pending list, and unsaved drafts remain available. See the [Question Maker README](apps/extensions/question-maker/README.md#ai-question-generation) for retrieval and timeout details and [TESTS.md](TESTS.md#question-maker-selected-topic-file-grounding) for the dedicated test commands.

When creating or editing an assessment, instructors can limit it to chosen course topics. The question picker then offers only questions from those topics, and the backend refuses to add off-topic questions, change a placed question’s topic to one outside the assessment, or narrow the topics while conflicting questions remain. The refusal names the conflicting questions (#1974).

Question Maker banks can have course topics. Those topics initialize the Add questions filters and suggest banks during authoring. In the AI review step, select banks for the batch and customize the selection on individual drafts. Use **Edit banks** to update membership for an existing question and its variants.

Campus AI defaults (as of the Qwen 3.5 fleet generation): generation/OCR prefer `vllm:qwen3.5-9b-instruct`, connectivity probes prefer `vllm:qwen3.5-2b-instruct` (`FALLBACK_GENERATION_MODEL` / `FALLBACK_PROBE_MODEL` in the Question Maker frontend), and both resolve from Core’s live model catalog when available — these ids are only the last resort when that catalog is empty. `vllm` is server-managed (no client API key); legacy `forceProvider=ollama` still maps to campus vLLM. See [Question Maker README](apps/extensions/question-maker/README.md#campus-vllm-defaults).

Core disables Qwen3.5 thinking-mode output for vLLM chat requests by default. Set `VLLM_DISABLE_THINKING=0` only when the model's `<think>` reasoning output is explicitly required.

## Docs

System-wide architecture and planning documents live in [`docs/`](docs/). App-specific docs live alongside each app under their own `docs/` directory.

| Document | Description |
|----------|-------------|
| [`USER_GUIDE.md`](docs/USER_GUIDE.md) | User-facing guide to navigation, roles, and common workflows across Core, AI Tutor, and Question Maker |
| [`STUDENT_API_GUIDE.md`](docs/STUDENT_API_GUIDE.md) | For students and researchers given API access (#2039): creating and protecting a key, request examples, the campus models' context windows, limits and token charging, errors and retries, and running batches |
| [`PROVIDER_API_KEY_GUIDE.md`](docs/PROVIDER_API_KEY_GUIDE.md) | Half-page guide for anyone adding their own OpenAI, Gemini or OpenCode Go key (#2063): when you need one, making the provider account first, where to paste it in Core and the AI Tutor, and keeping it safe |
| [`DEVELOPER_GUIDE.md`](docs/DEVELOPER_GUIDE.md) | Developer entry point covering the stack, trust boundaries, conventions, testing, and documentation map |
| [`auth-pipeline-centralization-plan.md`](docs/implementations/auth-pipeline-centralization-plan.md) | Auth pipeline centralization — migrating all extensions to Core as the sole OAuth/OIDC provider |
| [`ENVIRONMENT.md`](docs/ENVIRONMENT.md) | Every `.env.example` in the monorepo, which mechanism loads it, and what each variable does |
| [`LOGGING.md`](docs/LOGGING.md) | Audit / security / system log streams — what is recorded, personal data, who can read it, retention |
| [`rag-ai/README.md`](docs/rag-ai/README.md) | Current source-of-truth index for EduAI chat, RAG, embeddings, model/fleet routing, testing, performance, and dev operations |
| [`rag-ai/HOW_TO_USE_DEV_SERVER.md`](docs/rag-ai/HOW_TO_USE_DEV_SERVER.md) | Shared s378 / `dev.eduai` runbook — Core + AI Tutor + Question Maker URLs, systemd units, shared cookies, auth troubleshooting |
| [`rag-ai/EMBEDDINGS.md`](docs/rag-ai/EMBEDDINGS.md) | How embeddings work — pgvector storage, server vs chat API keys, index/retrieval lifecycle, hosting |
| [`rag-ai/CHAT_RAG_PIPELINE.md`](docs/rag-ai/CHAT_RAG_PIPELINE.md) | `POST /api/chat` flow — hybrid vs tool-calling RAG, capped context, `findRelevantContent`, Mermaid diagram |
| [`AGENT_READINESS.md`](docs/AGENT_READINESS.md) | Agent-ready REST endpoints and admin / instructor / learning chat tool coverage ([#167](https://github.com/EduAI-Lab/EduAI/issues/167), [#672](https://github.com/EduAI-Lab/EduAI/issues/672)) |
| [`PICT_CENSUS.md`](docs/PICT_CENSUS.md) | Which platform surfaces are worth PICT combinatorial coverage, and which are deliberately not |
| [`perf/README.md`](docs/perf/README.md) | Pinned before/after baselines — endpoint response times, per-page browser vitals, code-quality reports |
| [`operations/PRODUCTION_DEPLOYMENT_PLAN.md`](docs/operations/PRODUCTION_DEPLOYMENT_PLAN.md) | Production scope, host inventory, phased rollout, and the running deployment change log |
| [`operations/DISCORD_DEV_BOT.md`](docs/operations/DISCORD_DEV_BOT.md) | `/dev-status` and `/dev-branch` bot for the shared dev server — setup, allowlisting, safety behaviour |
| [`operations/MULTI_INSTRUCTOR_ENROLLMENT.md`](docs/operations/MULTI_INSTRUCTOR_ENROLLMENT.md) | Adding a second or third instructor to an existing course without demoting the current one — the **Add instructor** control, the console fallback, and what an `INSTRUCTOR` enrollment does *not* buy an ADMIN account |
| [`ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Core vs hosted services, provider keys, RAG/chat flows, and **codebase walkthrough** (§7 — full repo layout, routes, schema, RBAC) |
| [`INSTRUCTOR_ONBOARDING.md`](docs/INSTRUCTOR_ONBOARDING.md) | Pilot instructor guide — login, Canvas, Core course setup, AI Tutor, Question Maker |
| [`ONBOARDING.md`](docs/ONBOARDING.md) | Source of the in-app Getting started checklist and ▶ page-tour copy — run `npm run onboarding:generate` after editing (`onboarding:check` runs in CI). After editing the user guide or instructor guide, run `npm run help-docs:generate -w edu-ai` so Penny uses the same text |
| [`EXTENSION_ONBOARDING.md`](docs/EXTENSION_ONBOARDING.md) | Step-by-step guide for connecting a new extension to Core — session validation, auth middleware, RBAC, app-switcher registration, and local dev verification checklist |
| [`implementations/extension-platform-design.md`](docs/implementations/extension-platform-design.md) | Proposed design for adding honours projects as extensions (#2000) — what Core owns vs the extension, scoped extension keys, the starter template, porting options and delivery order; decisions in [`extension-platform-review.md`](docs/implementations/extension-platform-review.md) |
| [`implementations/schema-design.md`](docs/implementations/schema-design.md) | Unified schema design across apps |
| [`CRON_JOBS.md`](docs/CRON_JOBS.md) | Registered cron jobs, their schedules, trigger behavior, and local dry-run testing steps |
| [`DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Deployment source-of-truth index for local development, s378, production, inference, backups, health checks, and rollback |
| [`infra/production/README.md`](infra/production/README.md) | Production release, health, rollback, and service-boundary runbook |
| [`infra/s378/GO-LIVE.md`](infra/s378/GO-LIVE.md) | Shared s378 go-live build, systemd, and health-check runbook |
| [`infra/inference/README.md`](infra/inference/README.md) | Current inference-fleet contract and host-state snapshots |
| [`CANVAS.md`](docs/CANVAS.md) | Local Canvas LMS setup — WSL, Docker, ports, seed script |
| [`rag-ai/MODEL_ROUTING.md`](docs/rag-ai/MODEL_ROUTING.md) | Current Auto model-selection and vLLM fleet-routing contract |
| [`tools/energy-meter/README.md`](tools/energy-meter/README.md) | GPU/CPU energy sidecar — deploy on cmps01, `ENERGY_SIDECAR_URL` / `CMPS01_INTERNAL_KEY`, verify with `npm run research:verify-energy` |
| [`implementations/ai-help-assistant-brief.md`](docs/implementations/ai-help-assistant-brief.md) | Help assistant (Penny, #1816) — the grounding, scope, key and status-code contract the implementation follows |
| [`end-to-end-user-workflows/README.md`](docs/end-to-end-user-workflows/README.md) | Epic #1429 pre-pilot testing — methodology and per-role/per-extension workflow tracking (Core, Question Maker, AI Tutor) |

## Changelog

Current changes are recorded in linked issues and pull requests. The [historical changelog](docs/deprecated/CHANGELOG.md) is archived.

## Chat latency benchmarking (EduAI Core)

For scripted `POST /api/chat` latency runs (for example against a dev deployment), use:

```bash
cd apps/core
node ./scripts/chat-latency-bench.mjs
```

Required environment variables and auth options (`CHAT_BENCH_URL`, `CHAT_BENCH_MODEL`, `CHAT_BENCH_API_KEYS`, cookies or API key) are documented in the script header in [`apps/core/scripts/chat-latency-bench.mjs`](apps/core/scripts/chat-latency-bench.mjs).

Fleet-routed chat uses a startup probe before returning the response. Because the AI SDK stream is lazy, Core briefly reads a tee branch to drive the probe, cancels that branch as soon as startup is confirmed, and leaves the sibling response branch responsible for generation. The browser's Stop control sends a request-specific cancellation to Core, which aborts the matching provider stream and releases its admission slot; completed streams also release the slot they acquired. `FLEET_STREAM_PROBE_MS` controls only the soft startup deadline.

To capture the time-to-first-byte evidence for #942, set `CHAT_BENCH_STREAMING=1`. Run the same prompt set once against the baseline deployment and once against the candidate deployment, changing only the URL and label. The benchmark prints per-request and aggregate TTFB plus paste-ready TSV, so the two runs can be compared directly:

```bash
CHAT_BENCH_STREAMING=1 CHAT_BENCH_LABEL=baseline npm run bench:chat
CHAT_BENCH_STREAMING=1 CHAT_BENCH_LABEL=parallel npm run bench:chat
```

For authenticated RAG fleet testing, use [`fleet-rag-stress.mjs`](apps/core/scripts/fleet-rag-stress.mjs) with the fixture helper [`fleet-rag-fixture.ts`](apps/core/scripts/fleet-rag-fixture.ts), following the safety guidance in [`docs/rag-ai/PERFORMANCE.md`](docs/rag-ai/PERFORMANCE.md).
Fixture creation requires `FLEET_STRESS_FIXTURE_ALLOW_MUTATION=1`, a reserved `FLEET-ROUTER-STRESS-*` course code, and an approved non-production/test database; it refuses to overwrite an existing fixture. The setup command prints a `courseId`; remove the fixture and its stress chats afterward by rerunning the helper with that ID and `--cleanup`.
The harness signs in, verifies a two-turn RAG conversation, records chat continuity/citations and `X-Fleet-Server`, then runs the controlled 16/32/64/128/256/512/768/1000 concurrent-request ladder using one authenticated session.
The repository intentionally does not treat old dated benchmark reports as current baseline evidence; record the commit, model, deployment, fleet configuration, warm/cold state, and rate limits with every new run.

**Hybrid RAG** (optional): set `CHAT_HYBRID_RAG_ALWAYS_WITH_COURSE` in [`apps/core/.env.example`](apps/core/.env.example) to force hybrid RAG whenever a course is selected. Chat always uses the model the user selected (no automatic tier downgrade). Admin `webToolsEnabled` is seeded `false` in `system_config`.

**Long-output response caps** (`#152`): detected long-output requests default to `1200` output tokens, or `600` when ADHD Assist is enabled. Override these positive-integer limits with `CHAT_LONG_OUTPUT_MAX_TOKENS` and `CHAT_LONG_OUTPUT_ADHD_MAX_TOKENS` in `apps/core/.env`. The cap never increases the model/provider's existing output limit. If a response reaches this cap, chat shows a durable **Continue** action.

## Mobile responsiveness audit (`#805`)

Playwright-driven screenshot audit of Core, AI Tutor, and Question Maker at mobile viewports, checking for horizontal overflow and the navigation menu button's `aria-expanded`/`aria-haspopup` wiring:

```bash
cd scripts/mobile-audit
npm install
node run.mjs
```

Requires Core, AI Tutor, and Question Maker dev servers already running locally (`npm run dev` in each, or the root `npm run dev`), plus a seeded instructor account (the default matches `apps/core`'s `npm run db:seed`). Results (JSON + per-page/viewport PNGs) are written to `docs/implementations/screenshots/mobile-audit/`.

The tool audits public pages (e.g. Core sign-in, marked `requiresAuth: false` in `pages.mjs`) in a logged-out browser context, then logs into Core once and reuses that session for every other page across all three apps — Better Auth's dev cookie is host-only for `localhost` with no port restriction (RFC 6265), and AI Tutor / Question Maker authenticate every request by forwarding the `Cookie` header to Core's `/api/sessions/validate` rather than keeping their own session. Each result carries an `authOk` flag confirming the navigation actually landed on the target page; the run exits non-zero if any page fails that check. Full rationale in the navigation helpers in [`scripts/mobile-audit/lib.mjs`](scripts/mobile-audit/lib.mjs).

Env overrides (`CORE_URL`, `AI_TUTOR_URL`, `QM_URL`, `AUDIT_EMAIL`, `EDUAI_LOCAL_SEED_PASSWORD`, `MOBILE_AUDIT_OUT_DIR`) are documented in the script header in [`scripts/mobile-audit/run.mjs`](scripts/mobile-audit/run.mjs).

## Route-scoped chat stylesheet (EduAI Core, `#1222`)

`apps/core/app/app.css` is render-blocking on every route, so vendor CSS that only chat-style surfaces need must not be imported there. KaTeX and Streamdown's stylesheets live in [`apps/core/app/styles/chat-markdown.css`](apps/core/app/styles/chat-markdown.css), imported from [`apps/core/app/components/chat/chat-message.tsx`](apps/core/app/components/chat/chat-message.tsx) — the one component every Core markdown surface renders through. React Router emits it as a route-scoped `<link>` in the server-rendered HTML, so `/chat`, `/chat/:chatId`, `/admin/chat`, `/admin/users` and `/dashboard` load it and Core's other 20 page routes do not.

Two constraints when touching this:

- The `@source` directives for `streamdown` stay in `app.css`. Streamdown's own markup is styled with Tailwind utilities that must be emitted into the global sheet; removing them silently unstyles chat.
- Re-adding `@import "katex/dist/katex.min.css"` to `app.css` puts ~18KB of rules and the KaTeX web fonts back on every route. [`apps/core/app/tests/unit/chat-markdown-css-scope.test.ts`](apps/core/app/tests/unit/chat-markdown-css-scope.test.ts) fails if that happens.

## Getting started

This project uses [Turborepo](https://turbo.build/) to orchestrate tasks across all apps and packages. You only need to run from the monorepo root.

```bash
# 1. Install all workspace dependencies and auto-create per-app .env files from examples
npm install

# 2. Start Docker databases + all dev servers in one command
npm run dev
```

`npm run dev` automatically starts the Docker databases before spinning up all apps via Turborepo. On macOS, Docker Desktop is started automatically if it is not already running. On other platforms, start Docker manually before running `npm run dev`.

On first run (or after a database wipe), the Core and AI Tutor databases are seeded automatically with development data — users, courses, topics, questions, and AI Tutor prompt templates. Subsequent dev restarts detect existing data and skip the seed, so normal restarts are not slowed down.

**Local fixture password** — before starting Core or running a seed, generate a unique password for this disposable local database and export it as `EDUAI_LOCAL_SEED_PASSWORD`:

```bash
export EDUAI_LOCAL_SEED_PASSWORD="$(openssl rand -base64 24)"
npm run dev
```

Keep this value local and use the same shell/environment for local tools that sign in as a seeded account. The seed refuses to run without this explicit local-only secret and the required loopback/development settings; never copy it to a shared or production system.

**Seeded dev accounts** — all use the local-only value in `EDUAI_LOCAL_SEED_PASSWORD`

| Role | Email | Name |
| --- | --- | --- |
| ADMIN | `admin@eduai.local` | EduAI Admin |
| UNIT_ADMIN | `unitadmin.cosc@eduai.local` | COSC Unit Admin |
| UNIT_ADMIN | `unitadmin.multi@eduai.local` | Multi-Unit Admin |
| INSTRUCTOR | `instructor.cs@eduai.local` | Dr. Ada Lovelace |
| INSTRUCTOR | `instructor.math@eduai.local` | Dr. Emmy Noether |
| INSTRUCTOR | `instructor.sci@eduai.local` | Dr. Marie Curie |
| INSTRUCTOR | `instructor.hum@eduai.local` | Dr. Hannah Arendt |
| STUDENT (+ course TA) | `ta.cs@eduai.local` | Sam Carter |
| STUDENT (+ course TA) | `ta.math@eduai.local` | Riley Chen |
| STUDENT | `student1@eduai.local` | Alex Patel |
| STUDENT | `student2@eduai.local` | Brooke Kim |
| STUDENT | `student3@eduai.local` | Cameron Lee |
| STUDENT | `student4@eduai.local` | Devon Singh |
| STUDENT | `student5@eduai.local` | Erin Walsh |

The two `ta.*` accounts are seeded with platform role **`STUDENT`** and an `Enrollment` row carrying `EnrollmentRole.TA` on their course. `TA` is not a platform `UserRole` — the enum is `ADMIN | UNIT_ADMIN | INSTRUCTOR | STUDENT` — so course-level TA powers come from the enrollment, not the account. See [`docs/ARCHITECTURE.md` §7.2](docs/ARCHITECTURE.md#72-rbac-role-model--permissions).

**Account password policy** — sign-up and invitation-acceptance forms show the requirements live. Use either a passphrase of at least 16 characters, or at least 8 characters containing uppercase and lowercase letters, a number, and a symbol.

After `npm install`, each app gets a `.env` copied from its `.env.example` (only if one doesn't already exist). Fill in any secrets (auth keys, API keys) before the relevant features will work. See each app's `.env.example` for what is required, or [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) for a consolidated reference of every variable across the monorepo.

**Service API key (`EDUAI_API_KEY`)**

AI Tutor and Question Maker make server-to-server calls to Core for several features: bug report submission, enrollment sync, topic sync, question push, listing importable courses, and AI-assist LLM calls (Question Maker question generation and AI Tutor tutor/supervisor loops proxied to Core's stateless `/api/completion`; the interactive course chat UI continues to use `/api/chat`). Core also calls back out to both extensions to cascade a course delete (see below). These calls are authenticated with a shared secret called `EDUAI_API_KEY`.

Core applies the same Redis-backed sliding-window limit to `/api/chat` and `/api/completion`; see [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) for configuration, identity, response, and Redis-fallback semantics.

You must set the **same value** in all three services:

| File | Variable |
| --- | --- |
| `apps/core/.env` | `EDUAI_API_KEY` |
| `apps/extensions/ai-tutor/server/.env` | `EDUAI_API_KEY` |
| `apps/extensions/question-maker/.env` | `EDUAI_API_KEY` |

Generate a value with:

```bash
openssl rand -hex 32
```

Without this key the following features will not work: bug report submission from AI Tutor and Question Maker, AI Tutor course import from Core, AI Tutor enrollment sync, Question Maker topic/question push to Core, Question Maker AI chat / question generation (proxied to Core), and cascade-delete propagation from Core to both extensions.

**Cascade-delete propagation (`QM_BACKEND_URL`, `AI_TUTOR_SERVER_URL`)**

When a course is deleted in Core, Core pushes a best-effort delete to QM and AI Tutor's internal endpoints (`DELETE /api/internal/courses/:coreCourseId` / `:coreOfferingId`, service-key authenticated) so linked data doesn't outlive the course. Set these in `apps/core/.env` to point at each extension's backend:

| Variable | Default (dev) |
| --- | --- |
| `QM_BACKEND_URL` | `http://localhost:8000` |
| `AI_TUTOR_SERVER_URL` | `http://localhost:4000` |

Leave either unset in an environment where that extension isn't running — the push is skipped silently for that extension, and its own daily reconcile cron will delete the local mirror on its next run instead (eventual-consistency safety net).

**Dev server ports**

| App | URL |
| --- | --- |
| EduAI | http://localhost:3000 |
| AI Tutor frontend | http://localhost:3001 |
| AI Tutor server (API) | http://localhost:4000 |
| Question Maker frontend | http://localhost:5173 |
| Question Maker backend (API) | http://localhost:8000 |

**Other root scripts**

```bash
npm run build        # Build all apps (Turborepo caches outputs)
npm run lint         # Lint every workspace, then the non-workspace directories
npm run test         # All tests across all apps (unit + integration), via Turborepo
npm run test:unit    # Unit suites only, via Turborepo
npm run test:integration # Integration suites only, via Turborepo
npm run test:docker  # The same suites inside Docker (see "Running Tests")
npm run test:e2e     # Playwright end-to-end suites against the dockerized stack
npm run test:coverage # Coverage for all six test suites (backends + frontends)
npm run typecheck    # tsc across every workspace
npm run dbseed       # Force-seed all three databases (Core → AI Tutor → Question Maker)
npm run db:seed:perf # dbseed + volume/mutation pools for the perf harness
npm run test:pict:gen # Regenerate tests/models/*.cases.json inside the pinned PICT image
npm run perf:quality # jscpd + ts-prune + madge code-quality reports
npm run perf:endpoints # Endpoint response-time sweep (needs a running, seeded stack)
npm run perf:pages   # Per-page browser vitals sweep (needs a running, seeded stack)
npm run syncpack:check # Check dependency-version alignment across workspaces
npm run kill:ports   # Free the dev ports before starting the stack
```

## Lint, format and typecheck (`#1275`, `#1276`)

The same six commands work at the repo root and inside any workspace. At the root they fan out through Turborepo; inside a workspace they act on that workspace alone.

```bash
npm run lint          # oxlint — fails on errors, reports warnings
npm run lint:fix      # oxlint --fix (auto-fixable rules only)
npm run format        # oxfmt — rewrites files
npm run format:check  # oxfmt --check — reports without writing
npm run typecheck     # tsc — every workspace carries a tsconfig
npm run test          # vitest
```

Configuration lives in exactly two files, both at the repo root: [`.oxlintrc.json`](.oxlintrc.json) and [`.oxfmtrc.json`](.oxfmtrc.json). oxlint and oxfmt resolve their config by walking up from the working directory, so workspaces do not carry their own copies and there is nothing to keep in sync.
Change a rule in one place and every app follows.

A few things worth knowing before you touch the setup:

- **Errors gate, warnings do not.** oxlint exits non-zero only on errors, and the `Lint & Typecheck` CI job inherits that. The repo still carries roughly 900 warnings; burning them down belongs to `#1277`, `#1278` and `#1279`.
- **JavaScript-only workspaces typecheck with `checkJs` off.** The Question Maker backend, the question-maker extension root and the example extension contain no TypeScript at all, so their `tsconfig.json` runs `tsc` over the `.js` sources with `allowJs` on and `checkJs` off: imports and syntax are checked, JS types are not. Turning `checkJs` on reports 72 errors in the QM backend alone (1103 with `strict`) — a code change, not a toolchain one, and `#1278`'s to make. What matters here is that `turbo run typecheck` no longer silently skips those three workspaces.
- **`no-console` is off on purpose.** The server-path policy is `#1277`'s to set, via `overrides` in the shared config.
- **Formatting is enforced.** The repo was swept with `oxfmt --write` in one isolated commit (1482 files), and `format:check` runs in the `Lint & Typecheck` CI job. The sweep commit is listed in [`.git-blame-ignore-revs`](.git-blame-ignore-revs) so `git blame` skips it; run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once to get the same behaviour locally. GitHub applies the file automatically. Every SHA in that file is checked for resolvability by the `Validate blame-ignore revs` CI step, so a rebase that mints a new SHA fails loudly instead of quietly leaving `git blame` pointed at the sweep forever.
- **oxfmt is pinned exactly, not with a caret.** It is pre-1.0, so a minor bump can change its output, and a floating range would let a fresh install reformat files the swept tree considers clean — putting CI at odds with what you get locally. Bumping it is a deliberate commit that re-runs the sweep.
- **oxfmt is not idempotent in a single pass.** During the sweep, some files under `question-maker-backend` still failed `--check` after the first `--write`. If you re-run it wholesale, loop until `--check` is clean rather than trusting one pass.
- **Do not assert on source formatting in source-text tests.** A few tests read a source file and assert on its literal text; three in `ai-tutor/app/tests/unit/chat-markdown-css-scope.test.ts` pinned single quotes around import specifiers and went red in the sweep. Quotes are only the case that bit us — spacing, line breaks and trailing commas are all the formatter's to decide, and `printWidth` can move any of them. Assert on the thing you mean (that the import exists) with a regex loose enough that reformatting the line cannot change the answer.
- **A pre-commit hook runs oxfmt and oxlint on staged files**, installed by lefthook via the root `prepare` script. Use `git commit --no-verify` to bypass it, or `npx lefthook run pre-commit` to run it by hand.
- **The format scripts pass `.`, not a list of directories.** `ignorePatterns` in `.oxfmtrc.json` already scopes oxfmt to JavaScript and TypeScript, so checking the whole repo takes well under a second and cannot miss a new top-level directory. A hand-maintained directory list would go stale the first time someone adds one.
- **oxfmt is scoped to JavaScript and TypeScript on purpose.** It also formats Markdown, JSON, YAML, CSS and HTML, which is more than this repo wants it to own. Without those entries in `ignorePatterns`, `oxfmt .` reflows all 151 tracked Markdown files (including `CHANGELOG.md`, which merges under a union driver — reflowing it would break that), rewrites the nine GitHub Actions workflows, and rewrites data JSON such as `apps/core/data/routing-knn-exemplars.json`. It also reflowed a `--font-sans` declaration in `packages/ui/src/styles/base.css` across lines, which is valid CSS but fails `self-hosted-font.test.ts`. Those extensions are therefore in `ignorePatterns`. Removing them from that list is a decision, not a cleanup.
- **The two tools exclude paths differently, and the mismatch is deliberate.**
  Where a workspace contains a nested workspace — ai-tutor over `server/`, question-maker over `app/` — the lint scripts use `oxlint . --ignore-pattern server` while the format scripts use `oxfmt . '!server'`. oxfmt rejects `--ignore-pattern` outright ("not expected in this context"), and oxlint ignores a bare `'!server'` positional and walks the directory anyway. Keep each tool on its own form; making them match breaks one of them.

**Fleet routing smoke tests (Core)**

From `apps/core`, use the fleet smoke commands to verify the configured vLLM hosts and extension-style routing:

```bash
npm run fleet:smoke              # health-check interactive and heavy hosts
npm run fleet:extensions:smoke   # exercise AI Tutor and Question Maker routing
```

These commands require `EDUAI_API_KEY` plus a fleet registry. The preferred form is `apps/core/fleet.config.json` (copy [`fleet.config.example.json`](apps/core/fleet.config.example.json); the real file is gitignored because it is host-specific); `VLLM_FLEET_CHAT_URLS` / `VLLM_FLEET_HEAVY_URL` are the legacy fallback used only when no config file is found.
`VLLM_FLEET_HEAVY_URL` is optional; background requests fall back to the chat pool when it is not configured. Every host that may receive a request must also be listed in `VLLM_TRUSTED_BASE_URLS`, the SSRF allowlist. See [`docs/rag-ai/MODEL_ROUTING.md`](docs/rag-ai/MODEL_ROUTING.md) for routing details.

To run tasks for a single app, use Turborepo's filter flag directly:

```bash
npx turbo run dev --filter=ai-tutor --filter=ai-tutor-server   # AI Tutor frontend + server
npx turbo run dev --filter='question-maker-*'         # Question Maker frontend + backend
```

## Databases and Redis (Docker)

The local data services are defined in [`docker-compose.dev.yml`](docker-compose.dev.yml) at the repo root. Apps still run on the host via Turborepo; Compose only starts the data services.

Default host ports (override via root `.env` — copy from [`.env.example`](.env.example)):

| Service | Container name | Default port | DB name / purpose | User / password |
| --- | --- | --- | --- | --- |
| EduAI (pgvector) | `eduai-db` | `54320` | `eduai` | `postgres` / `postgres` |
| AI Tutor | `eduai-ai-tutor-db` | `54321` | `ai-tutor` | `postgres` / `postgres` |
| Question Maker | `eduai-question-maker-db` | `55432` | `question-maker` | `postgres` / `password` |
| Core Redis | `eduai-redis` | `63790` | Shared `/api/chat` + `/api/completion` rate limits (live); async AI-job queue (dormant) | none |

Redis is **not** optional: it backs the sliding-window rate limits on `/api/chat` and `/api/completion`. The BullMQ AI-job queue that also uses it is hard-disabled pre-MVP — see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#async-ai-job-worker--currently-disabled).

Individual database commands:

| Command | Services |
| --- | --- |
| `npm run docker:dev:db` | All three databases **and** Redis (via `scripts/dev-db.js`, which also clears stale port bindings first) |
| `npm run docker:dev:db:eduai` | EduAI DB only |
| `npm run docker:dev:db:ai-tutor` | AI Tutor DB only |
| `npm run docker:dev:db:question-maker` | Question Maker DB only |
| `npm run docker:dev:db:down` | Stop and remove Compose services (data volumes are kept) |
| `npm run docker:dev:db:logs` | Follow database logs |
| `npm run docker:dev:nuke` | **Full teardown** — stop all services and delete all data volumes (irreversible; use when you need a clean slate) |

`docker compose up --wait` requires Docker Compose v2 with healthcheck support.

**Not every database object is declared in `schema.prisma`.** Prisma cannot express
generated columns, ivfflat indexes or a `WHERE` predicate on a unique index, so those
live in hand-written files under `apps/core/prisma/migrations/` and are applied to
deployed databases by `prisma migrate deploy`. Integration databases are provisioned
with `prisma db push`, which reads only `schema.prisma` and therefore skips them —
`apps/core/app/tests/globalSetup.ts` re-applies each one explicitly. **Add a raw-SQL
migration to that file in the same change**, or the object is silently missing from
every integration run and any test meant to prove it is enforced passes for the wrong
reason. Current entries: the `material_chunks.content_tsv` generated column, the
`material_embeddings` ivfflat index, and the partial unique index
`courses_code_section_year_term_active_key` (`#1842`, re-keyed in `#1811`), which lets
a soft-deleted course release its `(code, section, year, term)` identity so the same
course can be created again (or restored).

### Inspecting the database

**Recommended: use a GUI client** such as [DBeaver](https://dbeaver.io/) (free, cross-platform) or [pgAdmin](https://www.pgadmin.org/). Connect with the credentials from the table above and `localhost` as the host. The GUI lets you browse tables, run queries, and inspect data without memorising psql commands.

**Terminal access via psql** (if you prefer the CLI):

```bash
# 1. Open a shell inside the container you want to inspect
docker exec -it eduai-db bash                # EduAI DB
docker exec -it eduai-ai-tutor-db bash       # AI Tutor DB
docker exec -it eduai-question-maker-db bash # Question Maker DB

# 2. Inside the container, launch psql as the postgres user
psql -U postgres

# 3. Connect to the database you want
\c eduai          # or ai-tutor, question-maker

# 4. List all tables in the current schema
\dt

# 5. Query a table (example — adjust table name as needed)
SELECT * FROM "user";

# 6. Exit psql and the container
\q
exit
```

> **Tip:** Table names are case-sensitive in Postgres when quoted. Use double quotes around mixed-case names (e.g. `SELECT * FROM "CourseOffering";`).

**Connecting with DBeaver / pgAdmin:**

1. Open DBeaver and choose **New Connection → PostgreSQL**.
2. Set the fields:
   - **Host:** `localhost`
   - **Port:** use the port from the table above (`54320`, `54321`, or `55432`)
   - **Database:** `eduai`, `ai-tutor`, or `question-maker`
   - **Username:** `postgres`
   - **Password:** `postgres` (or `password` for Question Maker)
3. Click **Test Connection** — if Docker is running the DB container you should see a success message.
4. Click **Finish** to save the connection.

## Running Tests

Locally, all test suites run inside Docker. This ensures every developer uses an identical Node version, dependency tree, and database state regardless of what is installed locally.

> **Note:** CI (`.github/workflows/pr-tests.yml`) runs the unit/integration suites natively on the runner via `turbo run test` against Postgres service containers instead — remote runners get no Docker layer cache, so the containerized suites rebuilt every image (including a full `npm ci` per image) on every run. E2E still runs the full dockerized stack, with image layers cached in the GitHub Actions cache.

### Prerequisites

- Docker Desktop running
- Dependencies installed locally (`npm install`) — only needed to invoke the npm scripts; the actual test execution happens inside containers

### Running tests

From the monorepo root:

#### Run everything
```bash
npm run test:docker              # all unit + integration suites, in Docker
npm run test:docker:unit         # all unit suites only, in Docker
npm run test:docker:integration  # all integration suites only, in Docker
npm run test:e2e                 # all e2e suites (Playwright, full stack in Docker)
```

`test:e2e` boots the whole stack, which is slow when you only care about one app. `E2E_SUITES` narrows both the containers it starts and the specs it runs — `all` (default), `core`, `ai-tutor`, `question-maker`, `cross-service`, or a comma-separated list:

```bash
E2E_SUITES=ai-tutor npm run test:e2e
```

The e2e stack publishes ports 3000/3001/4000 (and 5173/8000 for Question Maker), so stop any local `npm run dev` servers first — Docker will otherwise start the containers with those ports unpublished and the run will silently hit your dev servers instead.

#### Two runners, one naming scheme

`test`, `test:unit` and `test:integration` are the same three commands everywhere: at the root they fan out through Turborepo, inside a workspace they run that workspace's vitest directly, and CI (`.github/workflows/pr-tests.yml`) invokes the same Turborepo tasks. The Docker path keeps the identical suite split under a `test:docker*` prefix, so picking a runner is a prefix choice rather than a difference in what the bare names mean.

Before `#1276` the root `test:unit` / `test:integration` scripts ran the Docker path while root `test` ran Turborepo, so the same name meant a different runner depending on which of the three you typed.

### Coverage

Each app exposes a `test:coverage` script (Vitest V8 coverage). From the monorepo root:

```bash
npm run test:coverage   # Aggregates coverage for all six suites (backends + frontends) via Turborepo
```

> **Note:** The root `test:coverage` command covers the three backends (Core, AI Tutor server, Question Maker backend) and the three frontend/UI suites (`@eduai/ui`, AI Tutor client, Question Maker frontend).

Run a single app's coverage from its own directory with `npm run test:coverage`. Generated coverage report directories are gitignored.

### PICT combinatorial models

```bash
npm run test:pict:gen   # Regenerate tests/models/*.cases.json from their .pict sources
```

Runs `pict` inside a pinned Docker image (built on first use) rather than a host install — a native `pict` build isn't reproducible across platforms. See [TESTS.md](TESTS.md#pict-combinatorial-tests) for why, how to add a model, and the model/oracle/world-builder split.

### Integration tests

#### Run by component
```bash
# EduAI (core SSR app)
npm run test:eduai
npm run test:eduai:unit
npm run test:eduai:integration

# AI Tutor
npm run test:ai-tutor

# AI Tutor — frontend app (WARNING: ai-tutor has no integration tests)
npm run test:ai-tutor:app
npm run test:ai-tutor:app:unit
npm run test:ai-tutor:app:integration

# AI Tutor — Express server
npm run test:ai-tutor:server
npm run test:ai-tutor:server:unit
npm run test:ai-tutor:server:integration

# Question Maker
npm run test:qm
npm run test:qm:app
npm run test:qm:app:unit
npm run test:qm:app:integration

# Question Maker — frontend app
npm run test:qm:app:unit
npm run test:qm:app:integration

# Question Maker — Express server
npm run test:qm:server
npm run test:qm:server:unit
npm run test:qm:server:integration
```

Individual commands use `docker compose run --rm`, which starts only the containers that suite needs (e.g. a Postgres instance for integration tests), streams output directly to your terminal, and exits with the test process's exit code.

The full-suite commands (`test:docker`, `test:docker:unit`, `test:docker:integration`) run through `scripts/test-in-docker.sh`, which builds all images in parallel, runs each suite sequentially, reports a per-suite pass/fail summary, and cleans up containers on exit.

## Git hooks

Hooks are managed by [**lefthook**](https://github.com/evilmartians/lefthook) from [`lefthook.yml`](lefthook.yml) at the repo root, installed automatically by the root `prepare` script on `npm install`.

One `pre-commit` hook runs two jobs in parallel over **staged** `.js/.jsx/.mjs/.cjs/.ts/.tsx` files only, so hook time scales with the change rather than the repo:

| Job | Command |
| --- | --- |
| `oxfmt` | `npx oxfmt --check {staged_files}` |
| `oxlint` | `npx oxlint --quiet {staged_files}` — errors only; the repo still carries ~900 warnings that would otherwise bury them |

```bash
npx lefthook run pre-commit   # run the hook by hand
git commit --no-verify        # bypass it for one commit
```

> The legacy per-app hooks in `apps/extensions/ai-tutor/.githooks/` are superseded by the root lefthook config and are not installed by anything.

## New extension API pilot

The private API under `/api/extensions/v1` is for newly registered extensions. [Pilot setup and request examples](docs/extension-consumer-api.md) describe HTTPS, scoped grants and filtered OpenAPI downloads. Existing Tutor, Question Maker and Chat integrations keep their current authentication and routes. Run `npm run openapi:consumer-check` to check both filtered contracts and the private route inventory without publishing them. The pilot guide also covers rate limits and rejected-request diagnostics.

### Extension management

Registrars can open Extensions in Admin. Owners can go directly to `/extensions` to see their registrations. The workspace includes contextual instructions for registration, role assignments, credentials and reports. The API Studio runs in its [separate repository](https://github.com/EduAI-Lab/eduai-api-studio). See the [workspace walkthrough](docs/extension-consumer-api.md#extension-workspace) for permissions, credentials and API previews.

### Core behind a local HTTPS proxy

For a TLS terminator on the same host, set `CORE_TRUST_LOOPBACK_PROXY=1` only with an explicit `HOST=127.0.0.1` or `HOST=::1` and an HTTPS `BETTER_AUTH_URL`. Restrict the public host and overwrite the forwarded protocol and client address at the proxy. Core ignores forwarded host overrides in this mode. Keep the flag off for direct connections.
# Extension role eligibility

Registrar-defined extension roles may require live Core permissions through `core_permissions` (`developer`, `admin`). Every configured permission must be held by the linked, active, verified non-test Core account. An explicit current assignment and resource access remain required. Roles without this setting retain their existing behavior. See [the integration plan](docs/api-studio-extension-integration-plan.md).

### Guided extension registration

The Extensions workspace provides a guided registration flow, searchable account selection and a one-time API Studio configuration handoff. See the [manifest guide](docs/extension-manifest.md) and [design plan](docs/guided-extension-registration-plan.md).
