# Extension Onboarding Guide

**Issue:** EduAICore #636  

This guide explains how to connect a new extension to the EduAI Core platform. It covers auth, session handling, role enforcement, calling Core APIs, and registering the extension in Core's sidebar.

**Working example:** `apps/extensions/example-extension/` is a minimal Express server that proves this pattern end-to-end with no database. Start there if you want to see auth working before building your extension's actual features.

---

## Table of Contents

1. [Overview](#1-overview)
2. [Prerequisites](#2-prerequisites)
3. [Environment variables](#3-environment-variables)
4. [Session validation middleware](#4-session-validation-middleware)
5. [Login redirect flow](#5-login-redirect-flow)
6. [Role-based access control](#6-role-based-access-control)
7. [Calling Core APIs](#7-calling-core-apis)
8. [Registering with Core's app switcher](#8-registering-with-cores-app-switcher)
9. [Local development setup](#9-local-development-setup)
10. [Verification checklist](#10-verification-checklist)

---

## 1. Overview

Use Core for identity and session validation. Start with the [shared extension contracts](../reference/extension-contracts.md) for credential and access rules, then configure the environment and follow the checklist below.

## 2. Prerequisites

Before an extension can use Core auth, the following must be in place:

- Core is deployed and reachable at a known URL (`CORE_URL`).
- A shared service key (`EDUAI_API_KEY`) is configured in Core's `.env`. The same value goes in the extension's `.env` for server-to-server calls.
- The extension runs under `*.eduai.ok.ubc.ca` in production (so the shared session cookie is accessible). For local development, all services run on `localhost` with different ports.

---

## 3. Environment variables

Use the example extension settings below when wiring up a new service. Keep the example key blank and set its value in the server environment.

```env
# URL of Core — used by session validation middleware and login redirects
CORE_URL=http://localhost:3000

# Public URL of this extension — used to build the ?redirect= param after Core login
EXTENSION_URL=http://localhost:9000

# Shared service key — must match EDUAI_API_KEY in Core's .env
# Required to validate sessions through Core and for service-level Core API calls
EDUAI_API_KEY=

# Core API base URL — used by service-level API calls
EDUAI_BASE_URL=http://localhost:3000/api
```

> **Note:** Do not add `JWT_SECRET`, local user table vars, or any credential that implies the extension manages its own auth. Those belong only in Core.

---

## 4. Session validation middleware

Install session validation before protected route handlers. Forward the incoming cookie and the server-side key to Core. Use the [AI Tutor middleware](../../../../apps/extensions/ai-tutor/server/src/middleware/auth.js) or [Question Maker middleware](../../../../apps/extensions/question-maker/app/backend/src/middleware/auth.js) as an implementation reference.

### Core response shape

Set the request user from the [Core validation response](../reference/extension-contracts.md#sessions-and-sign-in). Handle an invalid session separately from a service authentication failure, rate limit, or Core outage.

## 5. Login redirect flow

For signed-out browser navigation, build a Core login URL using the extension's public URL and the requested path:

```text
{CORE_URL}/auth/login?redirect={encodeURIComponent(extensionUrl + req.originalUrl)}
```

Keep `extensionUrl` in server configuration. Test the round trip from the extension and confirm Core returns the browser to the original path after sign-in.

## 6. Role-based access control

Install role checks after authentication. For each route that reads or writes course data, check the caller's access to that course before handling the operation. Use the [platform role and course access rules](../reference/extension-contracts.md#platform-roles-and-course-access) when choosing those checks.

## 7. Calling Core APIs

### User-scoped calls

For a session-scoped course list, call `GET /api/courses?page=1&pageSize=25` and forward the browser cookie. Read the response's `data` and paging fields. Use the [course list contract](../reference/extension-contracts.md#calling-core-apis) to migrate consumers to paged calls or known-ID lookups.

### Service-level calls

Use server-only credentials for operations that require service access, such as a background roster sync. Verify each endpoint's auth behavior against the [Core route map](../../../../apps/core/app/routes.ts).

<a name="writes-need-the-service-key-even-with-a-cookie"></a>

### Cookie-bearing writes

For a user-scoped write from the extension server, keep the user's cookie and attach the configured service key to pass the [Core origin guard](../reference/extension-contracts.md#cookie-bearing-writes). Install the extension's own origin guard on its cookie-bearing mutations.

### Core endpoints that accept service key calls

See [calling Core APIs](../reference/extension-contracts.md#calling-core-apis). If the extension handles Core course-deletion callbacks, authenticate the caller with the service key and make the deletion idempotent.

## 8. Registering with Core's app switcher

Once your extension is running, add it to Core's app switcher (the **Switch app** tray opened from the app icon at the top of the left navigation bar, or from the top bar on a phone) so users can navigate to it.

### Without touching `apps.tsx` (recommended)

Set `VITE_EXTRA_EXTENSIONS` in `apps/core/.env` to a JSON array of extension descriptors. Core will pick it up on the next dev server restart (or build).

```env
# apps/core/.env
VITE_EXTRA_EXTENSIONS='[{"id":"my-ext","name":"My Extension","url":"http://localhost:9000","description":"Does something useful"}]'
```

Fields:

| Field | Required | Notes |
|---|---|---|
| `id` | Yes | Stable string — used to mark the current app in the switcher |
| `name` | Yes | Display name |
| `url` | Yes | Absolute URL to the extension root |
| `description` | No | One-line description shown under the name |
| `color` | No | CSS color string for the icon tile (defaults to purple) |

Extra extensions show up with a puzzle-piece icon and are visible to all roles. If you need role gating, add your extension to `getLauncherApps()` in `apps/core/app/lib/apps.tsx` instead and pass a `roles` array (same pattern as Question Maker's `QUESTION_MAKER_ROLES`).

> Changing `VITE_EXTRA_EXTENSIONS` requires restarting the Core dev server or rebuilding for production.

### Quick demo with the example extension

```env
# apps/core/.env
VITE_EXTRA_EXTENSIONS='[{"id":"example","name":"Example Extension","url":"http://localhost:9000","description":"Minimal auth demo"}]'
```

Then start both:

```bash
# Terminal 1 — Core (already running)
# Terminal 2
cd apps/extensions/example-extension
[ -f .env ] || cp .env.example .env
# Set EDUAI_API_KEY in .env to match Core before starting the example.
npm install
npm run dev
```

Open Core in a browser and select the Core icon at the top of the left navigation bar to open **Switch app** — "Example Extension" appears in the list. Click it to try the login redirect flow. The example uses signed-out responses for upstream validation failures. Use the AI Tutor and Question Maker middleware as references for service and timeout handling.

---

## 9. Local development setup

Core and the new extension must run simultaneously for the auth flow to work.

| Service | Default port | `CORE_URL` value |
|---|---|---|
| Core (SSR app + API) | `3000` | — |
| AI Tutor frontend | `3001` | — (browser only) |
| AI Tutor API | `4000` | `http://localhost:3000` |
| Question Maker frontend | `5173` | — (browser only) |
| Question Maker API | `8000` | `http://localhost:3000` |
| Example extension | `9000` | `http://localhost:3000` |

**Cookie behavior across ports:**  
On localhost, Core deliberately omits the Domain attribute and ignores loopback `COOKIE_DOMAIN` values. Cookies are shared across ports on the same hostname. Use `localhost` consistently rather than mixing it with `127.0.0.1`; keep `credentials: "include"` on cross-origin browser API calls.

**Common local dev failures:**

| Symptom | Cause | Fix |
|---|---|---|
| Extension always redirects to Core login | `CORE_URL` is wrong or Core is not running | Verify Core is running on port 3000 and `CORE_URL` matches |
| `POST /api/sessions/validate` returns 401 even after login | The session cookie is missing, expired, or signed by a different Core configuration | Use the same hostname in the browser, verify Core's auth configuration, and sign in again |
| Redirect after login lands on Core dashboard instead of extension | `EXTENSION_URL` is wrong | Set `EXTENSION_URL` to the extension's actual base URL |
| Service authentication fails | Missing or mismatched `EDUAI_API_KEY` | The key in the extension's `.env` must match the key in Core's `.env` |

---

## 10. Verification checklist


Run through these steps after wiring up a new extension. All items must pass before the extension is considered onboarded.

### Auth flow

- [ ] Start Core and the new extension locally.
- [ ] Visit a protected extension route without a session — confirm a redirect to Core sign-in with a return URL. The example uses `/login`, which forwards to `/auth/login`.
- [ ] Log in on Core — confirm you land back on the extension at the original URL.
- [ ] Hit a protected extension API route without a session (e.g., `curl http://localhost:<port>/api/me`) — confirm `401 Authentication required`.
- [ ] Log out on Core — confirm the next request to the extension redirects to Core login.

### Identity and role

- [ ] After login, confirm `req.user` in the extension contains `{ id, email, name, role }` matching the Core account.
- [ ] In Core admin, change the user's role — confirm the role change is reflected in the extension on the next request (no re-login required).
- [ ] Test a role-gated route with an unauthorized role — confirm `403 Forbidden`.

### SSO across extensions

- [ ] Log in once on Core.
- [ ] Navigate to AI Tutor — confirm same identity, no re-auth prompt.
- [ ] Navigate to Question Maker — confirm same identity, no re-auth prompt.
- [ ] Navigate to the new extension — confirm same identity, no re-auth prompt.

### API connectivity

- [ ] Make a user-scoped call from the extension to `GET /api/courses?page=1&pageSize=25` (forwarding the session cookie) — confirm the response contains courses the user has access to, in the `{ data, total, page, pageSize }` envelope.
- [ ] Make a service-level call using `EDUAI_API_KEY` — confirm a `200` response.
- [ ] In local development, verify that a server-side cookie-bearing write without trusted origin headers is blocked with `403 CROSS_ORIGIN_MUTATION`. On an endpoint that accepts the caller's session, repeat with the service key and confirm that the expected course permission is still enforced.
- [ ] Confirm there are no local `/register` or `/login` routes. If a legacy auth system existed, confirm those routes return `404`.

### Sidebar registration

- [ ] Set `VITE_EXTRA_EXTENSIONS` in `apps/core/.env` and restart Core — confirm the extension appears in the **Switch app** tray.

---

## Reference implementations

| Extension | Middleware | Service client | Auth service |
|---|---|---|---|
| **Example** | `apps/extensions/example-extension/src/middleware/auth.js` | `src/server.js` (inline) | — (no DB) |
| AI Tutor | `apps/extensions/ai-tutor/server/src/middleware/auth.js` | `apps/extensions/ai-tutor/server/src/services/eduaiClient.js` | `apps/extensions/ai-tutor/server/src/services/eduaiAuth.js` |
| Question Maker | `apps/extensions/question-maker/app/backend/src/middleware/auth.js` | `apps/extensions/question-maker/app/backend/src/services/coreApiService.js` | `apps/extensions/question-maker/app/backend/src/services/authService.js` |

**Core session validation endpoint:** `apps/core/app/routes/api/sessions.validate.ts`  
**Core login redirect protection:** `apps/core/app/lib/auth/guards.server.ts` (`validateRedirectUrl`)  
**Core app switcher registration:** `apps/core/app/lib/apps.tsx` (`getLauncherApps`, `parseExtraExtensions`)  
**Auth pipeline design doc:** `docs/core/developer/specs/auth-pipeline-centralization-plan.md`
