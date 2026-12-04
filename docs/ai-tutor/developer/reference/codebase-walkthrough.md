# AI Tutor codebase walkthrough

Use this map to locate the code behind an AI Tutor route or request. Paths in the tables are relative to the [AI Tutor workspace](../../../../apps/extensions/ai-tutor/README.md).

## Repository map

| Path | What lives there |
| --- | --- |
| [`app/`](../../../../apps/extensions/ai-tutor/app/) | React Router v7 frontend, configured as a single-page app in [`react-router.config.ts`](../../../../apps/extensions/ai-tutor/react-router.config.ts). |
| [`server/`](../../../../apps/extensions/ai-tutor/server/) | Express API, Prisma schema and migrations, and backend tests. |
| [`shared/schemas/`](../../../../apps/extensions/ai-tutor/shared/schemas/) | Zod schemas the API uses to validate incoming requests. |
| [`public/`](../../../../apps/extensions/ai-tutor/public/) | Static frontend assets. |
| [`scripts/`](../../../../apps/extensions/ai-tutor/scripts/) | End-to-end tests and workspace automation. |

The [AI Tutor documentation index](../../README.md) lives under `docs/ai-tutor/` at the monorepo root. See the [high-level topology](../architecture/overview.md#high-level-topology) for how the SPA, API, database, and Core fit together.

## Frontend

| Start here | What to look for |
| --- | --- |
| [`app/routes.ts`](../../../../apps/extensions/ai-tutor/app/routes.ts) | The home and unsupported-role routes sit outside the authenticated `_app` layout. Follow the route map into `app/routes/` for the dashboard, student and instructor views, settings, help, and administration. |
| [`app/root.tsx`](../../../../apps/extensions/ai-tutor/app/root.tsx) | HTML shell and providers for theme, authentication, bug reports, guided tours, accessibility, and UI preferences. |
| [`app/lib/client-auth.ts`](../../../../apps/extensions/ai-tutor/app/lib/client-auth.ts) and [`app/hooks/useLocalUser.tsx`](../../../../apps/extensions/ai-tutor/app/hooks/useLocalUser.tsx) | Client route guards and session context. The API client fetches the current user from `GET /api/me`. |
| [`app/lib/api.ts`](../../../../apps/extensions/ai-tutor/app/lib/api.ts) and [`app/lib/api-schemas.ts`](../../../../apps/extensions/ai-tutor/app/lib/api-schemas.ts) | Cookie credentials on API calls and Zod schemas for decoding responses. |
| [`app/lib/rbac/`](../../../../apps/extensions/ai-tutor/app/lib/rbac/) and [`app/lib/tours/`](../../../../apps/extensions/ai-tutor/app/lib/tours/) | Client role predicates and navigation, plus Tutor-specific tour definitions and access helpers. [`AiTutorTourProvider.tsx`](../../../../apps/extensions/ai-tutor/app/components/AiTutorTourProvider.tsx) supplies those definitions to the shared `@eduai/ui` tour engine. |

See the frontend README for the [directory structure](../../../../apps/extensions/ai-tutor/app/README.md#directory-structure) and [route inventory](../../../../apps/extensions/ai-tutor/app/README.md#routing).

## Backend

| Start here | What to look for |
| --- | --- |
| [`server/src/index.js`](../../../../apps/extensions/ai-tutor/server/src/index.js) | Loads environment configuration, creates the Express app, and starts the listener and scheduler. |
| [`server/src/app.js`](../../../../apps/extensions/ai-tutor/server/src/app.js) | App factory, middleware order, admin isolation, and route mounting under `/api`. |
| [`server/src/middleware/auth.js`](../../../../apps/extensions/ai-tutor/server/src/middleware/auth.js) | Validates the session cookie with Core and provides role and authorization helpers. |
| [`server/src/routes/`](../../../../apps/extensions/ai-tutor/server/src/routes/) and [`server/src/services/`](../../../../apps/extensions/ai-tutor/server/src/services/) | Route handlers and business logic. The [activity routes](../../../../apps/extensions/ai-tutor/server/src/routes/activities.js) call [`aiGuidance.js`](../../../../apps/extensions/ai-tutor/server/src/services/aiGuidance.js) for the [tutor and supervisor flow](../architecture/two-agent-supervisor-system.md#data-flow). |
| [`server/src/utils/mappers.js`](../../../../apps/extensions/ai-tutor/server/src/utils/mappers.js) | Response mappers for users, course content, and progress. |
| [`server/prisma/schema.prisma`](../../../../apps/extensions/ai-tutor/server/prisma/schema.prisma) | Prisma definitions for the [content hierarchy and related records](../architecture/overview.md#data-model-overview-prisma). |

In `server/src/app.js`, Express installs CORS, the same-origin mutation guard for `/api`, JSON parsing, and response compression, in that order. It then registers the database health check, Core session validation, admin isolation, and the route modules. `GET /api/health`, `POST /api/logout`, and `/api/internal/*` bypass Core session validation. The [internal routes](../../../../apps/extensions/ai-tutor/server/src/routes/internal.js) use a service key. See the [authentication flow](../architecture/overview.md#authentication-flow) for how the browser session reaches Core.

See the [server README](../../../../apps/extensions/ai-tutor/server/README.md) for its directory structure, database procedures, and backend tests.

## Further reading

- [AI Tutor system overview](../../user/system-overview.md) for roles and staff and student workflows.
- [Monorepo setup for AI Tutor](../../../../apps/extensions/ai-tutor/README.md#develop-from-the-monorepo-root), [workspace scripts](../../../../apps/extensions/ai-tutor/README.md#scripts), and the [canonical test inventory](../../../../TESTS.md).
- [AI Tutor API reference](api-reference.md) and [endpoint RBAC map](rbac-endpoints.md) for HTTP contracts and permissions.
- [Core architecture](../../../core/developer/architecture/overview.md) and [deployment guide](../../../core/developer/how-to/deployment.md) for platform context.
