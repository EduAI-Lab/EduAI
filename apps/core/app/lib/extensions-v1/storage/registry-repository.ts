/** Transactional registry storage for the management service and its isolated fixtures. */
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";

export interface RegistryRevision {
  revision: number;
  status: string;
  policy: unknown;
  decidedBy: string | null;
  decidedAt: string | null;
}

export interface RegistryRecord {
  id: string;
  ownerId: string;
  clientReference?: string | null;
  status: string;
  version: number;
  approvedRevision: number | null;
  candidateRevision: number | null;
  revisions: RegistryRevision[];
}

export interface RegistryAudit {
  actorId: string;
  action: string;
  requestId: string;
  reason?: string;
}

/** Storage conflicts are safe to translate into management API errors. */
export class RegistryStorageError extends Error {
  constructor(public readonly code: "revision_conflict" | "not_found") {
    super(code);
  }
}

/** Mutations and their redacted audit events must commit together. */
export interface RegistryRepository {
  get(id: string): Promise<RegistryRecord | null>;
  getByClientReference(ownerId: string, clientReference: string): Promise<RegistryRecord | null>;
  list(): Promise<RegistryRecord[]>;
  create(record: RegistryRecord, audit: RegistryAudit): Promise<RegistryRecord>;
  update(
    id: string,
    expectedVersion: number,
    mutate: (record: RegistryRecord) => void,
    audit: RegistryAudit,
  ): Promise<RegistryRecord>;
}

// Only reason codes belong in the audit trail. Policy and request bodies may contain sensitive data.
function auditDetails(record: RegistryRecord, audit: RegistryAudit) {
  if (
    !/^[a-zA-Z0-9_.:-]{1,100}$/.test(audit.action) ||
    (audit.reason !== undefined && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(audit.reason))
  ) {
    throw new Error("invalid_audit_code");
  }
  return {
    category: "SECURITY" as const,
    actionCode: audit.action,
    actorUserId: audit.actorId,
    actorType: "USER",
    entityType: "EXTENSION_REGISTRY",
    entityId: record.id,
    requestId: audit.requestId,
    details: {
      // Lifecycle actions target the approved policy even during a pending edit.
      revision: ["suspend", "resume", "revoke"].includes(audit.action)
        ? record.approvedRevision
        : (record.candidateRevision ?? record.approvedRevision),
      reason: audit.reason,
    },
    ipAddress: null,
    userAgent: null,
  };
}

function validateChange(before: RegistryRecord, after: RegistryRecord) {
  if (
    before.id !== after.id ||
    before.ownerId !== after.ownerId ||
    before.clientReference !== after.clientReference
  )
    throw new Error("immutable_registry");
  for (const old of before.revisions) {
    const next = after.revisions.find((r) => r.revision === old.revision);
    if (!next || JSON.stringify(next.policy) !== JSON.stringify(old.policy))
      throw new Error("immutable_revision");
  }
}

const callbackList = z.object({ callback_urls: z.array(z.string()).optional() });
const uniqueConflict = z.object({ code: z.literal("P2002") });

function callbacks(policy: RegistryRevision["policy"]): string[] {
  const parsed = callbackList.safeParse(policy);
  if (!parsed.success) throw new Error("invalid_callback");
  const urls = parsed.data.callback_urls ?? [];
  if (new Set(urls).size !== urls.length) throw new Error("invalid_callback");
  return urls;
}

/** In-memory fixture with the same optimistic concurrency and audit boundary as the database. */
export function createMemoryRegistryRepository() {
  const records = new Map<string, RegistryRecord>();
  const events: ReturnType<typeof auditDetails>[] = [];
  const copy = <T>(value: T): T => structuredClone(value);
  const repository: RegistryRepository & { auditEvents: typeof events } = {
    auditEvents: events,
    async get(id) {
      return copy(records.get(id) ?? null);
    },
    async getByClientReference(ownerId, clientReference) {
      return copy(
        [...records.values()].find(
          (r) => r.ownerId === ownerId && r.clientReference === clientReference,
        ) ?? null,
      );
    },
    async list() {
      return copy([...records.values()]);
    },
    async create(record, audit) {
      if (
        record.clientReference &&
        [...records.values()].some(
          (r) => r.ownerId === record.ownerId && r.clientReference === record.clientReference,
        )
      )
        throw new RegistryStorageError("revision_conflict");
      if (records.has(record.id)) throw new RegistryStorageError("revision_conflict");
      record.revisions.forEach((r) => callbacks(r.policy));
      const event = auditDetails(record, audit);
      records.set(record.id, copy(record));
      events.push(copy(event));
      return copy(record);
    },
    async update(id, expectedVersion, mutate, audit) {
      const before = records.get(id);
      if (!before) throw new RegistryStorageError("not_found");
      if (before.version !== expectedVersion) throw new RegistryStorageError("revision_conflict");
      const after = copy(before);
      mutate(after);
      validateChange(before, after);
      after.version = before.version + 1;
      after.revisions.forEach((r) => callbacks(r.policy));
      const event = auditDetails(after, audit);
      records.set(id, copy(after));
      events.push(copy(event));
      return copy(after);
    },
  };
  return repository;
}

