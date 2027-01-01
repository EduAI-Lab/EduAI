// @vitest-environment node
/** Account lookup is restricted to registrars and never queries test identities. */
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  limit: vi.fn(),
  users: vi.fn(),
  eligible: vi.fn(),
}));
vi.mock("~/lib/extensions-v1/registry/http.server", () => ({ registryActorFor: mocks.actor }));
vi.mock("~/lib/auth/rate-limit.server", () => ({ checkRateLimit: mocks.limit }));
vi.mock("~/lib/prisma.server", () => ({ default: { user: { findMany: mocks.users } } }));
vi.mock("~/lib/extensions-v1/authorization.server", () => ({ accountEligibility: mocks.eligible }));
import { handleAccountSearch } from "~/lib/extensions-v1/registry/accounts-http.server";

const request = (query: string) =>
  new Request("https://core.example/api/extensions/v1/registry/accounts?" + query);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.actor.mockResolvedValue({ id: "admin", registrar: true });
  mocks.limit.mockResolvedValue({ limited: false });
  mocks.users.mockResolvedValue([{ id: "u1", name: "Alice", email: "alice@example.com" }]);
  mocks.eligible.mockResolvedValue(null);
});

describe("registrar account search", () => {
  it("denies ordinary owners before querying the directory", async () => {
    mocks.actor.mockResolvedValue({ id: "owner", registrar: false });
    expect((await handleAccountSearch(request("q=al&purpose=owner"))).status).toBe(403);
    expect(mocks.users).not.toHaveBeenCalled();
  });
  it("bounds searches and excludes temporary and test accounts", async () => {
    expect((await handleAccountSearch(request("q=a&purpose=owner"))).status).toBe(422);
    expect((await handleAccountSearch(request("q=al&purpose=owner&page=51"))).status).toBe(422);
    const response = await handleAccountSearch(request("q=al&purpose=owner"));
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toEqual({
      items: [
        { id: "u1", name: "Alice", email: "alice@example.com", eligible: true, reason: null },
      ],
      page: 1,
      hasMore: false,
    });
    expect(mocks.users).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isTestStudent: false, isTemporaryTestUser: false }),
        take: 21,
        skip: 0,
      }),
    );
  });
  it("throttles repeated searches", async () => {
    mocks.limit.mockResolvedValue({ limited: true, retryAfter: 20 });
    const response = await handleAccountSearch(request("q=al&purpose=owner"));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("20");
    expect(mocks.users).not.toHaveBeenCalled();
  });
  it("escapes PostgreSQL LIKE metacharacters in literal searches", async () => {
    const params = new URLSearchParams({ q: String.raw`a%_\b`, purpose: "owner" });
    expect((await handleAccountSearch(request(params.toString()))).status).toBe(200);
    const literal = String.raw`a\%\_\\b`;
    expect(mocks.users).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { name: { contains: literal, mode: "insensitive" } },
            { email: { contains: literal, mode: "insensitive" } },
          ],
        }),
      }),
    );
  });
});
