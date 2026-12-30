/** PostgreSQL exercises JSONB, concurrent version fences and atomic audit writes. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "~/lib/prisma.server";
import { createRegistryService } from "~/lib/extensions-v1/registry/service";
import { validatePolicy } from "~/lib/extensions-v1/registry/policy";
import { createPrismaRegistryRepository } from "~/lib/extensions-v1/storage/registry-repository";

const policy = {
  name: "Registry integration",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org"],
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

const extensionId = `ext_${randomUUID()}`;
const repository = createPrismaRegistryRepository(prisma);
const service = createRegistryService(repository, () => extensionId);
let adminId: string;

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: {
      email: `registry-${randomUUID()}@test.local`,
      name: "Registry Admin",
      role: "ADMIN",
      emailVerified: true,
    },
  });
  adminId = admin.id;
});

afterAll(async () => {
  // Clear the deferred revision pointers before deleting their referenced rows.
  await prisma.auditLog.deleteMany({
    where: { entityType: "EXTENSION_REGISTRY", entityId: extensionId },
  });
  await prisma.extensionRegistry.updateMany({
    where: { id: extensionId },
    data: { approvedRevision: null, candidateRevision: null },
  });
  await prisma.extensionRegistryCallback.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistryRevision.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistry.deleteMany({ where: { id: extensionId } });
  if (adminId) await prisma.user.delete({ where: { id: adminId } });
});

describe("extension registry PostgreSQL lifecycle", () => {
  it("replays JSONB drafts, fences concurrent decisions and rolls back failed audits", async () => {
    const admin = { id: adminId, registrar: true, requestId: randomUUID() };
    const owner = { id: adminId, registrar: false, requestId: randomUUID() };
    const reference = randomUUID();
    const created = await service.create(policy, admin, adminId, reference);
    const stored = await prisma.extensionRegistryRevision.findUniqueOrThrow({
      where: { extensionId_revision: { extensionId, revision: 1 } },
    });
    expect(Object.keys(stored.policy as object)).not.toEqual(Object.keys(policy));
    expect((await service.create(policy, admin, adminId, reference)).id).toBe(created.id);
    await expect(
      service.create({ ...policy, name: "Changed" }, admin, adminId, reference),
    ).rejects.toMatchObject({ code: "revision_conflict" });

    await service.transition(extensionId, "submit", { revision: 1, version: 1 }, owner);
    const decisions = await Promise.allSettled(
      [1, 2].map(() =>
        service.transition(
          extensionId,
          "approve",
          {
            revision: 1,
            version: 2,
            verified_origins: policy.allowed_origins,
          },
          admin,
        ),
      ),
    );
    expect(decisions.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(decisions.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await service.approvedPolicy(extensionId)).toEqual(validatePolicy(policy));
    const events = await prisma.auditLog.findMany({
      where: { entityType: "EXTENSION_REGISTRY", entityId: extensionId },
    });
    expect(events.map((event) => event.actionCode).sort()).toEqual(["approve", "create", "submit"]);
    expect(JSON.stringify(events)).not.toContain(policy.app_url);

    // A nonexistent actor violates the audit FK after the registry update has executed.
    await expect(
      service.transition(
        extensionId,
        "suspend",
        {
          revision: 1,
          version: 3,
          reason: "incident",
        },
        { ...admin, id: randomUUID() },
      ),
    ).rejects.toThrow();
    expect(await repository.get(extensionId)).toMatchObject({ status: "ACTIVE", version: 3 });
    expect(
      await prisma.auditLog.count({
        where: { entityType: "EXTENSION_REGISTRY", entityId: extensionId },
      }),
    ).toBe(3);
  });
});
