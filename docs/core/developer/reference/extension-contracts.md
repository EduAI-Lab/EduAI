# Core extension contracts

AI Tutor and Question Maker use Core for identity, canonical course records, Canvas connections, and shared AI services. Use this reference when implementing or reviewing a request that crosses the Core boundary. For setup and a local verification checklist, see [extension onboarding](../how-to/extension-onboarding.md).

## Sessions and sign-in

The browser holds an HTTP-only Core session cookie. On a shared deployment, Core can set `COOKIE_DOMAIN` to the parent domain. In local development, use the same hostname across ports so the host-only cookie can reach each app.

The extension server forwards the cookie and `Authorization: Bearer <EDUAI_API_KEY>` to `POST /api/sessions/validate`. A successful response has this shape:

```json
{
  "user": {
    "id": "user_cuid",
    "email": "user@example.com",
    "name": "User Name",
    "image": null,
    "role": "UNIT_ADMIN",
    "authorizedUnits": ["Example Department"]
  }
}
```

Core reads authorized units from the database for unit administrators and returns an empty array for other roles. The extension derives request identity from this response. An invalid or absent session returns `401` after service authentication. Missing service credentials return `401 MISSING_SERVICE_KEY`, invalid credentials return `403 INVALID_SERVICE_KEY`, and admission or repeated invalid service authentication can return `429`. Treat a service configuration or upstream failure separately from a signed-out user. The Core root middleware can reject a cookie-bearing POST before the session handler runs.

Send signed-out browser navigation to `/auth/login?redirect=<encoded extension URL>` on Core. The `/login` route forwards to `/auth/login` with the same query string. Core validates the return URL and falls back to its dashboard when the value is rejected. Use an approved localhost or deployment URL, and return an authentication error for unauthenticated API calls. [Session validator](../../../../apps/core/app/routes/api/sessions.validate.ts) · [Redirect and service guards](../../../../apps/core/app/lib/auth/guards.server.ts)

## Platform roles and course access

Core identity supplies `ADMIN`, `UNIT_ADMIN`, `INSTRUCTOR`, or `STUDENT`. A teaching assistant's permissions come from an active `TA` enrollment in the relevant course. The account can have the platform role `STUDENT`. Resolve course access separately from authentication and check the target course and operation on each protected request. Core resolves access in this order: platform administrator, unit administrator whose authorized units match the course department, then active instructor, TA, or student enrollment. A course without a department cannot match a unit. A unit administrator outside their units can still qualify through an active enrollment. Check publication and student visibility at the route where they apply. [Core access resolver](../../../../apps/core/app/lib/auth/course-access.server.ts) · [Core RBAC code](../../../../apps/core/app/lib/rbac/)

## Calling Core APIs

| Caller context | Credentials and scope |
| --- | --- |
| User-scoped reads | Forward the caller's cookie and use the session path when the response must reflect their access. For `GET /api/courses`, a Bearer credential selects the broader service path even if a cookie is also present. |
| Service-level operations | Keep `EDUAI_API_KEY` on the server. Present it as a Bearer credential only to Core routes that support the service path. Verify the scope in each handler before passing service-fetched data to a user. |
| User-scoped mutations | Preserve the session cookie for identity. For server-to-server requests without trusted browser origin headers, also present the service key to pass the root origin guard. The route still decides which credentials and permissions it requires. |

`GET /api/courses` returns `{ data, total, page, pageSize }`. Send `page` and `pageSize` (up to 200), or use `ids` with up to 200 known IDs in a single unpaged lookup. The `ids` option is mutually exclusive with pagination. The route supports search and repeatable status, term (`<code>::<year>`), and department filters. `GET /api/courses/facets` provides role-scoped filter options. `GET /api/users` also supports paginated and ID lookups. Paginate `GET /api/ai-models` and `GET /api/ai-providers`. [Course list implementation](../../../../apps/core/app/lib/courses/server.ts) · [Core route map](../../../../apps/core/app/routes.ts)

Service consumers use course detail, topic, and enrollment reads, platform policies, stateless completion, and bug-report submission. For student topic lists, request `audience=learner` to exclude suggestions, hidden topics, and Uncategorized from service-key results. Question creation uses the session for its author and course permissions. [Topic handler](../../../../apps/core/app/routes/api/courses.topics.$.ts) · [Question handler](../../../../apps/core/app/routes/api/questions.ts) · [Question Maker caller map](question-maker-eduai-api.md)

### Cookie-bearing writes

Core's root middleware checks unsafe requests carrying a cookie using `Origin`, then `Referer`, then `Sec-Fetch-Site: same-origin` when the first two headers are absent. It accepts a trusted origin or a valid service key and otherwise returns `403 CROSS_ORIGIN_MUTATION`. Passing the guard allows the route handler to run its own authorization. Use the server implementations as references for equivalent guards on extension APIs. [Core root middleware](../../../../apps/core/app/root.tsx) · [AI Tutor guard](../../../../apps/extensions/ai-tutor/server/src/middleware/csrf.js) · [Question Maker guard](../../../../apps/extensions/question-maker/app/backend/src/middleware/csrfOrigin.js)

## Course read-through

Core owns course metadata, topics, and enrollments. AI Tutor stores a `CourseOffering` anchor with `coreOfferingId`. Question Maker links a local `Course` by `coreCourseId` and requires a Core course when creating a new anchor. Older Question Maker rows can lack a link. Both extensions resolve Core course fields through Core at read time and can return a placeholder with `coreUnavailable` when a linked record cannot be resolved. Topic and enrollment synchronization have separate paths from course metadata reads.

Core can notify configured extensions after a course deletion. The callback uses the service key and is best-effort, so an extension deletion handler should tolerate repeated requests. See the [Core course service](../../../../apps/core/app/lib/courses/server.ts), [Tutor course resolver](../../../../apps/extensions/ai-tutor/server/src/services/courseResolver.js), and [Question Maker course list service](../../../../apps/extensions/question-maker/app/backend/src/services/courseListService.js).

## Canvas credentials

Core stores the caller's Canvas connection. Question Maker forwards the caller's session to Core to use that connection and applies its own course-level checks before import and export. See the [Canvas integration guide](../how-to/canvas-api-integration-guide.md) and [Question Maker caller map](question-maker-eduai-api.md#how-question-maker-calls-eduai).

## Retrieval and completion

Course material ingestion and retrieval run in Core. Learner chat uses the [Chat and RAG pipeline](../architecture/rag-ai/chat-rag-pipeline.md). Question Maker sends generation requests to the stateless [completion handler](../../../../apps/core/app/routes/api/completion.ts) and leaves chat history and source context management to its own calling workflow. See [embedding and retrieval behavior](../architecture/rag-ai/embeddings.md#query-retrieval).
