// @vitest-environment node
/** Assignment tests protect tenant, revision, resource and live Core access boundaries. */
import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizeExtensionLogin,
  grantExtensionAssignment,
  revokeExtensionAssignment,
  selectExtensionRole,
  switchExtensionRole,
} from "~/lib/extensions-v1/authorization.server";
import { resolveExtensionAssignment } from "~/lib/extensions-v1/assignment.server";
import type { LoginAuthorization } from "~/lib/extensions-v1/access.server";
import { validatePolicy } from "~/lib/extensions-v1/registry/policy";

const mocks = vi.hoisted(() => ({ gate: vi.fn(), validate: vi.fn(), create: vi.fn() }));
vi.mock("~/lib/auth/course-access.server", () => ({ resolveCourseAccessGate: mocks.gate }));
vi.mock("~/lib/extensions-v1/login.server", () => ({
  createGrant: mocks.create,
  validateGrantInTx: mocks.validate,
  LoginError: class extends Error {},
}));

const scopes = ["completion:execute"];
const policy = {
  name: "Demo",
  app_url: "https://demo.org",
  allowed_origins: ["https://demo.org"],
  callback_urls: [],
  logout_urls: [],
  login_mode: "BOTH",
  identity_policy: "OPTIONAL",
  issuer: "https://demo.org",
  audience: "demo",
  verifier: "demo",
  scopes,
  resource_ids: ["course", "external:sandbox"],
  roles: {
    student: { identity_policy: "OPTIONAL", scopes, resource_ids: ["course", "external:sandbox"] },
    admin: { identity_policy: "REQUIRED", privileged: true, scopes, resource_ids: ["course"] },
  },
  quota: {
    requests_per_minute: 5,
    requests_per_actor_per_minute: 2,
    requests_per_key_per_minute: 3,
  },
};
const app = { id: "app", status: "ACTIVE", approvedRevision: 1, credentialEpoch: 0 };
const subject = {
  id: "actor",
  extensionId: "app",
  coreUserId: "user",
  consentVersion: 0,
  blocked: false,
};
const assignment = {
  id: "as",
  extensionId: "app",
  actorId: "actor",
  roleId: "student",
  resourceId: "course",
  revision: 1,
  type: "REGISTRAR",
  version: 1,
  startsAt: new Date(0),
  expiresAt: null,
  revokedAt: null,
};
const user = {
  id: "user",
  role: "STUDENT",
  authorizedUnits: [],
  isActive: true,
  isTestStudent: false,
};
function fixture() {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "app" }]),
    extensionRegistry: { findUnique: vi.fn().mockResolvedValue(app) },
    extensionRegistryRevision: {
      findUnique: vi.fn().mockResolvedValue({ status: "APPROVED", policy }),
    },
    extensionSubject: {
      findFirst: vi.fn().mockResolvedValue(subject),
      findUnique: vi.fn().mockResolvedValue(subject),
      update: vi.fn(),
    },
    extensionAssignment: {
      findFirst: vi.fn().mockResolvedValue(assignment),
      findMany: vi.fn().mockResolvedValue([assignment]),
      create: vi.fn().mockResolvedValue(assignment),
      update: vi.fn(),
    },
    extensionGrant: { updateMany: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn().mockResolvedValue(user) },
    auditLog: { create: vi.fn() },
  };
  return { tx, db: tx as never as Prisma.TransactionClient };
}
const facts = {
  extensionId: "app",
  actorId: "actor",
  roleId: "student",
  resourceId: "course",
  scopes,
  revision: 1,
  credentialEpoch: 0,
  provider: "EDUAI",
  accountId: "user",
  currentConsentVersion: 0,
  policy,
} as never as Parameters<LoginAuthorization>[1];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.gate.mockResolvedValue({
    course: { isPublished: true },
    access: { level: "student", rank: 0 },
  });
});