type StoredRegistry = Prisma.ExtensionRegistryGetPayload<{ include: { revisions: true } }>;

function fromStored(row: StoredRegistry): RegistryRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    clientReference: row.clientReference,
    status: row.status,
    version: row.version,
    approvedRevision: row.approvedRevision,
    candidateRevision: row.candidateRevision,
    revisions: row.revisions.map((r) => ({
      revision: r.revision,
      status: r.status,
      policy: r.policy,
      decidedBy: r.decidedBy,
      decidedAt: r.decidedAt?.toISOString() ?? null,
    })),
  };
}

async function writeRevision(tx: Prisma.TransactionClient, id: string, revision: RegistryRevision) {
  await tx.extensionRegistryRevision.create({
    data: {
      extensionId: id,
      revision: revision.revision,
      status: revision.status,
      policy: revision.policy as Prisma.InputJsonValue,
      decidedBy: revision.decidedBy,
      decidedAt: revision.decidedAt ? new Date(revision.decidedAt) : null,
      callbacks: { create: callbacks(revision.policy).map((url) => ({ url })) },
    },
  });
}

/** Prisma implementation. The version fence and audit insert share a database transaction. */
export function createPrismaRegistryRepository(prisma: PrismaClient): RegistryRepository {
  return {
    async get(id) {
      const row = await prisma.extensionRegistry.findUnique({
        where: { id },
        include: { revisions: { orderBy: { revision: "asc" } } },
      });
      return row ? fromStored(row) : null;
    },
    async getByClientReference(ownerId, clientReference) {
      const row = await prisma.extensionRegistry.findUnique({
        where: { ownerId_clientReference: { ownerId, clientReference } },
        include: { revisions: { orderBy: { revision: "asc" } } },
      });
      return row ? fromStored(row) : null;
    },
    async list() {
      const rows = await prisma.extensionRegistry.findMany({
        include: { revisions: { orderBy: { revision: "asc" } } },
      });
      return rows.map(fromStored);
    },
    async create(record, audit) {
      try {
        return await prisma.$transaction(async (tx) => {
          await tx.extensionRegistry.create({
            data: {
              id: record.id,
              ownerId: record.ownerId,
              clientReference: record.clientReference,
              status: record.status,
              version: record.version,
              approvedRevision: record.approvedRevision,
              candidateRevision: record.candidateRevision,
            },
          });
          for (const revision of record.revisions) await writeRevision(tx, record.id, revision);
          await tx.auditLog.create({ data: auditDetails(record, audit) });
          return record;
        });
      } catch (error) {
        if (uniqueConflict.safeParse(error).success)
          throw new RegistryStorageError("revision_conflict");
        throw error;
      }
    },
    async update(id, expectedVersion, mutate, audit) {
      return prisma.$transaction(async (tx) => {
        // The conditional write locks the registry before reading its revision history.
        const fence = await tx.extensionRegistry.updateMany({
          where: { id, version: expectedVersion },
          data: { version: { increment: 1 } },
        });
        if (!fence.count) {
          const exists = await tx.extensionRegistry.findUnique({
            where: { id },
            select: { id: true },
          });
          throw new RegistryStorageError(exists ? "revision_conflict" : "not_found");
        }
        const row = await tx.extensionRegistry.findUniqueOrThrow({
          where: { id },
          include: { revisions: { orderBy: { revision: "asc" } } },
        });
        const before = fromStored(row);
        const after = structuredClone(before);
        mutate(after);
        validateChange(before, after);
        after.version = expectedVersion + 1;
        await tx.extensionRegistry.update({
          where: { id },
          data: {
            // A suspension invalidates issued keys even if this approval resumes later.
            credentialEpoch:
              audit.action === "suspend" || audit.action === "revoke"
                ? { increment: 1 }
                : undefined,
            status: after.status,
            approvedRevision: after.approvedRevision,
            candidateRevision: after.candidateRevision,
            version: after.version,
          },
        });
        for (const revision of after.revisions) {
          if (!before.revisions.some((r) => r.revision === revision.revision)) {
            await writeRevision(tx, id, revision);
          } else {
            await tx.extensionRegistryRevision.update({
              where: { extensionId_revision: { extensionId: id, revision: revision.revision } },
              data: {
                status: revision.status,
                decidedBy: revision.decidedBy,
                decidedAt: revision.decidedAt ? new Date(revision.decidedAt) : null,
              },
            });
          }
        }
        await tx.auditLog.create({ data: auditDetails(after, audit) });
        return after;
      });
    },
  };
}
