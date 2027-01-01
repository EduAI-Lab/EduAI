// @vitest-environment node
/** Protect manifest imports from unknown fields and grants above the policy ceiling. */
import { describe, expect, it } from "vitest";
import {
  publicManifest,
  manifestSchema,
  validateManifest,
} from "~/lib/extensions-v1/registry/manifest";

describe("public extension manifest", () => {
  it("publishes a valid Studio proposal without credentials or assignments", () => {
    const result = validateManifest(manifestSchema.safeParse(publicManifest.example));
    expect(result.ok).toBe(true);
    expect(publicManifest.presets[0].manifest).toEqual(publicManifest.example);
    expect(JSON.stringify(publicManifest.schema)).toContain('"additionalProperties":false');
  });

  it("rejects unsupported versions, unknown fields and overprivileged roles", () => {
    const example = publicManifest.example;
    expect(validateManifest(manifestSchema.safeParse({ ...example, version: 2 })).ok).toBe(false);
    const secret = "sensitive-secret";
    const invalid = validateManifest(
      manifestSchema.safeParse({ ...example, policy: { ...example.policy, secret } }),
    );
    expect(invalid.ok).toBe(false);
    expect(JSON.stringify(invalid)).not.toContain(secret);
    expect(
      validateManifest(
        manifestSchema.safeParse({
          ...example,
          policy: {
            ...example.policy,
            roles: {
              developer: { ...example.policy.roles.developer, scopes: ["completion:execute"] },
            },
          },
        }),
      ).ok,
    ).toBe(false);
  });

  it("rejects unverified callback origins and never echoes role names in errors", () => {
    const example = publicManifest.example;
    expect(
      validateManifest(
        manifestSchema.safeParse({
          ...example,
          policy: { ...example.policy, callback_urls: ["https://elsewhere.example/callback"] },
        }),
      ).ok,
    ).toBe(false);
    const result = validateManifest(
      manifestSchema.safeParse({
        ...example,
        policy: { ...example.policy, roles: { sensitivekey: { scopes: 123 } } },
      }),
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("sensitivekey");
  });
});
