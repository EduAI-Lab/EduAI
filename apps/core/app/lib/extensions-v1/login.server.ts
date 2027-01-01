/** Internal extension login and grant lifecycle. Routes must authenticate requests before calling. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { auth } from "~/lib/auth/server";
import { resolveExtensionAssignment } from "./assignment.server";
import { currentKey, verifyKey } from "./keys.server";
import { matchesRegisteredUrl, validatePolicy } from "./registry/policy";
import { resolveCoreSubject } from "./subjects.server";
import { lockExtensionConsentSubject } from "./consent.server";

type Tx = Prisma.TransactionClient;
export class LoginError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
function fail(code = "invalid_grant"): never {
  throw new LoginError(code);
}
const digest = (value: string) =>
  createHash("sha256").update("extension-login-v1\0").update(value).digest("hex");
// Internal ledger attribution may compare a revoked bearer without authorizing it.
export { digest as grantDigest };
const random = () => randomBytes(32).toString("base64url");
const opaque = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

/** S256 only, with RFC 7636 verifier syntax. */
export function verifyChallenge(verifier: string, challenge: string) {
  if (!verifierPattern.test(verifier) || !opaque.test(challenge)) return false;
  const actual = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  return timingSafeEqual(actual, Buffer.from(challenge));
}

export interface GrantInput {
  extensionId: string;
  actorId: string;
  keyId: string;
  revision: number;
  credentialEpoch: number;
  consentVersion: number;
  roleId: string;
  resourceId: string;
  scopes: string[];
  sessionId?: string | null;
  sourceSession?: string | null;
}

/** Mandatory live policy check supplied by the assignment and disclosure services. */
export type GrantGuard = (tx: Tx, input: GrantInput) => Promise<boolean>;

async function liveSubject(tx: Tx, input: GrantInput, now: Date) {
  const subject = await tx.extensionSubject.findFirst({
    where: { id: input.actorId, extensionId: input.extensionId, blocked: false },
  });
  if (
    !subject ||
    subject.consentVersion !== input.consentVersion ||
    (!input.sessionId && !input.sourceSession)
  )
    return false;
  if (input.sessionId) {
    if (!subject.coreUserId) return false;
    const session = await tx.session.findFirst({
      where: { id: input.sessionId, userId: subject.coreUserId, expiresAt: { gt: now } },
      select: { id: true },
    });
    if (!session) return false;
  }
  return true;
}

async function permitted(tx: Tx, input: GrantInput, guard: GrantGuard, now: Date) {
  const key = await currentKey(tx, input.keyId);
  if (
    !key ||
    key.extension_id !== input.extensionId ||
    key.revision !== input.revision ||
    key.credential_epoch !== input.credentialEpoch ||
    !key.resource_ids.includes(input.resourceId) ||
    !input.scopes.length ||
    new Set(input.scopes).size !== input.scopes.length ||
    input.scopes.some((scope) => !key.scopes.includes(scope)) ||
    !(await liveSubject(tx, input, now))
  )
    return false;
  return guard(tx, input);
}

/** Issue only inside the caller's transaction, after rechecking the current key and policy. */
export async function createGrant(tx: Tx, input: GrantInput, guard: GrantGuard) {
  const now = new Date();
  if (!(await permitted(tx, input, guard, now))) return fail();
  const token = random();
  // A later grant for the same role cannot revive a previously withdrawn bearer.
  const assignment = await resolveExtensionAssignment(
    tx,
    input.extensionId,
    input.actorId,
    input.roleId,
    input.resourceId,
  );
  if (!assignment) return fail();
  const expiresAt = new Date(now.getTime() + 300_000);
  await tx.extensionGrant.create({
    data: {
      ...input,
      assignmentId: assignment.id,
      assignmentVersion: assignment.version,
      digest: digest(token),
      expiresAt,
      createdAt: now,
    },
  });
  return { token, expiresAt };
}

/** A bearer is usable only with its original authenticated key and current live policy. */
export async function validateGrant(
  token: string,
  keyId: string,
  guard: GrantGuard,
  db: PrismaClient = prisma,
) {
  return db.$transaction((tx) => validateGrantInTx(tx, token, keyId, guard));
}

/** Validate and use a grant within the caller's transaction. */
export async function validateGrantInTx(tx: Tx, token: string, keyId: string, guard: GrantGuard) {
  if (!opaque.test(token)) return null;
  const row = await tx.extensionGrant.findUnique({ where: { digest: digest(token) } });
  const now = new Date();
  if (!row || row.keyId !== keyId || row.revokedAt || row.expiresAt <= now) return null;
  if (!(await permitted(tx, row, guard, now))) return null;
  const assignment = await resolveExtensionAssignment(
    tx,
    row.extensionId,
    row.actorId,
    row.roleId,
    row.resourceId,
  );
  if (
    !assignment ||
    assignment.id !== row.assignmentId ||
    assignment.version !== row.assignmentVersion
  )
    return null;
  // Revocation can race the initial read while this request waits for the registry lock.
  const live = await tx.extensionGrant.findUnique({ where: { digest: row.digest } });
  if (!live || live.revokedAt || live.expiresAt <= new Date()) return null;
  return row;
}

