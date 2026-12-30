/** Registrar-only key lifecycle and internal credential verification for extension clients. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ExtensionKey, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { RegistryError, validatePolicy, type RegistryPolicy } from "./registry/policy";
import type { RegistryActor } from "./registry/service";

const revision = z.number().int().positive().safe();
const values = z.array(z.string().min(1).max(2048)).max(100);
const restrictionsSchema = z
  .object({
    scopes: values,
    resource_ids: values,
    allowed_origins: values,
    callback_urls: values,
    logout_urls: values,
  })
  .strict();
const issueSchema = restrictionsSchema
  .partial({ allowed_origins: true, callback_urls: true, logout_urls: true })
  .extend({
    revision,
    expires_at: z.string().datetime({ offset: true }),
  })
  .strict();
const rotateSchema = z
  .object({
    revision,
    overlap_seconds: z.number().int().min(0).max(300).default(0),
  })
  .strict();
const revokeSchema = z
  .object({
    revision,
    reason: z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/),
  })
  .strict();

type Restrictions = z.infer<typeof restrictionsSchema>;
const credentialSchema = z.object({
  keyId: z.string().min(1).max(100),
  secret: z.string().min(1).max(256),
});

function fail(code: string, httpStatus: number): never {
  throw new RegistryError(code, httpStatus);
}

function parse<T>(schema: z.ZodType<T>, value: Parameters<z.ZodType<T>["safeParse"]>[0]): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return fail("invalid_policy", 422);
  return parsed.data;
}

function registrar(actor: RegistryActor) {
  if (!actor.registrar) fail("access_denied", 403);
}

function digest(secret: string) {
  return createHash("sha256").update("eduai-extension-v1\0").update(secret).digest("hex");
}

function matches(secret: string, verifier: string) {
  const actual = Buffer.from(digest(secret), "hex");
  const expected = Buffer.from(verifier, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** An omitted URL grants no browser or redirect authority. Every value must match exactly. */
function restrict(input: Restrictions, policy: RegistryPolicy): Restrictions {
  const ceilings: Restrictions = {
    scopes: policy.scopes,
    resource_ids: policy.resource_ids,
    allowed_origins: policy.allowed_origins,
    callback_urls: policy.callback_urls,
    logout_urls: policy.logout_urls,
  };
  for (const field of [
    "scopes",
    "resource_ids",
    "allowed_origins",
    "callback_urls",
    "logout_urls",
  ] as const) {
    const items = input[field];
    if (new Set(items).size !== items.length) fail("invalid_policy", 422);
    if (items.some((v) => !ceilings[field].includes(v))) {
      fail(field === "scopes" ? "scope_not_approved" : "restriction_not_approved", 403);
    }
  }
  if (
    [...input.callback_urls, ...input.logout_urls].some(
      (url) => !input.allowed_origins.includes(new URL(url).origin),
    )
  )
    fail("invalid_policy", 422);
  return input;
}

function status(
  key: ExtensionKey,
  now: Date,
  currentRevision: number | null,
  epoch: number,
  active: boolean,
) {
  if (key.revokedAt) return "REVOKED";
  if (key.expiresAt <= now || (key.overlapUntil && key.overlapUntil <= now)) return "EXPIRED";
  if (!active || key.revision !== currentRevision || key.credentialEpoch !== epoch)
    return "INVALIDATED";
  return key.overlapUntil ? "RETIRING" : "ACTIVE";
}

function view(
  key: ExtensionKey,
  now: Date,
  currentRevision: number | null,
  epoch: number,
  active: boolean,
) {
  return {
    key_id: key.id,
    extension_id: key.extensionId,
    revision: key.revision,
    status: status(key, now, currentRevision, epoch, active),
    ...parse(restrictionsSchema, key.restrictions),
    expires_at: key.expiresAt.toISOString(),
    overlap_until: key.overlapUntil?.toISOString() ?? null,
    previous_key_id: key.previousKeyId,
    display_prefix: key.displayPrefix,
  };
}

async function audit(
  tx: Prisma.TransactionClient,
  actor: RegistryActor,
  action: string,
  key: ExtensionKey,
  reason?: string,
) {
  // Audit only identifiers and reason codes. Secret and verifier never enter audit data.
  await tx.auditLog.create({
    data: {
      category: "SECURITY",
      actionCode: action,
      actorUserId: actor.id,
      actorType: "USER",
      entityType: "EXTENSION_KEY",
      entityId: key.id,
      requestId: actor.requestId,
      details: {
        extension_id: key.extensionId,
        revision: key.revision,
        reason: reason ?? null,
      },
      ipAddress: null,
      userAgent: null,
    },
  });
}

