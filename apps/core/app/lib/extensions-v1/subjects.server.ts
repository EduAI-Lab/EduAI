/** Internal, extension-scoped identity resolution and verified account linking.
 * Callers authenticate the Core cookie and derive the external grant digest from a verified bearer.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { currentKey } from "./keys.server";
import { validatePolicy } from "./registry/policy";
import { disclosurePolicy } from "./disclosure";
import { lockExtensionConsentSubject } from "./consent.server";

type Tx = Prisma.TransactionClient;

/** Restricted internal identity. Only id may be projected as an extension pseudonym. */
export type Subject = {
  id: string;
  coreUserId: string | null;
  blocked: boolean;
  consentVersion: number;
};

/** Generic failure safe for mapping to a disclosure or link denial. */
export class SubjectError extends Error {
  constructor(public readonly code: "invalid_grant" | "link_conflict" | "disclosure_denied") {
    super(code);
  }
}

function fail(code: SubjectError["code"]): never {
  throw new SubjectError(code);
}

function allowed(subject: Subject): Subject {
  if (subject.blocked) fail("invalid_grant");
  return subject;
}

/** Resolve an already verified issuer and opaque subject within the caller's transaction.
 * Linked identities retain their Core restriction reference. Unique constraints fence races.
 */
export async function resolveExternalSubject(
  tx: Tx,
  input: { extensionId: string; issuer: string; externalRef: string },
): Promise<Subject> {
  const { extensionId, issuer, externalRef } = input;
  if (!extensionId || !issuer || !externalRef) fail("invalid_grant");
  return allowed(
    await tx.extensionSubject.upsert({
      where: { extensionId_issuer_externalRef: { extensionId, issuer, externalRef } },
      create: { id: randomUUID(), extensionId, issuer, externalRef },
      update: {},
    }),
  );
}

/** Resolve a Core-authenticated user for this extension. Never accept a client-supplied user ID. */
export async function resolveCoreSubject(
  tx: Tx,
  input: { extensionId: string; coreUserId: string },
): Promise<Subject> {
  const { extensionId, coreUserId } = input;
  if (!extensionId || !coreUserId) fail("invalid_grant");
  return allowed(
    await tx.extensionSubject.upsert({
      where: { extensionId_coreUserId: { extensionId, coreUserId } },
      create: { id: randomUUID(), extensionId, coreUserId },
      update: {},
    }),
  );
}

/** Session references derived from authenticated request credentials by the trusted route. */
export type VerifiedLink = {
  extensionId: string;
  coreSessionId: string;
  externalGrantDigest: string;
};

const proofData = z.object({ binding: z.string() }).strict();
const lifetimeMs = 60_000;
const freshnessMs = 5 * 60_000;

async function linkEvidence(tx: Tx, input: VerifiedLink, now: Date) {
  const { extensionId, coreSessionId, externalGrantDigest } = input;
  if (!extensionId || !coreSessionId || !/^[a-f0-9]{64}$/.test(externalGrantDigest))
    fail("invalid_grant");
  const session = await tx.session.findFirst({
    where: {
      id: coreSessionId,
      expiresAt: { gt: now },
      user: { isActive: true, isTestStudent: false },
    },
    select: { userId: true, createdAt: true },
  });
  const grant = await tx.extensionGrant.findUnique({ where: { digest: externalGrantDigest } });
  if (
    !session ||
    !grant ||
    grant.extensionId !== extensionId ||
    !grant.sourceSession ||
    grant.revokedAt ||
    grant.expiresAt <= now
  )
    fail("invalid_grant");
  for (const date of [session.createdAt, grant.createdAt]) {
    const age = now.getTime() - date.getTime();
    if (age < 0 || age > freshnessMs) fail("invalid_grant");
  }
  const key = await currentKey(tx, grant.keyId);
  if (
    !key ||
    key.extension_id !== extensionId ||
    key.revision !== grant.revision ||
    key.credential_epoch !== grant.credentialEpoch
  )
    fail("invalid_grant");
  const revision = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId, revision: grant.revision } },
  });
  if (!revision || revision.status !== "APPROVED") fail("invalid_grant");
  const policy = validatePolicy(revision.policy);
  const role = policy.roles[grant.roleId];
  if (
    policy.login_mode !== "BOTH" ||
    policy.identity_policy === "PSEUDONYMOUS_ONLY" ||
    !role ||
    disclosurePolicy(policy, grant.roleId, "eduai_to_extension") === "PSEUDONYMOUS_ONLY" ||
    disclosurePolicy(policy, grant.roleId, "extension_to_eduai") === "PSEUDONYMOUS_ONLY"
  )
    fail("disclosure_denied");
  if (
    !key.resource_ids.includes(grant.resourceId) ||
    !role.resource_ids.includes(grant.resourceId) ||
    !grant.scopes.length ||
    grant.scopes.some((scope) => !role.scopes.includes(scope)) ||
    grant.scopes.some((scope) => !key.scopes.includes(scope))
  )
    fail("invalid_grant");
  const subject = await tx.extensionSubject.findFirst({
    where: { id: grant.actorId, extensionId, blocked: false, issuer: policy.issuer },
  });
  if (!subject?.issuer || !subject.externalRef || subject.consentVersion !== grant.consentVersion)
    fail("invalid_grant");
  await lockExtensionConsentSubject(tx, { extensionId, actorId: grant.actorId });
  const binding = createHash("sha256")
    .update(
      JSON.stringify([extensionId, coreSessionId, externalGrantDigest, session.userId, subject.id]),
    )
    .digest("hex");
  return { binding, coreUserId: session.userId, subject };
}

