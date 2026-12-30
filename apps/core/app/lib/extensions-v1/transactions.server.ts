/** Durable completion admission and lifecycle for authenticated extension backends.
 * Callers dispatch providers only after startCompletion returns running. Results and
 * prompts remain outside the ledger. All transitions use a serializable transaction.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import prisma from "~/lib/prisma.server";
import { grantDigest, validateGrantInTx, type GrantGuard } from "./login.server";
import { openReplay, replayLifetimeMs, sealReplay } from "./consumer-replay.server";

type Tx = Prisma.TransactionClient;
type Auth = { token: string; keyId: string; guard: GrantGuard };
type Ref = Auth & { transactionId: string };
type Outcome = { status: "SUCCEEDED" | "FAILED"; usage: number } | { status: "UNKNOWN" };
const operation = "completion:execute";
const maxAttempts = 3;
const denied = { kind: "denied" } as const;

class QuotaExceeded extends Error {
  constructor(readonly retryAfter: number) {
    super("quota_exceeded");
  }
}

function digest(domain: string, value: string | readonly string[]) {
  const secret = process.env.EXTENSION_IDEMPOTENCY_SECRET;
  if (!secret || secret.length < 32) throw new Error("idempotency_secret_unavailable");
  return createHmac("sha256", secret)
    .update(domain)
    .update("\0")
    .update(JSON.stringify(value))
    .digest("hex");
}

function equal(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Retry serialization conflicts only before any external work is performed.
async function atomic<T>(db: PrismaClient, work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(work, { isolationLevel: "Serializable" });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 3 || (code !== "P2034" && code !== "P2002")) throw error;
    }
  }
}

async function authorize(tx: Tx, auth: Auth, resourceId?: string) {
  const grant = await validateGrantInTx(tx, auth.token, auth.keyId, auth.guard);
  if (!grant) return null;
  if (
    !grant.scopes.includes(operation) ||
    (resourceId !== undefined && grant.resourceId !== resourceId) ||
    !grant.assignmentId ||
    grant.assignmentVersion === null ||
    grant.assignmentVersion === undefined
  ) {
    // Only a currently verified grant supplies identities for this security event.
    await tx.auditLog.create({
      data: {
        category: "SECURITY",
        outcome: "DENIED",
        actionCode: "extension.completion.denied",
        actorType: "EXTENSION_SUBJECT",
        entityType: "EXTENSION_REGISTRY",
        entityId: grant.extensionId,
        details: { actorId: grant.actorId, keyId: grant.keyId, reason: "grant_mismatch" },
      },
    });
    return null;
  }
  const assignment = await tx.extensionAssignment.findFirst({
    where: {
      id: grant.assignmentId,
      extensionId: grant.extensionId,
      actorId: grant.actorId,
      roleId: grant.roleId,
      resourceId: grant.resourceId,
      version: grant.assignmentVersion,
      revokedAt: null,
    },
  });
  return assignment ? grant : null;
}

function owns(
  row: {
    extensionId: string;
    keyId: string;
    actorId: string;
    roleId: string;
    resourceId: string;
    policyVersion: number;
    assignmentId: string;
    assignmentVersion: number;
    operation: string;
  },
  grant: NonNullable<Awaited<ReturnType<typeof validateGrantInTx>>>,
) {
  return (
    row.extensionId === grant.extensionId &&
    row.keyId === grant.keyId &&
    row.actorId === grant.actorId &&
    row.roleId === grant.roleId &&
    row.resourceId === grant.resourceId &&
    row.policyVersion === grant.revision &&
    row.assignmentId === grant.assignmentId &&
    row.assignmentVersion === grant.assignmentVersion &&
    row.operation === operation
  );
}

async function reserveQuota(
  tx: Tx,
  grant: NonNullable<Awaited<ReturnType<typeof validateGrantInTx>>>,
  now: Date,
) {
  const start = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const retryAfter = Math.ceil((start.getTime() + 60000 - now.getTime()) / 1000);
  // The fixed order avoids deadlocks between workers reserving overlapping buckets.
  for (const [dimension, subject, limit] of [
    ["extension", grant.extensionId, 60],
    ["key", grant.keyId, 30],
    ["actor", grant.actorId, 5],
  ] as const) {
    const bucket = await tx.extensionQuotaBucket.upsert({
      where: {
        extensionId_dimension_subject_windowStart: {
          extensionId: grant.extensionId,
          dimension,
          subject,
          windowStart: start,
        },
      },
      create: { extensionId: grant.extensionId, dimension, subject, windowStart: start, count: 1 },
      update: { count: { increment: 1 } },
    });
    // Throwing rolls back every increment, including the earlier buckets.
    if (bucket.count > limit) throw new QuotaExceeded(retryAfter);
  }
}

/** Reserve quota and immutable attribution once. Replays are authorized on every call. */
export async function admitCompletion(
  input: Auth & {
    idempotencyKey: string;
    request: { resource_id: string; prompt: string };
    allowCreate?: boolean;
    dailyLimit?: number;
  },
  db: PrismaClient = prisma,
) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.idempotencyKey)) return denied;
  try {
    return await atomic(db, async (tx) => {
      const grant = await authorize(tx, input, input.request.resource_id);
      if (!grant) return denied;
      const key = digest("completion-key-v1", input.idempotencyKey);
      const hash = digest("completion-input-v1", [
        grant.roleId,
        grant.resourceId,
        input.request.prompt,
      ]);
      const unique = {
        extensionId: grant.extensionId,
        actorId: grant.actorId,
        operation,
        idempotencyKey: key,
      };
      const previous = await tx.extensionTransaction.findUnique({
        where: { extensionId_actorId_operation_idempotencyKey: unique },
      });
      if (previous) {
        if (!equal(previous.requestHash, hash)) return { kind: "conflict" } as const;
        if (!owns(previous, grant)) return denied;
        return { kind: "replayed", transactionId: previous.id, status: previous.status } as const;
      }
      // An unavailable provider may still serve an existing authorized replay,
      // but must never reserve quota for work it cannot dispatch.
      if (input.allowCreate === false) return { kind: "provider_unavailable" } as const;
      const now = new Date();
      await reserveQuota(tx, grant, now);
      // Reserve inside the same transaction as attribution. Key rotation cannot
      // refresh this UTC allowance, and retries never consume a second slot.
      if (input.dailyLimit !== undefined) {
        if (!Number.isSafeInteger(input.dailyLimit) || input.dailyLimit < 1)
          throw Error("invalid_budget");
        const windowStart = new Date(Math.floor(now.getTime() / 86400000) * 86400000);
        const budget = {
          extensionId: grant.extensionId,
          dimension: "campus_day",
          subject: grant.extensionId,
          windowStart,
        };
        const reservation = await tx.extensionQuotaBucket.upsert({
          where: { extensionId_dimension_subject_windowStart: budget },
          create: { ...budget, count: 1 },
          update: { count: { increment: 1 } },
        });
        if (reservation.count > input.dailyLimit)
          throw new QuotaExceeded(
            Math.ceil((windowStart.getTime() + 86400000 - now.getTime()) / 1000),
          );
      }
      const row = await tx.extensionTransaction.create({
        data: {
          id: randomUUID(),
          ...unique,
          keyId: grant.keyId,
          roleId: grant.roleId,
          resourceId: grant.resourceId,
          requestHash: hash,
          policyVersion: grant.revision,
          assignmentId: grant.assignmentId!,
          assignmentVersion: grant.assignmentVersion!,
          status: "ACCEPTED",
        },
      });
      return { kind: "accepted", transactionId: row.id } as const;
    });
  } catch (error) {
    if (error instanceof QuotaExceeded)
      return { kind: "quota", retryAfter: error.retryAfter } as const;
    throw error;
  }
}

