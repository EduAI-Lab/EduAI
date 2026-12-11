# Question Maker

Full-stack extension for course question banks and assessments (AI authoring, OCR, Canvas import/export, variant workflows).

**Auth:** no local JWT/password accounts. The browser holds the Core session cookie; the backend validates it via Core `POST /api/sessions/validate` (`app/backend/src/middleware/auth.js`).

## Develop from the monorepo root

```bash
# from repo root
npm install
npm run dev
# Question Maker only:
npx turbo run dev --filter='question-maker-*'
```

| Process | URL |
|---------|-----|
| Frontend | http://localhost:5173 |
| Backend API | http://localhost:8000 |

Env file: `apps/extensions/question-maker/.env` (from `.env.example`). `EDUAI_API_KEY` must match Core. See [root README](../../../README.md).

Nested: [Backend README](app/backend/README.md).

### Optional: Compose-only stack

There is no `npm run dev:up`/`dev:down`/`dev:logs` wrapper script (this extension's `package.json` has
none) — the QM-centric Docker Compose workflow is invoked directly against `docker-compose.dev.yml`
from this directory, e.g. `docker compose -f docker-compose.dev.yml up` / `down` / `logs -f`. Prefer
the monorepo root path for normal platform development.

## Tech stack

| Layer | Technology |
|-------|------------|
| Frontend | React, Vite, React Router, Tailwind, Radix/shadcn-style UI |
| Backend | Express (ESM), Prisma, PostgreSQL |
| Auth | Core session cookie validation |
| Integrations | Core API (service key + cookie), Canvas LMS via Core's proxy routes (per-user credentials, stored in Core since #1084) |
| Testing | Vitest (unit + integration) |

## Project structure

```text
question-maker/
├── app/backend/     # Express/Prisma API
├── app/frontend/    # Vite UI
├── docs/
├── .env.example
└── README.md
```

## Features (overview)

Question bank + variants; assessments; Core course/topic sync; Canvas import/export; OCR; AI generation via Core; bug reports.

High-level API prefixes: `/api/auth`, `/api/course`, `/api/topics`, `/api/questions`, `/api/assessments`, `/api/eduai`, `/api/canvas`, `/api/assessment-variant`, `/api/bug-reports`, `/api/internal`.

**UI routes** are course-centric: `/dashboard` (default landing), `/courses` (course picker, role-scoped), `/courses/:courseId` (tabbed workspace — Overview / Questions / Banks / Assessments / Canvas), `/courses/:courseId/questions/new`, `/courses/:courseId/questions/:questionId/edit`, `/courses/:courseId/banks/:bankId`, `/courses/:courseId/assessments/:assessmentId`, `/courses/:courseId/assessments/:assessmentId/variants`, `/library` (cross-course question search), `/settings`, `/help`, `/admin/bug-reports` (ADMIN only). There is no `/login` route — sign-in is handled entirely by Core; `QmAppGate` (`src/components/auth/QmAppGate.tsx`) redirects unauthenticated visitors to Core. Older paths (`/home`, `/question-bank`, `/assessments`, `/assessments/:id/builder`, `/assessment-variant`, `/study`) still resolve but only as redirects into the routes above (`src/App.tsx`).

## Adding questions to a bank

Set course topics when creating a bank or use **Edit bank topics** later. The saved topics initialize the **Add questions** filters. Search existing questions by text or ID and narrow by type, difficulty, or one or more topics. Questions match when their primary topic or a secondary topic on the displayed draft is selected. Filtering preserves checked questions.

When creating a question, select any of the banks that share a primary or secondary topic. In the AI review step, batch bank selections apply only to drafts with matching topics. Each draft can override its own bank selections.

In **Questions** and in a bank, cards start collapsed with up to three lines of the prompt. Answer choices and written answers appear when you expand a card with its chevron. **Expand all** and **Collapse all** in the header apply to the visible cards on the current page. Filtering preserves the expansion state of cards hidden by the filter. Select the card itself to open question details.

Choose **Edit banks** from a question card’s actions menu in the Questions list, a bank-filtered view, or the question details to manage the memberships of the question and all its variants. Current banks start checked. You can select banks individually or use **Select all banks**. At least one bank must stay selected. Saving applies only the checkboxes you changed and preserves other membership edits made while the dialog was open. If the bank list fails to load, the dialog shows an error and blocks saving.

