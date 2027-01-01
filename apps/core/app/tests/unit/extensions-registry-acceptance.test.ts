/** Exercise policy validation and revision-specific registry lifecycle decisions. */
import { describe, expect, it } from "vitest";
import { validatePolicy } from "~/lib/extensions-v1/registry/policy";
import { createRegistryService, registryView } from "~/lib/extensions-v1/registry/service";
import { createMemoryRegistryRepository } from "~/lib/extensions-v1/storage/registry-repository";

const policy = {
  name: "Demo",
  app_url: "https://demo.example",
  allowed_origins: ["https://demo.example"],
  callback_urls: ["https://demo.example/callback"],
  logout_urls: ["https://demo.example/logout"],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: ["completion:execute"],
  resource_ids: ["course_demo"],
  quota: {
    requests_per_minute: 100,
    requests_per_actor_per_minute: 50,
    requests_per_key_per_minute: 50,
  },
  disclosure: { core_to_extension: ["name"], extension_to_core: ["result"] },
};

const registrar = { id: "registrar", registrar: true, requestId: "req_demo" };

describe("registry acceptance", () => {
  it.each([
    "allowed_origins",
    "callback_urls",
    "logout_urls",
    "scopes",
    "resource_ids",
    "core_to_extension",
    "extension_to_core",
  ] as const)("rejects duplicate %s with a 422", (field) => {
    const input = structuredClone(policy);
    if (field === "core_to_extension" || field === "extension_to_core") {
      input.disclosure[field].push(input.disclosure[field][0]);
    } else {
      input[field].push(input[field][0]);
    }
    try {
      validatePolicy(input);
      throw new Error("Expected validation to fail");
    } catch (error) {
      expect(error).toMatchObject({ code: "invalid_policy", status: 422 });
    }
  });

  it("keeps approved authorization and audit revisions separate from a pending candidate", async () => {
    const repo = createMemoryRegistryRepository();
    const service = createRegistryService(
      repo,
      () => "ext_demo",
      () => new Date("2026-01-01"),
    );
    await service.create(policy, registrar);
    const transition = (
      action: "submit" | "approve" | "suspend" | "resume",
      revision: number,
      version: number,
    ) =>
      service.transition(
        "ext_demo",
        action,
        {
          revision,
          version,
          reason: action === "suspend" ? "maintenance" : undefined,
          verified_origins: policy.allowed_origins,
        },
        registrar,
      );
    await transition("submit", 1, 1);
    await transition("approve", 1, 2);
    const draft = await service.edit("ext_demo", { name: "Proposed" }, 1, registrar);
    expect(registryView(draft)).toMatchObject({
      revision: 2,
      candidate_status: "DRAFT",
      approved_revision: 1,
      policy: { name: "Proposed" },
      approved_policy: { name: "Demo" },
    });
    const pending = await transition("submit", 2, 4);
    expect(registryView(pending)).toMatchObject({ status: "ACTIVE", candidate_status: "PENDING" });
    expect(await service.approvedPolicy("ext_demo")).toMatchObject({ name: "Demo" });
    await transition("suspend", 1, 5);
    expect(await service.approvedPolicy("ext_demo")).toBeNull();
    await transition("resume", 1, 6);
    expect(await service.approvedPolicy("ext_demo")).toMatchObject({ name: "Demo" });
    expect(
      repo.auditEvents.slice(-2).map((event) => [event.actionCode, event.details.revision]),
    ).toEqual([
      ["suspend", 1],
      ["resume", 1],
    ]);
    expect(registryView((await repo.get("ext_demo"))!)).toMatchObject({
      revision: 2,
      candidate_status: "PENDING",
      approved_revision: 1,
    });
  });

  it("rejects stale lifecycle versions and incomplete origin attestation", async () => {
    const repo = createMemoryRegistryRepository();
    const service = createRegistryService(repo, () => "ext_demo");
    await service.create(policy, registrar);
    await service.transition("ext_demo", "submit", { revision: 1, version: 1 }, registrar);
    await expect(
      service.transition(
        "ext_demo",
        "approve",
        {
          revision: 1,
          version: 1,
          verified_origins: policy.allowed_origins,
        },
        registrar,
      ),
    ).rejects.toMatchObject({ code: "revision_conflict", status: 409 });
    await expect(
      service.transition(
        "ext_demo",
        "approve",
        {
          revision: 1,
          version: 2,
          verified_origins: [],
        },
        registrar,
      ),
    ).rejects.toMatchObject({ code: "invalid_policy", status: 422 });
    expect(repo.auditEvents).toHaveLength(2);
  });
});
