/** Protect registrar-only role revisions and exact registered URL matching. */
import { describe, expect, it } from "vitest";
import {
  matchesRegisteredUrl,
  validatePolicy,
  validateDisclosureApproval,
} from "~/lib/extensions-v1/registry/policy";
import { createRegistryService } from "~/lib/extensions-v1/registry/service";
import { createMemoryRegistryRepository } from "~/lib/extensions-v1/storage/registry-repository";

const registrar = { id: "registrar", registrar: true, requestId: "req_1" };
const owner = { id: "owner", registrar: false, requestId: "req_2" };
const policy = {
  name: "Demo",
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
const role = {
  revision: 1,
  scopes: ["completion:execute"],
  resource_ids: ["course_demo"],
  identity_policy: "OPTIONAL",
};

function fixture() {
  const repo = createMemoryRegistryRepository();
  return { repo, service: createRegistryService(repo, () => "ext_demo") };
}

describe("registry role settings", () => {
  it("validates Core permission names and required disclosure before approval", () => {
    const { revision: _revision, ...policyRole } = role;
    const base = {
      ...policy,
      roles: { developer: { ...policyRole, core_permissions: ["developer"] } },
    };
    expect(validatePolicy(base).roles.developer.core_permissions).toEqual(["developer"]);
    expect(() =>
      validatePolicy({
        ...base,
        roles: { developer: { ...policyRole, core_permissions: ["superuser"] } },
      }),
    ).toThrow();
    const required = validatePolicy({
      ...policy,
      roles: { admin: { ...policyRole, identity_policy: "REQUIRED" } },
    });
    expect(() => validateDisclosureApproval(required)).toThrow("invalid_policy");
    expect(() =>
      validateDisclosureApproval({
        ...required,
        disclosure: { ...required.disclosure, core_to_extension: ["display_name", "email"] },
      }),
    ).toThrow("invalid_policy");
    expect(() =>
      validateDisclosureApproval({
        ...required,
        disclosure: { ...required.disclosure, core_to_extension: ["display_name"] },
      }),
    ).not.toThrow();
  });
  it("compares complete URLs without normalization", () => {
    const registered = policy.callback_urls;
    expect(matchesRegisteredUrl(registered[0], registered)).toBe(true);
    for (const url of [
      "https://demo.example.org/callback/extra",
      "https://demo.example.org/callback?next=evil",
      "https://demo.example.org:444/callback",
      "https://demo.example.org:443/callback",
      "https://demo.example.org/%63allback",
      "https://demo.example.org;evil/callback",
      "https://demo.example.org'evil/callback",
    ])
      expect(matchesRegisteredUrl(url, registered)).toBe(false);
  });

  it("requires registrar authority and prevents ordinary edits from setting roles", async () => {
    const { service } = fixture();
    await expect(service.create({ ...policy, roles: {} }, registrar)).rejects.toMatchObject({
      code: "invalid_policy",
    });
    await service.create(policy, registrar, owner.id);
    await expect(service.defineRole("ext_demo", "student", role, owner)).rejects.toMatchObject({
      code: "access_denied",
    });
    await expect(service.edit("ext_demo", { roles: {} }, 1, owner)).rejects.toMatchObject({
      code: "invalid_policy",
    });
  });

  it("enforces scope, resource and identity ceilings before saving", async () => {
    const { service } = fixture();
    await service.create(policy, registrar);
    await expect(
      service.defineRole("ext_demo", "student", { ...role, scopes: ["unknown"] }, registrar),
    ).rejects.toMatchObject({ code: "unknown_scope" });
    await expect(
      service.defineRole("ext_demo", "student", { ...role, resource_ids: ["other"] }, registrar),
    ).rejects.toMatchObject({ code: "invalid_policy" });
    await expect(service.defineRole("ext_demo", "admin", role, registrar)).rejects.toMatchObject({
      code: "invalid_policy",
    });
    await service.defineRole(
      "ext_demo",
      "admin",
      { ...role, identity_policy: "REQUIRED" },
      registrar,
    );
    await expect(
      service.edit("ext_demo", { scopes: ["openapi:read"] }, 2, registrar),
    ).rejects.toMatchObject({ code: "invalid_policy" });
  });

  it("keeps approved roles unchanged until the new draft is approved", async () => {
    const { service } = fixture();
    await service.create(policy, registrar);
    await service.transition("ext_demo", "submit", { revision: 1, version: 1 }, registrar);
    await service.transition(
      "ext_demo",
      "approve",
      {
        revision: 1,
        version: 2,
        verified_origins: policy.allowed_origins,
      },
      registrar,
    );
    expect(await service.defineRole("ext_demo", "student", role, registrar)).toEqual({
      role_id: "student",
      revision: 2,
      status: "DRAFT",
    });
    expect((await service.approvedPolicy("ext_demo"))?.roles).toEqual({});
    await expect(service.defineRole("ext_demo", "student", role, registrar)).rejects.toMatchObject({
      code: "revision_conflict",
    });
  });

  it("rejects administrator identity for pseudonymous-only applications", async () => {
    const { service } = fixture();
    await service.create({ ...policy, identity_policy: "PSEUDONYMOUS_ONLY" }, registrar);
    await expect(
      service.defineRole("ext_demo", "admin", { ...role, identity_policy: "REQUIRED" }, registrar),
    ).rejects.toMatchObject({ code: "invalid_policy" });
  });
});
