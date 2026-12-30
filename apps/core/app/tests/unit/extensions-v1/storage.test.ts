/** Protect atomic audit, immutable review snapshots and tenant-scoped retry behavior. */
import { describe, expect, it } from "vitest";
import {
  createMemoryRegistryRepository,
  type RegistryRecord,
} from "~/lib/extensions-v1/storage/registry-repository";
import {
  compareMigration,
  type MigrationManifest,
} from "~/lib/extensions-v1/storage/migration-preview";

const record: RegistryRecord = {
  id: "ext_demo",
  ownerId: "owner",
  clientReference: "request",
  status: "DRAFT",
  version: 1,
  approvedRevision: null,
  candidateRevision: 1,
  revisions: [
    {
      revision: 1,
      status: "DRAFT",
      policy: { callback_urls: ["https://demo.example/callback"] },
      decidedBy: null,
      decidedAt: null,
    },
  ],
};
const audit = { actorId: "owner", action: "registry.create", requestId: "req_demo" };

describe("registry storage", () => {
  it("isolates retry references by owner and rejects duplicates", async () => {
    const repo = createMemoryRegistryRepository();
    await repo.create(record, audit);
    await expect(repo.create({ ...record, id: "ext_other" }, audit)).rejects.toThrow(
      "revision_conflict",
    );
    await repo.create({ ...record, id: "ext_other", ownerId: "other" }, audit);
    expect((await repo.getByClientReference("other", "request"))?.id).toBe("ext_other");
    expect(repo.auditEvents).toHaveLength(2);
  });

  it("fences stale writers and rolls back mutations when audit fails", async () => {
    const repo = createMemoryRegistryRepository();
    await repo.create(record, audit);
    await expect(
      repo.update(
        record.id,
        1,
        (r) => {
          r.status = "PENDING";
        },
        { ...audit, reason: "unsafe text" },
      ),
    ).rejects.toThrow("invalid_audit_code");
    expect((await repo.get(record.id))?.version).toBe(1);
    await repo.update(
      record.id,
      1,
      (r) => {
        r.status = "PENDING";
      },
      audit,
    );
    await expect(repo.update(record.id, 1, () => {}, audit)).rejects.toThrow("revision_conflict");
    expect(repo.auditEvents).toHaveLength(2);
    expect(repo.auditEvents[1]).toMatchObject({
      ipAddress: null,
      userAgent: null,
      actorUserId: "owner",
    });
  });

  it("preserves reviewed policies and rejects duplicate callbacks", async () => {
    const repo = createMemoryRegistryRepository();
    await repo.create(record, audit);
    await expect(
      repo.update(
        record.id,
        1,
        (r) => {
          r.revisions[0].policy = {};
        },
        audit,
      ),
    ).rejects.toThrow("immutable_revision");
    await expect(
      repo.update(
        record.id,
        1,
        (r) => {
          r.revisions.push({
            ...r.revisions[0],
            revision: 2,
            policy: { callback_urls: ["x", "x"] },
          });
        },
        audit,
      ),
    ).rejects.toThrow("invalid_callback");
    expect((await repo.get(record.id))?.revisions).toHaveLength(1);
  });
});

describe("read-only migration comparison", () => {
  const manifest: MigrationManifest = {
    consumer: "demo",
    mode: "dry_run",
    app_url: "https://demo.example",
    callback_urls: [],
    login_mode: "EDUAI",
    identity_policy: "OPTIONAL",
    resource_id: "course_demo",
    mappings: [
      { source_enrollment: "STUDENT", role_id: "student", scopes: ["completion:execute"] },
    ],
  };
  const snapshot = {
    revision: "demo/r1",
    resourceId: "course_demo",
    complete: true,
    cases: [
      {
        case: "learner",
        operation: "completion:execute",
        before: "allow" as const,
        after: "allow" as const,
      },
    ],
  };
  it("blocks unknown baselines, gains and disclosure changes", () => {
    expect(compareMigration(manifest, { ...snapshot, complete: false })).toMatchObject({
      reason: "unknown_baseline",
    });
    expect(
      compareMigration(manifest, {
        ...snapshot,
        cases: [{ ...snapshot.cases[0], before: "deny" }],
      }),
    ).toMatchObject({ reason: "unapproved_gain" });
    expect(
      compareMigration(manifest, {
        ...snapshot,
        cases: [{ ...snapshot.cases[0], disclosureChanged: true }],
      }),
    ).toMatchObject({ reason: "disclosure_change" });
    expect(compareMigration(manifest, snapshot)).toMatchObject({ decision: "reviewable" });
  });
});
