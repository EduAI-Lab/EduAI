// @vitest-environment node
/** Ensure no linked account field, nested relation or session metadata escapes a projection. */
import type { Prisma } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ validate: vi.fn(), read: vi.fn() }));
vi.mock("~/lib/extensions-v1/login.server", () => ({ validateGrantInTx: auth.validate }));
vi.mock("~/lib/extensions-v1/consent.server", () => ({ readExtensionConsent: auth.read }));
import { projectCoreProfile } from "~/lib/extensions-v1/profile.server";

const policy = {
  name: "Demo",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org"],
  callback_urls: [],
  logout_urls: [],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: ["openapi:read"],
  resource_ids: ["course_demo"],
  disclosure: { core_to_extension: ["display_name"], extension_to_core: [] },
  roles: {
    student: {
      identity_policy: "OPTIONAL",
      scopes: ["openapi:read"],
      resource_ids: ["course_demo"],
    },
  },
  quota: {
    requests_per_minute: 6,
    requests_per_actor_per_minute: 3,
    requests_per_key_per_minute: 4,
  },
};
const name = vi.fn();
const tx = {
  extensionSubject: {
    findFirst: vi.fn().mockResolvedValue({ id: "psu_demo", coreUserId: "private-id" }),
  },
  extensionRegistryRevision: {
    findUnique: vi.fn().mockResolvedValue({ status: "APPROVED", policy }),
  },
  user: { findFirst: name },
} as never as Prisma.TransactionClient;
const request = {
  keyId: "key_demo",
  token: "fixture",
  purposeFields: ["display_name"],
  recipientFields: ["display_name"],
};
const guard = async () => true;
beforeEach(() => {
  auth.validate.mockResolvedValue({
    actorId: "psu_demo",
    extensionId: "ext_demo",
    roleId: "student",
    revision: 1,
    consentVersion: 2,
  });
  auth.read.mockResolvedValue(null);
  name.mockClear().mockResolvedValue({ name: "Alex", email: "hidden", nested: { id: "hidden" } });
});
it("defaults to a pseudonym and never reads the name after withdrawal", async () => {
  expect(await projectCoreProfile(tx, request, guard)).toEqual({ sub: "psu_demo" });
  expect(name).not.toHaveBeenCalled();
});
it("intersects purpose and recipient fields with the current outbound choice", async () => {
  auth.read.mockResolvedValue({ fields: ["display_name"] });
  expect(await projectCoreProfile(tx, { ...request, purposeFields: [] }, guard)).toEqual({
    sub: "psu_demo",
  });
  expect(name).not.toHaveBeenCalled();
  expect(await projectCoreProfile(tx, request, guard)).toEqual({
    sub: "psu_demo",
    display_name: "Alex",
  });
  expect(auth.read).toHaveBeenCalledWith(
    tx,
    expect.objectContaining({ direction: "eduai_to_extension", actorId: "psu_demo" }),
  );
});
it("rejects a stale token before resolving identity", async () => {
  auth.validate.mockResolvedValue(null);
  await expect(projectCoreProfile(tx, request, guard)).rejects.toMatchObject({ status: 401 });
  expect(name).not.toHaveBeenCalled();
});
