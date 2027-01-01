/**
 * Canonical inventory of every Core `/api/*` endpoint (#672).
 *
 * Each entry declares agent-readiness status. Integration tests use this list
 * to verify JSON contracts, error envelopes, idempotency, and email side-effects.
 *
 * Readiness levels:
 * - `ready`    — safe for agents/MCP (JSON body where applicable, standard errors)
 * - `partial`  — callable but has documented gaps before full agent readiness
 * - `excluded` — intentionally not for agents (streaming, auth, uploads, test hooks)
 */

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export type AgentReadiness = "ready" | "partial" | "excluded";

/** Standard MCP error envelope: `{ error: "CODE", fields?: {...} }` */
export type ErrorEnvelope = "standard" | "canvas" | "better-auth" | "mixed" | "none";

export type AgentReadinessGap =
  | "json-body"
  | "error-envelope"
  | "idempotency"
  | "admin-chat-tool"
  | "streaming"
  | "multipart"
  | "auth-delegated"
  | "service-key-only"
  | "empty-body-success";

export type ApiEndpointEntry = {
  method: HttpMethod;
  /** Path pattern with :param placeholders (matches routes.ts) */
  path: string;
  readiness: AgentReadiness;
  /** Required when readiness is `partial` or `excluded` */
  reason?: string;
  /** What must be fixed to reach `ready` (partial only) */
  gaps?: AgentReadinessGap[];
  routeFile?: string;
  errorEnvelope?: ErrorEnvelope;
  /** Stable idempotency route key when centralized wrapper is used */
  idempotencyRoute?: string;
  supportsIdempotency?: boolean;
  sendsEmail?: boolean;
  adminChatTool?: string;
  /**
   * Required `page`/`pageSize` query params and the `{ data, total, page,
   * pageSize }` response envelope (#1041). Additional lookup params (#1125) are
   * listed in `lookupParams`.
   */
  pagination?: {
    required: true;
    /** Optional non-paging selectors, e.g. `ids`, `search`. */
    lookupParams?: string[];
  };
  note?: string;
};

function entry(e: ApiEndpointEntry): ApiEndpointEntry {
  return e;
}

