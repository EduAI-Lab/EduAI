// @vitest-environment node
/** Creation must never accept a target user or bypass developer and origin checks. */
import type { ActionFunctionArgs } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { action } from "~/routes/api/developer.test-users";

const mocks = vi.hoisted(() => ({
  developer: vi.fn(),
  create: vi.fn(),
  course: vi.fn(),
  authority: vi.fn(),
}));
vi.mock("~/lib/auth/developer-access.server", () => ({ getDeveloperUser: mocks.developer }));
vi.mock("~/lib/prisma.server", () => ({
  default: { course: { findFirst: mocks.course }, user: { findFirst: mocks.authority } },
}));
vi.mock("~/lib/auth/temporary-test-users.server", () => ({
  temporaryTestUsersEnabled: () => true,
  MAX_TEMPORARY_TEST_USER_MINUTES: 120,
  createTemporaryTestUser: mocks.create,
}));

function args(
  body: Record<string, string | number>,
  origin = "https://dev.eduai.ok.ubc.ca",
): ActionFunctionArgs {
  const url = new URL("/api/developer/test-users", origin);
  return {
    request: new Request(url, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    url,
    pattern: "/api/developer/test-users",
    params: {},
    context: {} as never,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("BETTER_AUTH_URL", "https://dev.eduai.ok.ubc.ca");
  mocks.developer.mockResolvedValue({ id: "developer" });
});

it("rejects missing developer permission and cross-origin requests", async () => {
  mocks.developer.mockResolvedValueOnce(null);
  expect((await action(args({}))).status).toBe(403);
  expect((await action(args({}, "https://evil.test"))).status).toBe(403);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("rejects target identities and roles", async () => {
  expect((await action(args({ userId: "existing", role: "ADMIN" }))).status).toBe(400);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("requires teaching authority before enrolling a synthetic student", async () => {
  mocks.course.mockResolvedValue({ id: "course" });
  mocks.authority.mockResolvedValue(null);
  expect((await action(args({ courseId: "course" }))).status).toBe(403);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("returns new credentials without caching", async () => {
  mocks.create.mockResolvedValue({
    userId: "new",
    email: "test@example.invalid",
    password: "secret",
    expiresAt: new Date(),
  });
  const response = await action(args({ lifetimeMinutes: 15 }));
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(mocks.create).toHaveBeenCalledWith(undefined, 15);
});
