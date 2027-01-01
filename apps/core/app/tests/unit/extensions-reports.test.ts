/** Protect report ownership, redaction and simulated projection from cross-tenant data. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  registry: vi.fn(),
  transactions: vi.fn(),
  count: vi.fn(),
  buckets: vi.fn(),
  keys: vi.fn(),
}));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    extensionRegistry: { findUnique: mocks.registry },
    extensionTransaction: { findMany: mocks.transactions, count: mocks.count },
    extensionQuotaBucket: { groupBy: mocks.buckets },
    extensionKey: { findMany: mocks.keys },
  },
}));
import { loadExtensionReports } from "~/lib/extensions-v1/reports.server";

const record = {
  extension_id: "ext_demo",
  owner_id: "owner",
  status: "ACTIVE",
  version: 2,
  approved_revision: 1,
  approved_policy: {
    scopes: ["openapi:read", "completion:execute"],
    resource_ids: ["course_demo"],
    roles: {
      student: { scopes: ["completion:execute"], resource_ids: ["course_demo"] },
      developer: { scopes: ["openapi:read"], resource_ids: ["course_demo"] },
    },
    quota: {
      requests_per_minute: 60,
      requests_per_key_per_minute: 30,
      requests_per_actor_per_minute: 5,
    },
  },
} as never;
const actor = { id: "owner", registrar: false, requestId: "req" };
const url = (role: string) =>
  new URL("https://example.org/?txn=txn_demo&key=key_demo&resource=course_demo&role=" + role);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.registry.mockResolvedValue({ ownerId: "owner", version: 2, credentialEpoch: 0 });
  mocks.transactions.mockResolvedValue([
    {
      id: "txn_demo",
      keyId: "key_demo",
      roleId: "student",
      status: "SUCCEEDED",
      actorId: "private",
      requestHash: "secret",
    },
  ]);
  mocks.count.mockResolvedValue(1);
  mocks.buckets.mockResolvedValue([{ dimension: "actor", _sum: { count: 2 } }]);
  mocks.keys.mockResolvedValue([
    {
      id: "key_demo",
      revision: 1,
      credentialEpoch: 0,
      restrictions: {
        scopes: ["openapi:read", "completion:execute"],
        resource_ids: ["course_demo"],
      },
      expiresAt: new Date("2099-01-01"),
      revokedAt: null,
      overlapUntil: null,
      verifier: "secret",
    },
  ]);
});

describe("restricted extension reports", () => {
  it("rejects foreign and stale views before reading activity", async () => {
    await expect(
      loadExtensionReports(record, { ...actor, id: "foreign" }, url("developer")),
    ).rejects.toMatchObject({ status: 404 });
    mocks.registry.mockResolvedValue({ ownerId: "owner", version: 3 });
    await expect(loadExtensionReports(record, actor, url("developer"))).rejects.toMatchObject({
      status: 404,
    });
    expect(mocks.transactions).not.toHaveBeenCalled();
  });
  it("scopes queries and returns only redacted data and docs-only projection", async () => {
    const report = await loadExtensionReports(record, actor, url("developer"));
    expect(mocks.transactions).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { extensionId: "ext_demo", id: "txn_demo" },
        select: { id: true, keyId: true, roleId: true, status: true },
      }),
    );
    expect(mocks.keys).toHaveBeenCalledWith(
      expect.objectContaining({ where: { extensionId: "ext_demo" } }),
    );
    expect(report.transactions).toEqual([
      { transaction_id: "txn_demo", key_id: "key_demo", role_id: "student", status: "SUCCEEDED" },
    ]);
    expect(JSON.stringify(report)).not.toContain("secret");
    expect(report.preview.operations).toEqual(["GET /openapi.json", "GET /openapi.yaml"]);
    expect(report.quota.counts).toEqual([{ dimension: "actor", count: 2 }]);
  });
  it("denies execution-only roles and invalidated keys", async () => {
    expect((await loadExtensionReports(record, actor, url("student"))).preview).toMatchObject({
      canExecute: true,
      docs: false,
      operations: [],
      document: null,
    });
    expect((await loadExtensionReports(record, actor, url("__proto__"))).preview.docs).toBe(false);
    mocks.registry.mockResolvedValue({ ownerId: "owner", version: 2, credentialEpoch: 1 });
    expect((await loadExtensionReports(record, actor, url("developer"))).preview.docs).toBe(false);
  });
});