function digest(proof: string) {
  return createHash("sha256").update("extension-link\0").update(proof).digest("hex");
}

/** Create a short-lived confirmation proof after checking both live sessions and policy.
 * The caller must protect the Core confirmation form against CSRF.
 */
export async function beginSubjectLink(tx: Tx, input: VerifiedLink) {
  const now = new Date();
  const evidence = await linkEvidence(tx, input, now);
  const proof = randomBytes(32).toString("base64url");
  await tx.extensionProof.create({
    data: {
      digest: digest(proof),
      extensionId: input.extensionId,
      kind: "subject_link",
      data: { binding: evidence.binding },
      expiresAt: new Date(now.getTime() + lifetimeMs),
    },
  });
  return { proof };
}

/** Consume proof and bind identities in a serializable transaction. The wrapper below
 * maps database races to a generic conflict without disclosing account details.
 */
export async function confirmSubjectLink(
  tx: Tx,
  input: VerifiedLink & { proof: string; confirm: boolean },
) {
  const now = new Date();
  const evidence = await linkEvidence(tx, input, now);
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.proof)) fail("invalid_grant");
  const proof = await tx.extensionProof.findUnique({ where: { digest: digest(input.proof) } });
  if (
    !proof ||
    proof.extensionId !== input.extensionId ||
    proof.kind !== "subject_link" ||
    proof.expiresAt <= now ||
    proof.consumedAt ||
    !proofData.safeParse(proof.data).success ||
    proofData.parse(proof.data).binding !== evidence.binding
  )
    fail("invalid_grant");
  const consumed = await tx.extensionProof.updateMany({
    where: { digest: proof.digest, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (consumed.count !== 1) fail("invalid_grant");
  if (!input.confirm) return { linked: false, reauthenticate: false };

  const { extensionId } = input;
  const { subject: external, coreUserId } = evidence;
  const core = await tx.extensionSubject.findUnique({
    where: { extensionId_coreUserId: { extensionId, coreUserId } },
  });
  if (
    (external.coreUserId && external.coreUserId !== coreUserId) ||
    core?.blocked ||
    (core && core.id !== external.id && (core.issuer || core.externalRef))
  )
    fail("link_conflict");
  if (external.coreUserId === coreUserId) return { linked: true, reauthenticate: true };

  // Keep the externally issued pseudonym. Revoke both identities before removing the
  // superseded Core-only identity as a blocked historical record, preserving consent version.
  const ids = core ? [external.id, core.id] : [external.id];
  await tx.extensionGrant.updateMany({
    where: { extensionId, actorId: { in: ids }, revokedAt: null },
    data: { revokedAt: now },
  });
  if (core)
    await tx.extensionSubject.update({
      where: { id: core.id },
      data: { coreUserId: null, blocked: true },
    });
  await tx.extensionSubject.update({
    where: { id: external.id },
    data: {
      coreUserId,
      consentVersion: Math.max(external.consentVersion, core?.consentVersion ?? 0) + 1,
    },
  });
  return { linked: true, reauthenticate: true };
}

/** Execute confirmation atomically. Concurrent changes require a fresh confirmation attempt. */
export async function linkSubjects(
  db: PrismaClient,
  input: VerifiedLink & { proof: string; confirm: boolean },
) {
  try {
    return await db.$transaction((tx) => confirmSubjectLink(tx, input), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === "P2002" || error.code === "P2034")
    )
      fail("link_conflict");
    throw error;
  }
}
