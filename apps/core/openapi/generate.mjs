import { applyCourseContracts, defineCourseSchemas } from "./course-contracts.mjs";
import { applyAccountContracts } from "./account-contracts.mjs";
import { applyAdminCanvas } from "./admin-canvas.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { inventory } from "./inventory.mjs";

// Regenerate the checked-in OpenAPI document after reviewing changes to the
// route inventory and the request contracts below. No runtime dependencies.
const ref = (name) => ({ $ref: "#/components/schemas/" + name });
const obj = (properties = {}, required = []) => {
  const schema = { type: "object", properties };
  if (required.length) schema.required = required;
  return schema;
};
const str = { type: "string" },
  bool = { type: "boolean" },
  num = { type: "number" };
const arr = (items) => ({ type: "array", items });
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });
const date = { type: "string", format: "date-time" };
const id = { type: "string", minLength: 1 };
const schemas = {
  Error: {
    ...obj({ error: str, code: str, details: {}, retryAfter: num }),
    additionalProperties: true,
  },
  JsonObject: { type: "object", additionalProperties: true },
  Profile: obj(
    {
      id,
      email: { type: "string", format: "email" },
      name: nullable(str),
      image: nullable(str),
      role: { type: "string", enum: ["STUDENT", "INSTRUCTOR", "TA", "UNIT_ADMIN", "ADMIN"] },
      isActive: bool,
      emailVerified: bool,
      authorizedUnits: arr(str),
      createdAt: date,
      updatedAt: date,
    },
    ["id", "email", "role"],
  ),
  ProfileUpdate: obj({
    name: { type: "string", minLength: 2 },
    image: nullable({ type: "string", format: "uri" }),
  }),
  SessionUser: obj(
    {
      id,
      email: str,
      name: nullable(str),
      image: nullable(str),
      role: str,
      authorizedUnits: arr(str),
      isTestStudent: bool,
      preview: ref("JsonObject"),
    },
    ["id", "email", "role", "authorizedUnits"],
  ),
  CompletionMessage: {
    ...obj(
      {
        id: str,
        role: { type: "string", enum: ["system", "user", "assistant"] },
        content: { anyOf: [str, arr({})] },
      },
      ["role", "content"],
    ),
    additionalProperties: true,
  },
  CompletionRequest: obj(
    {
      model: { ...id, description: "Active provider:model identifier." },
      systemPrompt: nullable(str),
      messages: arr(ref("CompletionMessage")),
      streaming: bool,
      temperature: { type: "number", minimum: 0, maximum: 2 },
      maxTokens: { type: "integer", minimum: 1, maximum: 16384 },
      apiKeys: { type: "object", additionalProperties: obj({ apiKey: str, baseUrl: str }) },
      routingContext: {},
    },
    ["model"],
  ),
  CompletionResult: obj({ content: str, model: str, usage: ref("JsonObject"), finishReason: str }),
  ChatRequest: {
    ...obj({
      model: str,
      courseId: str,
      courseCode: str,
      chatId: str,
      chatMode: str,
      systemPrompt: str,
      messages: arr(ref("JsonObject")),
      streaming: bool,
      proxyUser: obj({ provider: str, id: str, email: str }),
      regenerateOnly: bool,
      persistVariant: bool,
      forceHybridRag: bool,
      adhdAssist: bool,
    }),
    additionalProperties: true,
  },
  Course: {
    ...obj({
      id,
      name: str,
      code: str,
      section: str,
      term: str,
      year: { type: "integer" },
      startDate: date,
      endDate: nullable(date),
      department: nullable(str),
      description: nullable(str),
      isPublished: bool,
      isActive: bool,
      aiInstructions: str,
    }),
    additionalProperties: true,
  },
  CourseCreate: obj(
    {
      name: id,
      code: id,
      section: id,
      term: str,
      year: { type: "integer" },
      startDate: date,
      endDate: date,
      department: id,
      description: str,
      isPublished: bool,
      aiInstructions: str,
      instructorUserIds: { ...arr(id), minItems: 1 },
      duplicateResolution: { enum: ["restore", "create"] },
      restoreCourseId: id,
    },
    ["name", "code", "section", "term", "year", "startDate", "department", "instructorUserIds"],
  ),
  CourseUpdate: obj({
    name: id,
    code: id,
    section: id,
    term: str,
    year: { type: "integer" },
    startDate: date,
    endDate: nullable(date),
    department: nullable(id),
    description: nullable(str),
    isPublished: bool,
    isActive: bool,
    aiInstructions: str,
    instructorId: id,
  }),
  RagSettings: obj({
    courseScopeGuardrailEnabled: bool,
    aiAssistantEnabled: bool,
    ragTopK: nullable({ type: "integer", minimum: 1, maximum: 20 }),
    ragSimilarityThreshold: nullable({ type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 }),
  }),
  ResponseStyle: {
    ...obj({
      responseStyleTags: { ...arr(str), maxItems: 7 },
      aiInstructions: { type: "string", maxLength: 4000 },
    }),
    anyOf: [{ required: ["responseStyleTags"] }, { required: ["aiInstructions"] }],
  },
  TopicInput: obj({ name: id }, ["name"]),
  TaInput: obj({ userId: id }, ["userId"]),
};
const securitySchemes = {
  session: {
    type: "apiKey",
    in: "cookie",
    name: "better-auth.session_token",
    description:
      "Better Auth session cookie. The prefix is deployment-configurable and may include __Secure-.",
  },
  apiKey: {
    type: "apiKey",
    in: "header",
    name: "x-api-key",
    description: "EduAI user API key. Most routes require an active administrator.",
  },
  service: { type: "http", scheme: "bearer", description: "Server-to-server EDUAI_API_KEY." },
};
const session = [{ session: [] }],
  admin = [{ session: [] }, { apiKey: [] }];