Deploy the Core database migration before enabling bank topics in QM. Existing banks start with empty topic lists. Topics are stored on banks and questions. The follow-up migration removes the unused membership topic column only if it contains no topic IDs.


## AI question generation

Leave topics unselected to generate general questions, or select a primary topic and secondary topics to ground generation in their course files. New composers do not select the first topic automatically; remembered selections are restored, including a cleared selection. Use **Clear topics for general generation** to remove a remembered selection. You can create, save, or import questions without a primary topic. **Add topic** in Details can create the course's first topic.

An untagged question has no primary-topic badge. Secondary topics still appear on its card. Set a primary topic before marking a question reviewed in a course linked to Core. Attempting to review an untagged variant in such a course returns HTTP 422 with code QM_PRIMARY_TOPIC_REQUIRED_FOR_PUBLISH and preserves the draft. Deleting a primary topic clears that reference and preserves the question and its variants. Topic-restricted assessments require a matching primary topic.

For API clients, omit `primaryTopicId` or send `null` when creating an untagged question. Send `primaryTopicId: null` on update to clear it. Omitting that field on update preserves the saved topic. For AI generation, omit `topicIds` or send `null` or `[]` to generate without course-file grounding. Apply the Question Maker migrations `20261208120000_allow_null_question_primary_topic` and `20261208130000_preserve_questions_when_topic_is_deleted` before deploying this version.

For explicitly selected topics, Question Maker maps them to Core and retrieves passages from their linked, processed course files. Each selected topic must be synchronized with Core and covered by usable material. Foreign topics, missing files, or denied retrieval stop generation before the model is called; an unusable selected topic never silently falls back to general generation.

Core's `POST /api/courses/:courseId/topic-material-context` accepts `topicIds` and an optional `query` in its JSON body. It requires the caller's session and at least TA course access, and returns a non-cacheable response. Question Maker forwards the caller's cookie for this retrieval and never retries a denied request with its service key. Core selects accepted, active topics and non-deleted READY files, deduplicates shared files, and ranks passages within each eligible file. Retrieval allows up to 20 selected topics and 40 files within a 48,000-character total context budget; missing chunks may fall back to extracted text from the same file.

In the AI composer, **Save** persists the selected drafts and keeps the composer open. Saved drafts are removed from the pending list; unselected drafts remain. You can generate another batch and continue saving. **Save and Exit** persists the selected drafts and returns to the course. Both actions use the Draft/Reviewed and sharing choices and disable saving during writes; after a partial failure, already-saved drafts are removed so retrying does not save them again.

Each composer request can generate up to **10 multiple-choice questions** or **5 written-response questions**. Drafts appear as each validated batch finishes. **Stop generation** keeps the drafts already received. If generation ends early, the composer reports how many drafts it received so you can review and save them.

The original `POST /api/eduai/generate-questions` endpoint also accepts `streaming: true` for a newline-delimited JSON response. Existing clients can continue requesting a JSON response at the same URL. The composer accepts both response formats. Generation uses at most two concurrent batches, usually one question per batch and up to two for Qwen 2B multiple-choice generation. Repeated or incomplete drafts are excluded and can be replaced within the request budget.

JSON and streaming requests use the same default difficulty mix when the caller omits one. The composer sends the difficulty selected in the UI.

Main question generation defaults to a 120-second provider-call timeout and a 240-second overall deadline, including a possible JSON-repair call. Configure these independently with `QM_GENERATE_PROVIDER_TIMEOUT_MS` and `QM_GENERATE_DEADLINE_MS`; keep the overall deadline below the web proxy's 300-second timeout. Other AI operations retain their existing budgets.

