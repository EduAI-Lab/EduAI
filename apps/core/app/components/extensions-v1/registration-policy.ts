/** Form conversion for registry editing. Roles are maintained through their own command. */
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";
import { extensionScopes } from "~/lib/extensions-v1/catalog";

export function emptyPolicy(): RegistryPolicy {
  return {
    name: "",
    app_url: "",
    allowed_origins: [],
    callback_urls: [],
    logout_urls: [],
    login_mode: "EDUAI",
    identity_policy: "OPTIONAL",
    scopes: [],
    resource_ids: [],
    roles: {},
    quota: {
      requests_per_minute: 60,
      requests_per_key_per_minute: 30,
      requests_per_actor_per_minute: 5,
    },
    disclosure: { core_to_extension: [], extension_to_core: [] },
  };
}

export const lines = (value: string) =>
  value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

/** Compare all stored settings, including role grants, so review cannot hide a change. */
export function policyChanges(approved: RegistryPolicy | null, proposed: RegistryPolicy) {
  const fields = Object.keys(proposed) as (keyof RegistryPolicy)[];
  return fields
    .filter((field) => JSON.stringify(approved?.[field]) !== JSON.stringify(proposed[field]))
    .map((field) => ({
      field,
      before: approved?.[field],
      after: proposed[field],
      increased: [
        "scopes",
        "resource_ids",
        "allowed_origins",
        "callback_urls",
        "disclosure",
        "roles",
        "quota",
        "login_mode",
        "identity_policy",
      ].includes(field),
    }));
}

/** Exclude roles because the registry accepts role changes only via its registrar endpoint. */
export function policyPayload(policy: RegistryPolicy) {
  const { roles: _roles, ...payload } = policy;
  if (payload.login_mode === "EDUAI") {
    delete payload.issuer;
    delete payload.audience;
    delete payload.verifier;
  }
  return payload;
}

export const knownScopes = extensionScopes;