async function createAttempt(tx: Tx, transactionId: string, attempt: number) {
  const id = randomUUID();
  await tx.extensionTransactionAttempt.create({
    data: { id, transactionId, attempt, status: "RUNNING", providerReference: transactionId },
  });
  return id;
}

/** Claim queued work exactly once. Revocation cancels the queued reservation. */
export async function startCompletion(input: Ref, db: PrismaClient = prisma) {
  return atomic(db, async (tx) => {
    const row = await tx.extensionTransaction.findUnique({ where: { id: input.transactionId } });
    if (!row || row.keyId !== input.keyId) return denied;
    const grant = await authorize(tx, input, row.resourceId);
    if (!grant || !owns(row, grant)) {
      // A revoked grant can identify its own queued work, but cannot authorize execution.
      // Never let another actor using the same extension key cancel this reservation.
      if (/^[A-Za-z0-9_-]{43}$/.test(input.token)) {
        const tokenDigest = grantDigest(input.token);
        const original = await tx.extensionGrant.findUnique({ where: { digest: tokenDigest } });
        if (original && original.keyId === input.keyId && owns(row, original)) {
          await tx.extensionTransaction.updateMany({
            where: { id: row.id, status: "ACCEPTED" },
            data: { status: "CANCELLED" },
          });
        }
      }
      return denied;
    }
    if (row.status !== "ACCEPTED")
      return { kind: "replayed", transactionId: row.id, status: row.status } as const;
    const claim = await tx.extensionTransaction.updateMany({
      where: { id: row.id, status: "ACCEPTED" },
      data: { status: "RUNNING" },
    });
    if (claim.count !== 1) return denied;
    const attemptId = await createAttempt(tx, row.id, 1);
    return { kind: "running", transactionId: row.id, attemptId } as const;
  });
}

