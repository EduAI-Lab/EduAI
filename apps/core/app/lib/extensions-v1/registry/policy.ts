/** Validation for proposed registry policies. Approval must independently verify each origin. */
import { z } from "zod";
import { extensionScopes, identityPolicies, loginModes } from "../catalog";

export class RegistryError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code);
  }
}

function secureUrl(value: string): URL | null {
  // Reject normalization tricks before URL parsing can erase them.
  if (
    !value.startsWith("https://") ||
    /[\\*#\s]/.test(value) ||
    /%|(?:^|\/)\.{1,2}(?:\/|$)/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

const strings = z.array(z.string().min(1).max(2048)).max(100);
const quota = z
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
    quota,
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
  return policy;
}
