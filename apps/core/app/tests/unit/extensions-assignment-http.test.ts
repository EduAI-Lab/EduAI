/** Protect registrar-only assignment management and identity-provider boundaries. */
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  transaction: vi.fn(),
  query: vi.fn(),
  app: vi.fn(),
  revision: vi.fn(),
  user: vi.fn(),
  core: vi.fn(),
  external: vi.fn(),
  grant: vi.fn(),
  revoke: vi.fn(),
  list: vi.fn(),
}));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    $transaction: mocks.transaction,
    extensionAssignment: { findMany: mocks.list },
  },
}));
vi.mock("~/lib/extensions-v1/registry/http.server", () => ({ registryActorFor: mocks.actor }));
vi.mock("~/lib/extensions-v1/subjects.server", () => ({
  resolveCoreSubject: mocks.core,
  resolveExternalSubject: mocks.external,
}));
vi.mock("~/lib/extensions-v1/authorization.server", () => ({
  grantExtensionAssignment: mocks.grant,
  revokeExtensionAssignment: mocks.revoke,
}));
vi.mock("~/lib/extensions-v1/registry/policy", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/lib/extensions-v1/registry/policy")>();
  return { ...original, validatePolicy: (value: RegistryPolicy) => value };
});
import { handleAssignments } from "~/lib/extensions-v1/registry/assignments-http.server";
type TestAssignment = {
  issuer?: string;
  kind?: string;
  user_id?: string;
  subject_ref?: string;
  role_id?: string;
  resource_id?: string;
};
const post = (body: TestAssignment) =>
  new Request("https://example.org/assignments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://example.org" },
    body: JSON.stringify(body),
  });
const input = { kind: "eduai", user_id: "user1", role_id: "student", resource_id: "external:demo" };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.actor.mockResolvedValue({ id: "admin", registrar: true });
  mocks.transaction.mockImplementation(async (fn) =>
    fn({
      $queryRaw: mocks.query,
      extensionRegistry: { findUnique: mocks.app },
      extensionRegistryRevision: { findUnique: mocks.revision },
      user: { findUnique: mocks.user },
    }),
  );
  mocks.query.mockResolvedValue([{ id: "ext" }]);
  mocks.app.mockResolvedValue({ status: "ACTIVE", approvedRevision: 1 });
  mocks.revision.mockResolvedValue({
    status: "APPROVED",
    policy: { login_mode: "BOTH", issuer: "https://example.org" },
  });
  mocks.user.mockResolvedValue({
    isActive: true,
    isTestStudent: false,
    isTemporaryTestUser: false,
  });
  mocks.core.mockResolvedValue({ id: "subject1" });
  mocks.external.mockResolvedValue({ id: "subject2" });
  mocks.grant.mockResolvedValue({ assignment_id: "as1" });
});
it("denies non-registrars before listing or modifying assignments", async () => {
  mocks.actor.mockResolvedValue({ id: "owner", registrar: false });
  expect((await handleAssignments(post(input), "ext")).status).toBe(403);
  expect(
    (await handleAssignments(new Request("https://example.org/assignments"), "ext")).status,
  ).toBe(403);
  expect(mocks.transaction).not.toHaveBeenCalled();
  expect(mocks.list).not.toHaveBeenCalled();
});
it("resolves active Core users and uses the approved issuer for external subjects", async () => {
  expect((await handleAssignments(post(input), "ext")).status).toBe(201);
  expect(mocks.core).toHaveBeenCalledWith(expect.anything(), {
    extensionId: "ext",
    coreUserId: "user1",
  });
  expect(
    (
      await handleAssignments(
        post({
          kind: "extension",
          subject_ref: "s1",
          role_id: "student",
          resource_id: "external:demo",
        }),
        "ext",
      )
    ).status,
  ).toBe(201);
  expect(mocks.external).toHaveBeenCalledWith(expect.anything(), {
    extensionId: "ext",
    issuer: "https://example.org",
    externalRef: "s1",
  });
});
it("rejects inactive users, unapproved modes and malformed input", async () => {
  mocks.user.mockResolvedValueOnce({ isActive: false });
  expect((await handleAssignments(post(input), "ext")).status).toBe(403);
  mocks.revision.mockResolvedValueOnce({ status: "APPROVED", policy: { login_mode: "EXTENSION" } });
  expect((await handleAssignments(post(input), "ext")).status).toBe(403);
  expect(
    (await handleAssignments(post({ ...input, issuer: "https://evil.example" }), "ext")).status,
  ).toBe(422);
  expect(mocks.grant).not.toHaveBeenCalled();
});
it("revokes only through the registrar transaction", async () => {
  expect((await handleAssignments(post({}), "ext", "as1")).status).toBe(200);
  expect(mocks.revoke).toHaveBeenCalledWith(
    expect.anything(),
    "ext",
    "as1",
    expect.objectContaining({ registrar: true }),
  );
});
