/** Validation for proposed registry policies. Approval must independently verify each origin. */
import { z } from "zod";
import { extensionScopes, identityPolicies, loginModes } from "../catalog";
import { roleIdSchema, rolePolicySchema, type RolePolicy } from "./roles";

export class RegistryError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code);
  }
}

export function secureUrl(value: string): URL | null {
  // Reject normalization tricks before URL parsing can erase them.
  if (
    !value.startsWith("https://") ||
    /[\\*#\s]/.test(value) ||
    /%|(?:^|\/)\.{1,2}(?:\/|$)/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    // Origins are also inserted into CSP source lists. Exclude delimiters even
    // when the URL parser accepts them as hostname characters.
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash ||
      !/^[a-z0-9.:[\]-]+$/i.test(url.hostname)
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

/** Compare the complete registered string after validation. Never normalize a caller's URL. */
export function matchesRegisteredUrl(value: string, registered: readonly string[]): boolean {
  return secureUrl(value) !== null && registered.includes(value);
}

const strings = z.array(z.string().min(1).max(2048)).max(100);
export const quotaSchema = z
  .object({
    requests_per_minute: z.number().int().min(1).max(100000),
    requests_per_actor_per_minute: z.number().int().min(1).max(100000),
    requests_per_key_per_minute: z.number().int().min(1).max(100000),
  })
  .strict();

export const policySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    app_url: z.string().max(2048),
    allowed_origins: strings.min(1),
    callback_urls: strings,
    logout_urls: strings,
    login_mode: z.enum(loginModes),
    identity_policy: z.enum(identityPolicies),
    scopes: z.array(z.enum(extensionScopes)).max(100),
    resource_ids: strings,
    roles: z.record(roleIdSchema, rolePolicySchema).default({}),
    quota: quotaSchema,
    disclosure: z
      .object({
        core_to_extension: strings,
        extension_to_core: strings,
      })
      .strict()
      .default({ core_to_extension: [], extension_to_core: [] }),
    issuer: z.string().max(2048).optional(),
    audience: z.string().min(1).max(512).optional(),
    verifier: z.string().min(1).max(512).optional(),
    expires_at: z.string().datetime().optional(),
  })
  .strict();

export type RegistryPolicy = z.infer<typeof policySchema>;

/** Validate role grants against the application ceiling before a revision is stored. */
export function validateRole(id: string, role: RolePolicy, policy: RegistryPolicy): void {
  if (!roleIdSchema.safeParse(id).success) throw new RegistryError("invalid_policy", 422);
  if (role.scopes.some((scope) => !extensionScopes.some((known) => known === scope)))
    throw new RegistryError("unknown_scope", 422);
  const outbound = role.eduai_to_extension ?? role.identity_policy;
  const inbound = role.extension_to_eduai ?? role.identity_policy;
  const privileged = id === "admin" || role.privileged === true;
  // Application policy bounds both directions, including roles with explicit overrides.
  const withinCeiling = (value: RolePolicy["identity_policy"]) =>
    policy.identity_policy === "OPTIONAL" || value === policy.identity_policy;
  if (
    new Set(role.scopes).size !== role.scopes.length ||
    new Set(role.resource_ids).size !== role.resource_ids.length ||
    new Set(role.core_permissions ?? []).size !== (role.core_permissions ?? []).length ||
    role.scopes.some((scope) => !policy.scopes.some((allowed) => allowed === scope)) ||
    role.resource_ids.some((resource) => !policy.resource_ids.includes(resource)) ||
    (id === "admin" && role.privileged === false) ||
    (privileged &&
      (role.identity_policy !== "REQUIRED" || outbound !== "REQUIRED" || inbound !== "REQUIRED")) ||
    ![role.identity_policy, outbound, inbound].every(withinCeiling)
  )
    throw new RegistryError("invalid_policy", 422);
}

/** Approval must not promise required fields the profile adapter cannot deliver. */
export function validateDisclosureApproval(policy: RegistryPolicy): void {
  for (const role of Object.values(policy.roles)) {
    if (
      (policy.login_mode !== "EXTENSION" &&
        (role.eduai_to_extension ?? role.identity_policy) === "REQUIRED" &&
        (policy.disclosure.core_to_extension.length !== 1 ||
          !policy.disclosure.core_to_extension.includes("display_name"))) ||
      (policy.login_mode !== "EDUAI" &&
        (role.extension_to_eduai ?? role.identity_policy) === "REQUIRED" &&
        (policy.disclosure.extension_to_core.length !== 1 ||
          !policy.disclosure.extension_to_core.includes("display_name")))
    )
      throw new RegistryError("invalid_policy", 422);
  }
}

/** Parse the complete policy on every save and decision, including exact URL membership. */
export function validatePolicy(
  input: Parameters<typeof policySchema.safeParse>[0],
): RegistryPolicy {
  const result = policySchema.safeParse(input);
  if (!result.success) throw new RegistryError("invalid_policy", 422);
  const policy = result.data;
  if (!secureUrl(policy.app_url)) throw new RegistryError("invalid_policy", 422);
  // Reject duplicates before persistence so preview and commit return the same result.
  for (const values of [
    policy.allowed_origins,
    policy.callback_urls,
    policy.logout_urls,
    policy.resource_ids,
    policy.scopes,
    policy.disclosure.core_to_extension,
    policy.disclosure.extension_to_core,
  ]) {
    if (values.some((value) => !value.trim()) || new Set(values).size !== values.length)
      throw new RegistryError("invalid_policy", 422);
  }
  const origins = new Set(policy.allowed_origins);
  for (const origin of origins) {
    const url = secureUrl(origin);
    if (!url || url.origin !== origin) throw new RegistryError("invalid_origin", 422);
  }
  for (const [values, error] of [
    [policy.callback_urls, "invalid_callback"],
    [policy.logout_urls, "invalid_logout"],
  ] as const) {
    for (const value of values) {
      const url = secureUrl(value);
      if (!url || !origins.has(url.origin) || url.search) throw new RegistryError(error, 422);
    }
  }
  if (
    policy.login_mode !== "EDUAI" &&
    (!policy.issuer || !secureUrl(policy.issuer) || !policy.audience || !policy.verifier)
  ) {
    throw new RegistryError("invalid_policy", 422);
  }
  for (const [id, role] of Object.entries(policy.roles)) {
    validateRole(id, role, policy);
    // Normalize old revisions without granting privilege to ordinary roles.
    role.privileged = id === "admin" || role.privileged === true;
    role.eduai_to_extension ??= role.identity_policy;
    role.extension_to_eduai ??= role.identity_policy;
  }
  return policy;
}
