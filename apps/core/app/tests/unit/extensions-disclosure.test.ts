/** Protect directional disclosure, consent and registrar policy boundaries. */
import { describe, expect, it } from "vitest";
import { disclosurePolicy, projectProfile, type Direction } from "~/lib/extensions-v1/disclosure";
import { validatePolicy } from "~/lib/extensions-v1/registry/policy";
import { identityPolicies } from "~/lib/extensions-v1/catalog";

const base = {
  name: "Demo",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org"],
  callback_urls: [],
  logout_urls: [],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: ["completion:execute"],
  resource_ids: ["course_demo"],
  quota: {
    requests_per_minute: 60,
    requests_per_actor_per_minute: 5,
    requests_per_key_per_minute: 30,
  },
  disclosure: { core_to_extension: ["display_name"], extension_to_core: ["display_name"] },
};
const role = {
  identity_policy: "OPTIONAL",
  scopes: ["completion:execute"],
  resource_ids: ["course_demo"],
};
const fields = ["display_name"];
const projection = {
  roleId: "student",
  subject: "psu_demo",
  verified: true,
  consentFields: fields,
  recipientFields: fields,
  purposeFields: fields,
  profile: { display_name: "Alex" },
};

describe("directional disclosure", () => {
  for (const outbound of identityPolicies) {
    for (const inbound of identityPolicies) {
      it(`evaluates ${outbound} outbound and ${inbound} inbound independently`, () => {
        const policy = validatePolicy({
          ...base,
          roles: {
            student: { ...role, eduai_to_extension: outbound, extension_to_eduai: inbound },
          },
        });
        for (const [direction, mode] of [
          ["eduai_to_extension", outbound],
          ["extension_to_eduai", inbound],
        ] as const satisfies readonly (readonly [Direction, (typeof identityPolicies)[number]])[]) {
          expect(disclosurePolicy(policy, "student", direction)).toBe(mode);
          const input = { ...projection, policy, direction };
          expect(projectProfile(input)).toEqual(
            mode === "PSEUDONYMOUS_ONLY"
              ? { sub: "psu_demo" }
              : { sub: "psu_demo", display_name: "Alex" },
          );
          if (mode === "REQUIRED") {
            expect(() => projectProfile({ ...input, consentFields: [] })).toThrow(
              "identity_required",
            );
            expect(() =>
              projectProfile({ ...input, verified: false, requestedFields: [] }),
            ).toThrow("identity_required");
            expect(() => projectProfile({ ...input, recipientFields: [] })).toThrow(
              "identity_required",
            );
          } else {
            expect(projectProfile({ ...input, consentFields: [] })).toEqual({ sub: "psu_demo" });
          }
          expect(() => projectProfile({ ...input, requestedFields: ["email"] })).toThrow(
            "disclosure_denied",
          );
        }
      });
    }
  }

  it("intersects sender, recipient, purpose, proof and consent before releasing fields", () => {
    const policy = validatePolicy({ ...base, roles: { student: role } });
    const input = { ...projection, policy, direction: "eduai_to_extension" as const };
    for (const change of [
      { recipientFields: [] },
      { purposeFields: [] },
      { consentFields: [] },
      { verified: false },
      { profile: {} },
      {
        policy: validatePolicy({
          ...base,
          roles: { student: role },
          disclosure: { core_to_extension: [], extension_to_core: fields },
        }),
      },
    ])
      expect(projectProfile({ ...input, ...change })).toEqual({ sub: "psu_demo" });
    expect(() => projectProfile({ ...input, roleId: "constructor" })).toThrow("disclosure_denied");
  });

  it("rejects privilege and application ceiling conflicts and normalizes legacy roles", () => {
    const policy = validatePolicy({
      ...base,
      roles: { admin: { ...role, identity_policy: "REQUIRED" }, student: role },
    });
    expect(policy.roles.admin).toMatchObject({
      privileged: true,
      eduai_to_extension: "REQUIRED",
      extension_to_eduai: "REQUIRED",
    });
    expect(policy.roles.student).toMatchObject({
      privileged: false,
      eduai_to_extension: "OPTIONAL",
      extension_to_eduai: "OPTIONAL",
    });
    for (const invalid of [
      {
        ...base,
        roles: { admin: { ...role, identity_policy: "REQUIRED", extension_to_eduai: "OPTIONAL" } },
      },
      { ...base, roles: { staff: { ...role, privileged: true } } },
      {
        ...base,
        identity_policy: "PSEUDONYMOUS_ONLY",
        roles: {
          student: {
            ...role,
            identity_policy: "PSEUDONYMOUS_ONLY",
            eduai_to_extension: "REQUIRED",
          },
        },
      },
    ])
      expect(() => validatePolicy(invalid)).toThrow("invalid_policy");
  });
});
