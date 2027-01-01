/** Transactional, subject-scoped disclosure choices for extension login and grants.
 * Callers must authenticate the actor and obtain an explicit choice before editing.
 */
import type { Prisma } from "@prisma/client";
import { disclosurePolicy, type Direction } from "./disclosure";
import { validatePolicy } from "./registry/policy";

type Tx = Prisma.TransactionClient;

/** A choice applies only to this actor, role, direction and approved revision. */
export type ConsentKey = {
  extensionId: string;
  actorId: string;
  roleId: string;
  direction: Direction;
  revision: number;
};

/** Safe consent failures for callers to map to conflict or denial. */
export class ConsentError extends Error {
  readonly code: "consent_conflict" | "disclosure_denied";
  constructor(code: ConsentError["code"]) {
    super(code);
    this.code = code;
  }
}

function deny(): never {
  throw new ConsentError("disclosure_denied");
}

function where(key: ConsentKey) {
  return { extensionId_actorId_roleId_direction_revision: key };
}

/** Serialize grant creation with consent edits. The caller must keep the transaction open
 * through grant creation and bind the returned consentVersion to the grant.
 */
export async function lockExtensionConsentSubject(
  tx: Tx,
  key: Pick<ConsentKey, "extensionId" | "actorId">,
) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "extension_subject"
    WHERE "extensionId" = ${key.extensionId} AND "id" = ${key.actorId}
    FOR UPDATE
  `;
  if (!rows.length) deny();
  const subject = await tx.extensionSubject.findUnique({ where: { id: key.actorId } });
  if (!subject || subject.blocked) deny();
  return subject;
}

async function currentPolicy(tx: Tx, key: ConsentKey) {
  const app = await tx.extensionRegistry.findUnique({ where: { id: key.extensionId } });
  if (!app || app.status !== "ACTIVE" || app.approvedRevision !== key.revision) deny();
  const revision = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId: key.extensionId, revision: key.revision } },
  });
  if (!revision || revision.status !== "APPROVED") deny();
  const policy = validatePolicy(revision.policy);
  if (policy.expires_at && Date.parse(policy.expires_at) <= Date.now()) deny();
  const mode = disclosurePolicy(policy, key.roleId, key.direction);
  const ceiling =
    key.direction === "eduai_to_extension"
      ? policy.disclosure.core_to_extension
      : policy.disclosure.extension_to_core;
  return { mode, ceiling };
}

/** Read a live choice. Missing, withdrawn, blocked or superseded choices grant nothing. */
export async function readExtensionConsent(tx: Tx, key: ConsentKey) {
  const subject = await tx.extensionSubject.findFirst({
    where: { id: key.actorId, extensionId: key.extensionId, blocked: false },
  });
  if (!subject) return null;
  const app = await tx.extensionRegistry.findUnique({ where: { id: key.extensionId } });
  if (!app || app.status !== "ACTIVE" || app.approvedRevision !== key.revision) return null;
  const row = await tx.extensionConsent.findUnique({ where: where(key) });
  return row && !row.withdrawnAt ? row : null;
}

/** Require a live choice in the caller's transaction before projecting profile fields. */
export async function assertExtensionConsent(tx: Tx, key: ConsentKey) {
  await currentPolicy(tx, key);
  const row = await readExtensionConsent(tx, key);
  if (!row) deny();
  return row;
}

async function changeConsent(
  tx: Tx,
  key: ConsentKey,
  expectedVersion: number,
  fields: string[] | null,
) {
  const subject = await lockExtensionConsentSubject(tx, key);
  // The version is global to the subject so edits in another role also invalidate stale forms.
  if (subject.consentVersion !== expectedVersion) throw new ConsentError("consent_conflict");
  const { mode, ceiling } = await currentPolicy(tx, key);
  if (fields) {
    if (
      new Set(fields).size !== fields.length ||
      fields.some((field) => field !== "display_name" || !ceiling.includes(field)) ||
      (mode === "PSEUDONYMOUS_ONLY" && fields.length > 0) ||
      (mode === "REQUIRED" && !fields.includes("display_name"))
    )
      deny();
  }
  const existing = await tx.extensionConsent.findUnique({ where: where(key) });
  if (fields === null && (!existing || existing.withdrawnAt)) return existing;
  if (
    fields &&
    existing &&
    !existing.withdrawnAt &&
    existing.fields.length === fields.length &&
    fields.every((field) => existing.fields.includes(field))
  )
    return existing;

  const version = subject.consentVersion + 1;
  const now = new Date();
  await tx.extensionSubject.update({
    where: { id: subject.id },
    data: { consentVersion: version },
  });
  const row = await tx.extensionConsent.upsert({
    where: where(key),
    create: { ...key, fields: fields ?? [], version, withdrawnAt: fields === null ? now : null },
    update: { fields: fields ?? [], version, withdrawnAt: fields === null ? now : null },
  });
  // Revocation and the version fence commit with the choice and its minimal audit record.
  await tx.extensionGrant.updateMany({
    where: { extensionId: key.extensionId, actorId: key.actorId, revokedAt: null },
    data: { revokedAt: now },
  });
  await tx.extensionConsentAudit.create({
    data: { ...key, version, action: fields === null ? "withdraw" : "edit" },
  });
  return row;
}

/** Save an explicit user choice with optimistic concurrency on the subject version.
 * The caller must authenticate the actor, and must roll back the transaction on failure.
 */
export function editExtensionConsent(
  tx: Tx,
  input: ConsentKey & { expectedVersion: number; fields: string[] },
) {
  const { expectedVersion, fields, ...key } = input;
  return changeConsent(tx, key, expectedVersion, fields);
}

/** Withdraw a choice and revoke every grant for the subject in the same transaction. */
export function withdrawExtensionConsent(tx: Tx, input: ConsentKey & { expectedVersion: number }) {
  const { expectedVersion, ...key } = input;
  return changeConsent(tx, key, expectedVersion, null);
}
