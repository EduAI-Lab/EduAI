/** Registry lifecycle fixtures protect ownership, review isolation and emergency fencing. */
import { describe, expect, it } from "vitest";
import { createMemoryRegistryRepository } from "~/lib/extensions-v1/storage/registry-repository";
import { createRegistryService } from "~/lib/extensions-v1/registry/service";
import { validatePolicy } from "~/lib/extensions-v1/registry/policy";

const policy = {
  name: "Demo Learning",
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
const owner = { id: "owner", registrar: false, requestId: "req_1" };
const registrar = { id: "registrar", registrar: true, requestId: "req_2" };
const stranger = { id: "stranger", registrar: false, requestId: "req_3" };
const origins = policy.allowed_origins;

function fixture() {
  const repo = createMemoryRegistryRepository();
  const service = createRegistryService(
    repo,
    () => "ext_demo",
    () => new Date("2027-01-01T00:00:00Z"),
  );
  return { repo, service };
}

describe("registry policy validation", () => {
  it("rejects wildcard, encoded traversal, foreign origins and query variations", () => {
    for (const url of [
      "https://*.example.org/callback",
      "https://demo.example.org/%2e%2e/callback",
      "https://demo.example.org/../callback",
      "https://evil.example/callback",
      "https://demo.example.org:444/callback",
      "https://demo.example.org/callback?next=evil",
      "https://user@demo.example.org/callback",
      "https://demo.example.org/callback#x",
    ]) {
      expect(() => validatePolicy({ ...policy, callback_urls: [url] })).toThrow("invalid_callback");
    }
    expect(() => validatePolicy({ ...policy, login_mode: "BOTH" })).toThrow("invalid_policy");
    expect(() => validatePolicy({ ...policy, scopes: ["unknown"] })).toThrow("invalid_policy");
  });
});

describe("registry lifecycle", () => {
  it("preserves omitted expiry and clears it only on an explicit null draft edit", async () => {
    const { service } = fixture();
    const expiry = "2028-01-01T00:00:00.000Z";
    await service.create({ ...policy, expires_at: expiry }, registrar, owner.id);
    await service.transition("ext_demo", "submit", { revision: 1, version: 1 }, owner);
    await service.transition(
      "ext_demo",
      "approve",
      { revision: 1, version: 2, verified_origins: origins },
      registrar,
    );
    await service.edit("ext_demo", { name: "Updated" }, 1, owner);
    expect((await service.get("ext_demo", owner)).policy?.expires_at).toBe(expiry);
    await service.edit("ext_demo", { expires_at: null }, 2, owner);
    expect((await service.get("ext_demo", owner)).policy?.expires_at).toBeUndefined();
    expect((await service.approvedPolicy("ext_demo"))?.expires_at).toBe(expiry);
    await expect(
      service.edit("ext_demo", { expires_at: "invalid" }, 3, owner),
    ).rejects.toMatchObject({
      code: "invalid_policy",
    });
  });

  it("deduplicates draft references and rejects conflicting retries", async () => {
    const { service, repo } = fixture();
    const first = await service.create(policy, registrar, owner.id, "client_1");
    const retry = await service.create(policy, registrar, owner.id, "client_1");
    expect(retry.id).toBe(first.id);
    await expect(
      service.create({ ...policy, name: "Different" }, registrar, owner.id, "client_1"),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    await expect(service.create(policy, owner)).rejects.toMatchObject({ code: "access_denied" });
    expect(repo.auditEvents).toHaveLength(1);
  });

  it("accepts JSONB key reordering on a draft retry", async () => {
    const repo = createMemoryRegistryRepository();
    const lookup = repo.getByClientReference.bind(repo);
    repo.getByClientReference = async (ownerId, reference) => {
      const record = await lookup(ownerId, reference);
      if (record) {
        const original = record.revisions[0].policy as object;
        record.revisions[0].policy = Object.fromEntries(Object.entries(original).reverse());
      }
      return record;
    };
    const service = createRegistryService(repo, () => "ext_demo");
    const first = await service.create(policy, registrar, owner.id, "client_1");
    expect((await service.create(policy, registrar, owner.id, "client_1")).id).toBe(first.id);
  });
  it("hides foreign records and denies forged decisions", async () => {
    const { service, repo } = fixture();
    await service.create(policy, registrar, owner.id);
    await expect(service.get("ext_demo", stranger)).rejects.toMatchObject({ code: "not_found" });
    expect(await service.list(stranger)).toEqual([]);
    await service.transition("ext_demo", "submit", { revision: 1, version: 1 }, owner);
    await expect(
      service.transition(
        "ext_demo",
        "approve",
        {
          revision: 1,
          version: 2,
          verified_origins: origins,
        },
        owner,
      ),
    ).rejects.toMatchObject({ code: "access_denied" });
    await expect(
      service.transition(
        "ext_demo",
        "approve",
        {
          revision: 1,
          version: 2,
          verified_origins: [origins[0]],
        },
        registrar,
      ),
    ).rejects.toMatchObject({ code: "invalid_policy" });
    expect(repo.auditEvents).toHaveLength(2);
  });

  it("keeps suspension through approval and revocation terminal", async () => {
    const { service, repo } = fixture();
    await service.create(policy, registrar, owner.id);
    await service.transition("ext_demo", "submit", { revision: 1, version: 1 }, owner);
    await service.transition(
      "ext_demo",
      "approve",
      { revision: 1, version: 2, verified_origins: origins },
      registrar,
    );
    expect(await service.approvedPolicy("ext_demo")).not.toBeNull();
    await service.transition(
      "ext_demo",
      "suspend",
      { revision: 1, version: 3, reason: "incident" },
      registrar,
    );
    await service.edit("ext_demo", { name: "Demo Lab" }, 1, owner);
    await service.transition("ext_demo", "submit", { revision: 2, version: 5 }, owner);
    await service.transition(
      "ext_demo",
      "approve",
      { revision: 2, version: 6, verified_origins: origins },
      registrar,
    );
    expect(await service.approvedPolicy("ext_demo")).toBeNull();
    await service.transition("ext_demo", "resume", { revision: 2, version: 7 }, registrar);
    await service.transition(
      "ext_demo",
      "revoke",
      { revision: 2, version: 8, reason: "retired" },
      registrar,
    );
    await expect(
      service.transition("ext_demo", "resume", { revision: 2, version: 9 }, registrar),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    expect(await service.approvedPolicy("ext_demo")).toBeNull();
    expect(JSON.stringify(repo.auditEvents)).not.toContain("Demo Lab");
  });

  it("rejects stale edits and decisions while preserving the previous approval", async () => {
    const { service } = fixture();
    await service.create(policy, registrar, owner.id);
    await service.transition("ext_demo", "submit", { revision: 1, version: 1 }, owner);
    await service.transition(
      "ext_demo",
      "approve",
      { revision: 1, version: 2, verified_origins: origins },
      registrar,
    );
    await service.edit("ext_demo", { name: "New" }, 1, owner);
    await expect(service.edit("ext_demo", { name: "Stale" }, 1, owner)).rejects.toMatchObject({
      code: "revision_conflict",
    });
    await service.transition("ext_demo", "submit", { revision: 2, version: 4 }, owner);
    await expect(
      service.transition(
        "ext_demo",
        "approve",
        { revision: 2, version: 4, verified_origins: origins },
        registrar,
      ),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    await service.transition(
      "ext_demo",
      "reject",
      { revision: 2, version: 5, reason: "callback_unverified" },
      registrar,
    );
    expect((await service.approvedPolicy("ext_demo"))?.name).toBe("Demo Learning");
  });
});