describe("live extension assignments", () => {
  it("requires the configured live Core permissions even for external resources", async () => {
    const { tx, db } = fixture();
    const restricted = {
      ...policy,
      roles: {
        ...policy.roles,
        student: {
          ...policy.roles.student,
          core_permissions: ["developer"],
        },
      },
    };
    const request = {
      ...facts,
      resourceId: "external:sandbox",
      policy: validatePolicy(restricted),
    } satisfies Parameters<LoginAuthorization>[1];
    tx.extensionAssignment.findFirst.mockResolvedValue({
      ...assignment,
      resourceId: "external:sandbox",
    });
    tx.user.findUnique.mockResolvedValue({
      ...user,
      emailVerified: true,
      hasDeveloperAccess: true,
      isTemporaryTestUser: false,
    });
    expect(await authorizeExtensionLogin(db, request)).toBe(true);
    for (const change of [
      { hasDeveloperAccess: false },
      { isActive: false },
      { isTestStudent: true },
      { isTemporaryTestUser: true },
      { emailVerified: false },
    ]) {
      tx.user.findUnique.mockResolvedValue({
        ...user,
        emailVerified: true,
        hasDeveloperAccess: true,
        isTemporaryTestUser: false,
        ...change,
      });
      expect(await authorizeExtensionLogin(db, request)).toBe(false);
    }
    expect(mocks.gate).not.toHaveBeenCalled();
    tx.extensionSubject.findFirst.mockResolvedValue({ ...subject, coreUserId: null });
    expect(await authorizeExtensionLogin(db, { ...request, accountId: null })).toBe(false);
  });

  it("requires every configured Core permission without inferring it from role names", async () => {
    const { tx, db } = fixture();
    const restricted = {
      ...policy,
      roles: {
        ...policy.roles,
        student: {
          ...policy.roles.student,
          core_permissions: ["developer", "admin"],
        },
      },
    };
    const request = {
      ...facts,
      resourceId: "external:sandbox",
      policy: validatePolicy(restricted),
    } satisfies Parameters<LoginAuthorization>[1];
    tx.extensionAssignment.findFirst.mockResolvedValue({
      ...assignment,
      resourceId: "external:sandbox",
    });
    tx.user.findUnique.mockResolvedValue({
      ...user,
      emailVerified: true,
      hasDeveloperAccess: true,
      isTemporaryTestUser: false,
    });
    expect(await authorizeExtensionLogin(db, request)).toBe(false);
    tx.user.findUnique.mockResolvedValue({
      ...user,
      role: "ADMIN",
      emailVerified: true,
      hasDeveloperAccess: true,
      isTemporaryTestUser: false,
    });
    expect(await authorizeExtensionLogin(db, request)).toBe(true);
  });
  it("limits lookup to the approved revision, registrar type and validity window", async () => {
    const { tx, db } = fixture();
    expect(await resolveExtensionAssignment(db, "app", "actor", "student", "course")).toEqual(
      assignment,
    );
    expect(tx.extensionAssignment.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        extensionId: "app",
        actorId: "actor",
        roleId: "student",
        resourceId: "course",
        revision: 1,
        type: "REGISTRAR",
        revokedAt: null,
        startsAt: { lte: expect.any(Date) },
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      }),
    });
    tx.extensionRegistry.findUnique.mockResolvedValue({ ...app, status: "SUSPENDED" });
    expect(await resolveExtensionAssignment(db, "app", "actor", "student", "course")).toBeNull();
  });

  it("rechecks publication, enrollment, account status and version for linked users", async () => {
    const { tx, db } = fixture();
    expect(await authorizeExtensionLogin(db, facts)).toBe(true);
    mocks.gate.mockResolvedValue({
      course: { isPublished: false },
      access: { level: "student", rank: 0 },
    });
    expect(await authorizeExtensionLogin(db, facts)).toBe(false);
    mocks.gate.mockResolvedValue({ course: null, access: null });
    expect(await authorizeExtensionLogin(db, facts)).toBe(false);
    tx.user.findUnique.mockResolvedValue({ ...user, isActive: false });
    expect(await authorizeExtensionLogin(db, facts)).toBe(false);
    tx.extensionSubject.findFirst.mockResolvedValue({ ...subject, consentVersion: 1 });
    expect(await authorizeExtensionLogin(db, facts)).toBe(false);
  });

  it("isolates external resources from Core courses and denies unlinked course access", async () => {
    const { tx, db } = fixture();
    const externalSubject = { ...subject, coreUserId: null };
    tx.extensionSubject.findFirst.mockResolvedValue(externalSubject);
    tx.extensionAssignment.findFirst.mockResolvedValue({
      ...assignment,
      resourceId: "external:sandbox",
    });
    expect(await authorizeExtensionLogin(db, { ...facts, accountId: null })).toBe(false);
    expect(
      await authorizeExtensionLogin(db, {
        ...facts,
        accountId: null,
        resourceId: "external:sandbox",
      }),
    ).toBe(true);
    expect(mocks.gate).not.toHaveBeenCalled();
    tx.extensionAssignment.findFirst.mockResolvedValue(null);
    expect(
      await authorizeExtensionLogin(db, {
        ...facts,
        accountId: null,
        resourceId: "external:sandbox",
      }),
    ).toBe(false);
  });

  it("rejects stale approval and privileged unlinked identities", async () => {
    const { tx, db } = fixture();
    expect(await authorizeExtensionLogin(db, { ...facts, revision: 2 })).toBe(false);
    tx.extensionSubject.findFirst.mockResolvedValue({ ...subject, coreUserId: null });
    tx.extensionAssignment.findFirst.mockResolvedValue({ ...assignment, roleId: "admin" });
    expect(await authorizeExtensionLogin(db, { ...facts, roleId: "admin", accountId: null })).toBe(
      false,
    );
  });

  it("requires registrar authority and rejects duplicate assignments", async () => {
    const { db } = fixture();
    const input = { subject_ref: "actor", role_id: "student", resource_id: "course" };
    await expect(
      grantExtensionAssignment(db, "app", input, { id: "u", registrar: false, requestId: "r" }),
    ).rejects.toMatchObject({ code: "access_denied" });
    await expect(
      grantExtensionAssignment(db, "app", input, { id: "u", registrar: true, requestId: "r" }),
    ).rejects.toMatchObject({ code: "assignment_exists" });
  });

  it("withdrawal fences existing grants in the same transaction", async () => {
    const { tx, db } = fixture();
    await revokeExtensionAssignment(db, "app", "as", { id: "u", registrar: true, requestId: "r" });
    expect(tx.extensionAssignment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "as" },
        data: expect.objectContaining({ version: { increment: 1 } }),
      }),
    );
    expect(tx.extensionGrant.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { extensionId: "app", actorId: "actor", revokedAt: null },
      }),
    );
  });

  it("requires explicit selection for multiple eligible roles", async () => {
    const { tx, db } = fixture();
    tx.extensionAssignment.findMany.mockResolvedValue([
      assignment,
      { ...assignment, roleId: "admin" },
    ]);
    expect(
      await selectExtensionRole(db, { extensionId: "app", actorId: "actor", resourceId: "course" }),
    ).toEqual({ roles: ["admin", "student"], role_id: null });
    await expect(
      selectExtensionRole(db, {
        extensionId: "app",
        actorId: "actor",
        resourceId: "course",
        roleId: "other",
      }),
    ).rejects.toMatchObject({ code: "role_denied" });
  });
});