const delegated = [{ session: [] }, { apiKey: [] }, { service: [] }];
function access(method, path) {
  if (path === "/api/developer/me" || path === "/api/developer/test-users")
    return [
      "internal",
      session,
      "Requires an active, verified developer session. Temporary account creation also requires a matching Origin.",
    ];
  if (path === "/api/admin/developer-access")
    return ["internal", session, "Requires an active administrator session."];
  if (path.startsWith("/api/e2e/"))
    return ["test", [], "Test environment only. Disabled in production."];
  if (path === "/api/health") return ["public", [], "Liveness check."];
  if (
    /^\/api\/auth\/(change-password|update-user|delete-user|list-sessions|revoke-session|revoke-sessions|revoke-other-sessions|student-view\/start|student-view\/stop)$/.test(
      path,
    )
  )
    return [
      "student",
      session,
      "Requires an authenticated session. Student preview operations have additional restrictions.",
    ];
  if (path.startsWith("/api/auth/"))
    return [
      "public",
      [],
      "Better Auth handles endpoint-specific authentication, verification and cookies.",
    ];
  if (path === "/api/sessions/validate")
    return [
      "internal",
      [{ service: [], session: [] }],
      "Requires both the service bearer key and the user's session cookie.",
    ];
  if (path === "/api/completion")
    return [
      "student",
      delegated,
      "Stateless completion. Granted non-admin API keys are limited to campus models and grant quotas.",
    ];
  if (path === "/api/chat" || path === "/api/models")
    return [
      "student",
      delegated,
      "Course and model access are checked for the caller. API keys require an active administrator.",
    ];
  if (path === "/api/me")
    return [
      "student",
      admin,
      "Own profile only. API keys require an active administrator; preview users cannot edit.",
    ];
  if (
    path.startsWith("/api/admin/") ||
    /^\/api\/(ai-models|ai-providers|users|fleet-config|routing-model-settings|assist-model-settings|ollama-models|vllm-models)/.test(
      path,
    )
  )
    return ["internal", admin, "Administrator access required."];
  if (path.startsWith("/api/canvas/"))
    return [
      "application",
      session,
      "Canvas integration permissions and course ownership are checked.",
    ];
  if (path.startsWith("/api/cron/"))
    return ["internal", [{ service: [] }], "Service key required."];
  if (path === "/api/bug-reports" && method === "GET")
    return ["student", session, "Read own reports with mine=true."];
  if (path.endsWith("/topic-analysis") || path.endsWith("/topic-material-context"))
    return ["application", session, "Course staff session and course permissions required."];
  if (path.endsWith("/enrollments/csv") || path.endsWith("/tas"))
    return ["application", session, "Requires a course staff session and enrollment permissions."];
  if (path.startsWith("/api/courses/") && /\/(materials|re-embed)(\/|$)/.test(path))
    return ["application", session, "Course material access is scoped to the signed-in user."];
  if (path === "/api/assistive-events" || path.endsWith("/self-enroll"))
    return [
      "student",
      session,
      "Requires a session and the applicable course or event permissions.",
    ];
  if (path === "/api/questions" && method === "POST")
    return ["application", session, "Staff permissions are checked against the course."];
  if (/^\/api\/(questions|bug-reports)/.test(path))
    return [
      "application",
      [{ service: [] }, { session: [] }],
      "Service or resource-scoped authorization applies.",
    ];
  if (path.startsWith("/api/courses")) {
    if (method === "GET")
      return [
        "student",
        [{ session: [] }, { service: [] }],
        "Access is scoped to course membership, publication and role. Service access is available on supported routes.",
      ];
    return [
      "application",
      [{ session: [] }, { service: [] }],
      "Course staff or administrator permission is required for management. Self-enrollment follows course policy.",
    ];
  }
  if (
    path.startsWith("/api/assistant/") ||
    path.startsWith("/api/chats") ||
    path.startsWith("/api/chat") ||
    path === "/api/preferences"
  )
    return ["student", session, "Authenticated user; owned resources only."];
  if (path.startsWith("/api/invitations"))
    return ["application", session, "Inviter permissions and unit scope apply."];
  return [
    "application",
    session,
    "Authenticated access; route-specific role and resource checks apply.",
  ];
}
Object.assign(schemas, {
  DeveloperAccessChange: {
    ...obj({ userId: id, enabled: bool }, ["userId", "enabled"]),
    additionalProperties: false,
  },
  TemporaryTestUserCreate: {
    ...obj({
      courseId: { type: "string", minLength: 1, maxLength: 128 },
      lifetimeMinutes: { type: "integer", minimum: 5, maximum: 120, default: 60 },
    }),
    additionalProperties: false,
  },
  Page: obj({ data: arr(ref("JsonObject")), total: num, page: num, pageSize: num }, [
    "data",
    "total",
    "page",
    "pageSize",
  ]),
  VisibilityChange: obj({ id, visibleToStudents: bool }, ["id", "visibleToStudents"]),
  StudentVisibility: obj({
    studentFilesVisible: bool,
    topics: { ...arr(ref("VisibilityChange")), maxItems: 1000 },
    materials: { ...arr(ref("VisibilityChange")), maxItems: 100 },
    fileGroup: {
      oneOf: [
        obj({ scope: { enum: ["all", "unfiled"] }, visibleToStudents: bool }, [
          "scope",
          "visibleToStudents",
        ]),
        obj({ scope: { const: "topic" }, topicId: id, visibleToStudents: bool }, [
          "scope",
          "topicId",
          "visibleToStudents",
        ]),
      ],
    },
  }),
  CancelChat: obj({ requestId: id }, ["requestId"]),
  SignIn: obj(
    {
      email: { type: "string", format: "email" },
      password: str,
      rememberMe: bool,
      callbackURL: str,
    },
    ["email", "password"],
  ),
  SignUp: obj(
    { email: { type: "string", format: "email" }, password: str, name: str, callbackURL: str },
    ["email", "password", "name"],
  ),
  PasswordResetRequest: obj({ email: { type: "string", format: "email" } }, ["email"]),
  PasswordReset: obj({ email: str, otp: str, password: str }, ["email", "otp", "password"]),
  PasswordChange: obj({ currentPassword: str, newPassword: str, revokeOtherSessions: bool }, [
    "currentPassword",
    "newPassword",
  ]),
  PreviewStart: obj({ courseId: id }, ["courseId"]),
});
Object.assign(schemas, {
  QuestionCreate: {
    ...obj(
      {
        courseId: { ...id, maxLength: 191 },
        topicId: { ...id, maxLength: 191 },
        content: { ...id, maxLength: 20000 },
        type: { enum: ["MCQ", "SA", "LA"] },
        difficulty: { enum: ["EASY", "MEDIUM", "HARD"] },
        reasoningLevel: { enum: ["FACTUAL", "ANALYTICAL", "APPLICATION"] },
        choices: {
          ...arr(
            obj({ letter: { ...id, maxLength: 16 }, text: { ...id, maxLength: 20000 } }, [
              "letter",
              "text",
            ]),
          ),
          maxItems: 20,
        },
        answer: { ...str, maxLength: 20000 },
        selectAllThatApply: bool,
        correctAnswers: nullable({ ...arr({ ...id, maxLength: 16 }), maxItems: 20 }),
        testable: bool,
        secondaryTopicIds: { ...arr({ ...id, maxLength: 191 }), maxItems: 50 },
        idempotencyKey: { ...id, maxLength: 191 },
      },
      ["courseId", "topicId", "content", "type"],
    ),
    additionalProperties: false,
  },
  QuestionTestable: obj({ testable: bool }, ["testable"]),
  ProviderName: obj({ provider: { ...id, maxLength: 64 } }, ["provider"]),
  AssistantAsk: {
    ...obj(
      {
        question: { ...id, maxLength: 2000 },
        history: nullable({
          ...arr(
            obj({ role: { enum: ["user", "assistant"] }, content: { ...str, maxLength: 4000 } }, [
              "role",
              "content",
            ]),
          ),
          maxItems: 20,
        }),
        context: nullable({
          type: "object",
          maxProperties: 3,
          additionalProperties: { ...str, maxLength: 100 },
        }),
      },
      ["question"],
    ),
    additionalProperties: false,
  },
  AssistiveEvent: obj(
    { eventType: { ...id, maxLength: 64 }, adhdAssist: bool, chatId: str, metrics: {} },
    ["eventType"],
  ),
  ChatRename: obj({ title: id }, ["title"]),
  AssistVariant: obj({ adhdAssist: bool }, ["adhdAssist"]),
});
const requestSchemas = {
  "PATCH /api/admin/developer-access": "DeveloperAccessChange",
  "POST /api/developer/test-users": "TemporaryTestUserCreate",
  "PATCH /api/questions/{id}": "QuestionTestable",
  "POST /api/assistant/settings/models": "ProviderName",
  "POST /api/assistant/ask": "AssistantAsk",
  "POST /api/assistive-events": "AssistiveEvent",
  "POST /api/questions": "QuestionCreate",
  "PATCH /api/chats/{chatId}": "ChatRename",
  "PATCH /api/chats/{chatId}/messages": "AssistVariant",
  "POST /api/chat/cancel": "CancelChat",
  "PATCH /api/courses/{id}/student-visibility": "StudentVisibility",
  "POST /api/auth/sign-in/email": "SignIn",
  "POST /api/auth/sign-up/email": "SignUp",
  "POST /api/auth/email-otp/request-password-reset": "PasswordResetRequest",
  "POST /api/auth/email-otp/reset-password": "PasswordReset",
  "POST /api/auth/change-password": "PasswordChange",
  "POST /api/auth/student-view/start": "PreviewStart",
  "POST /api/auth/update-user": "ProfileUpdate",
  "PATCH /api/me": "ProfileUpdate",
  "POST /api/completion": "CompletionRequest",
  "POST /api/chat": "ChatRequest",
  "POST /api/courses": "CourseCreate",
  "PATCH /api/courses/{id}": "CourseUpdate",
  "PATCH /api/courses/{id}/rag-settings": "RagSettings",
  "PATCH /api/courses/{id}/response-style": "ResponseStyle",
  "POST /api/courses/{courseId}/topics": "TopicInput",
  "PATCH /api/courses/{courseId}/topics/{topicId}": "TopicInput",
  "POST /api/courses/{courseId}/tas": "TaInput",
  "DELETE /api/courses/{courseId}/tas": "TaInput",
};
const successSchemas = {
  "GET /api/developer/me": obj({ id, name: str }, ["id", "name"]),
  "GET /api/admin/developer-access": obj(
    {
      users: arr(
        obj({ id, name: nullable(str), email: { ...str, format: "email" } }, [
          "id",
          "name",
          "email",
        ]),
      ),
    },
    ["users"],
  ),
  "PATCH /api/admin/developer-access": obj({ userId: id, enabled: bool }, ["userId", "enabled"]),
  "POST /api/developer/test-users": obj(
    { userId: id, email: { ...str, format: "email" }, password: str, expiresAt: date },
    ["userId", "email", "password", "expiresAt"],
  ),
  "PATCH /api/chats/{chatId}": obj({ chat: ref("JsonObject") }, ["chat"]),
  "PATCH /api/chats/{chatId}/messages": obj({ applied: bool }, ["applied"]),
  "GET /api/users": ref("Page"),
  "GET /api/ai-models": ref("Page"),
  "GET /api/ai-providers": ref("Page"),
  "GET /api/questions": obj({
    questions: arr(ref("JsonObject")),
    total: num,
    page: num,
    pageSize: num,
  }),
  "PATCH /api/courses/{id}/student-visibility": obj({ success: bool }, ["success"]),
  "GET /api/bug-reports": obj({ reports: arr(ref("JsonObject")) }),
  "GET /api/courses/{courseId}/student-candidates": obj({ candidates: arr(ref("JsonObject")) }, [
    "candidates",
  ]),
  "GET /api/health": {
    ...obj({ status: { const: "ok" } }, ["status"]),
    examples: [{ status: "ok" }],
  },
  "GET /api/me": ref("Profile"),
  "PATCH /api/me": ref("Profile"),
  "POST /api/sessions/validate": obj({ user: ref("SessionUser") }, ["user"]),
  "POST /api/completion": ref("CompletionResult"),
  "GET /api/chats": obj({ chats: arr(ref("JsonObject")) }, ["chats"]),
  "GET /api/models": obj({ models: arr(ref("JsonObject")) }, ["models"]),
  "GET /api/courses": obj({ data: arr(ref("Course")), total: num, page: num, pageSize: num }, [
    "data",
    "total",
    "page",
    "pageSize",
  ]),
  "POST /api/courses": ref("Course"),
  "GET /api/courses/{id}": ref("Course"),
  "PATCH /api/courses/{id}": ref("Course"),
};
// Responses use the named envelopes returned by the corresponding handlers.
const envelope = (key, value) => obj({ [key]: value }, [key]);
const rows = arr(ref("JsonObject"));
for (const [operation, key, value] of [
  ["GET /api/admin/api-access", "grants", rows],
  ["POST /api/admin/api-access", "grant", ref("JsonObject")],
  ["PATCH /api/admin/api-access/{id}", "grant", ref("JsonObject")],
  ["GET /api/admin/assistant-settings", "settings", ref("JsonObject")],
  ["PATCH /api/admin/assistant-settings", "settings", ref("JsonObject")],
  ["GET /api/admin/chat-daily-limits", "settings", ref("JsonObject")],
  ["PATCH /api/admin/chat-daily-limits", "settings", ref("JsonObject")],
  ["PUT /api/admin/chat-daily-limits", "settings", ref("JsonObject")],
  ["GET /api/courses/{courseId}/banks", "banks", rows],
  ["GET /api/courses/{courseId}/banks/questions/{questionId}", "bankIds", arr(str)],
  ["GET /api/courses/{courseId}/banks/{bankId}/questions", "questions", rows],
  ["GET /api/courses/{courseId}/materials", "materials", rows],
  ["GET /api/courses/{courseId}/topics", "topics", rows],
  ["GET /api/courses/{courseId}/tas", "tas", rows],
  ["GET /api/courses/{id}/enrollments", "enrollments", rows],
  ["GET /api/courses/{id}/self-enroll", "links", rows],
  ["GET /api/courses/{courseId}/re-embed/{jobId}", "job", ref("JsonObject")],
  ["PUT /api/courses/{courseId}/materials/{materialId}/topics", "topics", rows],
  ["POST /api/assistant/settings/models", "models", arr(str)],
  ["POST /api/assistant/ask", "answer", str],
  ["POST /api/courses/{courseId}/topic-analysis", "jobId", str],
  ["POST /api/bug-reports", "id", id],
])
  successSchemas[operation] = envelope(key, value);
