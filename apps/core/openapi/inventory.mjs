import { readFileSync } from "node:fs";

// React Router declares API paths centrally. Dispatchers need explicit verbs and
// subpaths because their loader/action exports alone do not describe the API.
const verbs = {
  "admin.developer-access.ts": "GET PATCH",
  "developer.me.ts": "GET",
  "developer.test-users.ts": "POST",
  "admin.api-access.ts": "GET POST PATCH DELETE",
  "admin.assistant-settings.ts": "GET PATCH",
  "admin.bedrock-settings.ts": "GET PATCH PUT",
  "admin.bug-reports.ts": "GET PATCH POST",
  "admin.chat-daily-limits.ts": "GET PATCH PUT",
  "admin.cron-jobs.ts": "GET POST",
  "assist-model-settings.ts": "GET PATCH PUT",
  "assistant.ask.ts": "POST",
  "assistant.gate.ts": "GET",
  "assistant.settings.models.ts": "POST",
  "assistant.settings.reset.ts": "POST",
  "assistant.settings.ts": "GET POST DELETE",
  "assistive-events.ts": "POST",
  "bug-reports.ts": "GET POST",
  "chat.attachments.ts": "POST",
  "chat.cancel.ts": "POST",
  "chat.ts": "POST",
  "chats.$chatId.messages.ts": "GET PATCH",
  "chats.$chatId.ts": "GET PATCH DELETE",
  "completion.ts": "POST",
  "courses.$.ts": "GET POST",
  "courses.canvas-materials.$.ts": "GET POST",
  "courses.canvas-materials.exclusions.$.ts": "POST DELETE",
  "courses.embedding-settings.$.ts": "GET PATCH",
  "courses.enrollments.$enrollmentId.ts": "PATCH DELETE",
  "courses.enrollments.csv.ts": "POST",
  "courses.enrollments.ts": "GET POST",
  "courses.id.publish.ts": "PATCH",
  "courses.id.rag-settings.ts": "GET PATCH",
  "courses.id.response-style.ts": "GET PATCH",
  "courses.id.student-visibility.ts": "GET PATCH",
  "courses.id.ts": "GET PATCH DELETE",
  "courses.id.unpublish.ts": "PATCH",
  "courses.materials.topics.ts": "PUT",
  "courses.re-embed.$.ts": "POST",
  "courses.self-enroll.ts": "GET POST DELETE",
  "courses.tas.$.ts": "GET POST DELETE",
  "courses.topic-analysis.$.ts": "GET POST",
  "courses.topic-material-context.ts": "POST",
  "courses.topics.$.ts": "GET POST PATCH DELETE",
  "cron.notify-api-key-expiry.ts": "POST",
  "e2e.promote.ts": "POST",
  "e2e.seed.ts": "POST",
  "fleet-config.ts": "GET PUT PATCH",
  "invitations.$id.ts": "POST DELETE",
  "invitations.ts": "GET POST",
  "me.ts": "GET PATCH",
  "ollama-models.ts": "GET",
  "policies.ts": "GET PATCH PUT",
  "preferences.ts": "GET PATCH POST",
  "questions.$id.ts": "PATCH",
  "questions.ts": "GET POST",
  "routing-model-settings.ts": "GET PATCH PUT",
  "sessions.validate.ts": "POST",
  "user-provider-settings.ts": "GET POST DELETE",
  "vllm-models.ts": "GET POST",
};

// These handlers dispatch on the remaining path. Each entry represents a
// reachable operation, and path parameters replace the router's splat.
const dispatch = {
  "courses.banks.$.ts": [
    ["", "GET POST"],
    ["/{bankId}", "PUT DELETE"],
    ["/questions/{questionId}", "GET"],
    ["/{bankId}/questions", "GET POST"],
    ["/{bankId}/questions/{questionId}", "DELETE"],
    ["/{bankId}/questions/{questionId}/move", "POST"],
  ],
  "courses.materials.$.ts": null,
  "ai-models.$.ts": [
    ["", "GET POST"],
    ["/{id}", "PATCH DELETE"],
  ],
  "ai-providers.$.ts": [
    ["", "GET POST"],
    ["/{id}", "PATCH DELETE"],
  ],
  "users.$.ts": [
    ["", "GET POST"],
    ["/{id}", "PATCH DELETE"],
  ],
  "canvas.$.ts": [
    ["/integration", "GET"],
    ["/courses", "GET"],
    ["/quizzes", "GET POST"],
    ["/quizzes/{quizId}", "GET DELETE"],
    ["/quizzes/{quizId}/questions", "GET POST"],
    ["/quizzes/{quizId}/questions/{questionId}", "GET"],
    ["/question-banks", "GET"],
    ["/question-banks/{bankId}", "GET"],
    ["/question-banks/{bankId}/questions", "GET"],
    ["/connect", "POST"],
    ["/sync", "POST"],
    ["/link-roster", "POST"],
    ["/disconnect", "DELETE"],
  ],
  // Better Auth owns the wildcard and may add endpoints with plugin changes.
  "auth.$.ts": [
    ["/get-session", "GET"],
    ["/sign-in/email", "POST"],
    ["/sign-up/email", "POST"],
    ["/sign-out", "POST"],
    ["/email-otp/request-password-reset", "POST"],
    ["/email-otp/reset-password", "POST"],
    ["/student-view/start", "POST"],
    ["/student-view/stop", "POST"],
    ["/verify-email", "GET"],
    ["/send-verification-email", "POST"],
    ["/change-password", "POST"],
    ["/update-user", "POST"],
    ["/delete-user", "POST"],
    ["/list-sessions", "GET"],
    ["/revoke-session", "POST"],
    ["/revoke-sessions", "POST"],
    ["/revoke-other-sessions", "POST"],
  ],
};

