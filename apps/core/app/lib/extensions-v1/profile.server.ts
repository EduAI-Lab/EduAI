/** Outbound profile projection for server-side adapters. Never pass user rows to a client. */
import type { Prisma } from "@prisma/client";
import { readExtensionConsent } from "./consent.server";
import { projectProfile } from "./disclosure";
import { validateGrantInTx, type GrantGuard } from "./login.server";
import { RegistryError, validatePolicy } from "./registry/policy";

/**
 * The caller supplies a freshly authenticated credential ID and trusted purpose and
 * recipient allowlists. Recheck the actor and policy in the caller's transaction.
 * Consumer input may only further narrow the selected fields.
 */
export async function projectCoreProfile(
  tx: Prisma.TransactionClient,
  input: {
    keyId: string;
    token: string;
    recipientFields: readonly string[];
    purposeFields: readonly string[];
    requestedFields?: readonly string[];
  },
  guard: GrantGuard,
) {
  const grant = await validateGrantInTx(tx, input.token, input.keyId, guard);
  if (!grant) throw new RegistryError("invalid_token", 401);
  const { extensionId, actorId, revision, roleId } = grant;
  const subject = await tx.extensionSubject.findFirst({
    where: { extensionId, id: actorId, blocked: false, consentVersion: grant.consentVersion },
    select: { id: true, coreUserId: true },
  });
  if (!subject) throw new RegistryError("invalid_token", 401);
  const approval = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId, revision } },
    select: { status: true, policy: true },
  });
  if (approval?.status !== "APPROVED") throw new RegistryError("access_denied", 403);
  const policy = validatePolicy(approval.policy);
  const consent = await readExtensionConsent(tx, {
    extensionId,
    actorId,
    roleId,
    revision,
    direction: "eduai_to_extension",
  });
  const fields = consent?.fields ?? [];
  // Do not even fetch a name for a pseudonymous delivery.
  const permitted =
    fields.includes("display_name") &&
    input.purposeFields.includes("display_name") &&
    input.recipientFields.includes("display_name") &&
    policy.disclosure.core_to_extension.includes("display_name");
  const account =
    permitted && subject.coreUserId
      ? await tx.user.findFirst({
          where: { id: subject.coreUserId, isActive: true, isTestStudent: false },
          select: { name: true },
        })
      : null;
  return projectProfile({
    policy,
    roleId,
    direction: "eduai_to_extension",
    subject: subject.id,
    verified: Boolean(account),
    consentFields: fields,
    recipientFields: input.recipientFields,
    purposeFields: input.purposeFields,
    requestedFields: input.requestedFields,
    profile: { display_name: account?.name },
  });
}