async function registry(tx: Prisma.TransactionClient, id: string) {
  // All key mutations and verification serialize with registry lifecycle updates.
  const found = await tx.$queryRaw<
    { id: string }[]
  >`SELECT "id" FROM "extension_registry" WHERE "id" = ${id} FOR UPDATE`;
  if (!found.length) return fail("not_found", 404);
  return tx.extensionRegistry.findUniqueOrThrow({ where: { id } });
}

async function approvedPolicy(tx: Prisma.TransactionClient, id: string, rev: number, now: Date) {
  const row = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId: id, revision: rev } },
  });
  if (!row || row.status !== "APPROVED") return fail("access_denied", 403);
  const policy = validatePolicy(row.policy);
  if (policy.expires_at && new Date(policy.expires_at) <= now) return fail("access_denied", 403);
  return policy;
}

async function findKey(tx: Prisma.TransactionClient, id: string, keyId: string) {
  const key = await tx.extensionKey.findFirst({ where: { id: keyId, extensionId: id } });
  return key ?? fail("not_found", 404);
}

async function createKey(
  tx: Prisma.TransactionClient,
  data: {
    extensionId: string;
    revision: number;
    credentialEpoch: number;
    restrictions: Restrictions;
    expiresAt: Date;
    previousKeyId?: string;
  },
  now: Date,
) {
  const id = `key_${randomUUID()}`;
  const secret = randomBytes(32).toString("base64url");
  const key = await tx.extensionKey.create({
    data: {
      ...data,
      id,
      verifier: digest(secret),
      displayPrefix: id.slice(0, 12),
      restrictions: data.restrictions,
      createdAt: now,
    },
  });
  return { key, secret };
}

/** Construct a transactional service. Only an authenticated registrar may manage credentials. */
export function createKeyService(db: PrismaClient, clock = () => new Date()) {
  return {
    /** Return the secret once, after the key and audit event commit. */
    async issueKey(
      id: string,
      input: Parameters<typeof issueSchema.safeParse>[0],
      actor: RegistryActor,
    ) {
      registrar(actor);
      const data = parse(issueSchema, input);
      return db.$transaction(async (tx) => {
        const app = await registry(tx, id);
        const now = clock();
        if (app.status !== "ACTIVE" || app.approvedRevision === null)
          return fail("access_denied", 403);
        if (app.approvedRevision !== data.revision) return fail("revision_conflict", 409);
        const policy = await approvedPolicy(tx, id, data.revision, now);
        const expiresAt = new Date(data.expires_at);
        if (expiresAt <= now || (policy.expires_at && expiresAt > new Date(policy.expires_at)))
          return fail("invalid_policy", 422);
        const restrictions = restrict(
          {
            scopes: data.scopes,
            resource_ids: data.resource_ids,
            allowed_origins: data.allowed_origins ?? [],
            callback_urls: data.callback_urls ?? [],
            logout_urls: data.logout_urls ?? [],
          },
          policy,
        );
        const { key, secret } = await createKey(
          tx,
          {
            extensionId: id,
            revision: data.revision,
            credentialEpoch: app.credentialEpoch,
            restrictions,
            expiresAt,
          },
          now,
        );
        await audit(tx, actor, "extension_key_issue", key);
        return { ...view(key, now, app.approvedRevision, app.credentialEpoch, true), secret };
      });
    },
    /** Return sanitized metadata only, including expired and revoked credentials. */
    async listKeys(id: string, actor: RegistryActor) {
      registrar(actor);
      return db.$transaction(async (tx) => {
        const app = await registry(tx, id);
        const now = clock();
        const keys = await tx.extensionKey.findMany({
          where: { extensionId: id },
          orderBy: { createdAt: "desc" },
        });
        return {
          items: keys.map((key) =>
            view(key, now, app.approvedRevision, app.credentialEpoch, app.status === "ACTIVE"),
          ),
        };
      });
    },
    /** Rotate without increasing restrictions or extending the predecessor's lifetime. */
    async rotateKey(
      id: string,
      keyId: string,
      input: Parameters<typeof rotateSchema.safeParse>[0],
      actor: RegistryActor,
    ) {
      registrar(actor);
      const data = parse(rotateSchema, input);
      return db.$transaction(async (tx) => {
        const app = await registry(tx, id);
        const old = await findKey(tx, id, keyId);
        const now = clock();
        if (app.status !== "ACTIVE" || app.approvedRevision === null)
          return fail("access_denied", 403);
        if (app.approvedRevision !== data.revision) return fail("revision_conflict", 409);
        if (old.overlapUntil || old.revokedAt) return fail("rotation_conflict", 409);
        if (status(old, now, app.approvedRevision, app.credentialEpoch, true) !== "ACTIVE")
          return fail("access_denied", 403);
        const policy = await approvedPolicy(tx, id, data.revision, now);
        const restrictions = restrict(parse(restrictionsSchema, old.restrictions), policy);
        const expiresAt = new Date(
          Math.min(
            old.expiresAt.getTime(),
            policy.expires_at ? new Date(policy.expires_at).getTime() : Infinity,
          ),
        );
        const deadline = new Date(
          Math.min(now.getTime() + (data.overlap_seconds ?? 0) * 1000, expiresAt.getTime()),
        );
        await tx.extensionKey.update({ where: { id: old.id }, data: { overlapUntil: deadline } });
        const { key, secret } = await createKey(
          tx,
          {
            extensionId: id,
            revision: data.revision,
            credentialEpoch: app.credentialEpoch,
            restrictions,
            expiresAt,
            previousKeyId: old.id,
          },
          now,
        );
        await audit(tx, actor, "extension_key_rotate", key);
        return {
          ...view(key, now, app.approvedRevision, app.credentialEpoch, true),
          secret,
          overlap_seconds: Math.floor((deadline.getTime() - now.getTime()) / 1000),
        };
      });
    },
    /** Revocation is idempotent and also works for stale or suspended keys. */
    async revokeKey(
      id: string,
      keyId: string,
      input: Parameters<typeof revokeSchema.safeParse>[0],
      actor: RegistryActor,
    ) {
      registrar(actor);
      const data = parse(revokeSchema, input);
      return db.$transaction(async (tx) => {
        const app = await registry(tx, id);
        const old = await findKey(tx, id, keyId);
        if (app.approvedRevision !== data.revision) return fail("revision_conflict", 409);
        const now = clock();
        if (old.revokedAt) return { key_id: old.id, status: "REVOKED" };
        const key = await tx.extensionKey.update({
          where: { id: old.id },
          data: { revokedAt: now, revokedReason: data.reason },
        });
        await audit(tx, actor, "extension_key_revoke", key, data.reason);
        return { key_id: key.id, status: "REVOKED" };
      });
    },
    /** Internal exchange only. Return null for every invalid credential and recheck on each use. */
    async verifyKey(keyId: string, secret: string) {
      if (!credentialSchema.safeParse({ keyId, secret }).success) return null;
      return db.$transaction((tx) => resolveKey(tx, keyId, clock, secret));
    },
  };
}

