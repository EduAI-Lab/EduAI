/** Protect scoped pseudonyms and the live two-session linking boundary. */
import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  beginSubjectLink,
  linkSubjects,
  resolveCoreSubject,
  resolveExternalSubject,
} from "~/lib/extensions-v1/subjects.server";

vi.mock("~/lib/extensions-v1/keys.server", () => ({
  currentKey: async () => ({
    extension_id: "ext",
    revision: 1,
    credential_epoch: 1,
    resource_ids: ["resource"],
    scopes: ["scope"],
  }),
}));
vi.mock("~/lib/extensions-v1/registry/policy", () => ({
  validatePolicy: () => ({
    login_mode: "BOTH",
    identity_policy: "OPTIONAL",
    issuer: "https://issuer.example",
    roles: {
      student: { identity_policy: "OPTIONAL", resource_ids: ["resource"], scopes: ["scope"] },
    },
  }),
}));

type Row = {
  id: string;
  extensionId: string;
  issuer: string | null;
  externalRef: string | null;
  coreUserId: string | null;
  blocked: boolean;
  consentVersion: number;
};
type Proof = {
  digest: string;
  extensionId: string;
  kind: string;
  data: { binding: string };
  expiresAt: Date;
  consumedAt: Date | null;
};

function fixture() {
  const rows: Row[] = [];
  const proofs: Proof[] = [];
  const revoke = vi.fn(async () => ({ count: 1 }));
  const find = (where: Partial<Row>) =>
    rows.find((row) =>
      Object.entries(where).every(([key, value]) => row[key as keyof Row] === value),
    );
  const now = new Date();
  const session = { userId: "user", createdAt: now };
  const grant = {
    extensionId: "ext",
    actorId: "",
    keyId: "key",
    roleId: "student",
    resourceId: "resource",
    scopes: ["scope"],
    revision: 1,
    credentialEpoch: 1,
    consentVersion: 0,
    sourceSession: "source",
    revokedAt: null,
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
  };
  const tx = {
    $queryRaw: async () => [{ id: "locked" }],
    session: { findFirst: async () => session },
    extensionRegistryRevision: {
      findUnique: async () => ({
        status: "APPROVED",
        policy: {
          login_mode: "BOTH",
          identity_policy: "OPTIONAL",
          roles: {
            student: { identity_policy: "OPTIONAL", resource_ids: ["resource"], scopes: ["scope"] },
          },
          issuer: "https://issuer.example",
        },
      }),
    },
    extensionSubject: {
      upsert: async ({
        where,
        create,
      }: {
        where: {
          extensionId_issuer_externalRef?: Partial<Row>;
          extensionId_coreUserId?: Partial<Row>;
        };
        create: Partial<Row>;
      }) => {
        const existing = find(
          (where.extensionId_issuer_externalRef ?? where.extensionId_coreUserId)!,
        );
        if (existing) return existing;
        const row = {
          coreUserId: null,
          issuer: null,
          externalRef: null,
          blocked: false,
          consentVersion: 0,
          ...create,
        } as Row;
        rows.push(row);
        return row;
      },
      findUnique: async ({
        where,
      }: {
        where: { extensionId_coreUserId?: Partial<Row>; id?: string };
      }) => find(where.extensionId_coreUserId ?? { id: where.id }) ?? null,
      findFirst: async ({ where }: { where: Partial<Row> }) => find(where) ?? null,
      delete: async ({ where }: { where: { id: string } }) => {
        rows.splice(
          rows.findIndex((row) => row.id === where.id),
          1,
        );
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
        Object.assign(
          rows.find((row) => row.id === where.id)!,
          data,
        ),
    },
    extensionGrant: { updateMany: revoke, findUnique: async () => grant },
    extensionProof: {
      create: async ({ data }: { data: Proof }) => {
        proofs.push({ ...data, consumedAt: null });
      },
      findUnique: async ({ where }: { where: { digest: string } }) =>
        proofs.find((proof) => proof.digest === where.digest) ?? null,
      updateMany: async ({
        where,
        data,
      }: {
        where: { digest: string };
        data: { consumedAt: Date };
      }) => {
        const proof = proofs.find((p) => p.digest === where.digest && !p.consumedAt);
        if (!proof) return { count: 0 };
        proof.consumedAt = data.consumedAt;
        return { count: 1 };
      },
    },
  } as unknown as Prisma.TransactionClient;
  const db = {
    $transaction: async (
      fn: (tx: Prisma.TransactionClient) => Promise<{ linked: boolean; reauthenticate: boolean }>,
    ) => fn(tx),
  } as unknown as PrismaClient;
  return { tx, db, rows, revoke, grant, session };
}

const external = { extensionId: "ext", issuer: "https://issuer.example", externalRef: "opaque" };
const link = { extensionId: "ext", coreSessionId: "session", externalGrantDigest: "a".repeat(64) };

describe("extension subjects", () => {
  it("keeps pseudonyms stable within an extension and distinct across extensions", async () => {
    const { tx } = fixture();
    const first = await resolveExternalSubject(tx, external);
    expect((await resolveExternalSubject(tx, external)).id).toBe(first.id);
    expect((await resolveExternalSubject(tx, { ...external, extensionId: "other" })).id).not.toBe(
      first.id,
    );
  });

  it("preserves the external pseudonym, revokes grants and rejects proof replay", async () => {
    const { tx, db, grant, revoke } = fixture();
    const subject = await resolveExternalSubject(tx, external);
    grant.actorId = subject.id;
    await resolveCoreSubject(tx, { extensionId: "ext", coreUserId: "user" });
    const { proof } = await beginSubjectLink(tx, link);
    await expect(linkSubjects(db, { ...link, proof, confirm: true })).resolves.toEqual({
      linked: true,
      reauthenticate: true,
    });
    expect((await resolveCoreSubject(tx, { extensionId: "ext", coreUserId: "user" })).id).toBe(
      subject.id,
    );
    expect(revoke).toHaveBeenCalledOnce();
    await expect(linkSubjects(db, { ...link, proof, confirm: true })).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });

  it("rejects stale sessions and blocked identities", async () => {
    const { tx, grant, session, rows } = fixture();
    grant.actorId = (await resolveExternalSubject(tx, external)).id;
    session.createdAt = new Date(0);
    await expect(beginSubjectLink(tx, link)).rejects.toMatchObject({ code: "invalid_grant" });
    session.createdAt = new Date();
    rows[0].blocked = true;
    await expect(beginSubjectLink(tx, link)).rejects.toMatchObject({ code: "invalid_grant" });
    await expect(resolveExternalSubject(tx, external)).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });
});
