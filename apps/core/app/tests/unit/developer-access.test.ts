// @vitest-environment node
// Developer access must be independent of platform roles and revocable on the next request.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  requireAdmin: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: mocks.session }));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    user: { findUnique: mocks.findUnique, findMany: mocks.findMany, updateMany: mocks.updateMany },
  },
}));
vi.mock("~/lib/auth/guards.server", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("~/lib/logging.server", () => ({ fireAndForget: vi.fn(), logAuditAction: mocks.audit }));
vi.mock("~/lib/request-context.server", () => ({
  getActorContext: () => ({}),
  getRequestContext: () => ({}),
}));

import { getDeveloperUser } from "~/lib/auth/developer-access.server";
import { action, loader } from "~/routes/api/admin.developer-access";
import { loader as developerMe } from "~/routes/api/developer.me";

const eligible = {
  id: "u1",
  name: "Developer",
  isActive: true,
  emailVerified: true,
  isTestStudent: false,
  isTemporaryTestUser: false,
  hasDeveloperAccess: true,
};
function args(method = "GET", body?: Record<string, string | boolean>) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  return {
    request: new Request("http://localhost/api/developer/me", init),
    params: {},
    context: {},
  } as never;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "u1", role: "STUDENT" } });
  mocks.findUnique.mockResolvedValue(eligible);
  mocks.requireAdmin.mockResolvedValue({ response: null, session: { user: { id: "admin" } } });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.audit.mockResolvedValue(undefined);
});

describe("developer session", () => {
  it("returns only the identity for an explicitly authorized real account", async () => {
    const response = await developerMe(args());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ id: "u1", name: "Developer" });
  });
  it.each([
    { hasDeveloperAccess: false },
    { isActive: false },
    { emailVerified: false },
    { isTestStudent: true },
    { isTemporaryTestUser: true },
  ])("rejects an ineligible live account %o", async (change) => {
    mocks.findUnique.mockResolvedValue({ ...eligible, ...change });
    expect((await developerMe(args())).status).toBe(403);
  });
  it("requires a session even with an API key", async () => {
    mocks.session.mockResolvedValue(null);
    expect(
      await getDeveloperUser(new Request("http://localhost", { headers: { "x-api-key": "key" } })),
    ).toBeNull();
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
});

describe("admin developer access", () => {
  it("requires an admin for listing and changes", async () => {
    mocks.requireAdmin.mockResolvedValue({
      response: new Response(null, { status: 403 }),
      session: null,
    });
    expect((await loader(args())).status).toBe(403);
    expect((await action(args("PATCH", { userId: "u1", enabled: true }))).status).toBe(403);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
  it("grants only to eligible accounts and keeps their role unchanged", async () => {
    expect((await action(args("PATCH", { userId: "u1", enabled: true }))).status).toBe(200);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: "u1",
        isActive: true,
        emailVerified: true,
        isTestStudent: false,
        isTemporaryTestUser: false,
      },
      data: { hasDeveloperAccess: true },
    });
    expect(mocks.audit).toHaveBeenCalled();
  });
  it("refuses an ineligible grant and permits revocation of inactive accounts", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await action(args("PATCH", { userId: "u1", enabled: true }))).status).toBe(404);
    expect((await action(args("PATCH", { userId: "u1", enabled: false }))).status).toBe(200);
    expect(mocks.updateMany).toHaveBeenLastCalledWith({
      where: { id: "u1" },
      data: { hasDeveloperAccess: false },
    });
  });
  it("rejects unexpected fields and methods", async () => {
    expect(
      (await action(args("PATCH", { userId: "u1", enabled: true, role: "ADMIN" }))).status,
    ).toBe(400);
    expect((await action(args("POST", {}))).status).toBe(405);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
