/** Validate the operator's public pilot fixtures against the live registry contract. */
import policyFixture from "../../../../../docs/api-studio-registration.json";
import roleFixture from "../../../../../docs/api-studio-developer-role.json";
import { describe, expect, it } from "vitest";
import { validatePolicy } from "../../lib/extensions-v1/registry/policy";
import { defineRoleSchema } from "../../lib/extensions-v1/registry/roles";

describe("API Studio registration fixtures", () => {
  it("accepts a pseudonymous documentation-only policy and developer ceiling", () => {
    const policy = validatePolicy(policyFixture);
    const role = defineRoleSchema.parse({ ...roleFixture, revision: 1 });
    const { revision: _revision, ...rolePolicy } = role;
    const approved = validatePolicy({ ...policy, roles: { developer: rolePolicy } });
    expect(approved.scopes).toEqual(["openapi:read"]);
    expect(approved.roles.developer.core_permissions).toEqual(["developer"]);
    expect(approved.roles.developer.resource_ids).toEqual(["external:api-studio"]);
    expect(new URL(approved.callback_urls[0]).origin).toBe(approved.allowed_origins[0]);
    expect(approved.disclosure).toEqual({ core_to_extension: [], extension_to_core: [] });
  });
});
