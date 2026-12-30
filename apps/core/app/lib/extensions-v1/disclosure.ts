/** Project only approved profile fields at the boundary of an extension exchange. */
import type { RegistryPolicy } from "./registry/policy";

export type Direction = "eduai_to_extension" | "extension_to_eduai";
export type DisclosurePolicy = "REQUIRED" | "OPTIONAL" | "PSEUDONYMOUS_ONLY";
export type ProjectedProfile = { sub: string; display_name?: string };

export class DisclosureError extends Error {
  readonly code: "identity_required" | "disclosure_denied";

  constructor(code: "identity_required" | "disclosure_denied") {
    super(code);
    this.code = code;
  }
}

/** Unknown roles fail closed, including inherited object properties. */
export function disclosurePolicy(
  policy: RegistryPolicy,
  roleId: string,
  direction: Direction,
): DisclosurePolicy {
  if (!Object.hasOwn(policy.roles, roleId)) throw new DisclosureError("disclosure_denied");
  const role = policy.roles[roleId];
  const mode = role[direction] ?? role.identity_policy;
  if (
    (policy.identity_policy !== "OPTIONAL" && mode !== policy.identity_policy) ||
    ((roleId === "admin" || role.privileged) && mode !== "REQUIRED")
  )
    throw new DisclosureError("disclosure_denied");
  return mode;
}

/**
 * Inputs are trusted server decisions. The subject is the opaque extension-scoped ID,
 * and consent fields must come from the current, direction-specific consent record.
 */
export function projectProfile(input: {
  policy: RegistryPolicy;
  roleId: string;
  direction: Direction;
  subject: string;
  verified: boolean;
  consentFields: readonly string[];
  recipientFields: readonly string[];
  purposeFields: readonly string[];
  profile: { display_name?: string };
  requestedFields?: readonly string[];
}): ProjectedProfile {
  const mode = disclosurePolicy(input.policy, input.roleId, input.direction);
  if (!input.subject) throw new DisclosureError("identity_required");
  const sender =
    input.direction === "eduai_to_extension"
      ? input.policy.disclosure.core_to_extension
      : input.policy.disclosure.extension_to_core;
  const requested = mode === "REQUIRED" ? sender : (input.requestedFields ?? sender);
  if (mode === "PSEUDONYMOUS_ONLY") {
    if (input.requestedFields?.length) throw new DisclosureError("disclosure_denied");
    return { sub: input.subject };
  }
  const approved = (field: string) =>
    field === "display_name" &&
    sender.includes(field) &&
    input.recipientFields.includes(field) &&
    input.purposeFields.includes(field);
  if (input.requestedFields?.some((field) => !approved(field)))
    throw new DisclosureError("disclosure_denied");
  const result: ProjectedProfile = { sub: input.subject };
  for (const field of requested) {
    const share = approved(field) && input.verified && input.consentFields.includes(field);
    if (mode === "REQUIRED" && (!share || !input.profile.display_name))
      throw new DisclosureError("identity_required");
    if (share && field === "display_name" && input.profile.display_name)
      result.display_name = input.profile.display_name;
  }
  if (mode === "REQUIRED" && !input.verified) throw new DisclosureError("identity_required");
  return result;
}
