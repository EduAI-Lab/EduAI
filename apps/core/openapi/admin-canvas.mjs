// Refine Core administration and Canvas contracts using their route envelopes.
// Provider credentials are never described in response schemas.
const str = { type: "string" };
const integer = { type: "integer", minimum: 1 };
const object = { type: "object", additionalProperties: true };
const envelope = (properties, required) => ({ type: "object", properties, required });
const limits = {
  expiresAt: { type: "string", format: "date-time" },
  dailyRequestLimit: integer,
  dailyTokenLimit: integer,
};
const ref = (name) => ({ $ref: "#/components/schemas/" + name });
function response(op, status, schema) {
  if (op.responses[status]?.content?.["application/json"])
    op.responses[status].content["application/json"].schema = schema;
}
function body(op, schema) {
  op.requestBody = { required: true, content: { "application/json": { schema } } };
}
function query(op, name, schema, required = false) {
  op.parameters ??= [];
  const old = op.parameters.find((p) => p.in === "query" && p.name === name);
  if (old) Object.assign(old, { schema, required });
  else op.parameters.push({ name, in: "query", schema, required });
}
/** Refine known admin and Canvas operations without changing their access gates. */
export function applyAdminCanvas(paths, schemas) {
  schemas.AdminGrantLimits = envelope(limits, []);
  schemas.AdminGrantCreate = envelope(
    { ...limits, userId: str, purpose: { type: "string", minLength: 1, maxLength: 500 } },
    ["userId", "purpose", "expiresAt"],
  );
  for (const [path, item] of Object.entries(paths)) {
    if (path.startsWith("/api/canvas/")) {
      for (const op of Object.values(item)) {
        response(
          op,
          "200",
          envelope({ success: { type: "boolean", const: true }, data: {} }, ["success", "data"]),
        );
      }
    }
  }
  const grants = paths["/api/admin/api-access"];
  if (grants?.get) {
    query(grants.get, "all", { type: "string", enum: ["1"] });
    response(
      grants.get,
      "200",
      envelope({ grants: { type: "array", items: object }, defaults: object }, [
        "grants",
        "defaults",
      ]),
    );
  }
  if (grants?.post) {
    body(grants.post, ref("AdminGrantCreate"));
    response(grants.post, "201", envelope({ grant: object }, ["grant"]));
  }
  const grant = paths["/api/admin/api-access/{id}"];
  if (grant?.patch) {
    body(grant.patch, { ...ref("AdminGrantLimits"), minProperties: 1 });
    response(grant.patch, "200", envelope({ grant: object }, ["grant"]));
  }
  for (const path of ["/api/admin/assistant-settings", "/api/admin/chat-daily-limits"]) {
    const item = paths[path];
    if (!item) continue;
    for (const op of Object.values(item))
      response(op, "200", envelope({ settings: object }, ["settings"]));
  }
  for (const path of ["/api/ai-models", "/api/ai-providers"]) {
    if (paths[path]?.get) query(paths[path].get, "ids", str);
  }
}
