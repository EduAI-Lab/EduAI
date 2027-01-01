/**
 * Live extension authorization. Management callers supply a verified registrar;
 * execution callers supply a grant verified in the same transaction.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { createLoginGuard, type LoginAuthorization } from "./access.server";
import { lockExtensionConsentSubject } from "./consent.server";
import { currentKey } from "./keys.server";
import { createGrant, validateGrantInTx, LoginError } from "./login.server";
import { resolveExtensionAssignment } from "./assignment.server";
export { resolveExtensionAssignment } from "./assignment.server";
import type { RegistryActor } from "./registry/service";
import { RegistryError, validatePolicy } from "./registry/policy";
import { roleIdSchema, type RolePolicy } from "./registry/roles";

type Tx = Prisma.TransactionClient;
type AssignmentKey = { extensionId: string; actorId: string; roleId: string; resourceId: string };

function fail(code: string, status: number): never {
  throw new RegistryError(code, status);
}

function registrar(actor: RegistryActor) {
  if (!actor.registrar) fail("access_denied", 403);
}

// Registry precedes subject in the lock order used by key and login services.
async function lockRegistry(tx: Tx, extensionId: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "extension_registry" WHERE "id" = ${extensionId} FOR UPDATE`;
  if (!rows.length) return fail("not_found", 404);
}

async function approved(tx: Tx, extensionId: string) {
  const app = await tx.extensionRegistry.findUnique({ where: { id: extensionId } });
  if (!app || app.status !== "ACTIVE" || app.approvedRevision === null) return null;
  const rev = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId, revision: app.approvedRevision } },
  });
  if (!rev || rev.status !== "APPROVED") return null;
  const policy = validatePolicy(rev.policy);
  if (policy.expires_at && Date.parse(policy.expires_at) <= Date.now()) return null;
  return { app, policy };
}

// External resources occupy a separate namespace and can never resolve to Core courses.
function externalResource(resourceId: string) {
  return /^external:[A-Za-z0-9_-]+$/.test(resourceId);
}

async function resourceAccess(tx: Tx, coreUserId: string | null, resourceId: string) {
  if (externalResource(resourceId)) return true;
  if (!coreUserId) return false;
  const user = await tx.user.findUnique({
    where: { id: coreUserId },
    select: { id: true, role: true, authorizedUnits: true, isActive: true, isTestStudent: true },
  });
  if (!user?.isActive || user.isTestStudent) return false;
  const { course, access } = await resolveCourseAccessGate(user, resourceId);
  return !!course && !!access && (access.level !== "student" || course.isPublished);
}

async function eligible(tx: Tx, key: AssignmentKey, policy: ReturnType<typeof validatePolicy>) {
  const subject = await tx.extensionSubject.findFirst({
    where: { id: key.actorId, extensionId: key.extensionId, blocked: false },
  });
  if (!subject || !Object.hasOwn(policy.roles, key.roleId)) return false;
  const role = policy.roles[key.roleId];
  if (!role.resource_ids.includes(key.resourceId)) return false;
  if ("type" in key && key.type !== "REGISTRAR") return false;
  // Privileged roles require a linked, live identity even for external login.
  if (
    (role.privileged || role.identity_policy === "REQUIRED" || role.core_permissions?.length) &&
    !subject.coreUserId
  )
    return false;
  if (subject.coreUserId) {
    const user = await tx.user.findUnique({
      where: { id: subject.coreUserId },
      select: {
        isActive: true,
        isTestStudent: true,
        isTemporaryTestUser: true,
        emailVerified: true,
        hasDeveloperAccess: true,
        role: true,
      },
    });
    if (!user?.isActive || user.isTestStudent || user.isTemporaryTestUser) return false;
    if (!satisfiesCorePermissions(role, user)) return false;
  }
  return resourceAccess(tx, subject.coreUserId, key.resourceId);
}

/** Additional live ceilings apply only when explicitly configured on the role. */
function satisfiesCorePermissions(
  role: RolePolicy,
  user: {
    isTemporaryTestUser: boolean;
    emailVerified: boolean;
    hasDeveloperAccess: boolean;
    role: string;
  },
) {
  return (role.core_permissions ?? []).every((permission) => {
    if (user.isTemporaryTestUser || !user.emailVerified) return false;
    return permission === "developer" ? user.hasDeveloperAccess : user.role === "ADMIN";
  });
}