See the test inventory for [selected-topic file grounding](../../../TESTS.md#question-maker-selected-topic-file-grounding), [progressive generation](../../../TESTS.md#question-maker-progressive-generation), and [focused coverage for optional topics and rate limits](../../../TESTS.md#focused-coverage-for-optional-topics-and-rate-limits).

## Environment variables

Copy `.env.example` → `.env` in **this directory**. Full commented list lives in `.env.example`. Canvas API keys are **not** set here — users connect Canvas from the app.

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | QM Postgres (`postgres:5432` inside production Compose; host port `55432` is monorepo dev only) |
| `CORE_URL` | Yes | Core base URL for session validation |
| `EDUAI_API_KEY` | For Core S2S / AI | Must match Core |
| `EDUAI_API_URL` | For AI proxy | Core API base |
| `ENCRYPTION_KEY` | Yes in production | AES-256-GCM key (`utils/encryption.js`). Canvas credentials are stored in Core now, not here (#1084) — this key only remains required for the one-time `migrate-canvas-integrations-to-core.mjs` copier and any legacy encrypted values still on disk |
| `CORS_ORIGINS` | Yes | Allowed browser origins |
| `EDUAI_IGNORED_COURSE_CODES` | No | Comma-separated codes hidden in the course list |
| `GROQ_API_KEY` | No | Direct LLM provider for question generation |
| `OPENAI_API_KEY` | No | Same |
| `DEEPSEEK_API_KEY` | No | Same |
| `DEFAULT_NUM_QUESTIONS`, `MAX_QUESTIONS` | No | AI batch limits |
| `QM_MAX_EXTRACT_TEXT_CHARS`, `QM_MAX_EXTRACT_CHUNKS`, `QM_MAX_EXTRACT_PROVIDER_CALLS` | No | OCR extraction caps (defaults: 120000 chars, 24 chunks, 36 EduAI calls) |
| `QM_EXTRACT_DEADLINE_MS`, `QM_AI_PROVIDER_TIMEOUT_MS` | No | OCR total/provider deadlines (defaults: 180s / 30s) |
| `QM_EXTRACT_CONCURRENCY` | No | OCR chunks extracted at once (default: 3) |
| `QM_GENERATE_PROVIDER_TIMEOUT_MS`, `QM_GENERATE_DEADLINE_MS` | No | Main EduAI question-generation model call / total operation deadlines (defaults: 120s / 240s, including JSON repair). Other AI operations retain their existing budgets. |
| `QM_GENERATE_PROMPT_MAX_CHARS` | No | Legacy generation prompt cap (default: 12000 chars) |
| `QM_AI_RATE_LIMIT_WINDOW_MS`, `QM_AI_RATE_LIMIT_MAX` | No | Caller-keyed AI request quota (defaults: 15 minutes / 60 requests) |

The upload dialog mirrors the server's 120,000-character OCR cap and rejects
PDF/image/TXT files larger than 20 MiB before reading or starting OCR.
| `COURSE_ACCESS_SYNC_TTL_MS` | No | Cache TTL (ms, default `60000`) for the synced Core enrollment access mirror and ADMIN catalog behind `GET /api/course` (#1206/#1410) |
| `USER_ROW_CACHE_TTL_MS`, `USER_ROW_CACHE_MAX` | No | How long (ms, default `900000`) `requireAuth` remembers that a user's local FK row exists for side-effect-free reads, and the max ids held per process (default `5000`). Mutating requests and course/question mirror reads always re-run the upsert before dependent writes; set either to `0` to disable read caching (#1388) |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX` | No | Production rate limiting |
| `BUG_REPORT_ADMIN_EMAILS` | No | Extra admin emails for bug triage (see [onboarding.md](../../../docs/question-maker/developer/onboarding.md)) |
| `VITE_API_URL` | No | API origin; defaults to same-origin `/api` paths when unset |
| `VITE_CANVAS_DEFAULT_URL` | No | Optional reachable HTTPS Canvas host used to prefill development/test-mode connections; leave empty when testers use account-specific hosts |
| `TEST_DATABASE_URL` | Integration tests | Optional |

**Production Compose** requires `POSTGRES_PASSWORD_PRODUCTION` (see [docker-compose.yml](docker-compose.yml)). Automated server deploys use a read-only SSH deploy key or OS credential helper configured outside the application `.env`; see [cron.md](../../../docs/question-maker/developer/how-to/deployment/cron.md).

## Campus vLLM defaults

Question Maker’s EduAI chat / OCR / generation UIs default to the **campus vLLM** path (replacing the retired `gpt-oss:120b` Ollama model):

| Use case | Fallback model id | Notes |
| -------- | ----------------- | ----- |
| Generation / OCR / variants | `vllm:qwen3.5-9b-instruct` | Prefer the largest active campus model from Core’s `/api/ai-models` catalog when available |
| Connectivity probes (status chips) | `vllm:qwen3.5-2b-instruct` | Prefer the smallest active campus model; 20s timeout |
| Provider | `vllm` | Server-managed — no client API key. Legacy `forceProvider=ollama` still pins the campus path |

**Probe course context:** the `testApiKey` connectivity check uses Core's authenticated stateless `POST /api/completion` route and does not require a seeded or configured course. The probe never sends `courseId`/`courseCode`; a success/failure reflects only real auth/provider/connectivity state.

## Scripts

| Command | Where | Description |
|---------|-------|-------------|
| `npm run dev` | `app/backend` | API (migrate/generate/seed-if-empty + nodemon) |
| `npm run dev` | `app/frontend` | Vite UI |
| `npm test` / `test:integration` | backend or frontend | See package scripts |
| `docker compose -f docker-compose.dev.yml up` | extension root | Optional Compose stack (no npm wrapper script exists) |
| `docker compose -f docker-compose.dev.yml down` | extension root | Stop optional Compose stack |
| `docker compose -f docker-compose.dev.yml logs -f` | extension root | Follow optional Compose logs |
| `npm run seed:production` | extension root | Seed production-style questions (see script) |

### Backend (`app/backend`)

| Command | Description |
|---------|-------------|
| `npm run dev` | API with nodemon |
| `npm start` | Production start |
| `npm test` | Unit + integration Vitest suites (`vitest run && vitest run --config vitest.integration.config.js`) |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Integration tests only (needs DB) |
| `npm run lint` | `oxlint .` (not ESLint) |
| `npm run seed:production` | Seed script |

### Frontend (`app/frontend`)

| Command | Description |
|---------|-------------|
| `npm run dev` | Vite dev server |
| `npm run build` | Production build |
| `npm test` | Unit + integration Vitest suites |
| `npm run test:unit` | Frontend unit tests |
| `npm run test:integration` | Frontend integration tests |
| `npm run lint` | Lint |

## Testing

- Backend: `cd app/backend && npm test` / `npm run test:integration`
- Frontend: `cd app/frontend && npm test`
- Inventory: [`TESTS.md`](../../../TESTS.md), [test-plan.md](../../../docs/question-maker/developer/reference/test-plan.md)

## Documentation

| Topic                               | Where                                                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Testing (integration DB, commands)  | [test-plan.md](../../../docs/question-maker/developer/reference/test-plan.md)                                                                                                                                |
| Architecture and workflows          | [onboarding.md](../../../docs/question-maker/developer/onboarding.md)                                                                                                                    |
| Troubleshooting                     | [docs/troubleshooting/](../../../docs/question-maker/developer/README.md) — [monitoring-setup.md](../../../docs/question-maker/developer/how-to/monitoring-setup.md), [production-stability-fixes.md](../../../docs/question-maker/developer/reference/history/production-stability-fixes.md) |
| Deployment and CI/CD                | [README.md](../../../docs/question-maker/developer/how-to/deployment/README.md)                                                                                                                |
| Cron / scheduled pull on the server | [cron.md](../../../docs/question-maker/developer/how-to/deployment/cron.md)                                                                                                                    |
| CI/CD feature notes                 | [ci-cd.md](../../../docs/question-maker/developer/reference/history/ci-cd.md)                                                                                                                      |

The cron-based server job may be disabled or misconfigured. If releases do not appear, see [cron.md](../../../docs/question-maker/developer/how-to/deployment/cron.md) and [production-stability-fixes.md](../../../docs/question-maker/developer/reference/history/production-stability-fixes.md), or deploy manually per [README.md](../../../docs/question-maker/developer/how-to/deployment/README.md).

**In-app guide:** open `/help` after signing in.

**GitHub HTTPS:** for CI/CD or production `git pull`, use a Personal Access Token — align names with [.github/workflows/](.github/workflows/) and store secrets as in [README.md](../../../docs/question-maker/developer/how-to/deployment/README.md).

## License

MIT

### Generated-question readability and discard

Generation prompts request Markdown inside JSON question, choice and written-answer fields, with paragraphs, numbered tasks, fenced code and structured explanations. The review list renders that formatting, including equations; the editor offers a **Formatted preview** while keeping the Markdown source intact for saving. MCQ answer letters and correctness markers remain separate from the formatted choice text.

Each generated card has **Discard**, which removes only that pending draft. Discarded drafts never enter the save request. Discard is disabled while saving or generating; removing the final draft returns to the empty generation state so another batch can be requested.