/** Revocation is idempotent and never reveals ownership of another key's token. */
export async function revokeGrant(keyId: string, token: string, db: PrismaClient = prisma) {
  if (!opaque.test(token)) return;
  await db.extensionGrant.updateMany({
    where: { digest: digest(token), keyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

const authorizationSchema = z
  .object({
    extensionId: z.string().min(1).max(100),
    redirectUri: z.string().min(1).max(2048),
    scopes: z.array(z.string().min(1).max(100)).min(1).max(100),
    state: z.string().min(16).max(512),
    challenge: z.string().regex(opaque),
    challengeMethod: z.literal("S256"),
  })
  .strict();
const continuationSchema = authorizationSchema.extend({
  revision: z.number().int().positive(),
  credentialEpoch: z.number().int().nonnegative(),
});
const consentSchema = continuationSchema.extend({
  sessionId: z.string(),
  coreUserId: z.string(),
  consentVersion: z.number().int().nonnegative(),
});
const codeSchema = consentSchema.extend({
  actorId: z.string(),
  roleId: z.string().min(1).max(100),
  resourceId: z.string().min(1).max(200),
  shareProfile: z.boolean(),
});
type Authorization = z.infer<typeof authorizationSchema>;
export type CoreSelection = z.infer<typeof codeSchema>;
/** Consent policy must check the live assignment, identity and disclosure choice. */
export type ConsentGuard = (tx: Tx, selection: CoreSelection) => Promise<boolean>;

function parse<T>(schema: z.ZodType<T>, value: Parameters<z.ZodType<T>["safeParse"]>[0]): T {
  const result = schema.safeParse(value);
  if (!result.success) return fail("invalid_request");
  return result.data;
}

async function approved(tx: Tx, request: Authorization) {
  // Serialize policy checks with registry changes, including callback withdrawal.
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "extension_registry" WHERE "id" = ${request.extensionId} FOR UPDATE`;
  if (!rows.length) return fail("invalid_request");
  const app = await tx.extensionRegistry.findUniqueOrThrow({ where: { id: request.extensionId } });
  if (app.status !== "ACTIVE" || app.approvedRevision === null) return fail("invalid_request");
  const rev = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId: app.id, revision: app.approvedRevision } },
  });
  if (!rev || rev.status !== "APPROVED") return fail("invalid_request");
  const policy = validatePolicy(rev.policy);
  if (
    !["EDUAI", "BOTH"].includes(policy.login_mode) ||
    (policy.expires_at && new Date(policy.expires_at) <= new Date()) ||
    !matchesRegisteredUrl(request.redirectUri, policy.callback_urls) ||
    !request.scopes.length ||
    new Set(request.scopes).size !== request.scopes.length ||
    request.scopes.some((scope) => !policy.scopes.some((allowed) => allowed === scope))
  )
    return fail("invalid_request");
  return { revision: app.approvedRevision, credentialEpoch: app.credentialEpoch, policy };
}

function sameRevision(
  a: { revision: number; credentialEpoch: number },
  b: { revision: number; credentialEpoch: number },
) {
  return a.revision === b.revision && a.credentialEpoch === b.credentialEpoch;
}

async function proof(
  tx: Tx,
  extensionId: string,
  kind: string,
  data: Prisma.InputJsonObject,
  seconds: number,
) {
  const value = random();
  await tx.extensionProof.create({
    data: {
      digest: digest(value),
      extensionId,
      kind,
      data,
      expiresAt: new Date(Date.now() + seconds * 1000),
    },
  });
  return value;
}

async function consume(tx: Tx, value: string, kind: string) {
  if (!opaque.test(value)) return fail();
  const hash = digest(value);
  const now = new Date();
  const row = await tx.extensionProof.findUnique({ where: { digest: hash } });
  if (!row || row.kind !== kind || row.consumedAt || row.expiresAt <= now) return fail();
  // Conditional update gives exactly one concurrent caller the proof.
  const used = await tx.extensionProof.updateMany({
    where: { digest: hash, kind, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (used.count !== 1) return fail();
  return row;
}

async function coreSession(request: Request) {
  // Better Auth resolves the actual Core cookie. Never accept a user ID from a form.
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return fail("authentication_required");
  return { sessionId: session.session.id, coreUserId: session.user.id };
}

async function requireSession(tx: Tx, sessionId: string, coreUserId: string) {
  const session = await tx.session.findFirst({
    where: { id: sessionId, userId: coreUserId, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (!session) return fail("authentication_required");
}

function callback(uri: string, state: string, result: { code: string } | { error: string }) {
  const url = new URL(uri);
  url.searchParams.set("state", state);
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value);
  return url.toString();
}

/** Validate the redirect before starting login. The returned continuation is opaque and single-use. */
export async function startAuthorization(
  input: Parameters<typeof authorizationSchema.safeParse>[0],
  db: PrismaClient = prisma,
) {
  const request = parse(authorizationSchema, input);
  return db.$transaction(async (tx) => {
    const { revision, credentialEpoch } = await approved(tx, request);
    return proof(
      tx,
      request.extensionId,
      "continuation",
      { ...request, revision, credentialEpoch },
      300,
    );
  });
}

/** Bind the continuation to the authenticated Core session before rendering consent. */
export async function resumeAuthorization(
  continuation: string,
  request: Request,
  db: PrismaClient = prisma,
) {
  const session = await coreSession(request);
  return db.$transaction(async (tx) => {
    const row = await consume(tx, continuation, "continuation");
    const data = parse(continuationSchema, row.data);
    if (row.extensionId !== data.extensionId || !sameRevision(data, await approved(tx, data)))
      return fail();
    await requireSession(tx, session.sessionId, session.coreUserId);
    const subject = await resolveCoreSubject(tx, {
      extensionId: data.extensionId,
      coreUserId: session.coreUserId,
    });
    if (subject.blocked) return fail();
    const consent = await proof(
      tx,
      data.extensionId,
      "consent",
      {
        ...data,
        ...session,
        consentVersion: subject.consentVersion,
      },
      300,
    );
    // approved() rechecks the exact callback against the current revision.
    return {
      consent,
      extensionId: data.extensionId,
      scopes: data.scopes,
      callbackOrigin: new URL(data.redirectUri).origin,
    };
  });
}

/**
 * Confirm only from a same-origin Core form with its session-bound, single-use consent proof.
 * The guard resolves eligible roles and resources from storage and enforces disclosure policy.
 */
export async function confirmAuthorization(
  consent: string,
  request: Request,
  trustedOrigin: string,
  decision: { allow: boolean; roleId?: string; resourceId?: string; shareProfile?: boolean },
  guard: ConsentGuard,
  db: PrismaClient = prisma,
) {
  if (request.method !== "POST" || request.headers.get("origin") !== trustedOrigin)
    return fail("csrf_failed");
  const session = await coreSession(request);
  return db.$transaction(async (tx) => {
    const row = await consume(tx, consent, "consent");
    const data = parse(consentSchema, row.data);
    if (
      row.extensionId !== data.extensionId ||
      data.sessionId !== session.sessionId ||
      data.coreUserId !== session.coreUserId ||
      !sameRevision(data, await approved(tx, data))
    )
      return fail();
    await requireSession(tx, session.sessionId, session.coreUserId);
    if (!decision.allow) return callback(data.redirectUri, data.state, { error: "access_denied" });
    const subject = await resolveCoreSubject(tx, {
      extensionId: data.extensionId,
      coreUserId: session.coreUserId,
    });
    if (subject.blocked) return fail();
    const locked = await lockExtensionConsentSubject(tx, {
      extensionId: data.extensionId,
      actorId: subject.id,
    });
    if (!locked || locked.consentVersion !== data.consentVersion) return fail("consent_changed");
    const selection = parse(codeSchema, {
      ...data,
      actorId: subject.id,
      consentVersion: subject.consentVersion,
      roleId: decision.roleId,
      resourceId: decision.resourceId,
      shareProfile: decision.shareProfile ?? false,
    });
    if (!(await guard(tx, selection))) return fail("access_denied");
    // The consent service may have advanced the version while recording the choice.
    const current = await tx.extensionSubject.findFirst({
      where: { id: subject.id, extensionId: data.extensionId, blocked: false },
    });
    if (!current) return fail();
    selection.consentVersion = current.consentVersion;
    const code = await proof(tx, data.extensionId, "code", selection, 60);
    return callback(data.redirectUri, data.state, { code });
  });
}

/** Authenticate the backend first, then atomically consume the code and issue a key-bound grant. */
export async function exchangeAuthorization(
  input: { keyId: string; secret: string; code: string; redirectUri: string; verifier: string },
  guard: GrantGuard,
  db: PrismaClient = prisma,
) {
  const key = await verifyKey(input.keyId, input.secret);
  if (!key) return fail("invalid_client");
  return db.$transaction(async (tx) => {
    const row = await consume(tx, input.code, "code");
    const data = parse(codeSchema, row.data);
    if (
      row.extensionId !== key.extension_id ||
      data.extensionId !== key.extension_id ||
      data.redirectUri !== input.redirectUri ||
      !verifyChallenge(input.verifier, data.challenge) ||
      !sameRevision(data, await approved(tx, data))
    )
      return fail();
    const grant: GrantInput = {
      extensionId: data.extensionId,
      actorId: data.actorId,
      keyId: key.key_id,
      revision: data.revision,
      credentialEpoch: data.credentialEpoch,
      consentVersion: data.consentVersion,
      roleId: data.roleId,
      resourceId: data.resourceId,
      scopes: data.scopes,
      sessionId: data.sessionId,
    };
    // The current key is checked again inside the transaction, after credential verification.
    return createGrant(tx, grant, guard);
  });
}