/** Every Core REST endpoint registered under `/api/*` in `app/routes.ts`. */
export const CORE_API_ENDPOINTS: ApiEndpointEntry[] = [
  // Extension protocol operations have separate scoped contracts and must not
  // become general-purpose agent tools. Developer credentials are also excluded.
  ...(
    [
      ["GET", "/api/extensions/v1/manifest", "routes/api/extension-manifest.ts"],
      [
        "GET",
        "/api/extensions/v1/manifest/openapi.json",
        "routes/api/extension-manifest.openapi.ts",
      ],
      ["GET", "/api/extensions/v1/registry/accounts", "routes/api/registry.accounts.ts"],
      [
        "POST",
        "/api/extensions/v1/registry/manifest/validate",
        "routes/api/registry.manifest-validate.ts",
      ],
      ["GET", "/api/extensions/v1/oauth/authorize", "routes/api/consumer.oauth.authorize.ts"],
      ["POST", "/api/extensions/v1/oauth/consent", "routes/api/consumer.oauth.consent.ts"],
      ["POST", "/api/extensions/v1/oauth/token", "routes/api/consumer.oauth.token.ts"],
      ["POST", "/api/extensions/v1/oauth/revoke", "routes/api/consumer.oauth.revoke.ts"],
      ["POST", "/api/extensions/v1/oauth/external", "routes/api/consumer.oauth.external.ts"],
      ["GET", "/api/extensions/v1/oauth/link", "routes/api/consumer.oauth.link.ts"],
      ["POST", "/api/extensions/v1/oauth/link", "routes/api/consumer.oauth.link.ts"],
      ["POST", "/api/extensions/v1/roles/activate", "routes/api/consumer.roles.activate.ts"],
      ["POST", "/api/extensions/v1/completion", "routes/api/consumer.completion.ts"],
      [
        "GET",
        "/api/extensions/v1/transactions/:transactionId",
        "routes/api/consumer.transactions.ts",
      ],
      ["GET", "/api/extensions/v1/openapi.json", "routes/api/consumer.openapi.json.ts"],
      ["GET", "/api/extensions/v1/openapi.yaml", "routes/api/consumer.openapi.yaml.ts"],
      [
        "GET",
        "/api/extensions/v1/registry/:extensionId/assignments",
        "routes/api/registry.assignments.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/assignments",
        "routes/api/registry.assignments.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/assignments/:assignmentId/revoke",
        "routes/api/registry.assignment-revoke.ts",
      ],
      ["GET", "/api/extensions/v1/registry/:extensionId/keys", "routes/api/registry.keys.ts"],
      ["POST", "/api/extensions/v1/registry/:extensionId/keys", "routes/api/registry.keys.ts"],
      [
        "PUT",
        "/api/extensions/v1/registry/:extensionId/roles/:roleId",
        "routes/api/registry.role.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/keys/:keyId/rotate",
        "routes/api/registry.rotate.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/keys/:keyId/revoke",
        "routes/api/registry.revokeKey.ts",
      ],
      ["GET", "/api/extensions/v1/registry", "routes/api/registry.ts"],
      ["POST", "/api/extensions/v1/registry", "routes/api/registry.ts"],
      ["POST", "/api/extensions/v1/registry/preview", "routes/api/registry.preview.ts"],
      ["GET", "/api/extensions/v1/registry/:extensionId", "routes/api/registry.$extensionId.ts"],
      ["PATCH", "/api/extensions/v1/registry/:extensionId", "routes/api/registry.$extensionId.ts"],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/submit",
        "routes/api/registry.$extensionId.$action.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/approve",
        "routes/api/registry.$extensionId.$action.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/reject",
        "routes/api/registry.$extensionId.$action.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/suspend",
        "routes/api/registry.$extensionId.$action.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/resume",
        "routes/api/registry.$extensionId.$action.ts",
      ],
      [
        "POST",
        "/api/extensions/v1/registry/:extensionId/revoke",
        "routes/api/registry.$extensionId.$action.ts",
      ],
    ] as const
  ).map(([method, path, routeFile]) =>
    entry({
      method,
      path,
      routeFile,
      readiness: "excluded",
      reason: "Extension protocol or registry operation with separate authorization and contracts",
    }),
  ),
  entry({
    method: "GET",
    path: "/api/developer/me",
    routeFile: "routes/api/developer.me.ts",
    readiness: "excluded",
    reason: "Developer session identity for Studio only",
  }),
  entry({
    method: "POST",
    path: "/api/developer/test-users",
    routeFile: "routes/api/developer.test-users.ts",
    readiness: "excluded",
    reason: "Creates temporary credentials for authorized developer testing",
  }),
  entry({
    method: "GET",
    path: "/api/admin/developer-access",
    routeFile: "routes/api/admin.developer-access.ts",
    readiness: "excluded",
    reason: "Developer permission changes require a human administrator",
  }),
  entry({
    method: "PATCH",
    path: "/api/admin/developer-access",
    routeFile: "routes/api/admin.developer-access.ts",
    readiness: "excluded",
    reason: "Developer permission changes require a human administrator",
  }),

  // ── Auth (Better Auth proxy) ──────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/auth/*",
    readiness: "excluded",
    reason: "Better Auth handler — session/OAuth; not an ops API",
    errorEnvelope: "better-auth",
    routeFile: "routes/api/auth.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/auth/*",
    readiness: "excluded",
    reason: "Better Auth handler — credentials/OAuth",
    errorEnvelope: "better-auth",
    routeFile: "routes/api/auth.$.ts",
  }),

  // ── Infra / UI probes (not agent ops) ─────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/health",
    readiness: "excluded",
    reason: "Infrastructure health probe; not an agent operation",
    routeFile: "routes/api/health.ts",
  }),
  entry({
    method: "GET",
    path: "/api/ai-status",
    readiness: "excluded",
    reason: "UI AI-status polling; not an agent operation",
    routeFile: "routes/api/ai-status.ts",
  }),
  entry({
    method: "GET",
    path: "/api/ai-status/history",
    readiness: "excluded",
    reason: "UI AI-status history panel; not an agent operation",
    routeFile: "routes/api/ai-status.history.ts",
  }),
  entry({
    method: "GET",
    path: "/api/disciplines",
    readiness: "excluded",
    reason: "Reference data for course forms; not platform ops",
    routeFile: "routes/api/disciplines.ts",
  }),

  // ── Session & profile ─────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/me",
    readiness: "excluded",
    reason: "User self-service — not platform ops",
    errorEnvelope: "mixed",
    routeFile: "routes/api/me.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/me",
    readiness: "excluded",
    reason: "User self-service profile update",
    errorEnvelope: "mixed",
    gaps: ["error-envelope"],
    routeFile: "routes/api/me.ts",
  }),
  entry({
    method: "GET",
    path: "/api/preferences",
    readiness: "excluded",
    reason: "User UI preferences — not platform ops",
    routeFile: "routes/api/preferences.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/preferences",
    readiness: "excluded",
    reason: "User UI preferences — not platform ops",
    routeFile: "routes/api/preferences.ts",
  }),
  entry({
    method: "POST",
    path: "/api/preferences",
    readiness: "excluded",
    reason: "Alias for PATCH on preferences",
    routeFile: "routes/api/preferences.ts",
  }),
  entry({
    method: "POST",
    path: "/api/sessions/validate",
    readiness: "excluded",
    reason: "Extension auth linchpin — cookie forwarding, not agent ops",
    routeFile: "routes/api/sessions.validate.ts",
  }),

  // ── Chat & assistive ──────────────────────────────────────────────────────
  entry({
    method: "POST",
    path: "/api/chat",
    readiness: "excluded",
    reason: "Streaming + persistence + apiKeys — use narrow tools instead",
    gaps: ["streaming"],
    routeFile: "routes/api/chat.ts",
  }),
  entry({
    method: "POST",
    path: "/api/chat/cancel",
    readiness: "excluded",
    reason: "Browser-only request-specific streaming cancellation; not an agent operation",
    routeFile: "routes/api/chat.cancel.ts",
  }),
  entry({
    method: "POST",
    path: "/api/chat/attachments",
    readiness: "excluded",
    reason:
      "Browser-only multipart file extraction for the chat composer (#1902); not an agent operation",
    routeFile: "routes/api/chat.attachments.ts",
  }),
  entry({
    method: "GET",
    path: "/api/ai-jobs/:jobId",
    readiness: "excluded",
    reason: "Authenticated background AI-job status polling for UI clients; not an agent operation",
    routeFile: "routes/api.ai-jobs.$jobId.ts",
  }),
  entry({
    method: "POST",
    path: "/api/completion",
    readiness: "excluded",
    reason: "Stateless LLM completion (#858) — streaming + apiKeys; extension AI-assist only",
    gaps: ["streaming"],
    routeFile: "routes/api/completion.ts",
  }),
  entry({
    method: "GET",
    path: "/api/models",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/models.ts",
    note: "Active chat models in `provider:modelId` form — what /api/chat and /api/completion will accept (#1805). Unpaginated; same auth ladder as /api/completion.",
  }),
  entry({
    method: "GET",
    path: "/api/chats",
    readiness: "excluded",
    reason: "Chat UI persistence — not ops",
    routeFile: "routes/api/chats.ts",
  }),
  entry({
    method: "GET",
    path: "/api/chats/:chatId",
    readiness: "excluded",
    reason: "Chat UI persistence — not ops",
    routeFile: "routes/api/chats.$chatId.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/chats/:chatId",
    readiness: "excluded",
    reason: "Chat UI persistence — not ops",
    routeFile: "routes/api/chats.$chatId.ts",
  }),
  entry({
    method: "GET",
    path: "/api/chats/:chatId/messages",
    readiness: "excluded",
    reason: "Chat transcript UI — not ops",
    routeFile: "routes/api/chats.$chatId.messages.ts",
  }),
  entry({
    method: "POST",
    path: "/api/assistive-events",
    readiness: "excluded",
    reason: "Client telemetry for assistive UI — not ops",
    errorEnvelope: "standard",
    routeFile: "routes/api/assistive-events.ts",
  }),

  // ── Courses (collection) ────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses",
    readiness: "ready",
    pagination: { required: true, lookupParams: ["ids", "search", "isActive"] },
    errorEnvelope: "standard",
    adminChatTool: "listCourses",
    routeFile: "routes/api/courses.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses",
    readiness: "ready",
    adminChatTool: "createCourse",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/facets",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.facets.ts",
    note: "Role-scoped status/term/department filter values for the course list (#1263)",
  }),

  // ── Course by id ────────────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:id",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "getCourse",
    routeFile: "routes/api/courses.id.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id",
    readiness: "ready",
    adminChatTool: "updateCourse",
    errorEnvelope: "mixed",
    routeFile: "routes/api/courses.id.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:id",
    readiness: "ready",
    adminChatTool: "deleteCourse",
    routeFile: "routes/api/courses.id.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id/publish",
    readiness: "ready",
    adminChatTool: "publishCourse",
    routeFile: "routes/api/courses.id.publish.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id/unpublish",
    readiness: "ready",
    adminChatTool: "unpublishCourse",
    routeFile: "routes/api/courses.id.unpublish.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:id/rag-settings",
    readiness: "ready",
    adminChatTool: "getCourseRagSettings",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.id.rag-settings.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id/rag-settings",
    readiness: "ready",
    adminChatTool: "updateCourseRagSettings",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.id.rag-settings.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id/response-style",
    readiness: "ready",
    errorEnvelope: "standard",
    note: "No GET — course detail loader supplies UI state (#782)",
    routeFile: "routes/api/courses.id.response-style.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:id/student-visibility",
    readiness: "ready",
    errorEnvelope: "standard",
    note: "File setting, approved topics and every live file with its topics and Canvas state; Settings audience only (#2061)",
    routeFile: "routes/api/courses.id.student-visibility.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id/student-visibility",
    readiness: "ready",
    errorEnvelope: "standard",
    note: "File setting, topics, single files, or a whole file group resolved server-side (#2002, #2061)",
    routeFile: "routes/api/courses.id.student-visibility.ts",
  }),

  // ── Enrollments ─────────────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:id/enrollments",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "listCourseEnrollments",
    routeFile: "routes/api/courses.enrollments.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:id/enrollments",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "createCourseEnrollment",
    supportsIdempotency: true,
    idempotencyRoute: "POST /api/courses/:id/enrollments",
    routeFile: "routes/api/courses.enrollments.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:id/enrollments/:enrollmentId",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "updateCourseEnrollment",
    routeFile: "routes/api/courses.enrollments.$enrollmentId.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:id/enrollments/:enrollmentId",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "deactivateCourseEnrollment",
    routeFile: "routes/api/courses.enrollments.$enrollmentId.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:id/enrollments/csv",
    // The only `partial` entry in this manifest: the request body is CSV text,
    // not JSON, so an MCP client has to set a non-JSON content type. Everything
    // downstream of that — authorization, the response, the error envelope — is
    // the same as the single-add path.
    readiness: "partial",
    reason:
      "Body is a CSV document (raw text/csv, or multipart with a `file` field) rather than JSON",
    gaps: ["json-body"],
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.enrollments.csv.ts",
    note:
      "Agent-callable today via a raw text/csv body. Header row required with an `email` column; " +
      "optional `role` column (STUDENT|TA|INSTRUCTOR, default STUDENT). Caps: 256 KiB and 500 rows " +
      "(413 over either, 422 on a malformed header). Not transactional — 200 carries a per-row " +
      "summary `{ totalRows, imported, alreadyEnrolled, failed, errors[] }` with file line numbers, " +
      "so a partial import reports which rows failed instead of rolling the batch back. Rank >= 2 " +
      "plus the same per-row role rules as POST /api/courses/:id/enrollments.",
  }),

  // ── Self-enrollment links ───────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:id/self-enroll",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.self-enroll.ts",
    note:
      "Lists every self-enrollment link for the course with a derived status " +
      "(ACTIVE|REVOKED|EXPIRED|EXHAUSTED). Never returns a token or its hash — a minted token is " +
      "unrecoverable by design, so there is nothing here to read back.",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:id/self-enroll",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.self-enroll.ts",
    note:
      "Mints a revocable self-enrollment link. Optional JSON body `{ ttlDays?, maxRedemptions? }` " +
      "(defaults: 30 days, unlimited redemptions). The 201 response carries the raw token and share " +
      "URL EXACTLY ONCE — only its sha256 is stored, so a lost token cannot be re-read and must be " +
      "replaced by minting a new link. Deliberately NOT idempotent: each call mints a distinct " +
      "credential, so a blind retry leaves an extra live link that should be revoked.",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:id/self-enroll",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.self-enroll.ts",
    note:
      "Revokes one link via the `linkId` query param; 204 with an empty body, 400 without a " +
      "`linkId`, 404 for a link the course does not own. Idempotent — re-revoking keeps the " +
      "original timestamp. Redemption itself is not a REST endpoint: it lives on the " +
      "/courses/self-enroll page a student opens, so no agent-facing surface consumes a token.",
  }),

  // ── Topics ──────────────────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:courseId/topics",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "listCourseTopics",
    routeFile: "routes/api/courses.topics.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/topic-material-context",
    readiness: "excluded",
    reason: "Question Maker retrieves course passages under the caller's session.",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.topic-material-context.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:courseId/topics/:topicId",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "getCourseTopic",
    routeFile: "routes/api/courses.topics.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/topics",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "createCourseTopic",
    routeFile: "routes/api/courses.topics.$.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:courseId/topics/:topicId",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "updateCourseTopic",
    routeFile: "routes/api/courses.topics.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:courseId/topics/:topicId",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "deleteCourseTopic",
    routeFile: "routes/api/courses.topics.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:courseId/topic-analysis",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.topic-analysis.$.ts",
    note: "Status of automatic topic provisioning (#1624). Staff-only (rank >= 1).",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/topic-analysis",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.topic-analysis.$.ts",
    note: "Approve / dismiss / merge a generated topic, or retry a failed analysis (#1624). INSTRUCTOR and above.",
  }),

  // ── Materials ───────────────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:courseId/materials",
    readiness: "ready",
    adminChatTool: "listCourseMaterials",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.materials.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/materials",
    readiness: "excluded",
    reason: "multipart file upload — agents should use RAG search instead",
    gaps: ["multipart"],
    routeFile: "routes/api/courses.materials.$.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:courseId/materials/:materialId",
    readiness: "ready",
    adminChatTool: "renameCourseMaterial",
    routeFile: "routes/api/courses.materials.$.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/courses/:courseId/materials/:materialId",
    readiness: "ready",
    adminChatTool: "renameCourseMaterial",
    routeFile: "routes/api/courses.materials.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:courseId/materials/:materialId",
    readiness: "ready",
    adminChatTool: "deleteCourseMaterial",
    routeFile: "routes/api/courses.materials.$.ts",
  }),
  // #1749: retries a failed material's indexing from the text already stored
  // on the row. No admin chat tool — it is an instructor recovery action on
  // the course page, not a platform-ops operation.
  entry({
    method: "POST",
    path: "/api/courses/:courseId/materials/:materialId/reprocess",
    readiness: "ready",
    routeFile: "routes/api/courses.materials.$.ts",
  }),
  // #1965: sets a material's topics (up to 3, first is the main topic). No admin
  // chat tool — filing course content is an instructor action on the course page.
  entry({
    method: "PUT",
    path: "/api/courses/:courseId/materials/:materialId/topics",
    readiness: "ready",
    routeFile: "routes/api/courses.materials.topics.ts",
  }),

  // ── Canvas materials & embedding infra ──────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:courseId/canvas-materials",
    readiness: "ready",
    adminChatTool: "listCanvasMaterials",
    errorEnvelope: "canvas",
    routeFile: "routes/api/courses.canvas-materials.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/canvas-materials",
    readiness: "ready",
    adminChatTool: "syncCanvasMaterials",
    errorEnvelope: "canvas",
    routeFile: "routes/api/courses.canvas-materials.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/canvas-materials/exclusions",
    readiness: "excluded",
    reason: "Instructor Canvas exclusion UI workflow; not an agent ops surface",
    errorEnvelope: "canvas",
    routeFile: "routes/api/courses.canvas-materials.exclusions.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:courseId/canvas-materials/exclusions",
    readiness: "excluded",
    reason: "Instructor Canvas exclusion UI workflow; not an agent ops surface",
    errorEnvelope: "canvas",
    routeFile: "routes/api/courses.canvas-materials.exclusions.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:courseId/embedding-settings",
    readiness: "ready",
    adminChatTool: "getCourseEmbeddingSettings",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.embedding-settings.$.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/courses/:courseId/embedding-settings",
    readiness: "ready",
    adminChatTool: "updateCourseEmbeddingSettings",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.embedding-settings.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/re-embed",
    readiness: "ready",
    adminChatTool: "startCourseReEmbed",
    routeFile: "routes/api/courses.re-embed.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:courseId/re-embed/:jobId",
    readiness: "ready",
    adminChatTool: "getCourseReEmbedJob",
    routeFile: "routes/api/courses.re-embed.$jobId.ts",
  }),

  // ── Course TAs & chat oversight ─────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:courseId/tas",
    readiness: "ready",
    adminChatTool: "listCourseTAs",
    routeFile: "routes/api/courses.tas.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/tas",
    readiness: "ready",
    adminChatTool: "addCourseTA",
    routeFile: "routes/api/courses.tas.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:courseId/tas",
    readiness: "ready",
    adminChatTool: "removeCourseTA",
    routeFile: "routes/api/courses.tas.$.ts",
  }),

  // ── Question banks (#845) ───────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/courses/:courseId/banks",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
    note: "List banks; nested /banks/* covers create/update/delete and memberships",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/banks",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/courses/:courseId/banks/:bankId",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:courseId/banks/:bankId",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:courseId/banks/:bankId/questions",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/courses/:courseId/banks/:bankId/questions",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/courses/:courseId/banks/:bankId/questions/:externalQuestionId",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/courses.banks.$.ts",
  }),

  entry({
    method: "GET",
    path: "/api/courses/:courseId/chats",
    readiness: "ready",
    adminChatTool: "listCourseChats",
    routeFile: "routes/api/courses.chats.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/units/:department/chats",
    readiness: "ready",
    adminChatTool: "listUnitChats",
    routeFile: "routes/api/units.chats.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/courses/:courseId/student-candidates",
    readiness: "ready",
    routeFile: "routes/api/courses.student-candidates.$.ts",
    note: "Search-select backend for the enroll-student/add-TA pickers (#1042); bounded by `limit`, not an admin-chat-tool surface.",
  }),

  // ── Users ───────────────────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/users",
    readiness: "ready",
    pagination: {
      required: true,
      lookupParams: ["ids", "search", "role", "isActive", "sortBy", "sortDir"],
    },
    errorEnvelope: "standard",
    adminChatTool: "listUsers",
    routeFile: "routes/api/users.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/users",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "createUser",
    supportsIdempotency: true,
    idempotencyRoute: "POST /api/users",
    routeFile: "routes/api/users.$.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/users/:id",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "updateUser",
    routeFile: "routes/api/users.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/users/:id",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "deleteUser",
    routeFile: "routes/api/users.$.ts",
  }),

  // ── Invitations (email) ─────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/invitations",
    readiness: "ready",
    adminChatTool: "listInvitations",
    errorEnvelope: "mixed",
    routeFile: "routes/api/invitations.ts",
  }),
  entry({
    method: "POST",
    path: "/api/invitations",
    readiness: "ready",
    adminChatTool: "createInvitation",
    sendsEmail: true,
    errorEnvelope: "mixed",
    routeFile: "routes/api/invitations.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/invitations/:id",
    readiness: "ready",
    adminChatTool: "revokeInvitation",
    routeFile: "routes/api/invitations.$id.ts",
  }),
  entry({
    method: "POST",
    path: "/api/invitations/:id",
    readiness: "ready",
    adminChatTool: "resendInvitation",
    sendsEmail: true,
    routeFile: "routes/api/invitations.$id.ts",
  }),

  // ── Bug reports ─────────────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/bug-reports",
    readiness: "excluded",
    reason: "User self-service — own reports only (?mine=true)",
    routeFile: "routes/api/bug-reports.ts",
  }),
  entry({
    method: "POST",
    path: "/api/bug-reports",
    readiness: "excluded",
    reason: "Extension submit surface — service key or session",
    errorEnvelope: "standard",
    routeFile: "routes/api/bug-reports.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/bug-reports",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "listBugReports",
    routeFile: "routes/api/admin.bug-reports.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/admin/bug-reports/:id",
    readiness: "ready",
    errorEnvelope: "standard",
    adminChatTool: "updateBugReportStatus",
    routeFile: "routes/api/admin.bug-reports.ts",
  }),

  // ── Questions (Question Maker) ──────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/questions",
    readiness: "excluded",
    reason: "Question Maker extension — not platform admin ops",
    routeFile: "routes/api/questions.ts",
  }),
  entry({
    method: "POST",
    path: "/api/questions",
    readiness: "excluded",
    reason: "Question Maker push — idempotent via centralized layer on REST",
    supportsIdempotency: true,
    idempotencyRoute: "POST /api/questions",
    routeFile: "routes/api/questions.ts",
  }),
  entry({
    method: "GET",
    path: "/api/questions/:id",
    readiness: "excluded",
    reason: "Question Maker consumption",
    routeFile: "routes/api/questions.$id.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/questions/:id",
    readiness: "excluded",
    reason: "Question Maker testable toggle",
    routeFile: "routes/api/questions.$id.ts",
  }),

  // ── AI providers & models ───────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/ai-providers",
    readiness: "ready",
    pagination: { required: true },
    adminChatTool: "listAiProviders",
    errorEnvelope: "standard",
    routeFile: "routes/api/ai-providers.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/ai-providers",
    readiness: "ready",
    adminChatTool: "createAiProvider",
    errorEnvelope: "standard",
    routeFile: "routes/api/ai-providers.$.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/ai-providers/:id",
    readiness: "ready",
    adminChatTool: "updateAiProvider",
    errorEnvelope: "standard",
    routeFile: "routes/api/ai-providers.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/ai-providers/:id",
    readiness: "ready",
    adminChatTool: "deleteAiProvider",
    routeFile: "routes/api/ai-providers.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/ai-models",
    readiness: "ready",
    pagination: { required: true, lookupParams: ["search", "providerId"] },
    errorEnvelope: "standard",
    routeFile: "routes/api/ai-models.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/ai-models",
    readiness: "ready",
    adminChatTool: "createAiModel",
    errorEnvelope: "standard",
    routeFile: "routes/api/ai-models.$.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/ai-models/:id",
    readiness: "ready",
    adminChatTool: "updateAiModel",
    errorEnvelope: "mixed",
    routeFile: "routes/api/ai-models.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/ai-models/:id",
    readiness: "ready",
    adminChatTool: "deleteAiModel",
    routeFile: "routes/api/ai-models.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/routing-model-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/routing-model-settings.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/routing-model-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/routing-model-settings.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/routing-model-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/routing-model-settings.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/chat-daily-limits",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.chat-daily-limits.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/admin/chat-daily-limits",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.chat-daily-limits.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/admin/chat-daily-limits",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.chat-daily-limits.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/assistant-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.assistant-settings.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/admin/assistant-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.assistant-settings.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/bedrock-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.bedrock-settings.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/admin/bedrock-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.bedrock-settings.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/admin/bedrock-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/admin.bedrock-settings.ts",
  }),
  entry({
    method: "GET",
    path: "/api/assist-model-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/assist-model-settings.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/assist-model-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/assist-model-settings.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/assist-model-settings",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/assist-model-settings.ts",
  }),
  entry({
    method: "GET",
    path: "/api/fleet-config",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/fleet-config.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/fleet-config",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/fleet-config.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/fleet-config",
    readiness: "ready",
    errorEnvelope: "standard",
    routeFile: "routes/api/fleet-config.ts",
  }),
  entry({
    method: "GET",
    path: "/api/ollama-models",
    readiness: "ready",
    adminChatTool: "listOllamaModels",
    errorEnvelope: "mixed",
    routeFile: "routes/api/ollama-models.ts",
  }),
  entry({
    method: "GET",
    path: "/api/vllm-models",
    readiness: "ready",
    adminChatTool: "listVllmModels",
    errorEnvelope: "mixed",
    routeFile: "routes/api/vllm-models.ts",
  }),

  // ── Canvas integration ──────────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/canvas/integration",
    readiness: "ready",
    adminChatTool: "getCanvasIntegration",
    errorEnvelope: "canvas",
    routeFile: "routes/api/canvas.$.ts",
  }),
  entry({
    method: "GET",
    path: "/api/canvas/courses",
    readiness: "ready",
    adminChatTool: "listCanvasCourses",
    errorEnvelope: "canvas",
    routeFile: "routes/api/canvas.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/canvas/connect",
    readiness: "ready",
    adminChatTool: "connectCanvas",
    errorEnvelope: "canvas",
    routeFile: "routes/api/canvas.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/canvas/sync",
    readiness: "ready",
    adminChatTool: "syncCanvasCourses",
    errorEnvelope: "canvas",
    routeFile: "routes/api/canvas.$.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/canvas/disconnect",
    readiness: "ready",
    adminChatTool: "disconnectCanvas",
    errorEnvelope: "canvas",
    routeFile: "routes/api/canvas.$.ts",
  }),
  entry({
    method: "POST",
    path: "/api/canvas/link-roster",
    readiness: "ready",
    adminChatTool: "linkCanvasRoster",
    errorEnvelope: "canvas",
    routeFile: "routes/api/canvas.$.ts",
  }),

  // ── Policies & admin cron ───────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/policies",
    readiness: "ready",
    adminChatTool: "getPolicies",
    routeFile: "routes/api/policies.ts",
  }),
  entry({
    method: "PATCH",
    path: "/api/policies",
    readiness: "ready",
    adminChatTool: "updatePolicy",
    routeFile: "routes/api/policies.ts",
  }),
  entry({
    method: "PUT",
    path: "/api/policies",
    readiness: "ready",
    adminChatTool: "updatePolicy",
    routeFile: "routes/api/policies.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/cron-jobs",
    readiness: "ready",
    adminChatTool: "listCronJobs",
    routeFile: "routes/api/admin.cron-jobs.ts",
  }),
  entry({
    method: "POST",
    path: "/api/admin/cron-jobs",
    readiness: "ready",
    adminChatTool: "triggerCronJob",
    routeFile: "routes/api/admin.cron-jobs.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/nav-counts",
    readiness: "excluded",
    reason: "UI Administration-menu badge counts; not an agent operation",
    routeFile: "routes/api/admin.nav-counts.ts",
  }),
  entry({
    method: "GET",
    path: "/api/admin/api-access",
    readiness: "excluded",
    reason:
      "Granting API access is a security decision an admin makes by hand (#2039); not an agent operation",
    routeFile: "routes/api/admin.api-access.ts",
  }),
  entry({
    method: "POST",
    path: "/api/admin/api-access",
    readiness: "excluded",
    reason:
      "Granting API access is a security decision an admin makes by hand (#2039); not an agent operation",
    routeFile: "routes/api/admin.api-access.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/admin/api-access/:id",
    readiness: "excluded",
    reason:
      "Granting API access is a security decision an admin makes by hand (#2039); not an agent operation",
    routeFile: "routes/api/admin.api-access.ts",
  }),

  // ── Dashboard & test hooks ──────────────────────────────────────────────────
  entry({
    method: "GET",
    path: "/api/dashboard/stats",
    readiness: "ready",
    adminChatTool: "getDashboardStats",
    routeFile: "routes/api/dashboard.stats.ts",
  }),
  entry({
    method: "GET",
    path: "/api/user-provider-settings",
    readiness: "excluded",
    reason: "User self-service provider API keys — not platform ops",
    routeFile: "routes/api/user-provider-settings.ts",
  }),
  entry({
    method: "POST",
    path: "/api/user-provider-settings",
    readiness: "excluded",
    reason: "User self-service provider API keys — not platform ops",
    routeFile: "routes/api/user-provider-settings.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/user-provider-settings",
    readiness: "excluded",
    reason: "User self-service provider API keys — not platform ops",
    routeFile: "routes/api/user-provider-settings.ts",
  }),
  // ── Help assistant (#1816) ─────────────────────────────────────────────────
  entry({
    method: "POST",
    path: "/api/assistant/ask",
    readiness: "excluded",
    reason: "Signed-in reader's help question; grounded per-session, not platform ops",
    routeFile: "routes/api/assistant.ask.ts",
  }),
  entry({
    method: "GET",
    path: "/api/assistant/gate",
    readiness: "excluded",
    reason: "Extension widget's render condition for the signed-in reader — not platform ops",
    routeFile: "routes/api/assistant.gate.ts",
  }),
  entry({
    method: "GET",
    path: "/api/assistant/settings",
    readiness: "excluded",
    reason: "User self-service assistant provider/model and key — not platform ops",
    routeFile: "routes/api/assistant.settings.ts",
  }),
  entry({
    method: "POST",
    path: "/api/assistant/settings",
    readiness: "excluded",
    reason: "User self-service assistant provider/model and key — not platform ops",
    routeFile: "routes/api/assistant.settings.ts",
  }),
  entry({
    method: "DELETE",
    path: "/api/assistant/settings",
    readiness: "excluded",
    reason: "User self-service assistant key removal — not platform ops",
    routeFile: "routes/api/assistant.settings.ts",
  }),
  entry({
    method: "POST",
    path: "/api/assistant/settings/reset",
    readiness: "excluded",
    reason: "User self-service assistant preference reset — not platform ops",
    routeFile: "routes/api/assistant.settings.reset.ts",
  }),
  entry({
    method: "POST",
    path: "/api/assistant/settings/models",
    readiness: "excluded",
    reason: "Fetches a provider's model list with the user's OWN key — never the platform's",
    routeFile: "routes/api/assistant.settings.models.ts",
  }),
  entry({
    method: "POST",
    path: "/api/cron/notify-api-key-expiry",
    readiness: "excluded",
    reason: "Service-key cron hook for API key expiry emails",
    routeFile: "routes/api/cron.notify-api-key-expiry.ts",
  }),
  entry({
    method: "POST",
    path: "/api/e2e/promote",
    readiness: "excluded",
    reason: "E2E test-only hook (NODE_ENV=test)",
    routeFile: "routes/api/e2e.promote.ts",
  }),
  entry({
    method: "POST",
    path: "/api/e2e/seed",
    readiness: "excluded",
    reason: "E2E test-only hook (NODE_ENV=test)",
    routeFile: "routes/api/e2e.seed.ts",
  }),
];

