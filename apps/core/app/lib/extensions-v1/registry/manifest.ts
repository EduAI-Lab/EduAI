/** Versioned, public metadata proposals for the extension registration wizard.
 * Import is validation only. Registry commands still enforce separate role approval.
 */
import { z } from "zod";
import { extensionScopes, identityPolicies, loginModes } from "../catalog";
import { policySchema, RegistryError, validatePolicy } from "./policy";

export const manifestSchema = z
  .object({
    version: z.literal(1),
    policy: policySchema,
  })
  .strict();

/** Describe schema failures without returning values or unknown property names. */
export function manifestIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path
      .map((part, index) =>
        issue.path[index - 1] === "roles"
          ? "role"
          : /^(?:[a-z_]{1,40}|\d{1,5})$/.test(String(part))
            ? String(part)
            : "field",
      )
      .join("."),
    message:
      issue.code === "unrecognized_keys"
        ? "Unknown fields are not allowed."
        : "Invalid or missing value.",
  }));
}

/** Validate a parsed proposal without persisting it or issuing credentials. */
export function validateManifest(parsed: ReturnType<typeof manifestSchema.safeParse>) {
  if (!parsed.success) return { ok: false as const, issues: manifestIssues(parsed.error) };
  try {
    return {
      ok: true as const,
      manifest: { version: parsed.data.version, policy: validatePolicy(parsed.data.policy) },
    };
  } catch (error) {
    if (!(error instanceof RegistryError)) throw error;
    const field =
      error.code === "invalid_origin"
        ? "allowed_origins"
        : error.code === "invalid_callback"
          ? "callback_urls"
          : error.code === "invalid_logout"
            ? "logout_urls"
            : "policy";
    return {
      ok: false as const,
      issues: [
        {
          path: field,
          message: "Values must satisfy the registration policy and permission limits.",
        },
      ],
    };
  }
}

const string = { type: "string", minLength: 1, maxLength: 2048 };
const strings = { type: "array", items: string, maxItems: 100 };
const enumValues = (values: readonly string[]) => ({ type: "string", enum: values });
const object = <T extends object>(properties: T, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const quotaNumber = { type: "integer", minimum: 1, maximum: 100000 };
const role = object(
  {
    scopes: { ...strings, items: enumValues(extensionScopes) },
    resource_ids: strings,
    identity_policy: enumValues(identityPolicies),
    privileged: { type: "boolean" },
    core_permissions: { type: "array", items: enumValues(["developer", "admin"]), maxItems: 2 },
    eduai_to_extension: enumValues(identityPolicies),
    extension_to_eduai: enumValues(identityPolicies),
  },
  ["scopes", "resource_ids", "identity_policy"],
);
const properties = {
  name: { ...string, maxLength: 200 },
  app_url: { ...string, format: "uri" },
  allowed_origins: { ...strings, minItems: 1 },
  callback_urls: strings,
  logout_urls: strings,
  login_mode: enumValues(loginModes),
  identity_policy: enumValues(identityPolicies),
  scopes: { ...strings, items: enumValues(extensionScopes) },
  resource_ids: strings,
  roles: {
    type: "object",
    propertyNames: {
      pattern: "^[a-z][a-z0-9_-]{0,63}$",
      not: { enum: ["constructor", "prototype"] },
    },
    additionalProperties: role,
  },
  quota: object({
    requests_per_minute: quotaNumber,
    requests_per_key_per_minute: quotaNumber,
    requests_per_actor_per_minute: quotaNumber,
  }),
  disclosure: object({ core_to_extension: strings, extension_to_core: strings }),
  issuer: { ...string, format: "uri" },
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

/** Public definitions contain only proposed metadata. Runtime validation also
 * checks URL membership, role ceilings and disclosure constraints.
 */
export const publicManifestSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "EduAI extension manifest v1",
  ...object({ version: { const: 1 }, policy: object(properties, required) }),
};

const studioManifest = {
  version: 1,
  policy: {
    name: "EduAI API Studio",
    app_url: "https://edu-dev1.ok.ubc.ca/eduai-api-studio/",
    allowed_origins: ["https://edu-dev1.ok.ubc.ca"],
    callback_urls: ["https://edu-dev1.ok.ubc.ca/eduai-api-studio/oauth/callback"],
    logout_urls: [],
    login_mode: "EDUAI",
    identity_policy: "PSEUDONYMOUS_ONLY",
    scopes: ["openapi:read"],
    resource_ids: ["external:api-studio"],
    roles: {
      developer: {
        scopes: ["openapi:read"],
        resource_ids: ["external:api-studio"],
        identity_policy: "PSEUDONYMOUS_ONLY",
        core_permissions: ["developer"],
        privileged: false,
      },
    },
    quota: {
      requests_per_minute: 60,
      requests_per_actor_per_minute: 10,
      requests_per_key_per_minute: 60,
    },
    disclosure: { core_to_extension: [], extension_to_core: [] },
  },
};

export const publicManifest = {
  schema: publicManifestSchema,
  example: studioManifest,
  presets: [{ id: "studio", label: "EduAI API Studio", manifest: studioManifest }],
};
