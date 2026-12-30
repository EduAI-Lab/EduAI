/** Protect the internal login boundary and grant invalidation rules. */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGrant,
  validateGrant,
  verifyChallenge,
  exchangeAuthorization,
} from "~/lib/extensions-v1/login.server";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";

const mocks = vi.hoisted(() => ({
  resolveExtensionAssignment: vi.fn(async () => ({ id: "binding", version: 1 })),
  currentKey: vi.fn(),
  verifyKey: vi.fn(),
}));
vi.mock("~/lib/prisma.server", () => ({ default: {} }));
vi.mock("~/lib/auth/server", () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock("~/lib/extensions-v1/assignment.server", () => mocks);
vi.mock("~/lib/extensions-v1/keys.server", () => mocks);
vi.mock("~/lib/extensions-v1/subjects.server", () => ({ resolveCoreSubject: vi.fn() }));
vi.mock("~/lib/extensions-v1/registry/policy", () => ({
  validatePolicy: (policy: RegistryPolicy) => policy,
  matchesRegisteredUrl: (value: string, urls: string[]) => urls.includes(value),
}));

const hash = (value: string) =>
  createHash("sha256").update("extension-login-v1\0").update(value).digest("hex");
const verifier = "a".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const grant = {
  extensionId: "ext",
  actorId: "subject",
  keyId: "key",
  revision: 1,
  credentialEpoch: 2,
  consentVersion: 3,
  roleId: "student",
  resourceId: "course",
  scopes: ["completion:execute"],
  sessionId: "session",
};
const key = {
  extension_id: "ext",
  key_id: "key",
  revision: 1,
  credential_epoch: 2,
  scopes: ["completion:execute"],
  resource_ids: ["course"],
};
const guard = vi.fn(async () => true);
function transactionDb(tx: Prisma.TransactionClient): PrismaClient {
  // The fixture implements only the transaction operations exercised by these tests.
  const $transaction = async <T>(
    fn: (client: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> => fn(tx);
  return { $transaction } as PrismaClient;
}

describe("extension login and grants", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentKey.mockResolvedValue(key);
    mocks.verifyKey.mockResolvedValue(key);
  });

  it("accepts only valid S256 verifier and challenge pairs", () => {
    expect(verifyChallenge(verifier, challenge)).toBe(true);
    expect(verifyChallenge("b".repeat(43), challenge)).toBe(false);
    expect(verifyChallenge("short", challenge)).toBe(false);
    expect(verifyChallenge(verifier, "plain")).toBe(false);
  });

  it("stores only a digest and requires a live subject and Core session", async () => {
    const create = vi.fn();
    const tx = {
      extensionSubject: {
        findFirst: vi.fn().mockResolvedValue({ coreUserId: "user", consentVersion: 3 }),
      },
      session: { findFirst: vi.fn().mockResolvedValue({ id: "session" }) },
      extensionGrant: { create },
    };
    const result = await createGrant(tx as unknown as Prisma.TransactionClient, grant, guard);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        digest: hash(result.token),
        assignmentId: "binding",
        assignmentVersion: 1,
      }),
    });
    expect(JSON.stringify(create.mock.calls)).not.toContain(result.token);
    tx.session.findFirst.mockResolvedValue(null);
    await expect(
      createGrant(tx as unknown as Prisma.TransactionClient, grant, guard),
    ).rejects.toThrow("invalid_grant");
  });

  it("rejects revoked keys, changed consent, foreign keys and expired sessions on use", async () => {
    const row = {
      ...grant,
      assignmentId: "binding",
      assignmentVersion: 1,
      expiresAt: new Date(Date.now() + 10000),
      revokedAt: null,
    };
    const tx = {
      extensionGrant: { findUnique: vi.fn().mockResolvedValue(row) },
      extensionSubject: {
        findFirst: vi.fn().mockResolvedValue({ coreUserId: "user", consentVersion: 3 }),
      },
      session: { findFirst: vi.fn().mockResolvedValue({ id: "session" }) },
    };
    const db = transactionDb(tx as unknown as Prisma.TransactionClient);
    const token = "x".repeat(43);
    expect(await validateGrant(token, "key", guard, db)).toEqual(row);
    mocks.resolveExtensionAssignment.mockResolvedValueOnce({ id: "replacement", version: 1 });
    expect(await validateGrant(token, "key", guard, db)).toBeNull();
    mocks.resolveExtensionAssignment.mockResolvedValueOnce({ id: "binding", version: 2 });
    expect(await validateGrant(token, "key", guard, db)).toBeNull();
    expect(await validateGrant(token, "other", guard, db)).toBeNull();
    mocks.currentKey.mockResolvedValueOnce(null);
    expect(await validateGrant(token, "key", guard, db)).toBeNull();
    tx.extensionSubject.findFirst.mockResolvedValueOnce({ coreUserId: "user", consentVersion: 4 });
    expect(await validateGrant(token, "key", guard, db)).toBeNull();
    tx.session.findFirst.mockResolvedValueOnce(null);
    expect(await validateGrant(token, "key", guard, db)).toBeNull();
  });

  it("rejects consumed codes and invalid client credentials", async () => {
    const code = "x".repeat(43);
    const tx = {
      extensionProof: {
        findUnique: vi.fn().mockResolvedValue({
          digest: hash(code),
          kind: "code",
          consumedAt: new Date(),
          expiresAt: new Date(Date.now() + 10000),
        }),
      },
    };
    const db = transactionDb(tx as unknown as Prisma.TransactionClient);
    const input = {
      keyId: "key",
      secret: "secret",
      code,
      redirectUri: "https://example.org/callback",
      verifier,
    };
    await expect(exchangeAuthorization(input, guard, db)).rejects.toThrow("invalid_grant");
    mocks.verifyKey.mockResolvedValueOnce(null);
    await expect(exchangeAuthorization(input, guard, db)).rejects.toThrow("invalid_client");
  });
});
