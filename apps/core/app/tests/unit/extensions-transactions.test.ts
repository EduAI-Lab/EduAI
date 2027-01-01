/** Protect admission, quota rollback, fencing and release checks without calling a provider. */
import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  admitCompletion,
  finishCompletion,
  reconcileCompletion,
  retryCompletion,
  startCompletion,
} from "../../lib/extensions-v1/transactions.server";

const checks = vi.hoisted(() => ({ validate: vi.fn(), lookup: vi.fn() }));
vi.mock("../../lib/extensions-v1/login.server", () => ({
  validateGrantInTx: checks.validate,
  grantDigest: () => "digest",
}));
vi.mock("~/lib/prisma.server", () => ({ default: {} }));

type Transaction = {
  id: string;
  extensionId: string;
  actorId: string;
  operation: string;
  idempotencyKey: string;
  status: string;
};
type Attempt = { id: string; transactionId: string; attempt: number; status: string };
type Bucket = {
  extensionId: string;
  dimension: string;
  subject: string;
  windowStart: Date;
  count: number;
};
type TransactionKey = Pick<Transaction, "extensionId" | "actorId" | "operation" | "idempotencyKey">;
type BucketKey = Omit<Bucket, "count">;

function matches<T extends object>(row: T, where: Partial<T>) {
  return Object.entries(where).every(([key, value]) =>
    Object.entries(row).some(([rowKey, rowValue]) => rowKey === key && rowValue === value),
  );
}

const defaultQuota = {
  requests_per_minute: 60,
  requests_per_key_per_minute: 30,
  requests_per_actor_per_minute: 5,
};

function store(quota = defaultQuota) {
  let state = {
    transactions: [] as Transaction[],
    attempts: [] as Attempt[],
    buckets: [] as Bucket[],
  };
  let tail: Promise<void> = Promise.resolve();
  const assignment = { id: "assignment", version: 1 };
  function tx() {
    return {
      extensionRegistryRevision: {
        findUnique: async () => ({ status: "APPROVED", policy: { quota } }),
      },
      extensionGrant: { findUnique: checks.lookup },
      auditLog: { create: async () => ({}) },
      extensionAssignment: { findFirst: async () => assignment },
      extensionTransaction: {
        findUnique: async ({
          where,
        }: {
          where: { id?: string; extensionId_actorId_operation_idempotencyKey?: TransactionKey };
        }) => {
          const key = where.extensionId_actorId_operation_idempotencyKey;
          return where.id
            ? state.transactions.find((row) => row.id === where.id)
            : key && state.transactions.find((row) => matches(row, key));
        },
        create: async ({ data }: { data: Transaction }) => {
          state.transactions.push(data);
          return data;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: Partial<Transaction>;
          data: Partial<Transaction>;
        }) => {
          const rows = state.transactions.filter((row) => matches(row, where));
          rows.forEach((row) => Object.assign(row, data));
          return { count: rows.length };
        },
      },
      extensionTransactionAttempt: {
        create: async ({ data }: { data: Attempt }) => {
          state.attempts.push(data);
          return data;
        },
        findUnique: async ({ where }: { where: Partial<Attempt> }) =>
          state.attempts.find((row) => matches(row, where)),
        findFirst: async ({ where }: { where: Partial<Attempt> }) =>
          state.attempts
            .filter((row) => matches(row, where))
            .sort((a, b) => b.attempt - a.attempt)[0],
        update: async ({ where, data }: { where: Partial<Attempt>; data: Partial<Attempt> }) =>
          Object.assign(
            state.attempts.find((row) => matches(row, where))!,
            data,
          ),
      },
      extensionQuotaBucket: {
        upsert: async ({
          where,
          create,
        }: {
          where: { extensionId_dimension_subject_windowStart: BucketKey };
          create: Bucket;
        }) => {
          const key = where.extensionId_dimension_subject_windowStart;
          const found = state.buckets.find(
            (row) =>
              row.extensionId === key.extensionId &&
              row.dimension === key.dimension &&
              row.subject === key.subject &&
              row.windowStart.getTime() === key.windowStart.getTime(),
          );
          if (found) {
            found.count++;
            return found;
          }
          state.buckets.push(create);
          return create;
        },
      },
    };
  }
  const db = {
    $transaction: <T>(fn: (t: ReturnType<typeof tx>) => Promise<T>) => {
      const run = tail.then(async () => {
        const snapshot = structuredClone(state);
        try {
          return await fn(tx());
        } catch (error) {
          state = snapshot;
          throw error;
        }
      });
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  } as unknown as PrismaClient;
  return { db, state: () => state };
}

const auth = { token: "A".repeat(43), keyId: "key", guard: vi.fn() };
const grant = {
  extensionId: "extension",
  keyId: "key",
  actorId: "actor",
  roleId: "student",
  resourceId: "course",
  revision: 1,
  assignmentId: "assignment",
  assignmentVersion: 1,
  scopes: ["completion:execute"],
};
const request = { resource_id: "course", prompt: "private prompt" };
const admit = (db: PrismaClient, idempotencyKey = "key_1", prompt = request.prompt) =>
  admitCompletion({ ...auth, idempotencyKey, request: { ...request, prompt } }, db);