/** Discover registry operations independently of their OpenAPI definitions.
 * Shared action handlers dispatch only the explicitly registered action paths.
 */
export function extensionInventory(audience = "management") {
  const app = new URL("../app/", import.meta.url);
  const config = readFileSync(new URL("routes.ts", app), "utf8");
  const result = [];
  for (const [, path, file] of config.matchAll(/route\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g)) {
    if (path !== "/api/extensions/v1" && !path.startsWith("/api/extensions/v1/")) continue;
    if (
      ["routes/api/extension-manifest.ts", "routes/api/extension-manifest.openapi.ts"].includes(
        file,
      )
    )
      continue;
    // Public manifest metadata has its own OpenAPI document.
    // Consumer endpoints have a separate runtime projection and must never
    // appear in the static management specification.
    const consumer = file.startsWith("routes/api/consumer.");
    if (consumer !== (audience === "consumer")) continue;
    const source = readFileSync(new URL(file, app), "utf8");
    const normalized = path.replace(/:([\w]+)/g, "{$1}");
    const loader = /export\s+(?:async\s+)?(?:function|const)\s+loader\b/.test(source);
    const action = /export\s+(?:async\s+)?(?:function|const)\s+action\b/.test(source);
    if (!loader && !action) throw new Error("Missing extension handler: " + file);
    if (loader) result.push("GET " + normalized);
    if (action) {
      // These shared action exports dispatch by route and HTTP method.
      const methods = {
        "/api/extensions/v1/registry/{extensionId}": ["PATCH"],
        "/api/extensions/v1/registry/{extensionId}/roles/{roleId}": ["PUT"],
        "/api/extensions/v1/registry/{extensionId}/keys": ["POST"],
      }[normalized] ?? ["POST"];
      for (const method of methods) result.push(method + " " + normalized);
    }
  }
  if (new Set(result).size !== result.length) throw new Error("Duplicate extension route");
  return result.toSorted();
}

/** Discover concrete API operations from the route config and handler exports.
 * Dispatcher entries describe branches that cannot be inferred from exports.
 * Fail on an unclassified handler so new routes cannot silently disappear.
 */
export function inventory() {
  const app = new URL("../app/", import.meta.url);
  const config = readFileSync(new URL("routes.ts", app), "utf8");
  const routes = [...config.matchAll(/route\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g)];
  const operations = [];
  const handlers = new Map();
  for (const [, path, file] of routes) {
    if (
      !path.startsWith("/api/") ||
      path === "/api/extensions/v1" ||
      path.startsWith("/api/extensions/v1/")
    )
      continue;
    const source = readFileSync(new URL(file, app), "utf8");
    const name = file.split("/").at(-1);
    const handler = handlers.get(file) ?? { source, methods: new Set() };
    handlers.set(file, handler);
    const normalized = path.replace(/:([\w]+)/g, "{$1}");
    if (normalized.endsWith("/*")) {
      const branches = dispatch[name];
      if (!branches) throw new Error("Unclassified API dispatcher: " + file);
      for (const [suffix, methods] of branches)
        for (const method of methods.split(" ")) {
          handler.methods.add(method);
          operations.push(method + " " + normalized.slice(0, -2) + suffix);
        }
      continue;
    }
    let methods = verbs[name];
    if (name === "courses.banks.$.ts") methods = "GET POST";
    if (name === "questions.$id.ts") methods = "GET PATCH";
    if (name === "courses.topics.$.ts")
      methods = normalized.endsWith("{topicId}") ? "GET PATCH DELETE" : "GET POST DELETE";
    if (name === "courses.materials.$.ts")
      methods = normalized.endsWith("/reprocess")
        ? "POST"
        : normalized.endsWith("/materials")
          ? "GET POST"
          : "GET PATCH PUT DELETE";
    if (name === "admin.api-access.ts")
      methods = normalized.endsWith("{id}") ? "PATCH DELETE" : "GET POST";
    if (name === "admin.bug-reports.ts")
      methods = normalized.endsWith("{id}") ? "PATCH" : "GET POST";
    if (!methods) {
      const loader = /export\s+(?:async\s+)?(?:function|const)\s+loader\b/.test(source);
      const action = /export\s+(?:async\s+)?(?:function|const)\s+action\b/.test(source);
      if (action) throw new Error("Unclassified API action: " + file);
      if (!loader) throw new Error("Missing API handler: " + file);
      methods = "GET";
    }
    for (const method of methods.split(" ")) {
      handler.methods.add(method);
      operations.push(method + " " + normalized);
    }
  }
  for (const [file, { source, methods }] of handlers) {
    // Explicit HTTP branches in existing handlers must also be represented.
    // Delegated dispatchers still require review when their implementation changes.
    if (/export\s+(?:async\s+)?(?:function|const)\s+loader\b/.test(source) && !methods.has("GET"))
      throw new Error("Unclassified GET loader: " + file);
    const literals = [
      ...source.matchAll(/request\.method\s*(?:===|!==)\s*"(GET|POST|PUT|PATCH|DELETE)"/g),
      ...source.matchAll(/case "(GET|POST|PUT|PATCH|DELETE)"\s*:/g),
    ];
    for (const [, method] of literals)
      if (!methods.has(method)) throw new Error("Unclassified " + method + " branch: " + file);
  }
  return [...new Set(operations)].toSorted();
}