/** Explain current account eligibility for the registrar picker. Writes and login
 * still recheck the same live conditions, since permissions can change after search.
 */
export async function accountEligibility(
  tx: Tx,
  user: {
    id: string;
    isActive: boolean;
    isTestStudent: boolean;
    isTemporaryTestUser: boolean;
    emailVerified: boolean;
    hasDeveloperAccess: boolean;
    role: string;
  },
  role?: RolePolicy,
  resourceId?: string,
) {
  if (!user.isActive) return "inactive_account";
  if (user.isTestStudent || user.isTemporaryTestUser) return "test_account";
  if (role && !satisfiesCorePermissions(role, user)) return "missing_core_permission";
  if (resourceId && !(await resourceAccess(tx, user.id, resourceId)))
    return "resource_access_required";
  return null;
}

/** Login callback checks the live assignment and resource. The login guard adds
 * provider, scope, revision and disclosure checks. No role is inferred from Core.
 */
export const authorizeExtensionLogin: LoginAuthorization = async (tx, facts) => {
  await lockRegistry(tx, facts.extensionId);
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "extension_subject" WHERE "extensionId" = ${facts.extensionId} AND "id" = ${facts.actorId} FOR UPDATE`;
  if (!rows.length) return false;
  const state = await approved(tx, facts.extensionId);
  if (
    !state ||
    state.app.approvedRevision !== facts.revision ||
    state.app.credentialEpoch !== facts.credentialEpoch
  )
    return false;
  const subject = await tx.extensionSubject.findFirst({
    where: { id: facts.actorId, extensionId: facts.extensionId, blocked: false },
  });
  if (
    !subject ||
    subject.consentVersion !== facts.currentConsentVersion ||
    subject.coreUserId !== facts.accountId
  )
    return false;
  const assignment = await resolveExtensionAssignment(
    tx,
    facts.extensionId,
    facts.actorId,
    facts.roleId,
    facts.resourceId,
  );
  if (
    !assignment ||
    assignment.extensionId !== facts.extensionId ||
    assignment.actorId !== facts.actorId ||
    assignment.roleId !== facts.roleId ||
    assignment.resourceId !== facts.resourceId
  )
    return false;
  return eligible(tx, assignment, facts.policy);
};

/** Shared live guard for Core consent, external login and grant validation. */
export function createExtensionAuthorization() {
  return createLoginGuard(authorizeExtensionLogin);
}

const assignmentInput = z
  .object({
    subject_ref: z.string().min(1).max(200),
    role_id: roleIdSchema,
    resource_id: z.string().min(1).max(200),
    expires_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/** Registrar commands run in the caller's transaction. A mutation must roll back
 * on error. The subject version fences existing codes, grants and queued work.
 */
export async function grantExtensionAssignment(
  tx: Tx,
  extensionId: string,
  input: z.input<typeof assignmentInput>,
  actor: RegistryActor,
) {
  registrar(actor);
  const parsed = assignmentInput.safeParse(input);
  if (!parsed.success) return fail("invalid_request", 422);
  await lockRegistry(tx, extensionId);
  const state = await approved(tx, extensionId);
  if (!state) return fail("access_denied", 403);
  const subject = await lockExtensionConsentSubject(tx, {
    extensionId,
    actorId: parsed.data.subject_ref,
  });
  const expiresAt = parsed.data.expires_at ? new Date(parsed.data.expires_at) : null;
  if (expiresAt && expiresAt <= new Date()) return fail("invalid_request", 422);
  const key = {
    extensionId,
    actorId: subject.id,
    roleId: parsed.data.role_id,
    resourceId: parsed.data.resource_id,
  };
  if (!(await eligible(tx, key, state.policy))) return fail("identity_required", 403);
  const existing = await tx.extensionAssignment.findFirst({ where: { ...key, revokedAt: null } });
  if (
    existing &&
    existing.revision === state.app.approvedRevision &&
    (!existing.expiresAt || existing.expiresAt > new Date())
  )
    return fail("assignment_exists", 409);
  // Superseded revisions cannot authorize; retire their tuple before regranting.
  if (existing)
    await tx.extensionAssignment.update({
      where: { id: existing.id },
      data: { revokedAt: new Date(), version: { increment: 1 } },
    });
  const row = await tx.extensionAssignment.create({
    data: {
      id: "as_" + randomUUID(),
      ...key,
      revision: state.app.approvedRevision!,
      grantedBy: actor.id,
      type: "REGISTRAR",
      startsAt: new Date(),
      expiresAt,
    },
  });
  await invalidateSubject(tx, extensionId, subject.id);
  await audit(tx, actor, "extension_assignment_grant", extensionId, row.id);
  return { assignment_id: row.id, role_id: row.roleId, resource_id: row.resourceId };
}

async function invalidateSubject(tx: Tx, extensionId: string, actorId: string) {
  await tx.extensionSubject.update({
    where: { id: actorId },
    data: { consentVersion: { increment: 1 } },
  });
  await tx.extensionGrant.updateMany({
    where: { extensionId, actorId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

async function audit(
  tx: Tx,
  actor: RegistryActor,
  actionCode: string,
  extensionId: string,
  id: string,
) {
  await tx.auditLog.create({
    data: {
      category: "SECURITY",
      actionCode,
      actorUserId: actor.id,
      actorType: "USER",
      entityType: "EXTENSION_ASSIGNMENT",
      entityId: id,
      requestId: actor.requestId,
      details: { extension_id: extensionId },
    },
  });
}

/** Withdrawal is idempotent and never reveals assignments belonging to another app. */
export async function revokeExtensionAssignment(
  tx: Tx,
  extensionId: string,
  assignmentId: string,
  actor: RegistryActor,
) {
  registrar(actor);
  await lockRegistry(tx, extensionId);
  const row = await tx.extensionAssignment.findFirst({ where: { id: assignmentId, extensionId } });
  if (!row) return fail("not_found", 404);
  // A blocked subject must still be withdrawable by a registrar.
  await tx.$queryRaw`SELECT "id" FROM "extension_subject" WHERE "extensionId" = ${extensionId} AND "id" = ${row.actorId} FOR UPDATE`;
  if (row.revokedAt) return;
  await tx.extensionAssignment.update({
    where: { id: row.id },
    data: { revokedAt: new Date(), version: { increment: 1 } },
  });
  await invalidateSubject(tx, extensionId, row.actorId);
  await audit(tx, actor, "extension_assignment_revoke", extensionId, row.id);
}

/** Return eligible roles without unioning their scopes. Caller authenticates the actor. */
export async function selectExtensionRole(
  tx: Tx,
  input: { extensionId: string; actorId: string; resourceId: string; roleId?: string },
) {
  await lockRegistry(tx, input.extensionId);
  const state = await approved(tx, input.extensionId);
  if (!state) return fail("role_denied", 403);
  const rows = await tx.extensionAssignment.findMany({
    where: {
      extensionId: input.extensionId,
      actorId: input.actorId,
      resourceId: input.resourceId,
      revision: state.app.approvedRevision!,
      revokedAt: null,
      startsAt: { lte: new Date() },
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
  });
  const roles: string[] = [];
  for (const row of rows) if (await eligible(tx, row, state.policy)) roles.push(row.roleId);
  roles.sort();
  if (!roles.length || (input.roleId && !roles.includes(input.roleId)))
    return fail("role_denied", 403);
  return { roles, role_id: input.roleId ?? (roles.length === 1 ? roles[0] : null) };
}

/** Registrar-only preview uses the current role and key ceilings without issuing a grant. */
export async function previewExtensionAssignment(
  tx: Tx,
  extensionId: string,
  assignmentId: string,
  keyId: string,
  actor: RegistryActor,
) {
  registrar(actor);
  await lockRegistry(tx, extensionId);
  const row = await tx.extensionAssignment.findFirst({
    where: { id: assignmentId, extensionId, revokedAt: null },
  });
  const state = await approved(tx, extensionId);
  const key = await currentKey(tx, keyId);
  if (
    !row ||
    !state ||
    !key ||
    row.revision !== state.app.approvedRevision ||
    row.startsAt > new Date() ||
    (row.expiresAt && row.expiresAt <= new Date()) ||
    key.extension_id !== extensionId ||
    !key.resource_ids.includes(row.resourceId) ||
    !(await eligible(tx, row, state.policy))
  )
    return fail("access_denied", 403);
  return {
    effective_scopes: state.policy.roles[row.roleId].scopes.filter((scope) =>
      key.scopes.includes(scope),
    ),
  };
}

export type ExtensionGrant = NonNullable<Awaited<ReturnType<typeof validateGrantInTx>>>;

/** Decide an exact operation against a live authenticated grant. Call
 * validateGrantInTx in this transaction first, using the actual resolved resource.
 */
export async function authorizeExtensionDecision(
  tx: Tx,
  grant: ExtensionGrant,
  action: { scope: string; resourceId: string },
) {
  if (grant.resourceId !== action.resourceId || !grant.scopes.includes(action.scope))
    return { allowed: false as const, reason: "insufficient_scope" };
  const key = await currentKey(tx, grant.keyId);
  if (
    !key ||
    key.extension_id !== grant.extensionId ||
    key.revision !== grant.revision ||
    key.credential_epoch !== grant.credentialEpoch ||
    !key.resource_ids.includes(action.resourceId) ||
    !key.scopes.includes(action.scope)
  )
    return { allowed: false as const, reason: "forbidden" };
  const guard = createExtensionAuthorization();
  if (!(await guard.grant(tx, grant))) return { allowed: false as const, reason: "forbidden" };
  const assignment = await resolveExtensionAssignment(
    tx,
    grant.extensionId,
    grant.actorId,
    grant.roleId,
    grant.resourceId,
  );
  if (!assignment) return { allowed: false as const, reason: "forbidden" };
  return {
    allowed: true as const,
    assignmentId: assignment.id,
    assignmentVersion: assignment.version,
    extensionId: grant.extensionId,
    keyId: grant.keyId,
    actorId: grant.actorId,
    roleId: grant.roleId,
    resourceId: grant.resourceId,
    scope: action.scope,
  };
}

/** Switch in one transaction. The verifier must consume fresh role-bound proof
 * and verify consent for the new role, throwing on failure. Scope cannot exceed
 * the original grant. The caller must roll back on any failure.
 */
export async function switchExtensionRole(
  tx: Tx,
  token: string,
  keyId: string,
  roleId: string,
  resourceId: string,
  verifyFreshProof: (
    tx: Tx,
    grant: ExtensionGrant,
    roleId: string,
    resourceId: string,
  ) => Promise<void>,
) {
  const guard = createExtensionAuthorization().grant;
  const initial = await validateGrantInTx(tx, token, keyId, guard);
  if (!initial) throw new LoginError("invalid_token");
  if (resourceId !== initial.resourceId) throw new LoginError("role_denied");
  await lockExtensionConsentSubject(tx, {
    extensionId: initial.extensionId,
    actorId: initial.actorId,
  });
  const grant = await validateGrantInTx(tx, token, keyId, guard);
  if (!grant) throw new LoginError("role_changed");
  const selected = await selectExtensionRole(tx, {
    extensionId: grant.extensionId,
    actorId: grant.actorId,
    roleId,
    resourceId,
  });
  if (!selected.role_id) throw new LoginError("role_denied");
  await verifyFreshProof(tx, grant, roleId, resourceId);
  const state = await approved(tx, grant.extensionId);
  const target = state?.policy.roles[roleId];
  const scopes = grant.scopes.filter((scope) => target?.scopes.includes(scope));
  if (!scopes.length) throw new LoginError("role_denied");
  const result = await createGrant(
    tx,
    {
      extensionId: grant.extensionId,
      actorId: grant.actorId,
      keyId,
      revision: grant.revision,
      credentialEpoch: grant.credentialEpoch,
      consentVersion: grant.consentVersion,
      roleId,
      resourceId,
      scopes,
      sessionId: grant.sessionId,
      sourceSession: grant.sourceSession,
    },
    guard,
  );
  await tx.extensionGrant.update({
    where: { digest: grant.digest },
    data: { revokedAt: new Date() },
  });
  return { ...result, role_id: roleId };
}