// ── Derived views & helpers ───────────────────────────────────────────────────

/** @deprecated Use `agentReadyEndpoints()` — kept for existing imports */
export const AGENT_READY_ENDPOINTS = CORE_API_ENDPOINTS.filter((e) => e.readiness === "ready");

export function agentReadyEndpoints(): ApiEndpointEntry[] {
  return CORE_API_ENDPOINTS.filter((e) => e.readiness === "ready");
}

export function partialEndpoints(): ApiEndpointEntry[] {
  return CORE_API_ENDPOINTS.filter((e) => e.readiness === "partial");
}

export function excludedEndpoints(): ApiEndpointEntry[] {
  return CORE_API_ENDPOINTS.filter((e) => e.readiness === "excluded");
}

export function agentReadyIdempotentEndpoints(): ApiEndpointEntry[] {
  return CORE_API_ENDPOINTS.filter((e) => e.supportsIdempotency);
}

export function agentReadyEmailEndpoints(): ApiEndpointEntry[] {
  return CORE_API_ENDPOINTS.filter((e) => e.sendsEmail);
}

/** The agent-readiness tally the docs page renders. */
export type ReadinessSummary = {
  total: number;
  ready: number;
  partial: number;
  excluded: number;
  readyPct: number;
};

export function readinessSummary(): ReadinessSummary {
  const ready = agentReadyEndpoints().length;
  const partial = partialEndpoints().length;
  const excluded = excludedEndpoints().length;
  const total = CORE_API_ENDPOINTS.length;
  return {
    total,
    ready,
    partial,
    excluded,
    readyPct: Math.round((ready / total) * 100),
  };
}

export function endpointKey(method: string, path: string): string {
  return `${method} ${path}`;
}