const service = createKeyService(prisma);
export const { issueKey, listKeys, rotateKey, revokeKey, verifyKey } = service;

// Exchange authenticates the secret. An already authenticated grant rechecks
// this same revocation fence without ever retaining that secret.
async function resolveKey(
  tx: Prisma.TransactionClient,
  keyId: string,
  clock: () => Date,
  secret?: string,
) {
  const initial = await tx.extensionKey.findUnique({
    where: { id: keyId },
    select: { extensionId: true },
  });
  if (!initial) return null;

  const app = await registry(tx, initial.extensionId);
  const key = await findKey(tx, initial.extensionId, keyId);
  const now = clock();
  const state = status(
    key,
    now,
    app.approvedRevision,
    app.credentialEpoch,
    app.status === "ACTIVE",
  );
  if (
    (secret !== undefined && !matches(secret, key.verifier)) ||
    !["ACTIVE", "RETIRING"].includes(state)
  )
    return null;
  const rev = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId: app.id, revision: key.revision } },
  });
  if (!rev || rev.status !== "APPROVED") return null;
  const policy = validatePolicy(rev.policy);
  if (policy.expires_at && new Date(policy.expires_at) <= now) return null;
  const restrictions = restrict(parse(restrictionsSchema, key.restrictions), policy);
  return {
    extension_id: app.id,
    key_id: key.id,
    revision: key.revision,
    credential_epoch: app.credentialEpoch,
    ...restrictions,
    expires_at: new Date(
      Math.min(
        key.expiresAt.getTime(),
        key.overlapUntil?.getTime() ?? Infinity,
        policy.expires_at ? new Date(policy.expires_at).getTime() : Infinity,
      ),
    ).toISOString(),
  };
}

/** Resolve an existing grant's key under the registry lock. Never use this as caller proof. */
export async function currentKey(tx: Prisma.TransactionClient, keyId: string) {
  return resolveKey(tx, keyId, () => new Date());
}

/** Server-only restrictions resolved from the current approved revision. */
export type CurrentKey = NonNullable<Awaited<ReturnType<typeof currentKey>>>;
