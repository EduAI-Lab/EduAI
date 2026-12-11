# Canvas API Key Integration Guide

Use this guide to connect an EduAI account to Canvas and verify Core's API integration. For a local Canvas instance, follow [Local Canvas setup](local-canvas-setup.md). For instructor actions in Question Maker, use [import from Canvas](../../../question-maker/user/admin/how-to/canvas-import-assessment.md) and [export to Canvas](../../../question-maker/user/admin/how-to/canvas-export.md).

## 1. What this guide covers

Core uses a Canvas personal access token for REST operations. The [Canvas integration strategy](../architecture/canvas/lti-canvas-integration-report.md) and [LTI schema proposal](../specs/lti-schema-changes.md) describe the design history and draft LTI work. Use the [endpoint index](#core-canvas-endpoints) below to check the current Core API.

## 2. How integration works (architecture)

The browser sends the Canvas site URL and token to Core over the signed-in account's connection flow. Core verifies the token for a real connection, encrypts it with Core's `ENCRYPTION_KEY`, and stores it as part of the user's connection. After saving, the public response contains connection status and settings. Core makes subsequent Canvas requests using the stored credential. Question Maker forwards the caller's Core session for these requests, using the service key on writes to pass Core's origin guard.

### Core Canvas endpoints

All relative paths below are under `/api/canvas`. The [Core Canvas route](../../../../apps/core/app/routes/api/canvas.$.ts) requires a Core session. The general management gate allows `ADMIN`, `UNIT_ADMIN`, and `INSTRUCTOR`. Instructors also require the `instructors.canManageCanvasIntegration` policy. Course sync additionally requires `ADMIN` or `INSTRUCTOR`. The roster-link path checks the student-role workflow separately. Canvas quiz, bank, and sync operations validate the requested Canvas course against the caller's accessible Canvas teaching courses.

| Method and path | Purpose |
| --- | --- |
| `GET /integration` | Read the caller's connection status without the token. |
| `POST /connect`, `DELETE /disconnect` | Save or remove the caller's connection. |
| `GET /courses` | List Canvas courses and Core sync state. |
| `POST /sync` | Sync the requested Canvas courses to Core, using the caller's connection. |
| `POST /link-roster` | Link a platform student to staged roster records using their student number. |
| `GET /quizzes`, `GET /quizzes/:quizId`, `GET /quizzes/:quizId/questions`, `GET /quizzes/:quizId/questions/:questionId` | Read Canvas quizzes and questions. Pass `canvasCourseId` in the query. |
| `POST /quizzes`, `POST /quizzes/:quizId/questions` | Create a quiz or question using the Canvas course ID and quiz or question payload in the body. |
| `DELETE /quizzes/:quizId` | Delete a Canvas quiz. Pass `canvasCourseId` in the query. Question Maker uses this operation for compensation during failed exports. |
| `GET /question-banks`, `GET /question-banks/:bankId`, `GET /question-banks/:bankId/questions` | Read Classic Canvas banks and questions. Pass `canvasCourseId` in the query. |

Course materials use separate [Core course routes](../../../../apps/core/app/routes.ts) under `/api/courses/:courseId/canvas-materials`. For application-level permissions and credential use in Question Maker, see the [caller map](../reference/question-maker-eduai-api.md#how-question-maker-calls-eduai).

## 3. Prerequisites

### 3.1 Canvas

Use a Canvas instance you can sign into and an account with teacher access to the course you plan to use. Confirm that you can create a personal token and that the token can access the specific Canvas resources you need. For UBC-hosted development or sandbox access, contact the UBC Learning Technology Hub for the appropriate account and token instructions.

### 3.2 EduAI / Question Maker

Start Core with its database and configure a valid Core `ENCRYPTION_KEY`. Sign into an account permitted to manage a Canvas connection. When testing from Question Maker, also configure its Core base URL and the matching server-side service key. See the [endpoint index](#core-canvas-endpoints) and [environment settings](../reference/extension-environment.md).

### 3.3 Port conflict warning

When both applications run locally, make their ports distinct. The local Canvas runbook describes [Canvas host port mapping](local-canvas-setup.md#host-port-mapping). The default Core port is 3000.

## 4. Local Canvas instance

Follow [Local Canvas setup](local-canvas-setup.md) for installation and seeding. Use the Canvas origin as seen from the machine or container where Core runs.

### 4.1 Reachability from EduAI (Windows + WSL + QM Docker)

Check Canvas reachability from Core's runtime as well as from the browser. On a workstation where Core and Canvas run on different sides of WSL or Docker networking, use a reachable origin for Core and verify the host port mapping. A Question Maker container also needs a route to Core. See [environment settings](../reference/extension-environment.md) and [local Canvas HTTP configuration](../reference/environment.md#guardrails-assist-and-canvas).

## 5. Create a Canvas API token

Follow [Create an API access token](local-canvas-setup.md#create-an-api-access-token) or your institution's account instructions. Enter the personal token in your Core Canvas connection. Keep it out of Git and shared command history.

## 6. Setup A — Web / host (recommended for first test)

### 6.1 Monorepo (all apps)

Start the applications using [local development](deployment.md#local-development) and sign into Core.

### 6.2 Question Maker only (two terminals)

Question Maker still requires a reachable Core deployment for authentication and Canvas. If you start the Question Maker frontend and backend separately, use its [developer onboarding](../../../question-maker/developer/onboarding.md) for the workspace entry points.

### 6.3 Connect Canvas in the UI

In Core, open **Settings → Canvas**. Provide the Canvas site origin and personal token, leave test mode off for a real connection, and save. Then check that the expected teacher courses appear. Use the [Core endpoint index](#core-canvas-endpoints) when tracing the request.

### 6.4 Verify with API (optional)

Check the Canvas profile or course list directly using the steps under [Verify Canvas is running](local-canvas-setup.md#verify-canvas-is-running). This tests the upstream Canvas token and reachability. Use `GET /api/canvas/integration` from the signed-in Core application to verify the saved connection separately.

## 7. Setup B — Question Maker Docker Compose

Use the [Question Maker deployment guide](../../../question-maker/developer/how-to/deployment/README.md) when testing its Compose entry point. Configure access from the Question Maker backend to Core and from Core to Canvas.

### 7.1 Monorepo Docker databases + QM on host

Use [local development](deployment.md#local-development) for the workspace database and Redis ports.

### 7.2 Monorepo test Docker

See the [test inventory](../../../../TESTS.md) for the containerized test entry points.

## 8. Production / UBC Canvas (web deployment)

Use the institution-approved Canvas HTTPS origin reachable from Core and the credential assigned to the instructor. Verify course permissions in that environment before using real roster or assessment data. Follow the [platform deployment runbooks](deployment.md) for Core and Question Maker releases.

## 9. Test mode (no Canvas)

Save the connection with test mode selected to exercise supported test paths without a Canvas token. Direct Core API requests still require a valid Canvas base URL. Question Maker can supply a default URL through its connection UI. Test mode can simulate export results. Use a real connection and the relevant Canvas permissions to verify a real import or export.

## 10. Troubleshooting

| Symptom | Check |
| --- | --- |
| Core rejects a Canvas URL | Use the Canvas base URL, including its deployment subpath if present, without the API path. Local plain HTTP needs the development-only setting and an allowed local host and port. Production uses HTTPS. |
| Connect fails or a credential is no longer accepted | Check it against the Canvas profile endpoint and confirm the token has not expired or been revoked. |
| Course list is empty or a quiz or bank request is denied | Verify the Canvas account's teacher access and permissions for that course and resource. |
| Core rejects the EduAI request | Check the user's Core role and instructor feature policy. For a proxied write, check the service key and session forwarding. |

## 11. Checklist — first successful integration

1. Stand up Canvas and Core, and verify that Core can reach the Canvas origin.
2. Obtain a token for a Canvas account with teacher access to a test course.
3. Connect in Core with test mode off.
4. Confirm the saved connection and course list using the [endpoint index](#core-canvas-endpoints).
5. If testing an assessment workflow, follow the Question Maker import or export guide linked at the top.

## 12. Next steps (engineering)

Use the [Core Canvas route](../../../../apps/core/app/routes/api/canvas.$.ts), [Canvas service modules](../../../../apps/core/app/lib/canvas/), and [Canvas onboarding tests](../../../../apps/core/app/tests/unit/canvas-onboarding.test.ts) when changing integration behavior.
