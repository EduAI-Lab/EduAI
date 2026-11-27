/**
 * Real-Postgres regression: a Core user whose email is already held by a stale
 * local `users` row (a different, older Core id — e.g. the Core account was
 * deleted and recreated) must still get into Question Maker.
 *
 * The local row exists only for FK integrity and nothing looks users up by
 * email, so a unique email constraint turned that stale row into a permanent
 * 503 "Service temporarily unavailable" on every request for the new id.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import supertest from "supertest";

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const describeDb = hasTestDb ? describe : describe.skip;

const SHARED_EMAIL = "recreated-instructor@test.com";
const STALE_ID = "stale-core-user-id";
const CALLER = {
  id: "recreated-core-user-id",
  email: SHARED_EMAIL,
  name: "Recreated Instructor",
  role: "INSTRUCTOR",
};

describeDb("local user row with a reused email (real DB)", () => {
  let connectTestDatabase;
  let truncateTestDatabase;
  let prisma;
  let findOrCreateUser;
  let resetUserRowCacheForTests;
  let app;

  beforeAll(async () => {
    const testDb = await import("../helpers/testDb.js");
    ({ connectTestDatabase, truncateTestDatabase, prisma } = testDb);
    await connectTestDatabase();
    ({ findOrCreateUser, resetUserRowCacheForTests } =
      await import("../../src/services/authService.js"));
    ({ default: app } = await import("../../src/app.js"));
  });

  beforeEach(async () => {
    await truncateTestDatabase();
    resetUserRowCacheForTests();
    await prisma.user.create({
      data: { id: STALE_ID, email: SHARED_EMAIL, name: "Previous Account" },
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (prisma) await prisma.$disconnect();
  });

  it("creates the row for the new id and leaves the stale row untouched", async () => {
    await findOrCreateUser(CALLER);

    const rows = await prisma.user.findMany({
      where: { email: SHARED_EMAIL },
      orderBy: { id: "asc" },
      select: { id: true, email: true, name: true },
    });
    expect(rows).toEqual([
      { id: CALLER.id, email: SHARED_EMAIL, name: CALLER.name },
      { id: STALE_ID, email: SHARED_EMAIL, name: "Previous Account" },
    ]);
  });

  // A brand-new user's first QM page fires several API calls at once, and each
  // runs findOrCreateUser before the row exists. Prisma runs this upsert as a
  // read then an insert, so the losers hit the primary key and used to answer
  // 503 "Service temporarily unavailable" (seen in the QM e2e TA flow).
  it("lets concurrent first requests for a new user all succeed", async () => {
    const newcomer = { id: "concurrent-first-login", email: "concurrent@test.com", name: null };

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => findOrCreateUser(newcomer, { skipCache: true })),
    );

    expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    expect(await prisma.user.count({ where: { id: newcomer.id } })).toBe(1);
  });

  it("GET /api/auth/me succeeds instead of returning 503", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        if (String(input).endsWith("/api/sessions/validate")) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({ user: CALLER }),
          };
        }
        throw new Error(`Unexpected Core call: ${input}`);
      }),
    );

    const response = await supertest(app).get("/api/auth/me").set("Cookie", "session=recreated");

    expect(response.status).toBe(200);
    expect(response.body.user).toMatchObject({ id: CALLER.id, email: SHARED_EMAIL });
  });
});
