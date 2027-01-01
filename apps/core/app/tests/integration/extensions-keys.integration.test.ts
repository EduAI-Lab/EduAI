/** PostgreSQL fixtures protect credential isolation, atomic rotation and lifecycle fences. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "~/lib/prisma.server";
import { createKeyService } from "~/lib/extensions-v1/keys.server";
import { createRegistryService } from "~/lib/extensions-v1/registry/service";
import { createPrismaRegistryRepository } from "~/lib/extensions-v1/storage/registry-repository";

const extensionId = `ext_${randomUUID()}`;
const otherId = `ext_${randomUUID()}`;
let adminId: string;
let time = new Date("2027-01-01T00:00:00Z");
const clock = () => new Date(time);
const keys = createKeyService(prisma, clock);
const registry = createRegistryService(
  createPrismaRegistryRepository(prisma),
  () => extensionId,
  clock,
);
const policy = {
  name: "Key fixture",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org", "https://portal.example.org"],
  callback_urls: ["https://demo.example.org/callback"],
  logout_urls: ["https://demo.example.org/logout"],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: ["completion:execute", "openapi:read"],
  resource_ids: ["course_demo"],
  quota: {
    requests_per_minute: 60,
    requests_per_actor_per_minute: 5,
    requests_per_key_per_minute: 30,
  },
};
const input = {
  revision: 1,
  scopes: ["completion:execute"],
  resource_ids: ["course_demo"],
  allowed_origins: ["https://demo.example.org"],
  callback_urls: ["https://demo.example.org/callback"],
  expires_at: "2027-02-01T00:00:00Z",
};
const actor = () => ({ id: adminId, registrar: true, requestId: "req_key_test" });

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: {
      email: `keys-${randomUUID()}@test.local`,
      name: "Key Admin",
      role: "ADMIN",
      emailVerified: true,
    },
  });
  adminId = admin.id;
  await registry.create(policy, actor());
  await registry.transition(extensionId, "submit", { revision: 1, version: 1 }, actor());
  await registry.transition(
    extensionId,
    "approve",
    {
      revision: 1,
      version: 2,
      verified_origins: policy.allowed_origins,
    },
    actor(),
  );
  await prisma.extensionRegistry.create({
    data: { id: otherId, ownerId: adminId, status: "DRAFT" },
  });
});

afterAll(async () => {
  // Rotation references are restricted, so remove successors before their predecessors.
  await prisma.auditLog.deleteMany({ where: { actorUserId: adminId } });
  await prisma.extensionKey.deleteMany({ where: { extensionId, previousKeyId: { not: null } } });
  await prisma.extensionKey.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistry.updateMany({
    where: { id: { in: [extensionId, otherId] } },
    data: {
      approvedRevision: null,
      candidateRevision: null,
    },
  });
  await prisma.extensionRegistryCallback.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistryRevision.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistry.deleteMany({ where: { id: { in: [extensionId, otherId] } } });
  if (adminId) await prisma.user.delete({ where: { id: adminId } });
});

describe("extension key lifecycle", () => {
  it("restricts issuance, stores only verifiers and never lists secrets", async () => {
    await expect(
      keys.issueKey(extensionId, input, { ...actor(), registrar: false }),
    ).rejects.toMatchObject({ code: "access_denied" });
    await expect(
      keys.issueKey(extensionId, { ...input, scopes: ["unknown"] }, actor()),
    ).rejects.toMatchObject({ code: "scope_not_approved" });
    await expect(
      keys.issueKey(
        extensionId,
        { ...input, callback_urls: ["https://demo.example.org/callback/extra"] },
        actor(),
      ),
    ).rejects.toMatchObject({ code: "restriction_not_approved" });
    const issued = await keys.issueKey(extensionId, input, actor());
    const stored = await prisma.extensionKey.findUniqueOrThrow({ where: { id: issued.key_id } });
    expect(stored.verifier).not.toBe(issued.secret);
    expect(JSON.stringify(stored)).not.toContain(issued.secret);
    expect(JSON.stringify(await keys.listKeys(extensionId, actor()))).not.toContain(issued.secret);
    expect(await keys.verifyKey(issued.key_id, "wrong")).toBeNull();
    expect(await keys.verifyKey(issued.key_id, issued.secret)).toMatchObject({
      extension_id: extensionId,
      scopes: input.scopes,
    });
    await expect(
      keys.revokeKey(otherId, issued.key_id, { revision: 1, reason: "retired" }, actor()),
    ).rejects.toMatchObject({ code: "not_found" });
    const events = await prisma.auditLog.findMany({
      where: { entityType: "EXTENSION_KEY", entityId: issued.key_id },
    });
    expect(JSON.stringify(events)).not.toContain(issued.secret);
    expect(JSON.stringify(events)).not.toContain(stored.verifier);
  });

  it("serializes concurrent rotations and bounds overlap and expiry", async () => {
    const issued = await keys.issueKey(extensionId, input, actor());
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        keys.rotateKey(extensionId, issued.key_id, { revision: 1, overlap_seconds: 300 }, actor()),
      ),
    );
    const success = results.find((r) => r.status === "fulfilled");
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(success?.status).toBe("fulfilled");
    if (!success || success.status !== "fulfilled") throw new Error("rotation_failed");
    const next = success.value;
    expect(next.expires_at).toBe(issued.expires_at);
    expect(next.scopes).toEqual(issued.scopes);
    expect(await keys.verifyKey(issued.key_id, issued.secret)).not.toBeNull();
    time = new Date(time.getTime() + 300_000);
    expect(await keys.verifyKey(issued.key_id, issued.secret)).toBeNull();
    expect(await keys.verifyKey(next.key_id, next.secret)).not.toBeNull();
    await keys.revokeKey(extensionId, next.key_id, { revision: 1, reason: "incident" }, actor());
    await keys.revokeKey(extensionId, next.key_id, { revision: 1, reason: "incident" }, actor());
    expect(await keys.verifyKey(next.key_id, next.secret)).toBeNull();
  });

  it("fences suspended credentials permanently and rolls back failed audit writes", async () => {
    const issued = await keys.issueKey(extensionId, input, actor());
    const count = await prisma.extensionKey.count({ where: { extensionId } });
    await expect(
      keys.issueKey(extensionId, input, { ...actor(), id: randomUUID() }),
    ).rejects.toThrow();
    expect(await prisma.extensionKey.count({ where: { extensionId } })).toBe(count);
    await registry.transition(
      extensionId,
      "suspend",
      { revision: 1, version: 3, reason: "incident" },
      actor(),
    );
    expect(await keys.verifyKey(issued.key_id, issued.secret)).toBeNull();
    await registry.transition(extensionId, "resume", { revision: 1, version: 4 }, actor());
    expect(await keys.verifyKey(issued.key_id, issued.secret)).toBeNull();
    await keys.revokeKey(extensionId, issued.key_id, { revision: 1, reason: "retired" }, actor());
  });
});
