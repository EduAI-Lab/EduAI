## Question Maker Codebase Summary

Full-stack assessment and question-authoring product with AI-assisted generation, OCR extraction,
Canvas LMS import/export, and structured variant-assembly workflows.

Use the [Question Maker architecture](overview.md) for the browser, API, and database request path. This page maps product flows to the code that handles them.

<a name="high-level-stats"></a>

### Source layout

The application has a [frontend](../../../../apps/extensions/question-maker/app/frontend/) and a [backend](../../../../apps/extensions/question-maker/app/backend/). See the [test plan](../reference/test-plan.md) for verification areas.

### Architecture At A Glance

The SPA uses React and Vite. The Express API uses [Prisma](../../../../apps/extensions/question-maker/app/backend/prisma/schema.prisma) with PostgreSQL and connects to Core over HTTP.

### Business-Critical Product Flows

| **Flow** | **Primary Backend Surface** | **Primary Frontend Surface** |
| --- | --- | --- |
| **Session bootstrap** | `GET /api/auth/me` | `AuthContext` + `QmAppGate` |
| **Course anchor + onboarding** | `GET /api/course` refreshes the caller's course list from Core | `CourseSelectionPage` + `CourseDetailPage` |
| **Question bank CRUD + AI generation** | `/api/questions` + `/api/eduai/generate-questions` | `QuestionComposerPage`, `QuestionBankPage` (`/library`) |
| **OCR extraction and save** | `/api/questions/extract` + `/api/questions/extract/save` | `QuestionUploadDialog` (background extraction + OCR history) |
| **Assessment and section builder** | `/api/assessments` | `AssessmentBuilderPage` + `components/assessments/*` |
| **Variant workflow (parallel exams + AI judge)** | `/api/assessment-variant` | `AssessmentVariantPage` (4-step wizard) |
| **Canvas LMS integration** | `/api/canvas` (proxies Core) | `CanvasExportDialog` / `CanvasImportDialog` / `CanvasBankSyncDialog` |
| **Bug report triage** | `/api` (`bug-reports.js`, proxies Core) | `BugReportContext` + `BugReportsAdminPage` (ADMIN role only) |

### Shared Data Ownership (as implemented)

Core owns platform identity, courses, enrollment, Canvas credentials, Core question banks, and shared AI services. Question Maker stores local assessments, variants and mapping records. See the [Core extension contracts](../../../core/developer/reference/extension-contracts.md) and [caller map](../../../core/developer/reference/question-maker-eduai-api.md) for the credential and API details.

### RBAC (per-course, resolved from Core enrollment)

The server uses course and enrollment data to resolve administrator, unit, instructor, TA, or student access. Use the [course middleware](../../../../apps/extensions/question-maker/app/backend/src/middleware/courseAccess.js) to trace the guard and the [frontend role helpers](../../../../apps/extensions/question-maker/app/frontend/src/lib/rbac/) to trace UI visibility.

### Where a published Core `Question` comes from

An approved (`isDraft: false`) variant with `shareWithExtensions: true` is pushed to Core as a
`Question` (`services/coreWiringService.js` → `services/variant-publish.js`), so other EduAI
extensions (e.g. AI Tutor) can use it. Un-reviewing a shared variant withdraws it from Core
(`testable: false`) rather than deleting the row, so the link can be re-asserted on the next approval.

<a name="team-message"></a>

For source entry points, see the [Question Maker developer guide](../onboarding.md).
