/**
 * Reviewed vocabulary for new extension registration. Registry approval records
 * a ceiling only. No entry here enables a route or grants runtime access.
 */
export const extensionScopes = ["completion:execute", "openapi:read"] as const;

/** Accepted sources of user proof, subject to later issuer verification. */
export const loginModes = ["EDUAI", "EXTENSION", "BOTH"] as const;

/** Defaults for ordinary role drafts. Privileged roles must require identity. */
export const identityPolicies = ["REQUIRED", "OPTIONAL", "PSEUDONYMOUS_ONLY"] as const;

/** Stable fixture contract used by offline migration checks, never a session. */
export type RegistrationPreview = {
  loginMode: (typeof loginModes)[number];
  identityPolicy: (typeof identityPolicies)[number];
  privileged: boolean;
  provider: "EDUAI" | "EXTENSION";
  verifiedIdentity: boolean;
  consent: { toEduAI: boolean; toExtension: boolean };
  actorRef: string;
  extensionId: string;
  assignmentExtensionId: string;
  revision: number;
  approvedRevision: number;
  requestedScope: string;
  application: readonly string[];
  key: readonly string[];
  role: readonly string[];
  resource: readonly string[];
  // A linked account with no entitlements must be represented by an empty
  // list. Only explicitly external-only fixtures can omit Core entitlements.
  account: { linked: true; grants: readonly string[] } | { linked: false };
};

/**
 * Compare proposed grants in a synthetic rehearsal. Never accept these
 * caller-supplied facts in a handler. No identifier or profile data is returned.
 */
export function previewRegistration(input: RegistrationPreview) {
  const blocked = (reason: string) => ({ result: "blocked" as const, reason });
  if (
    !input.actorRef.trim() ||
    !input.extensionId.trim() ||
    input.extensionId !== input.assignmentExtensionId ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    input.revision !== input.approvedRevision
  )
    return blocked("invalid_binding");
  if (
    !loginModes.includes(input.loginMode) ||
    !identityPolicies.includes(input.identityPolicy) ||
    (input.loginMode !== "BOTH" && input.loginMode !== input.provider) ||
    (input.provider === "EDUAI" && !input.account.linked)
  )
    return blocked("invalid_policy");
  const required = input.identityPolicy === "REQUIRED";
  if ((input.privileged && !required) || (required && !input.verifiedIdentity))
    return blocked("identity_required");
  const ceilings = [input.application, input.key, input.role, input.resource];
  if (input.account.linked) ceilings.push(input.account.grants);
  if (!extensionScopes.some((scope) => scope === input.requestedScope))
    return blocked("unknown_scope");
  if (!ceilings.every((grants) => grants.includes(input.requestedScope)))
    return blocked("access_denied");
  const disclosure = (optIn: boolean) =>
    required || (input.identityPolicy === "OPTIONAL" && input.verifiedIdentity && optIn)
      ? "identified"
      : "pseudonym";
  return {
    result: "eligible_in_preview" as const,
    toEduAI: disclosure(input.consent.toEduAI),
    toExtension: disclosure(input.consent.toExtension),
  };
}