describe("completion transaction ledger", () => {
  beforeEach(() => {
    vi.stubEnv("EXTENSION_IDEMPOTENCY_SECRET", "test-secret-".repeat(5));
    checks.validate.mockReset().mockResolvedValue(grant);
    checks.lookup.mockReset().mockResolvedValue(grant);
  });

  it("reserves once for concurrent identical requests and rejects changed input", async () => {
    const { db, state } = store();
    const results = await Promise.all([admit(db), admit(db)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["accepted", "replayed"]);
    expect(await admit(db, "key_1", "changed")).toEqual({ kind: "conflict" });
    expect(state().transactions).toHaveLength(1);
    expect(state().buckets.map((b) => b.count)).toEqual([1, 1, 1]);
    expect(JSON.stringify(state())).not.toContain("private prompt");
    expect(JSON.stringify(state())).not.toContain(auth.token);
  });

  it("rolls back every bucket when the final actor slot is exhausted", async () => {
    const { db, state } = store();
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => admit(db, "key_" + i)));
    expect(results.filter((r) => r.kind === "accepted")).toHaveLength(5);
    expect(results[5]).toEqual({ kind: "quota", retryAfter: expect.any(Number) });
    expect(state().buckets.map((b) => b.count)).toEqual([5, 5, 5]);
    expect(state().transactions).toHaveLength(5);
  });

  it("enforces each approved quota and rolls back all buckets on denial", async () => {
    for (const field of Object.keys(defaultQuota) as (keyof typeof defaultQuota)[]) {
      const { db, state } = store({ ...defaultQuota, [field]: 1 });
      expect((await admit(db, "first")).kind).toBe("accepted");
      expect((await admit(db, "second")).kind).toBe("quota");
      expect(state().transactions).toHaveLength(1);
      expect(state().buckets.map((b) => b.count)).toEqual([1, 1, 1]);
    }
  });

  it("cancels queued work after withdrawal and never dispatches twice", async () => {
    const { db, state } = store();
    const result = await admit(db);
    if (result.kind !== "accepted") throw new Error("expected admission");
    checks.validate.mockResolvedValueOnce(null);
    expect(await startCompletion({ ...auth, transactionId: result.transactionId }, db)).toEqual({
      kind: "denied",
    });
    expect(state().transactions[0].status).toBe("CANCELLED");
    expect(state().attempts).toHaveLength(0);
    expect((await startCompletion({ ...auth, transactionId: result.transactionId }, db)).kind).toBe(
      "replayed",
    );
  });

  it("does not cancel another actor's queued work using the same key", async () => {
    const { db, state } = store();
    const result = await admit(db);
    if (result.kind !== "accepted") throw new Error("expected admission");
    checks.validate.mockResolvedValueOnce({ ...grant, actorId: "other" });
    checks.lookup.mockResolvedValueOnce({ ...grant, actorId: "other" });
    expect(await startCompletion({ ...auth, transactionId: result.transactionId }, db)).toEqual({
      kind: "denied",
    });
    expect(state().transactions[0].status).toBe("ACCEPTED");
  });

  it("records usage after revocation while withholding output", async () => {
    const { db, state } = store();
    const result = await admit(db);
    if (result.kind !== "accepted") throw new Error("expected admission");
    const ref = { ...auth, transactionId: result.transactionId };
    const started = await startCompletion(ref, db);
    if (started.kind !== "running") throw new Error("expected dispatch");
    checks.validate.mockResolvedValueOnce(null);
    expect(
      await finishCompletion(
        { ...ref, attemptId: started.attemptId, outcome: { status: "SUCCEEDED", usage: 7 } },
        db,
      ),
    ).toEqual({ kind: "denied" });
    expect(state().attempts[0]).toMatchObject({ status: "SUCCEEDED", usage: { units: 7 } });
    expect(state().transactions[0].status).toBe("SUCCEEDED");
  });

  it("requires reconciliation before retrying uncertain work and fences old attempts", async () => {
    const { db, state } = store();
    const result = await admit(db);
    if (result.kind !== "accepted") throw new Error("expected admission");
    const ref = { ...auth, transactionId: result.transactionId };
    const started = await startCompletion(ref, db);
    if (started.kind !== "running") throw new Error("expected dispatch");
    const attempt = { transactionId: result.transactionId, attemptId: started.attemptId };
    expect(
      (await finishCompletion({ ...ref, ...attempt, outcome: { status: "UNKNOWN" } }, db)).kind,
    ).toBe("unknown");
    expect((await retryCompletion({ ...ref, ...attempt }, db)).kind).toBe("denied");
    expect(
      await reconcileCompletion({ ...attempt, outcome: { status: "FAILED", usage: 2 } }, db),
    ).toBe(true);
    checks.validate.mockResolvedValueOnce(null);
    expect((await retryCompletion({ ...ref, ...attempt }, db)).kind).toBe("denied");
    expect((await retryCompletion({ ...ref, ...attempt }, db)).kind).toBe("running");
    expect(state().attempts.map((a) => a.attempt)).toEqual([1, 2]);
    expect(
      (
        await finishCompletion(
          { ...ref, ...attempt, outcome: { status: "SUCCEEDED", usage: 1 } },
          db,
        )
      ).kind,
    ).toBe("denied");
  });

  it("rejects a different actor, role, credential or assignment on replay", async () => {
    const { db } = store();
    await admit(db);
    checks.validate.mockResolvedValueOnce({ ...grant, roleId: "teacher" });
    expect((await admit(db)).kind).toBe("conflict");
    checks.validate.mockResolvedValueOnce({ ...grant, keyId: "rotated" });
    expect((await admit(db)).kind).toBe("denied");
    checks.validate.mockResolvedValueOnce({ ...grant, assignmentVersion: 2 });
    expect((await admit(db)).kind).toBe("denied");
  });
});
