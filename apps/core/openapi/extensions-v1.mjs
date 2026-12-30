import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Private management contract. Consumer projection must never include this source.
// The reviewed TypeScript tuples also drive the registry's runtime validation.
const catalog = readFileSync(
  new URL("../app/lib/extensions-v1/catalog.ts", import.meta.url),
  "utf8",
);
function vocabulary(name) {
  const match = catalog.match(new RegExp("export const " + name + " = (\\[[^\\]]+\\]) as const"));
  if (!match) throw new Error("Missing catalog vocabulary: " + name);
  const values = JSON.parse(match[1]);
  if (!values.length || new Set(values).size !== values.length)
    throw new Error("Invalid catalog: " + name);
  return values;
}
const string = { type: "string", minLength: 1, maxLength: 2048 };
const integer = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const strings = { type: "array", items: string, maxItems: 100, uniqueItems: true };
const quotaInteger = { type: "integer", minimum: 1, maximum: 100000 };
const secureUrl = { ...string, format: "uri", pattern: String.raw`^https://[^\s%*#]+$` };
const ref = (name) => ({ $ref: "#/components/schemas/" + name });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const policyFields = {
  name: { ...string, maxLength: 200 },
  app_url: secureUrl,
  allowed_origins: { ...strings, items: secureUrl, minItems: 1 },
  callback_urls: { ...strings, items: secureUrl },
  logout_urls: { ...strings, items: secureUrl },
  login_mode: { enum: vocabulary("loginModes") },
  identity_policy: { enum: vocabulary("identityPolicies") },
  scopes: { ...strings, items: { enum: vocabulary("extensionScopes") } },
  resource_ids: strings,
  quota: ref("RegistryQuota"),
  disclosure: ref("RegistryDisclosure"),
  issuer: secureUrl,
  audience: { ...string, maxLength: 512 },
  verifier: { ...string, maxLength: 512 },
  expires_at: { ...string, format: "date-time" },
};
const required = [
  "name",
  "app_url",
  "allowed_origins",
  "callback_urls",
  "logout_urls",
  "login_mode",
  "identity_policy",
  "scopes",
  "resource_ids",
  "quota",
];
const status = { enum: ["DRAFT", "PENDING", "ACTIVE", "REJECTED", "SUSPENDED", "REVOKED"] };
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });
const state = {
  extension_id: string,
  status,
  revision: integer,
  version: integer,
  approved_revision: nullable(integer),
};
const scopeArray = { type: "array", items: { enum: vocabulary("extensionScopes") } };
const mapping = object({
  loginMode: { enum: vocabulary("loginModes") },
  identityPolicy: { enum: vocabulary("identityPolicies") },
  privileged: { type: "boolean" },
  provider: { enum: ["EDUAI", "EXTENSION"] },
  verifiedIdentity: { type: "boolean" },
  consent: object({ toEduAI: { type: "boolean" }, toExtension: { type: "boolean" } }),
  actorRef: { const: "actor_demo" },
  extensionId: { const: "ext_demo" },
  assignmentExtensionId: { const: "ext_demo" },
  revision: integer,
  approvedRevision: integer,
  requestedScope: { enum: vocabulary("extensionScopes") },
  application: scopeArray,
  key: scopeArray,
  role: scopeArray,
  resource: scopeArray,
  account: {
    oneOf: [
      object({ linked: { const: true }, grants: scopeArray }),
      object({ linked: { const: false } }),
    ],
  },
});
const schemas = {
  RegistryQuota: object({
    requests_per_minute: quotaInteger,
    requests_per_actor_per_minute: quotaInteger,
    requests_per_key_per_minute: quotaInteger,
  }),
  RegistryDisclosure: object({ core_to_extension: strings, extension_to_core: strings }),
  RegistryPolicy: object(policyFields, required),
  RegistryCreate: object(
    {
      ...policyFields,
      owner_id: { ...string, maxLength: 200 },
      client_reference: { type: "string", pattern: "^[a-zA-Z0-9_.:-]{1,100}$" },
    },
    required,
  ),
  RegistryPreviewMapping: object({ kind: { const: "mapping" }, mapping }),
  RegistryPreviewRequest: { oneOf: [ref("RegistryPolicy"), ref("RegistryPreviewMapping")] },
  RegistryPreviewResult: {
    oneOf: [
      object({ result: { const: "blocked" }, reason: string }),
      object({
        result: { const: "eligible_in_preview" },
        toEduAI: { enum: ["identified", "pseudonym"] },
        toExtension: { enum: ["identified", "pseudonym"] },
      }),
    ],
  },
  RegistryPatch: object({ ...policyFields, revision: integer }, ["revision"]),
  RegistryDecision: object(
    {
      revision: integer,
      version: integer,
      reason: { type: "string", pattern: "^[a-zA-Z0-9_.:-]{1,100}$" },
    },
    ["revision", "version"],
  ),
  RegistryApproval: object({ revision: integer, version: integer, verified_origins: strings }, [
    "revision",
    "version",
    "verified_origins",
  ]),
  RegistryState: object(state, ["extension_id", "status", "revision", "version"]),
  RegistryView: object({
    ...state,
    revision: nullable(integer),
    policy: nullable(ref("RegistryPolicy")),
    approved_policy: nullable(ref("RegistryPolicy")),
    owner_id: string,
    candidate_status: nullable({ enum: ["DRAFT", "PENDING", "REJECTED"] }),
  }),
  RegistryError: object({ error: string, request_id: string }),
};
const example = {
  name: "Demo Learning",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org"],
  callback_urls: ["https://demo.example.org/callback"],
  logout_urls: ["https://demo.example.org/logout"],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: ["completion:execute", "openapi:read"],
  resource_ids: ["course_demo"],
  quota: {
    requests_per_minute: 60,
    requests_per_actor_per_minute: 5,
    requests_per_key_per_minute: 30,
  },
};
const base = "/registry";
const detail = base + "/{extensionId}";
const definitions = [
  [
    "get",
    base,
    "listExtensionRegistrations",
    null,
    object({ items: { type: "array", items: ref("RegistryView") } }),
  ],
  ["post", base, "createExtensionRegistration", "RegistryCreate", ref("RegistryState"), 201],
  ["get", detail, "getExtensionRegistration", null, ref("RegistryView")],
  ["patch", detail, "updateExtensionRegistration", "RegistryPatch", ref("RegistryState")],
  [
    "post",
    base + "/preview",
    "previewExtensionRegistration",
    "RegistryPreviewRequest",
    {
      oneOf: [
        object({ policy: ref("RegistryPolicy"), simulation: { const: true } }),
        object({ result: ref("RegistryPreviewResult"), simulation: { const: true } }),
      ],
    },
  ],
  ...["submit", "approve", "reject", "suspend", "resume", "revoke"].map((action) => [
    "post",
    detail + "/" + action,
    action + "ExtensionRegistration",
    action === "approve" ? "RegistryApproval" : "RegistryDecision",
    ref("RegistryState"),
  ]),
];
export function privateSpec() {
  const paths = {};
  for (const [method, path, operationId, request, response, code = 200] of definitions) {
    const operation = {
      operationId,
      summary: operationId.replace(/([A-Z])/g, " $1"),
      "x-audience": "internal",
      security: [{ session: [] }],
      responses: {
        [code]: {
          description: "Successful response",
          content: { "application/json": { schema: response } },
        },
      },
    };
    operation.responses[code].headers = {
      "Cache-Control": {
        description: "Management responses are never stored.",
        schema: { const: "private, no-store" },
      },
    };
    if (operationId === "createExtensionRegistration")
      operation.responses[code].content["application/json"].example = {
        extension_id: "ext_demo",
        status: "DRAFT",
        revision: 1,
        version: 1,
      };
    if (path === base && method === "get")
      operation.parameters = [{ name: "status", in: "query", schema: status }];
    if (path.includes("{extensionId}"))
      operation.parameters = [{ name: "extensionId", in: "path", required: true, schema: string }];
    if (request) {
      operation.requestBody = {
        required: true,
        content: { "application/json": { schema: ref(request) } },
      };
      if (["RegistryCreate", "RegistryPreviewRequest"].includes(request))
        operation.requestBody.content["application/json"].example = example;
      if (request === "RegistryDecision") {
        if (
          [
            "rejectExtensionRegistration",
            "suspendExtensionRegistration",
            "revokeExtensionRegistration",
          ].includes(operationId)
        ) {
          operation.requestBody.content["application/json"].schema = object(
            schemas.RegistryDecision.properties,
            ["revision", "version", "reason"],
          );
        }
      }
      operation.description =
        "Requires a Core management session, registrar or owner authorization as applicable, and same-origin JSON for mutations.";
    } else
      operation.description =
        "Requires a Core management session and scoped management authorization.";
    for (const status of [400, 401, 403, 404, 409, 422, 503])
      operation.responses[status] = {
        description: "Management request failed",
        content: {
          "application/json": {
            schema: ref("RegistryError"),
            example: {
              error: status === 422 ? "invalid_policy" : "access_denied",
              request_id: "req_demo",
            },
          },
        },
      };
    (paths[path] ??= {})[method] = operation;
  }
  return {
    openapi: "3.1.0",
    info: { title: "EduAI extension management API", version: "1.0.0" },
    servers: [{ url: "/api/extensions/v1" }],
    paths,
    components: {
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "better-auth.session_token" },
      },
      schemas,
    },
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = process.env.OPENAPI_OUTPUT_DIR
    ? resolve(process.env.OPENAPI_OUTPUT_DIR, "extensions-v1.yaml")
    : new URL("./extensions-v1.yaml", import.meta.url);
  if (process.env.OPENAPI_OUTPUT_DIR)
    mkdirSync(process.env.OPENAPI_OUTPUT_DIR, { recursive: true });
  writeFileSync(output, JSON.stringify(privateSpec(), null, 2) + "\n");
}
