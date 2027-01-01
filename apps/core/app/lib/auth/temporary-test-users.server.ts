/** Development-only, short-lived student credentials. The server owns identity and lifetime. */
import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import prisma from "~/lib/prisma.server";

export const TEMPORARY_TEST_USER_MINUTES = 60;
export const MAX_TEMPORARY_TEST_USER_MINUTES = 120;

/** Require explicit opt-in and a known development origin, even on production-mode builds. */
export function temporaryTestUsersEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TEMPORARY_TEST_USERS_ENABLED !== "1") return false;
  try {
    const url = new URL(env.BETTER_AUTH_URL ?? "");
    return (
      !url.username &&
      !url.password &&
      ((url.protocol === "https:" &&
        ["dev.eduai.ok.ubc.ca", "edu-dev1.ok.ubc.ca"].includes(url.hostname) &&
        !url.port) ||
        (url.protocol === "http:" && url.hostname === "edu-dev1.ok.ubc.ca" && !url.port) ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

/** Resolve a live temporary login from the database; disabling the feature revokes access immediately. */
export async function liveTemporaryTestUser(
  userId: string,
  db: Pick<typeof prisma, "user"> = prisma,
) {
  if (!temporaryTestUsersEnabled()) return false;
  return !!(await db.user.findFirst({
    where: {
      id: userId,
      isTemporaryTestUser: true,
      isTestStudent: true,
      isActive: true,
      role: "STUDENT",
      temporaryTestUserExpiresAt: { gt: new Date() },
    },
    select: { id: true },
  }));
}

/** Create only a new student identity. Caller must authorize any requested course first. */
export async function createTemporaryTestUser(
  courseId?: string,
  minutes = TEMPORARY_TEST_USER_MINUTES,
) {
  if (
    !temporaryTestUsersEnabled() ||
    !Number.isInteger(minutes) ||
    minutes < 5 ||
    minutes > MAX_TEMPORARY_TEST_USER_MINUTES
  )
    throw new Error("Temporary test users unavailable or invalid lifetime");
  const email = `test-${randomUUID()}@temporary.eduai.invalid`;
  const userId = randomUUID();
  const password = randomBytes(32).toString("base64url");
  const passwordHash = await hashPassword(password);
  const expiresAt = new Date(Date.now() + minutes * 60_000);
  // Commit the credential and optional enrollment with the user so partial creation cannot survive.
  const user = await prisma.user.create({
    data: {
      id: userId,
      email,
      name: "Temporary Test Student",
      role: "STUDENT",
      isTestStudent: true,
      isTemporaryTestUser: true,
      temporaryTestUserExpiresAt: expiresAt,
      emailVerified: true,
      authorizedUnits: [],
      accounts: {
        create: {
          accountId: userId,
          providerId: "credential",
          password: passwordHash,
          passwordChangedAt: new Date(),
        },
      },
      enrollments: courseId ? { create: { courseId, role: "STUDENT" } } : undefined,
    },
    select: { id: true },
  });
  // Credentials are returned once and must never be logged.
  return { userId: user.id, email, password, expiresAt };
}

/** Delete at most one bounded batch per tick. Always clean expired markers, even after opt-out. */
export async function reapExpiredTemporaryTestUsers(now = new Date(), signal?: AbortSignal) {
  if (signal?.aborted) return 0;
  const rows = await prisma.user.findMany({
    where: {
      isTemporaryTestUser: true,
      isTestStudent: true,
      role: "STUDENT",
      temporaryTestUserExpiresAt: { lte: now },
    },
    select: { id: true },
    orderBy: { temporaryTestUserExpiresAt: "asc" },
    take: 100,
  });
  if (!rows.length || signal?.aborted) return 0;
  const result = await prisma.user.deleteMany({
    where: {
      id: { in: rows.map((row) => row.id) },
      isTemporaryTestUser: true,
      isTestStudent: true,
      role: "STUDENT",
      temporaryTestUserExpiresAt: { lte: now },
    },
  });
  return result.count;
}