successSchemas["GET /api/courses/{courseId}/topics/{topicId}"] = ref("JsonObject");
successSchemas["PATCH /api/questions/{id}"] = obj({ id, testable: bool }, ["id", "testable"]);
successSchemas["POST /api/assistant/ask"] = obj({ answer: str, sources: rows, scope: str }, [
  "answer",
  "sources",
  "scope",
]);
successSchemas["GET /api/questions"] = obj(
  { questions: rows, total: num, limit: num, offset: num },
  ["questions", "total", "limit", "offset"],
);
successSchemas["GET /api/questions/{id}"] = ref("JsonObject");
successSchemas["PATCH /api/questions/{id}"] = ref("JsonObject");
const errorDescriptions = {
  400: "Invalid request",
  401: "Authentication required",
  403: "Permission denied",
  404: "Resource not found",
  409: "Conflict",
  413: "Request too large",
  422: "Validation failed",
  429: "Rate or usage limit exceeded",
  500: "Internal error",
  502: "Upstream provider failure",
  503: "Service unavailable",
  504: "Upstream timeout",
};
defineCourseSchemas(schemas, requestSchemas, successSchemas, {
  obj,
  ref,
  arr,
  nullable,
  id,
  str,
  bool,
  num,
  date,
  rows,
});
const paths = {};
for (const operation of inventory()) {
  const space = operation.indexOf(" ");
  const method = operation.slice(0, space),
    path = operation.slice(space + 1);
  const [audience, security, description] = access(method, path);
  const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({
    name,
    in: "path",
    required: true,
    schema: str,
  }));
  const query = (name, schema, queryDescription, required = false) =>
    parameters.push({ name, in: "query", schema, description: queryDescription, required });
  if (operation === "POST /api/developer/test-users")
    parameters.push({
      name: "Origin",
      in: "header",
      required: true,
      schema: { type: "string", format: "uri" },
      description: "Must match the configured application origin for cookie authentication.",
    });
  if (
    method === "GET" &&
    ["/api/courses", "/api/users", "/api/ai-models", "/api/ai-providers"].includes(path)
  ) {
    query("page", { type: "integer" }, "Required with pageSize unless ids is supplied.");
    query(
      "pageSize",
      { type: "integer" },
      "Required with page unless ids is supplied. Clamped to 200.",
    );
    query("ids", str, "Comma-separated IDs, mutually exclusive with pagination.");
  }
  if (path === "/api/courses" && method === "GET") {
    query("search", str, "Search accessible courses.");
    query("isActive", bool, "Filter active courses.");
    for (const name of ["status", "term", "department"])
      query(name, arr(str), "Repeatable filter.");
  }
  if (
    path.startsWith("/api/canvas/") &&
    /\/(quizzes|question-banks)(\/|$)/.test(path) &&
    !(method === "POST" && path === "/api/canvas/quizzes")
  )
    query("canvasCourseId", { type: "integer" }, "Canvas course ID.", true);
  if (path === "/api/chats" && method === "GET") {
    query("limit", { type: "integer", maximum: 100 }, "Maximum number of chats.");
    query("courseId", str, "Filter by course.");
    query("userId", str, "Filter by user when authorized.");
    query("scope", str, "Chat list scope.");
  }
  if (path === "/api/questions" && method === "GET") {
    query("courseId", str, "Course to list questions for.", true);
    query("topicId", str, "Filter by topic.");
    query("testable", bool, "Filter testable questions.");
    query("limit", { type: "integer" }, "Maximum rows.");
    query("offset", { type: "integer" }, "Rows to skip.");
  }
  if (path === "/api/ai-status/history")
    parameters.push({ name: "hours", in: "query", schema: { type: "integer" }, example: 72 });
  const responseSchema = successSchemas[operation] ?? ref("JsonObject");
  const content = { "application/json": { schema: responseSchema } };
  if (operation === "POST /api/completion" || operation === "POST /api/chat")
    content["text/plain"] = {
      schema: {
        type: "string",
        description: "AI SDK data stream; errors after headers may be encoded in stream parts.",
      },
    };
  const responses = { 200: { description: "Successful response", content } };
  let statuses = audience === "public" ? [400, 500] : [400, 401, 403, 404, 500];
  if (path === "/api/health") statuses = [500];
  if (method !== "GET") statuses.push(409, 422);
  if (["/api/completion", "/api/chat"].includes(path)) statuses.push(413, 429, 502, 503, 504);
  if (path === "/api/sessions/validate") statuses = [401, 403, 429, 500];
  if (path === "/api/developer/me") statuses = [403, 500];
  if (path === "/api/admin/developer-access") statuses = [403, 500];
  if (operation === "PATCH /api/admin/developer-access") statuses.push(400, 404);
  if (operation === "POST /api/developer/test-users") statuses = [400, 403, 404, 500];
  for (const status of new Set(statuses)) {
    responses[status] = {
      description: errorDescriptions[status],
      content: { "application/json": { schema: ref("Error") } },
    };
    if ([429, 503].includes(status))
      responses[status].headers = {
        "Retry-After": {
          description: "Retry delay in seconds when supplied.",
          schema: { type: "string" },
        },
      };
  }
  if (operation === "POST /api/courses")
    responses["201"] = { description: "Course created", content };
  if (operation === "POST /api/developer/test-users") {
    delete responses["200"];
    responses["201"] = { description: "Temporary credentials returned once", content };
  }
  if (path === "/api/assistive-events") {
    delete responses["200"];
    responses["201"] = { description: "Event recorded" };
    responses["204"] = { description: "Event ignored for preview accounts" };
  }
  if (path === "/api/chat/cancel") {
    delete responses["200"];
    responses["204"] = { description: "Cancellation accepted" };
  }
  if (
    [
      "DELETE /api/chats/{chatId}",
      "DELETE /api/courses/{id}",
      "DELETE /api/courses/{courseId}/topics",
      "DELETE /api/courses/{courseId}/topics/{topicId}",
    ].includes(operation)
  ) {
    delete responses["200"];
    responses["204"] = { description: "No content" };
  }
  const operationId =
    method.toLowerCase() +
    path
      .replace(/\{([^}]+)\}/g, "By-$1")
      .split("/")
      .filter(Boolean)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join("")
      .replace(/-/g, "");
  const resource = path
    .replace(/^\/api\//, "")
    .replace(/\{[^}]+\}/g, "")
    .split("/")
    .filter(Boolean)
    .join(" ")
    .replace(/-/g, " ");
  const verb = { GET: "Read", POST: "Submit", PATCH: "Update", PUT: "Replace", DELETE: "Remove" }[
    method
  ];
  const item = {
    operationId,
    summary:
      {
        "GET /api/health": "Check Core availability",
        "POST /api/completion": "Generate a stateless completion",
        "POST /api/chat": "Generate a chat response",
        "GET /api/me": "Read the current user profile",
        "PATCH /api/me": "Update the current user profile",
        "POST /api/sessions/validate": "Validate an extension user session",
        "GET /api/courses": "List accessible courses",
        "POST /api/questions": "Create a course question",
      }[operation] ?? verb + " " + resource,
    description,
    "x-audience": audience,
    security,
    responses,
  };
  if (parameters.length) item.parameters = parameters;
  const bodyless = [
    "/api/sessions/validate",
    "/api/assistant/settings/reset",
    "/api/courses/{id}/publish",
    "/api/courses/{id}/unpublish",
    "/api/auth/sign-out",
    "/api/auth/student-view/stop",
    "/api/courses/{courseId}/materials/{materialId}/reprocess",
  ];
  if (
    (["POST", "PATCH", "PUT"].includes(method) && !bodyless.includes(path)) ||
    requestSchemas[operation]
  ) {
    item.requestBody = {
      required: true,
      content: { "application/json": { schema: ref(requestSchemas[operation] ?? "JsonObject") } },
    };
  }
  if (["POST /api/chat/attachments", "POST /api/courses/{courseId}/materials"].includes(operation))
    item.requestBody = {
      required: true,
      content: {
        "multipart/form-data": {
          schema: obj({ file: { type: "string", format: "binary" } }, ["file"]),
        },
      },
    };
  if (operation === "POST /api/completion")
    item.requestBody.content["application/json"].example = {
      model: "vllm:example-model",
      systemPrompt: "Answer concisely.",
      messages: [{ role: "user", content: "Explain photosynthesis." }],
      streaming: false,
    };
  (paths[path] ??= {})[method.toLowerCase()] = item;
}
applyCourseContracts(paths, {
  obj,
  ref,
  arr,
  nullable,
  id,
  str,
  bool,
  num,
  date,
  rows,
});
applyAdminCanvas(paths, schemas);
applyAccountContracts(paths, schemas);
const spec = {
  openapi: "3.1.0",
  info: {
    title: "EduAI Core API",
    version: "1.0.0",
    description:
      "Core HTTP API. Authorization and resource checks are enforced by individual routes. Better Auth endpoints are delegated to its configured handler.",
  },
  servers: [{ url: "/" }],
  paths,
  components: { securitySchemes, schemas },
};
// Staging keeps reproducibility checks from modifying the checked-in contract.
const output = process.env.OPENAPI_OUTPUT_DIR
  ? resolve(process.env.OPENAPI_OUTPUT_DIR, "core.yaml")
  : new URL("./openapi.yaml", import.meta.url);
if (process.env.OPENAPI_OUTPUT_DIR) mkdirSync(process.env.OPENAPI_OUTPUT_DIR, { recursive: true });
writeFileSync(output, JSON.stringify(spec, null, 2) + "\n");