describe("role switching", () => {
  it("keeps the resource fixed and narrows scopes to the selected role", async () => {
    const { tx, db } = fixture();
    const grant = {
      extensionId: "app",
      actorId: "actor",
      keyId: "key",
      resourceId: "course",
      roleId: "admin",
      revision: 1,
      credentialEpoch: 0,
      consentVersion: 0,
      scopes: ["completion:execute", "openapi:read"],
      sessionId: "session",
      sourceSession: null,
      digest: "old",
    };
    mocks.validate.mockResolvedValue(grant);
    mocks.create.mockResolvedValue({ token: "new" });
    const proof = vi.fn().mockResolvedValue(undefined);
    await expect(switchExtensionRole(db, "old", "key", "student", "other", proof)).rejects.toThrow(
      "role_denied",
    );
    expect(proof).not.toHaveBeenCalled();
    expect(await switchExtensionRole(db, "old", "key", "student", "course", proof)).toEqual({
      token: "new",
      role_id: "student",
    });
    expect(mocks.create).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        resourceId: "course",
        roleId: "student",
        scopes: ["completion:execute"],
      }),
      expect.any(Function),
    );
    expect(tx.extensionGrant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { digest: "old" },
      }),
    );
  });

  it("never issues or revokes a grant when fresh proof fails", async () => {
    const { tx, db } = fixture();
    mocks.validate.mockResolvedValue({
      extensionId: "app",
      actorId: "actor",
      resourceId: "course",
      scopes,
    });
    const proof = vi.fn().mockRejectedValue(new Error("proof_denied"));
    await expect(switchExtensionRole(db, "old", "key", "student", "course", proof)).rejects.toThrow(
      "proof_denied",
    );
    expect(mocks.create).not.toHaveBeenCalled();
    expect(tx.extensionGrant.update).not.toHaveBeenCalled();
  });
});
