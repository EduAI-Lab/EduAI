/** Real PostgreSQL protects admission, withdrawal and uncertain dispatch across workers. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "~/lib/prisma.server";
import { createGrant } from "~/lib/extensions-v1/login.server";
import { createExtensionAuthorization } from "~/lib/extensions-v1/authorization.server";
import {
  admitCompletion,
  finishCompletion,
  reconcileCompletion,
  readCompletion,
  purgeExpiredCompletionResults,
  retryCompletion,
  startCompletion,
} from "~/lib/extensions-v1/transactions.server";

const extensions: string[] = [];
const guard = createExtensionAuthorization().grant;
const scope = "completion:execute";
const resource = "external:demo";

beforeAll(() => {
  // A fixture-only secret keeps the real HMAC path active without storing request text.
  process.env.EXTENSION_IDEMPOTENCY_SECRET = "isolated-test-secret-0123456789abcdef";
});

describe("completion recovery and replay", () => {
  it("serializes the last daily slot and replays without another debit", async () => {
    const f = await fixture();
    const admit = (idempotencyKey: string) =>
      admitCompletion({
        ...f.auth,
        idempotencyKey,
        dailyLimit: 1,
        request: { resource_id: resource, prompt: "private prompt" },
      });
    const results = await Promise.all([admit("daily_a"), admit("daily_b")]);
    expect(results.map((r) => r.kind).sort()).toEqual(["accepted", "quota"]);
    const winner = results[0].kind === "accepted" ? "daily_a" : "daily_b";
    expect(await admit(winner)).toMatchObject({ kind: "replayed" });
    expect(await prisma.extensionTransaction.count({ where: { extensionId: f.extensionId } })).toBe(
      1,
    );
    const buckets = await prisma.extensionQuotaBucket.findMany({
      where: { extensionId: f.extensionId },
    });
    expect(buckets.map((b) => b.dimension).sort()).toEqual([
      "actor",
      "campus_day",
      "extension",
      "key",
    ]);
    expect(buckets.every((b) => b.count === 1)).toBe(true);
  }, 30000);

  it("never redispatches an interrupted attempt and expires encrypted replay independently", async () => {
    const f = await fixture();
    const admitted = await f.admit("interrupted");
    if (admitted.kind !== "accepted") throw new Error("missing reservation");
    const ref = { ...f.auth, transactionId: admitted.transactionId };
    const running = await startCompletion(ref);
    if (running.kind !== "running") throw new Error("missing claim");
    await prisma.extensionTransactionAttempt.update({
      where: { id: running.attemptId },
      data: { startedAt: new Date(Date.now() - 301_000) },
    });
    expect(await readCompletion(ref)).toMatchObject({ kind: "status", status: "UNKNOWN" });
    expect(await startCompletion(ref)).toMatchObject({ kind: "replayed", status: "UNKNOWN" });
    expect((await f.admit("interrupted")).kind).toBe("replayed");
    expect(
      await finishCompletion({
        ...ref,
        attemptId: running.attemptId,
        outcome: { status: "SUCCEEDED", usage: 7 },
        text: "private result",
      }),
    ).toMatchObject({ kind: "succeeded" });
    expect(await readCompletion(ref, true)).toMatchObject({
      kind: "succeeded",
      text: "private result",
    });
    const stored = await prisma.extensionTransactionResult.findUnique({
      where: { transactionId: ref.transactionId },
    });
    expect(stored?.ciphertext).not.toContain("private result");
    await prisma.extensionTransactionResult.update({
      where: { transactionId: ref.transactionId },
      data: { expiresAt: new Date(0) },
    });
    await purgeExpiredCompletionResults();
    expect(await readCompletion(ref, true)).toEqual({ kind: "unavailable" });
    expect((await f.admit("interrupted")).kind).toBe("replayed");
    expect(
      await prisma.extensionTransactionAttempt.count({
        where: { transactionId: ref.transactionId },
      }),
    ).toBe(1);
    const buckets = await prisma.extensionQuotaBucket.findMany({
      where: { extensionId: f.extensionId },
    });
    expect(buckets.map((b) => b.count)).toEqual([1, 1, 1]);
  }, 30000);
});

async function fixture() {
  const extensionId = randomUUID();
  extensions.push(extensionId);
  const actorId = randomUUID();
  const keyId = randomUUID();
  const assignmentId = randomUUID();
  const policy = {
    name: "Fixture",
    app_url: "https://demo.example.org",
    allowed_origins: ["https://demo.example.org"],
    callback_urls: [],
    logout_urls: [],
    login_mode: "EXTENSION",
    issuer: "https://demo.example.org/issuer",
    audience: "fixture",
    verifier: "fixture",
    identity_policy: "OPTIONAL",
    scopes: [scope],
    resource_ids: [resource],
    roles: { student: { scopes: [scope], resource_ids: [resource], identity_policy: "OPTIONAL" } },
    disclosure: { core_to_extension: [], extension_to_core: [] },
    quota: {
      requests_per_minute: 60,
      requests_per_actor_per_minute: 5,
      requests_per_key_per_minute: 30,
    },
  };
  await prisma.extensionRegistry.create({
    data: { id: extensionId, ownerId: "fixture", status: "ACTIVE", approvedRevision: 1 },
  });
  await prisma.extensionRegistryRevision.create({
    data: { extensionId, revision: 1, status: "APPROVED", policy },
  });
  await prisma.extensionSubject.create({
    data: { id: actorId, extensionId, issuer: policy.issuer, externalRef: "fixture" },
  });
  await prisma.extensionKey.create({
    data: {
      id: keyId,
      extensionId,
      revision: 1,
      credentialEpoch: 0,
      verifier: "fixture",
      displayPrefix: "fixture",
      expiresAt: new Date(Date.now() + 600_000),
      restrictions: {
        scopes: [scope],
        resource_ids: [resource],
        allowed_origins: [],
        callback_urls: [],
        logout_urls: [],
      },
    },
  });
  await prisma.extensionAssignment.create({
    data: {
      id: assignmentId,
      extensionId,
      actorId,
      roleId: "student",
      resourceId: resource,
      revision: 1,
      grantedBy: "fixture",
      type: "REGISTRAR",
    },
  });
  const { token } = await prisma.$transaction((tx) =>
    createGrant(
      tx,
      {
        extensionId,
        actorId,
        keyId,
        revision: 1,
        credentialEpoch: 0,
        consentVersion: 0,
        roleId: "student",
        resourceId: resource,
        scopes: [scope],
        sourceSession: "fixture",
      },
      guard,
    ),
  );
  const auth = { token, keyId, guard };
  const admit = (idempotencyKey: string, prompt = "private prompt") =>
    admitCompletion({ ...auth, idempotencyKey, request: { resource_id: resource, prompt } });
  return { extensionId, actorId, keyId, assignmentId, auth, admit };
}

afterAll(async () => {
  // Restrictive foreign keys preserve attribution until children have been removed.
  for (const extensionId of extensions) {
    await prisma.extensionTransactionAttempt.deleteMany({
      where: { transaction: { extensionId } },
    });
    await prisma.extensionTransaction.deleteMany({ where: { extensionId } });
    await prisma.extensionQuotaBucket.deleteMany({ where: { extensionId } });
    await prisma.extensionGrant.deleteMany({ where: { extensionId } });
    await prisma.extensionAssignment.deleteMany({ where: { extensionId } });
    await prisma.extensionKey.deleteMany({ where: { extensionId } });
    await prisma.extensionSubject.deleteMany({ where: { extensionId } });
    await prisma.extensionRegistryRevision.deleteMany({ where: { extensionId } });
    await prisma.extensionRegistry.deleteMany({ where: { id: extensionId } });
  }
  await prisma.$disconnect();
});

describe("extension transaction storage", () => {
  it("serializes identical admissions and claims, with one dispatch and one debit", async () => {
    const f = await fixture();
    const results = await Promise.all([f.admit("same"), f.admit("same")]);
    expect(results.map((r) => r.kind).sort()).toEqual(["accepted", "replayed"]);
    const accepted = results.find((r) => r.kind === "accepted");
    if (!accepted || accepted.kind !== "accepted") throw new Error("missing reservation");
    const ref = { ...f.auth, transactionId: accepted.transactionId };
    const claims = await Promise.all([startCompletion(ref), startCompletion(ref)]);
    expect(claims.map((r) => r.kind).sort()).toEqual(["replayed", "running"]);
    expect(await f.admit("same", "different")).toEqual({ kind: "conflict" });
    expect(await prisma.extensionTransaction.count({ where: { extensionId: f.extensionId } })).toBe(
      1,
    );
    const buckets = await prisma.extensionQuotaBucket.findMany({
      where: { extensionId: f.extensionId },
    });
    expect(buckets.map((b) => b.count)).toEqual([1, 1, 1]);
    expect(
      await prisma.extensionTransactionAttempt.count({
        where: { transactionId: ref.transactionId },
      }),
    ).toBe(1);
  }, 30000);

  it("rolls back all dimensions when workers compete for the last actor slot", async () => {
    const f = await fixture();
    // Avoid crossing the UTC minute boundary while reserving the final slot.
    const remaining = 60000 - (Date.now() % 60000);
    if (remaining < 10000) await new Promise((resolve) => setTimeout(resolve, remaining + 100));
    for (let i = 0; i < 4; i++) expect((await f.admit("seed_" + i)).kind).toBe("accepted");
    const results = await Promise.all([f.admit("last_a"), f.admit("last_b")]);
    expect(results.map((r) => r.kind).sort()).toEqual(["accepted", "quota"]);
    const buckets = await prisma.extensionQuotaBucket.findMany({
      where: { extensionId: f.extensionId },
    });
    expect(buckets.map((b) => b.count)).toEqual([5, 5, 5]);
    expect(await prisma.extensionTransaction.count({ where: { extensionId: f.extensionId } })).toBe(
      5,
    );
  }, 80000);

  it("cancels queued work after assignment withdrawal and records incurred work after revocation", async () => {
    const f = await fixture();
    const queued = await f.admit("queued");
    const running = await f.admit("running");
    if (queued.kind !== "accepted" || running.kind !== "accepted")
      throw new Error("missing reservation");
    const claim = await startCompletion({ ...f.auth, transactionId: running.transactionId });
    if (claim.kind !== "running") throw new Error("missing claim");
    await prisma.extensionAssignment.update({
      where: { id: f.assignmentId },
      data: { revokedAt: new Date(), version: { increment: 1 } },
    });
    expect(await startCompletion({ ...f.auth, transactionId: queued.transactionId })).toEqual({
      kind: "denied",
    });
    expect(
      (await prisma.extensionTransaction.findUniqueOrThrow({ where: { id: queued.transactionId } }))
        .status,
    ).toBe("CANCELLED");
    expect(
      await finishCompletion({
        ...f.auth,
        transactionId: running.transactionId,
        attemptId: claim.attemptId,
        outcome: { status: "SUCCEEDED", usage: 12 },
      }),
    ).toEqual({ kind: "denied" });
    const attempt = await prisma.extensionTransactionAttempt.findUniqueOrThrow({
      where: { id: claim.attemptId },
    });
    expect(attempt.status).toBe("SUCCEEDED");
    expect(attempt.usage).toEqual({ units: 12 });
    expect(await f.admit("queued")).toEqual({ kind: "denied" });
  }, 30000);

  it("rolls back quota and attribution if the reservation insert fails", async () => {
    const f = await fixture();
    const constraint = "phase5_" + f.extensionId.replaceAll("-", "");
    // Restrict only this fixture so unrelated integration requests remain unaffected.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE extension_transaction ADD CONSTRAINT "${constraint}" CHECK ("extensionId" <> '${f.extensionId}') NOT VALID`,
    );
    try {
      await expect(f.admit("failure")).rejects.toThrow();
      expect(
        await prisma.extensionTransaction.count({ where: { extensionId: f.extensionId } }),
      ).toBe(0);
      expect(
        await prisma.extensionQuotaBucket.count({ where: { extensionId: f.extensionId } }),
      ).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE extension_transaction DROP CONSTRAINT "${constraint}"`,
      );
    }
  }, 30000);

  it("never retries an unknown outcome until a trusted reconciliation confirms failure", async () => {
    const f = await fixture();
    const admission = await f.admit("unknown");
    if (admission.kind !== "accepted") throw new Error("missing reservation");
    const ref = { ...f.auth, transactionId: admission.transactionId };
    const claim = await startCompletion(ref);
    if (claim.kind !== "running") throw new Error("missing claim");
    expect(
      (
        await finishCompletion({
          ...ref,
          attemptId: claim.attemptId,
          outcome: { status: "UNKNOWN" },
        })
      ).kind,
    ).toBe("unknown");
    expect(await retryCompletion({ ...ref, attemptId: claim.attemptId })).toEqual({
      kind: "denied",
    });
    expect(
      await reconcileCompletion({
        transactionId: ref.transactionId,
        attemptId: claim.attemptId,
        outcome: { status: "FAILED", usage: 3 },
      }),
    ).toBe(true);
    expect((await retryCompletion({ ...ref, attemptId: claim.attemptId })).kind).toBe("running");
    expect(
      await prisma.extensionTransactionAttempt.count({
        where: { transactionId: ref.transactionId },
      }),
    ).toBe(2);
  }, 30000);
});