function safeUsage(outcome: Outcome) {
  if (outcome.status === "UNKNOWN") return undefined;
  if (!Number.isSafeInteger(outcome.usage) || outcome.usage < 0) throw new Error("invalid_usage");
  return { units: outcome.usage };
}

async function settle(
  tx: Tx,
  transactionId: string,
  attemptId: string,
  outcome: Outcome,
  from: string,
) {
  const usage = safeUsage(outcome);
  const attempt = await tx.extensionTransactionAttempt.findUnique({ where: { id: attemptId } });
  if (!attempt || attempt.transactionId !== transactionId || attempt.status !== from) return false;
  const row = await tx.extensionTransaction.updateMany({
    where: { id: transactionId, status: from },
    data: { status: outcome.status },
  });
  if (row.count !== 1) return false;
  const data: Prisma.ExtensionTransactionAttemptUpdateInput = {
    status: outcome.status,
    finishedAt: new Date(),
  };
  if (usage) data.usage = usage;
  await tx.extensionTransactionAttempt.update({ where: { id: attemptId }, data });
  return true;
}

/** Record provider outcome even after withdrawal, then gate release on current authorization. */
export async function finishCompletion(
  input: Ref & { attemptId: string; outcome: Outcome; text?: string },
  db: PrismaClient = prisma,
) {
  return atomic(db, async (tx) => {
    const row = await tx.extensionTransaction.findUnique({ where: { id: input.transactionId } });
    if (!row || row.keyId !== input.keyId) return denied;
    // A slow provider may return after a status poll marked the attempt unknown.
    // Only the original attempt may settle that uncertainty.
    const attempt = await tx.extensionTransactionAttempt.findUnique({
      where: { id: input.attemptId },
    });
    const from = attempt?.status === "UNKNOWN" ? "UNKNOWN" : "RUNNING";
    if (!(await settle(tx, row.id, input.attemptId, input.outcome, from))) return denied;
    const grant = await authorize(tx, input, row.resourceId);
    if (!grant || !owns(row, grant)) return denied;
    if (input.outcome.status === "SUCCEEDED") {
      if (input.text !== undefined) {
        // Purge expired ciphertext opportunistically on new successful writes.
        // A maintenance job can also call purgeExpiredCompletionResults while idle.
        await tx.extensionTransactionResult.deleteMany({
          where: { expiresAt: { lte: new Date() } },
        });
        await tx.extensionTransactionResult.upsert({
          where: { transactionId: row.id },
          create: {
            transactionId: row.id,
            ciphertext: sealReplay(row.id, input.text),
            expiresAt: new Date(Date.now() + replayLifetimeMs),
          },
          update: {},
        });
      }
      return { kind: "succeeded", transactionId: row.id } as const;
    }
    if (input.outcome.status === "FAILED")
      return { kind: "failed", transactionId: row.id } as const;
    return { kind: "unknown", transactionId: row.id } as const;
  });
}

