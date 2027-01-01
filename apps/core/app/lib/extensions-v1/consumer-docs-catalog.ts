/** Consumer-only contract. The live handler projects these reviewed operations
 * after authorization. Management and login contracts have separate audiences.
 */
/** JSON values used in the reviewed consumer OpenAPI source and its projection. */
export type DocsValue = string | number | boolean | null | DocsValue[] | DocsObject;
export interface DocsObject {
  [key: string]: DocsValue;
}
export type ConsumerDocsSource = {
  openapi: string;
  info: DocsObject;
  servers: DocsObject[];
  paths: Record<string, Record<string, DocsObject>>;
  components: Record<string, Record<string, DocsObject>>;
  "x-component-scopes": Record<string, string[]>;
};

const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
const string = { type: "string", minLength: 1 };
const object = (properties: DocsObject) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const error = {
  description: "Request failed",
  content: { "application/json": { schema: ref("Error") } },
};
const failures = Object.fromEntries(
  [400, 401, 403, 404, 409, 429, 502, 503].map((status) => [
    status,
    status === 429
      ? {
          ...error,
          headers: {
            "Retry-After": {
              description: "Seconds until the next quota window",
              schema: { type: "integer", minimum: 1 },
            },
          },
        }
      : error,
  ]),
);
const operation = (
  operationId: string,
  summary: string,
  scope: string,
  response: DocsValue,
  extra: DocsObject = {},
) => ({
  operationId,
  summary,
  security: [{ bearer: [] }],
  "x-required-scope": scope,
  responses: {
    200: {
      description: "Successful response",
      content: { "application/json": { schema: response } },
    },
    ...failures,
  },
  ...extra,
});

/** Source and permission catalog for the four consumer operations. No real
 * resource identifiers, prompts, credentials or management schemas belong here.
 */
export const consumerDocsCatalog = {
  "/completion": {
    post: operation(
      "executeCompletion",
      "Execute a completion",
      "completion:execute",
      ref("Completion"),
      {
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: ref("CompletionRequest"),
              example: {
                resource_id: "course_demo",
                prompt: "Explain inertia.",
              },
            },
          },
        },
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { ...string, pattern: "^[A-Za-z0-9_-]{1,128}$" },
          },
        ],
        description:
          "Requires completion:execute and an eligible resource. Identical retries reuse the original transaction. Poll Location for pending or uncertain outcomes.",
        responses: {
          200: {
            description: "Completed",
            content: { "application/json": { schema: ref("Completion") } },
          },
          202: {
            description: "Pending or uncertain outcome",
            headers: { Location: { description: "Transaction status URL", schema: string } },
            content: { "application/json": { schema: ref("Transaction") } },
          },
          ...failures,
        },
      },
    ),
  },
  "/transactions/{transaction_id}": {
    get: operation(
      "getOwnTransaction",
      "Get transaction status",
      "completion:execute",
      ref("Transaction"),
      {
        parameters: [{ name: "transaction_id", in: "path", required: true, schema: string }],
        description:
          "Requires completion:execute. Returns status only for the original authorized actor, role, resource and key.",
      },
    ),
  },
  "/openapi.json": {
    get: operation(
      "downloadExtensionOpenApi",
      "Download the JSON OpenAPI document",
      "openapi:read",
      { type: "object" },
      {
        description:
          "Requires openapi:read. The document reflects current permissions and does not reserve quota.",
      },
    ),
  },
  "/openapi.yaml": {
    get: operation(
      "downloadExtensionOpenApiYaml",
      "Download the YAML OpenAPI document",
      "openapi:read",
      { type: "string" },
      {
        description:
          "Requires openapi:read. The document reflects current permissions and does not reserve quota.",
        responses: {
          200: {
            description: "Successful response",
            content: { "application/yaml": { schema: { type: "string" } } },
          },
          ...failures,
        },
      },
    ),
  },
};

export const consumerDocsSource = {
  openapi: "3.1.0",
  info: { title: "EduAI extension API", version: "1.0.0" },
  servers: [{ url: "/api/extensions/v1" }],
  paths: consumerDocsCatalog,
  // Every reachable component must declare its visibility. A shared component
  // has no required scope; execution schemas cannot be pulled into docs-only views.
  "x-component-scopes": {
    "schemas/Error": [],
    "schemas/CompletionRequest": ["completion:execute"],
    "schemas/Completion": ["completion:execute"],
    "schemas/Transaction": ["completion:execute"],
    "securitySchemes/bearer": [],
  },
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    schemas: {
      Error: object({ error: string, request_id: string }),
      CompletionRequest: object({
        resource_id: { ...string, maxLength: 200 },
        prompt: { ...string, maxLength: 32000 },
      }),
      Completion: object({ transaction_id: string, text: { type: "string" } }),
      Transaction: object({
        transaction_id: string,
        status: {
          type: "string",
          enum: ["ACCEPTED", "RUNNING", "SUCCEEDED", "FAILED", "UNKNOWN", "CANCELLED"],
        },
      }),
    },
  },
};
