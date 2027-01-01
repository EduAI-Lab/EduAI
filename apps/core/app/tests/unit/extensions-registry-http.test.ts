// @vitest-environment node
/** Protect the Core session, registrar and CSRF boundaries on direct requests. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  admin: vi.fn(),
  user: vi.fn(),
  issueKey: vi.fn(),
  listKeys: vi.fn(),
  rotateKey: vi.fn(),
  revokeKey: vi.fn(),
}));
vi.mock("~/lib/extensions-v1/keys.server", () => ({
  issueKey: mocks.issueKey,
  listKeys: mocks.listKeys,
  rotateKey: mocks.rotateKey,
  revokeKey: mocks.revokeKey,
}));
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: mocks.session }));
vi.mock("~/lib/api-keys/access.server", () => ({ isActiveAdminUser: mocks.admin }));
vi.mock("~/lib/prisma.server", () => ({ default: { user: { findUnique: mocks.user } } }));
import { handleRegistry } from "~/lib/extensions-v1/registry/http.server";

function request(headers: Record<string, string> = {}) {
  return new Request("https://core.example/api/extensions/v1/registry/preview", {
    method: "POST",
    headers: {
      cookie: "session=fixture",
      origin: "https://core.example",
      "content-type": "application/json",
      ...headers,
    },
    body: "{}",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "owner", isTestStudent: false } });
  mocks.user.mockResolvedValue({ isActive: true });
  mocks.admin.mockResolvedValue(false);
});

describe("registry management boundary", () => {
  it("rejects machine credentials, inactive sessions and forged registrar requests", async () => {
    expect(
      (await handleRegistry(request({ "x-api-key": "fixture" }), undefined, "preview")).status,
    ).toBe(401);
    expect(
      (await handleRegistry(request({ authorization: "Bearer fixture" }), undefined, "preview"))
        .status,
    ).toBe(401);
    expect((await handleRegistry(request(), undefined, "preview")).status).toBe(403);
    expect((await handleRegistry(request(), undefined)).status).toBe(403);
    mocks.user.mockResolvedValue({ isActive: false });
    expect((await handleRegistry(request(), undefined, "preview")).status).toBe(401);
  });

  it("requires a same-origin JSON request for every mutation", async () => {
    mocks.admin.mockResolvedValue(true);
    expect(
      (await handleRegistry(request({ origin: "https://evil.example" }), undefined, "preview"))
        .status,
    ).toBe(403);
    expect(
      (await handleRegistry(request({ "content-type": "text/plain" }), undefined, "preview"))
        .status,
    ).toBe(403);
    expect(
      (await handleRegistry(request({ "sec-fetch-site": "cross-site" }), undefined, "preview"))
        .status,
    ).toBe(403);
  });
});

describe("Phase 2 management routes", () => {
  it.each(["role", "keys", "rotate", "revokeKey"])(
    "denies ordinary owners on %s",
    async (operation) => {
      const response = await handleRegistry(request(), "ext_demo", operation, "key_demo");
      expect(response.status).toBe(403);
      expect(mocks.issueKey).not.toHaveBeenCalled();
    },
  );

  it("sends the one-time secret only in the private creation response", async () => {
    mocks.admin.mockResolvedValue(true);
    mocks.issueKey.mockResolvedValue({ key_id: "key_demo", secret: "once" });
    mocks.listKeys.mockResolvedValue({ items: [{ key_id: "key_demo" }] });
    const created = await handleRegistry(request(), "ext_demo", "keys");
    expect(created.status).toBe(201);
    expect(created.headers.get("Cache-Control")).toContain("no-store");
    expect(await created.json()).toEqual({ key_id: "key_demo", secret: "once" });
    const get = new Request("https://core.example/api/extensions/v1/registry/ext_demo/keys", {
      headers: { cookie: "session=fixture" },
    });
    const listed = await handleRegistry(get, "ext_demo", "keys");
    expect(await listed.json()).toEqual({ items: [{ key_id: "key_demo" }] });
    expect(mocks.issueKey).toHaveBeenCalledOnce();
  });

  it("rejects wrong methods, cross-origin key rotation and credential fallback", async () => {
    mocks.admin.mockResolvedValue(true);
    expect((await handleRegistry(request(), "ext_demo", "role", "admin")).status).toBe(404);
    expect(
      (
        await handleRegistry(
          request({ origin: "https://other.example" }),
          "ext_demo",
          "rotate",
          "key_demo",
        )
      ).status,
    ).toBe(403);
    expect(
      (await handleRegistry(request({ "x-api-key": "not-a-session" }), "ext_demo", "keys")).status,
    ).toBe(401);
    expect(mocks.rotateKey).not.toHaveBeenCalled();
  });
});
