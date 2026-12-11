# Extension environment variables

Use these settings for local extension development. For shared releases, use the [platform deployment guide](../how-to/deployment.md) and the target environment's templates. Keep server secrets separate from public `VITE_*` settings. The [Core environment reference](environment.md) explains how the workspace loads environment files.

## `apps/extensions/ai-tutor/server/.env.example`

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | required | Postgres connection string |
| `NODE_ENV` | required | Runtime mode. The local template actively sets `development`, which `setup-env.js` copies or merges; production deployments must set `production` explicitly. |
| `PORT` | optional (default 4000) | Server port |
| `CORE_URL` | required | Core base URL — session validation and login redirect |
| `CORE_AUTH_TIMEOUT_MS` | optional (default 5000) | Finite deadline for Core session-validation and logout requests; invalid or non-positive values fall back to 5000 ms |
| `EDUAI_API_KEY` | required | Must match Core's `EDUAI_API_KEY` exactly (Core does not read admin-UI overrides) |
| `EDUAI_BASE_URL` | required | Core API base for course import/sync |
| `EDUAI_MODEL` | required | LLM model id, e.g. `google:gemini-2.5-flash` |
| `CORS_ORIGINS` | optional (`http://localhost:3001` only when `NODE_ENV` is explicitly `development` or `test`; otherwise empty/fail-closed) | Comma-separated canonical browser origins with no wildcards, paths, queries, fragments, or credentials (e.g. `http://localhost:3001,https://dev.aitutor.eduai.ok.ubc.ca`). Deployments must configure every trusted frontend origin. |
| `POLICY_CACHE_TTL_MS` | optional (default 30000) | TTL for cached Core RBAC policy flags |
| `EDUAI_CALL_TIMEOUT_MS` | optional (default 45000) | Timeout for a single EduAI chat completion round-trip in `callEduAI()` |
| `EDUAI_TURN_TIMEOUT_MS` | optional (default 50000) | Deadline for a whole study buddy turn (all tutor + supervisor calls); must stay below the client's 60s `CHAT_TIMEOUT_MS` |

Additional variables read by `server/src/**` but not all present in the example file:

