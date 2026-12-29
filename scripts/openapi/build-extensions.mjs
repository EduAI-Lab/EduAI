import { questionMakerBody } from "./qm-schemas.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverExpress } from "./express.mjs";
import { literalResponses } from "./contract-inference.mjs";
import { tutorRequestSchema } from "./tutor-schemas.mjs";
import { extensionOverrides } from "./extension-overrides.mjs";

// Rebuild the extension contracts after reviewing changes to route handlers.
// The checked-in contracts are authoritative for details that cannot be inferred
// from source literals. Review generated changes before replacing them.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const string = { type: "string" };
const object = { type: "object", additionalProperties: true };
const error = {
  type: "object",
  properties: { error: string, code: string, message: string, success: { type: "boolean" } },
  additionalProperties: true,
};
const statusNames = {
  400: "Invalid request",
  401: "Authentication required",
  403: "Access denied",
  404: "Not found",
  409: "Conflict",
  413: "Payload too large",
  429: "Rate limited",
  500: "Internal error",
  502: "Upstream error",
  503: "Service unavailable",
  504: "Gateway timeout",
};
function response(description, schema, contentType = "application/json") {
  const result = { description };
  if (schema) result.content = { [contentType]: { schema } };
  return result;
}
function audience(path) {
  if (path.includes("/internal/")) return "internal";
  if (["/", "/healthz", "/readyz", "/api/health", "/api/logout", "/api/auth/logout"].includes(path))
    return "public";
  if (/\/me\b|\/answer\b|\/teach\b|\/guide\b|\/custom\b/.test(path)) return "student";
  return "application";
}
function summarize(method, path) {
  if (path === "/api/health") return "Check AI Tutor database health";
  const words = path
    .split("/")
    .filter((x) => x !== "api")
    .map((x) => (x.startsWith("{") ? x : x.replace(/-/g, " ")))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return (
    { GET: "Get", POST: "Create or execute", PUT: "Replace", PATCH: "Update", DELETE: "Delete" }[
      method
    ] +
    " " +
    words
  );
}
function build(name, entry) {
  const discovered = discoverExpress(resolve(root, "apps/extensions", entry));
  const paths = {};
  for (const { method, path, fragment, file } of discovered) {
    const a = audience(path);
    const service = a === "internal";
    const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: string,
    }));
    for (const m of fragment.matchAll(/req\.query\.([A-Za-z][\w]*)/g)) {
      if (!parameters.some((p) => p.name === m[1] && p.in === "query"))
        parameters.push({ name: m[1], in: "query", schema: string });
    }
    const statuses = new Set(
      [...fragment.matchAll(/\.status\((\d{3})\)/g)].map((m) => Number(m[1])),
    );
    const noContent = statuses.has(204);
    const success = noContent ? 204 : statuses.has(201) ? 201 : 200;
    const responses = {
      [success]: response(
        noContent ? "No content" : "Successful response",
        noContent ? null : object,
      ),
    };
    for (const status of statuses)
      if (status !== success)
        responses[status] = response(
          statusNames[status] ?? "Response",
          status >= 400 ? error : object,
        );
    if (a !== "public")
      for (const s of [401, 403]) responses[s] ??= response(statusNames[s], error);
    for (const [status, schemas] of literalResponses(fragment)) {
      const schema = schemas.length === 1 ? schemas[0] : { anyOf: schemas };
      if (status !== 204)
        responses[status] = response(statusNames[status] ?? "Successful response", schema);
    }
    if (service) {
      responses[401] = response("Missing service bearer key", error);
      responses[403] = response("Invalid service bearer key", error);
    }
    if (a !== "public" && !service) {
      for (const s of [429, 503, 504]) responses[s] ??= response(statusNames[s], error);
    }
    const op = {
      operationId:
        method.toLowerCase() +
        path
          .replace(/\{([^}]+)\}/g, "By_$1")
          .replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : "")),
      summary: summarize(method, path),
      tags: [file.split(/[\\/]/).at(-1).replace(".js", "")],
      "x-audience": a,
      security: a === "public" ? [] : [{ [service ? "serviceKey" : "sessionCookie"]: [] }],

      responses,
    };
    if (parameters.length) op.parameters = parameters;
    const guards = [
      ...new Set(
        [
          ...fragment.matchAll(
            /\b(requireRole|requireRoles|requireAuth|requireServiceKey|gateCourseById|gateCourseThrough|requireQmAuthoringOrLiveTa|authenticateToken|viewAssessment|bankReadAccess|bankWriteAccess)\b/g,
          ),
        ].map((m) => m[1]),
      ),
    ];
    if (guards.length)
      op.description =
        "Access checks in the route: " +
        guards.join(", ") +
        ". Course and role authorization may apply.";
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && /req\.body/.test(fragment)) {
      const properties = {};
      for (const m of fragment.matchAll(/req\.body\.([A-Za-z][\w]*)/g)) properties[m[1]] = {};
      op.requestBody = {
        content: {
          "application/json": {
            schema: { type: "object", properties, additionalProperties: true },
          },
        },
      };
    }
    if (name === "Question Maker API" && op.requestBody) {
      const inferred = questionMakerBody(fragment);
      if (inferred) op.requestBody.content["application/json"].schema = inferred;
    }
    const validated = name === "AI Tutor API" ? tutorRequestSchema(fragment) : null;
    if (validated && method !== "GET") {
      op.requestBody = { required: true, content: { "application/json": { schema: validated } } };
    }
    const key = method.toLowerCase();
    if (paths[path]?.[key]) {
      paths[path][key].description =
        (paths[path][key].description ?? "") +
        " Multiple handler branches support legacy and progressive generation.";
      continue;
    }
    extensionOverrides(op, method, path);
    (paths[path] ??= {})[key] = op;
  }
  const doc = {
    openapi: "3.1.0",
    info: { title: name, version: "1.0.0" },
    servers: [{ url: "/" }],
    paths,
    components: {
      securitySchemes: {
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "better-auth.session_token",
          description:
            "Forward the EduAI Core session cookie; deployment may use a secure cookie prefix.",
        },
        serviceKey: {
          type: "http",
          scheme: "bearer",
          description: "EDUAI_API_KEY for server-to-server calls.",
        },
      },
    },
  };
  return doc;
}
for (const [dir, title, entry] of [
  ["ai-tutor", "AI Tutor API", "ai-tutor/server/src/app.js"],
  ["question-maker", "Question Maker API", "question-maker/app/backend/src/app.js"],
]) {
  const out = process.env.OPENAPI_OUTPUT_DIR
    ? resolve(process.env.OPENAPI_OUTPUT_DIR)
    : resolve(root, "apps/extensions", dir, "openapi");
  mkdirSync(out, { recursive: true });
  const filename = process.env.OPENAPI_OUTPUT_DIR
    ? dir === "ai-tutor"
      ? "tutor.yaml"
      : "question-maker.yaml"
    : "openapi.yaml";
  writeFileSync(resolve(out, filename), JSON.stringify(build(title, entry), null, 2) + "\n");
}
