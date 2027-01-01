// @vitest-environment node
/** Temporary credentials must stay development-only and expire independently of sessions. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTemporaryTestUser,
  liveTemporaryTestUser,
  reapExpiredTemporaryTestUsers,
  temporaryTestUsersEnabled,
} from "~/lib/auth/temporary-test-users.server";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  deleteMany: vi.fn(),
  hash: vi.fn(),
}));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    user: {
      create: mocks.create,
      findFirst: mocks.findFirst,
      findMany: mocks.findMany,
      deleteMany: mocks.deleteMany,
    },
  },
}));
vi.mock("better-auth/crypto", () => ({ hashPassword: mocks.hash }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("TEMPORARY_TEST_USERS_ENABLED", "1");
  vi.stubEnv("BETTER_AUTH_URL", "https://dev.eduai.ok.ubc.ca");
});

describe("temporary test identities", () => {
  it("requires opt-in and an exact development host", () => {
    for (const url of [
      "https://my.eduai.ok.ubc.ca",
      "https://dev.eduai.ok.ubc.ca.evil.test",
      "invalid",
    ])
      expect(
        temporaryTestUsersEnabled({ TEMPORARY_TEST_USERS_ENABLED: "1", BETTER_AUTH_URL: url }),
      ).toBe(false);
    expect(temporaryTestUsersEnabled({ BETTER_AUTH_URL: "https://dev.eduai.ok.ubc.ca" })).toBe(
      false,
    );
    expect(
      temporaryTestUsersEnabled({
        TEMPORARY_TEST_USERS_ENABLED: "1",
        BETTER_AUTH_URL: "http://localhost:3000",
      }),
    ).toBe(true);
  });

  it("creates a new restricted student with a hashed credential and bounded expiry", async () => {
    mocks.hash.mockResolvedValue("hash");
    mocks.create.mockResolvedValue({ id: "new-user" });
    const result = await createTemporaryTestUser("course", 15);
    const data = mocks.create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({
      role: "STUDENT",
      isTestStudent: true,
      isTemporaryTestUser: true,
      authorizedUnits: [],
      enrollments: { create: { courseId: "course", role: "STUDENT" } },
      accounts: { create: { providerId: "credential", password: "hash" } },
    });
    expect(data.temporaryTestUserExpiresAt).toEqual(result.expiresAt);
    expect(mocks.hash).toHaveBeenCalledWith(result.password);
    expect(JSON.stringify(data)).not.toContain(result.password);
  });

  it("rejects invalid lifetime before creating credentials", async () => {
    await expect(createTemporaryTestUser(undefined, 121)).rejects.toThrow();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("checks absolute expiry and active student status on each session lookup", async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect(await liveTemporaryTestUser("student")).toBe(false);
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "student",
          isTemporaryTestUser: true,
          isTestStudent: true,
          isActive: true,
          role: "STUDENT",
          temporaryTestUserExpiresAt: { gt: expect.any(Date) },
        }),
      }),
    );
    vi.stubEnv("TEMPORARY_TEST_USERS_ENABLED", "0");
    expect(await liveTemporaryTestUser("student")).toBe(false);
    expect(mocks.findFirst).toHaveBeenCalledTimes(1);
  });

  it("reaps only a bounded batch of expired synthetic students even after opt-out", async () => {
    vi.stubEnv("TEMPORARY_TEST_USERS_ENABLED", "0");
    const now = new Date();
    mocks.findMany.mockResolvedValue([{ id: "expired" }]);
    mocks.deleteMany.mockResolvedValue({ count: 1 });
    expect(await reapExpiredTemporaryTestUsers(now)).toBe(1);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["expired"] },
        isTemporaryTestUser: true,
        isTestStudent: true,
        role: "STUDENT",
        temporaryTestUserExpiresAt: { lte: now },
      },
    });
  });
});