| Variable | Default | Purpose |
|---|---|---|
| `ENCRYPTION_KEY` | — | AES-256-GCM key protecting the admin `EDUAI_API_KEY` override stored in `SystemSetting`. **Required in production** — without it the admin key-write endpoint fails closed (`503`) rather than persisting the secret in plaintext. Existing plaintext rows keep working, so enabling it later needs no migration |
| `EDUAI_ENFORCE_URL_CONSISTENCY` | off | `1` makes a `CORE_URL` / `EDUAI_BASE_URL` origin mismatch fail startup instead of only warning (`services/urlConsistency.js`, #225 SEAM-05) |
| `AI_KEY_VALIDATION_TIMEOUT_MS` | `5000` (45000 for OpenCode's authenticated probe) | Deadline for provider API-key validation calls |
| `AI_KEY_VALIDATION_MAX_TRACKED_USERS` | `10000` | Hard cap on per-process validation-limiter identities |
| `CORE_MIRROR_THROTTLE_MS` | — | Minimum interval between Core mirror refreshes |
| `CORE_PUBLIC_ORIGIN` | — | Public origin used when building browser-facing Core links behind a proxy |

`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `COOKIE_DOMAIN`, and `AI_SUPERVISOR_ENABLED` were removed per #817 — none are read anywhere in `server/src`. This server has no local Better Auth instance; it proxies session validation to Core (`CORE_URL`) via `middleware/auth.js`. The two-agent supervisor loop is now controlled by the admin-configured `AI_MODEL_POLICY` row, not an env var.

## `apps/extensions/ai-tutor/server/.env.test.example`

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Points at `aitutor_test` |
| `PORT` | Same test-fixture value as Core's `.env.test.example` |
| `EDUAI_API_KEY` | Fixed test value, not a real secret |
| `EDUAI_BASE_URL` | Test-time Core API base |

## `apps/extensions/question-maker/.env.example`

Copied to `apps/extensions/question-maker/.env`, read by both the backend (`app/backend/src/config/settings.js`) and the Vite frontend (`VITE_*` vars).

| Variable | Required | Purpose |
|---|---|---|
| `NODE_ENV` | required | `development` |
| `PORT` | optional (default 8000) | Backend port |
| `DATABASE_URL` | required | Postgres connection string (use `postgres:5432` host instead of `localhost:55432` inside Docker Compose) |
| `CORE_URL` | required | Core auth server — used by session validation middleware |
| `CORE_AUTH_TIMEOUT_MS` | optional (default 5000) | Finite deadline for Core session-validation and logout requests; invalid or non-positive values fall back to 5000 ms |
| `EXTENSION_URL` | legacy backend setting | The browser builds sign-in return URLs from its current location and configured Core origin. |
| `CORS_ORIGINS` | optional (default `http://localhost:5173`) | Comma-separated browser origins. The backend trims surrounding spaces. Set explicit origins for production. Wildcards are rejected outside development and test. |
| `ENCRYPTION_KEY` | required in production | 64-char hex (32 bytes); separate from Core's key and used when copying legacy Canvas credentials to Core |
| `LOG_LEVEL` | optional (default info) | Log verbosity |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX` | optional | Rate limiting |
| `EDUAI_API_URL` | required | Core origin used for AI completion, status, and model catalog calls |
| `EDUAI_API_KEY` | required | Must match Core's `EDUAI_API_KEY` |
| `EDUAI_IGNORED_COURSE_CODES` | optional | Comma-separated course codes hidden from the picker |
| `GROQ_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY` | optional | Direct LLM keys for question generation |
| `DEFAULT_NUM_QUESTIONS`, `MAX_QUESTIONS` | optional | Generation tuning, code defaults exist |
| `BUG_REPORT_ADMIN_EMAILS` | legacy | Bug report triage uses the ADMIN role from Core. |
| `VITE_API_URL`, `VITE_CORE_URL`, `VITE_AI_TUTOR_URL` | required (frontend) | Vite-time base URLs |
| `TEST_DATABASE_URL` | optional, commented out | See [Test env files](environment.md#test-env-files) — set to opt in to DB-backed integration tests locally |
| `POSTGRES_PASSWORD_PRODUCTION` | production only | `docker-compose.yml` production Postgres password |

Additional variables read by `app/backend/src/**` (all optional; defaults live in `src/config/settings.js` and the modules that read them):

| Variable | Default | Purpose |
|---|---|---|
| `COURSE_ACCESS_SYNC_TTL_MS` | `60000` | How long a caller's synced Core enrollment access (and the ADMIN full catalog) is reused before `GET /api/course` refreshes it from Core |
| `USER_ROW_CACHE_TTL_MS` / `USER_ROW_CACHE_MAX` | `900000` / `5000` | Memoizes the FK-integrity `users` upsert on side-effect-free reads. `0` disables it for reads; mutating requests always upsert |
| `CORE_MIRROR_THROTTLE_MS` | — | Minimum interval between Core mirror refreshes |
| `CORE_PUBLIC_ORIGIN` | — | Public Core origin used when building browser-facing links behind a proxy |
| `QM_MAX_EXTRACT_TEXT_CHARS` / `QM_MAX_EXTRACT_CHUNKS` / `QM_MAX_EXTRACT_PROVIDER_CALLS` / `QM_EXTRACT_DEADLINE_MS` / `QM_EXTRACT_CONCURRENCY` | `120000` / `24` / `36` / `180000` / `3` | OCR-extraction budgets |
| `QM_AI_PROVIDER_TIMEOUT_MS` / `QM_AI_OPERATION_DEADLINE_MS` / `QM_AI_PROVIDER_CALL_LIMIT` | `30000` / — / — | Per-call and per-operation AI deadlines and call ceilings |
| `QM_GENERATE_PROVIDER_TIMEOUT_MS` / `QM_GENERATE_DEADLINE_MS` | `120000` / `240000` | Separate provider-call and overall deadlines for main question generation, including a possible JSON-repair call. These leave other AI-operation budgets unchanged. Keep the overall deadline below the web proxy's 300000ms timeout. |
| `QM_AI_RATE_LIMIT_WINDOW_MS` / `QM_AI_RATE_LIMIT_MAX` | `900000` / `60` | Caller-keyed AI quota |
| `QM_GENERATE_PROMPT_MAX_CHARS` | `12000` | Cap on the legacy `/generate` prompt |
| `QM_CHAT_MAX_MESSAGES` / `QM_CHAT_MAX_MESSAGE_CHARS` / `QM_CHAT_MAX_AGGREGATE_CHARS` | — | Bounded chat ingress on QM's AI endpoints |
| `QM_BANK_MAX_QUESTION_IDS` / `QM_BANK_MAX_VARIANTS_PER_QUESTION` / `QM_BANK_MAX_PROVIDER_CALLS` | — | Bank-level generation budgets |
| `QM_REVIEW_MAX_PAIRS` / `QM_REVIEW_MAX_PROVIDER_CALLS` | — | Variant-review budgets |
| `QM_TEST_API_KEY_MAX_BODY_BYTES` / `QM_TEST_API_KEY_MAX_PROVIDER_KEY_CHARS` | — | Bounds on the provider key-test endpoint |
| `CANVAS_MAX_PAGES` / `CANVAS_MAX_ITEMS` / `CANVAS_PAGINATION_MAX_PAGES` / `CANVAS_PAGINATION_MAX_ITEMS` / `CANVAS_PAGINATION_DEADLINE_MS` | — | Canvas pagination ceilings |
| `CANVAS_REQUEST_TIMEOUT_MS` / `CANVAS_PER_REQUEST_TIMEOUT_MS` / `CANVAS_OPERATION_TIMEOUT_MS` | — | Canvas per-request and whole-operation deadlines |
| `CANVAS_MAX_REQUEST_BODY_BYTES` / `CANVAS_MAX_RESPONSE_BYTES` / `CANVAS_MAX_WIRE_BYTES` / `CANVAS_MAX_COMPRESSED_RESPONSE_BYTES` / `CANVAS_MAX_DECOMPRESSED_RESPONSE_BYTES` | — | Canvas payload-size guards (including a decompression-bomb ceiling) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | — | Optional direct Gemini key for question generation, alongside `GROQ_API_KEY` / `OPENAI_API_KEY` / `DEEPSEEK_API_KEY` |
| `VITE_CANVAS_DEFAULT_URL` | — | Optional HTTPS Canvas host prefilled in development/test mode |

## Example extension

The [example extension template](../../../../apps/extensions/example-extension/.env.example) shows local settings for the minimal Express example. Use [extension onboarding](../how-to/extension-onboarding.md#3-environment-variables) to configure it and test login.
