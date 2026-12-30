// @vitest-environment node
/** A linked user cannot avoid Core account or grant restrictions by using external login. */
import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { createLoginGuard } from "~/lib/extensions-v1/access.server";

const scopes = ["completion:execute"];
const context = { roleId: "student", resourceId: "course_demo", scopes };
const policy = {
  name: "Demo",
  app_url: "https://demo.org",
  allowed_origins: ["https://demo.org"],
  callback_urls: [],
  logout_urls: [],
  issuer: "https://demo.org",
  audience: "demo",
  verifier: "demo",
  login_mode: "BOTH",
  identity_policy: "OPTIONAL",
  scopes,
  resource_ids: ["course_demo"],
  roles: { student: { identity_policy: "OPTIONAL", scopes, resource_ids: ["course_demo"] } },
  quota: {
    requests_per_minute: 5,
    requests_per_actor_per_minute: 2,
    requests_per_key_per_minute: 3,
  },
};
const key = {
  extension_id: "app",
  key_id: "key",
  revision: 1,
  credential_epoch: 1,
  scopes,
  resource_ids: ["course_demo"],
  allowed_origins: [],
  callback_urls: [],
  logout_urls: [],
  expires_at: new Date(Date.now() + 60000).toISOString(),
};
it("rechecks account, resource, epoch, role and assignment before allowing the external provider", async () => {
  const user = vi.fn().mockResolvedValue({ isActive: false });
  const tx = {
    extensionRegistry: {
      findUnique: async () => ({
        id: "app",
        status: "ACTIVE",
        approvedRevision: 1,
        credentialEpoch: 1,
      }),
    },
    extensionRegistryRevision: { findUnique: async () => ({ status: "APPROVED", policy }) },
    extensionSubject: {
      findFirst: async () => ({ issuer: policy.issuer, coreUserId: "linked", consentVersion: 0 }),
    },
    user: { findUnique: user },
  } as never as Prisma.TransactionClient;
  const authorize = vi.fn().mockResolvedValue(false);
  const { external } = createLoginGuard(authorize);
  expect(await external(tx, key, "subject", context)).toBe(false);
  user.mockResolvedValue({ isActive: true, isTestStudent: false });
  expect(await external(tx, key, "subject", { ...context, roleId: "admin" })).toBe(false);
  expect(await external(tx, key, "subject", { ...context, resourceId: "another" })).toBe(false);
  expect(await external(tx, { ...key, credential_epoch: 0 }, "subject", context)).toBe(false);
  expect(authorize).not.toHaveBeenCalled();
  expect(await external(tx, key, "subject", context)).toBe(false);
  authorize.mockResolvedValue(true);
  expect(await external(tx, key, "subject", context)).toBe(true);
});