// A crashed process cannot prove whether dispatch occurred. Never release its
// reservation or retry it. A provider-confirmed reconciliation can settle it.
async function recoverInterrupted(tx: Tx, transactionId: string) {
  const attempt = await tx.extensionTransactionAttempt.findFirst({
    where: { transactionId, status: "RUNNING", startedAt: { lt: new Date(Date.now() - 300_000) } },
    orderBy: { attempt: "desc" },
  });
  if (attempt) await settle(tx, transactionId, attempt.id, { status: "UNKNOWN" }, "RUNNING");
}

/** Read only the current owner's status. Successful replay text is returned only
 * to an authorized POST caller, and never through polling.
 */
export async function readCompletion(input: Ref, replay = false, db: PrismaClient = prisma) {
  return atomic(db, async (tx) => {
    const row = await tx.extensionTransaction.findUnique({ where: { id: input.transactionId } });
    const grant = await authorize(tx, input, row?.resourceId);
    if (!row || !grant || !owns(row, grant)) return denied;
    if (row.status === "RUNNING") await recoverInterrupted(tx, row.id);
    const current = await tx.extensionTransaction.findUnique({ where: { id: row.id } });
    if (!current) return denied;
    if (replay && current.status === "SUCCEEDED") {
      const result = await tx.extensionTransactionResult.findUnique({
        where: { transactionId: row.id },
      });
      if (!result || result.expiresAt <= new Date()) {
        if (result)
          await tx.extensionTransactionResult.deleteMany({ where: { transactionId: row.id } });
        return { kind: "unavailable" } as const;
      }
      const text = openReplay(row.id, result.ciphertext);
      return text === null
        ? ({ kind: "unavailable" } as const)
        : ({ kind: "succeeded", transactionId: row.id, text } as const);
    }
    return { kind: "status", transactionId: row.id, status: current.status } as const;
  });
}

/** Delete expired replay ciphertext without deleting durable reservations. */
export async function purgeExpiredCompletionResults(db: PrismaClient = prisma) {
  return db.extensionTransactionResult.deleteMany({ where: { expiresAt: { lte: new Date() } } });
}

/** Cancel only queued work. A running provider must be settled separately. */
export async function cancelCompletion(input: Ref, db: PrismaClient = prisma) {
  return atomic(db, async (tx) => {
    const row = await tx.extensionTransaction.findUnique({ where: { id: input.transactionId } });
    const grant = await authorize(tx, input, row?.resourceId);
    if (!row || !grant || !owns(row, grant)) return denied;
    const result = await tx.extensionTransaction.updateMany({
      where: { id: row.id, status: "ACCEPTED" },
      data: { status: "CANCELLED" },
    });
    return result.count === 1 ? ({ kind: "cancelled" } as const) : denied;
  });
}

/** Trusted reconciliation only, after a provider confirms the outcome of an unknown attempt. */
export async function reconcileCompletion(
  input: {
    transactionId: string;
    attemptId: string;
    outcome: { status: "SUCCEEDED" | "FAILED"; usage: number };
  },
  db: PrismaClient = prisma,
) {
  return atomic(db, (tx) =>
    settle(tx, input.transactionId, input.attemptId, input.outcome, "UNKNOWN"),
  );
}

/** Explicit internal retry of a confirmed failure. Unknown outcomes must be reconciled first. */
export async function retryCompletion(
  input: Ref & { attemptId: string },
  db: PrismaClient = prisma,
) {
  return atomic(db, async (tx) => {
    const row = await tx.extensionTransaction.findUnique({ where: { id: input.transactionId } });
    if (!row || row.keyId !== input.keyId || row.status !== "FAILED") return denied;
    const grant = await authorize(tx, input, row.resourceId);
    if (!grant || !owns(row, grant)) return denied;
    const last = await tx.extensionTransactionAttempt.findFirst({
      where: { transactionId: row.id },
      orderBy: { attempt: "desc" },
    });
    if (
      !last ||
      last.id !== input.attemptId ||
      last.status !== "FAILED" ||
      last.attempt >= maxAttempts
    )
      return denied;
    const claim = await tx.extensionTransaction.updateMany({
      where: { id: row.id, status: "FAILED" },
      data: { status: "RUNNING" },
    });
    if (claim.count !== 1) return denied;
    const attemptId = await createAttempt(tx, row.id, last.attempt + 1);
    return { kind: "running", transactionId: row.id, attemptId } as const;
  });
}
