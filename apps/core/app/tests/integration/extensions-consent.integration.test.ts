/** PostgreSQL verifies consent fences, revocation and audit atomicity. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "~/lib/prisma.server";
import {
  assertExtensionConsent,
  editExtensionConsent,
  lockExtensionConsentSubject,
  readExtensionConsent,
  withdrawExtensionConsent,
} from "~/lib/extensions-v1/consent.server";

const extensionId = randomUUID();
const actorId = randomUUID();
const key = {
  extensionId,
  actorId,
  roleId: "student",
  direction: "eduai_to_extension" as const,
  revision: 1,
};
const policy = {
  name: "Consent fixture",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org"],
  callback_urls: [],
  logout_urls: [],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: [],
  resource_ids: [],
  roles: {
    student: { scopes: [], resource_ids: [], identity_policy: "OPTIONAL" },
  },
  disclosure: { core_to_extension: ["display_name"], extension_to_core: [] },
  quota: {
    requests_per_minute: 60,
    requests_per_actor_per_minute: 5,
    requests_per_key_per_minute: 30,
  },
};

beforeAll(async () => {
  await prisma.extensionRegistry.create({
    data: { id: extensionId, ownerId: "fixture", status: "ACTIVE", approvedRevision: 1 },
  });
  await prisma.extensionRegistryRevision.create({
    data: { extensionId, revision: 1, status: "APPROVED", policy },
  });
  await prisma.extensionSubject.create({
    data: { id: actorId, extensionId, coreUserId: "fixture" },
  });
});

afterAll(async () => {
  await prisma.extensionConsentAudit.deleteMany({ where: { extensionId } });
  await prisma.extensionConsent.deleteMany({ where: { extensionId } });
  await prisma.extensionGrant.deleteMany({ where: { extensionId } });
  await prisma.extensionKey.deleteMany({ where: { extensionId } });
  await prisma.extensionSubject.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistryRevision.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistry.deleteMany({ where: { id: extensionId } });
});

describe("extension consent", () => {
  it("serializes edits, isolates directions, and withdraws all subject grants", async () => {
    const edit = () =>
      prisma.$transaction((tx) =>
        editExtensionConsent(tx, { ...key, expectedVersion: 0, fields: ["display_name"] }),
      );
    const results = await Promise.allSettled([edit(), edit()]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const row = await prisma.$transaction((tx) => assertExtensionConsent(tx, key));
    expect(row.fields).toEqual(["display_name"]);
    // An unchanged choice preserves the subject version and existing grants.
    await prisma.$transaction((tx) =>
      editExtensionConsent(tx, { ...key, expectedVersion: 1, fields: ["display_name"] }),
    );
    await prisma.extensionKey.create({
      data: {
        id: "key_" + extensionId,
        extensionId,
        revision: 1,
        credentialEpoch: 0,
        verifier: "fixture",
        displayPrefix: "fixture",
        restrictions: {},
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await prisma.extensionGrant.create({
      data: {
        digest: "grant_" + extensionId,
        extensionId,
        actorId,
        keyId: "key_" + extensionId,
        revision: 1,
        credentialEpoch: 0,
        roleId: "student",
        resourceId: "course",
        scopes: [],
        sessionId: "fixture",
        consentVersion: 1,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(
      await prisma.$transaction((tx) =>
        readExtensionConsent(tx, { ...key, direction: "extension_to_eduai" }),
      ),
    ).toBeNull();
    await prisma.$transaction(async (tx) => {
      const subject = await lockExtensionConsentSubject(tx, key);
      expect(subject.consentVersion).toBe(1);
      await withdrawExtensionConsent(tx, { ...key, expectedVersion: subject.consentVersion });
    });
    await expect(
      prisma.$transaction((tx) => assertExtensionConsent(tx, key)),
    ).rejects.toMatchObject({
      code: "disclosure_denied",
    });
    expect(
      (
        await prisma.extensionGrant.findUniqueOrThrow({
          where: { digest: "grant_" + extensionId },
        })
      ).revokedAt,
    ).not.toBeNull();
    const audits = await prisma.extensionConsentAudit.findMany({ where: { extensionId } });
    expect(audits.map((audit) => audit.action).toSorted()).toEqual(["edit", "withdraw"]);
    expect(JSON.stringify(audits)).not.toContain("display_name");
  });

  it("rejects fields outside the approved ceiling and rolls back changes", async () => {
    await expect(
      prisma.$transaction((tx) =>
        editExtensionConsent(tx, {
          ...key,
          direction: "extension_to_eduai",
          expectedVersion: 2,
          fields: ["display_name"],
        }),
      ),
    ).rejects.toMatchObject({ code: "disclosure_denied" });
    expect(
      (await prisma.extensionSubject.findUniqueOrThrow({ where: { id: actorId } })).consentVersion,
    ).toBe(2);
  });
});
