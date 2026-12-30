// @vitest-environment node
/** Protect the rehearsal route against anonymous, non-admin and deactivated sessions. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), findUser: vi.fn() }));
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: mocks.getSession }));
vi.mock("~/lib/prisma.server", () => ({ default: { user: { findUnique: mocks.findUser } } }));
vi.mock("~/lib/api-keys/access-grants.server", () => ({ getActiveApiAccessGrant: vi.fn() }));

import { loader } from "~/routes/extension-rehearsal";
import { getNavForUser } from "~/lib/rbac/nav";

function args() {
  return {
    request: new Request("http://localhost/admin/extension-rehearsal"),
    params: {},
    context: {},
  } as never;
}

beforeEach(() => vi.resetAllMocks());

describe("Extension rehearsal access", () => {
  it("redirects anonymous visitors before checking admin access", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await loader(args()).catch((error: Response) => error);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).headers.get("Location")).toBe("/auth/login");
    expect(mocks.findUser).not.toHaveBeenCalled();
  });

  it.each([
    { role: "STUDENT", isActive: true },
    { role: "INSTRUCTOR", isActive: true },
    { role: "UNIT_ADMIN", isActive: true },
    { role: "ADMIN", isActive: false },
    null,
  ])("denies access when the live account is %s", async (user) => {
    mocks.getSession.mockResolvedValue({ user: { id: "u1", role: "ADMIN" } });
    mocks.findUser.mockResolvedValue(user);
    const response = await loader(args()).catch((error: Response) => error);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(403);
    expect(mocks.findUser).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: { role: true, isActive: true },
    });
  });

  it("admits an active administrator", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: "u1", role: "ADMIN" } });
    mocks.findUser.mockResolvedValue({ role: "ADMIN", isActive: true });
    expect(await loader(args())).toMatchObject({ user: { id: "u1", role: "ADMIN" } });
  });

  it("exposes the navigation link only in the administrator group", () => {
    function links(role: string) {
      return getNavForUser({ role }).flatMap((item) =>
        "children" in item ? item.children : [item],
      );
    }
    expect(links("ADMIN")).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: "/admin/extension-rehearsal" })]),
    );
    for (const role of ["STUDENT", "INSTRUCTOR", "TA", "UNIT_ADMIN"]) {
      expect(links(role).some((item) => item.url === "/admin/extension-rehearsal")).toBe(false);
    }
  });
});
