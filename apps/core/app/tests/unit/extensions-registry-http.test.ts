// @vitest-environment node
/** Protect the Core session, registrar and CSRF boundaries on direct requests. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  admin: vi.fn(),
  user: vi.fn(),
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
