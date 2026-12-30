/** Core owns preview authorization. A test account or enrollment by itself is never a login. */
import { randomBytes } from "node:crypto";
import { ForbiddenError } from "@eduai/types";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { ensureCourseTestStudent } from "~/lib/courses/test-student.server";
import { lockCourseEnrollmentMutations, type TxClient } from "~/lib/courses/enrollments.server";
import { passwordExpiryCutoff } from "~/lib/auth/password-expiry.server";
import { redactErrorForConsole } from "~/lib/redact.server";
import { liveTemporaryTestUser } from "./temporary-test-users.server";

const MAX_AGE_MS = 120 * 60 * 1000;

/** Called by the session switcher with the authenticated instructor's session, never a browser-supplied user ID. */
export async function acquirePreviewLease(instructorSessionId: string, courseId: string) {
  return prisma.$transaction(async (tx) => {
    await lockCourseEnrollmentMutations(tx, courseId);
    const now = new Date();
    const parent = await tx.session.findFirst({
      where: {
        id: instructorSessionId,
        expiresAt: { gt: now },
        user: {
          isActive: true,
          emailVerified: true,
          isTestStudent: false,
          enrollments: {
            some: {
              courseId,
              isActive: true,
              role: "INSTRUCTOR",
              course: { isPublished: true, deletedAt: null },
            },
          },
        },
      },
      select: { userId: true, expiresAt: true },
    });
    if (!parent) return { status: "denied" } as const;
    if (
      await tx.studentPreviewSession.findFirst({
        where: { OR: [{ courseId }, { instructorSessionId }] },
      })
    )
      return { status: "busy" } as const;
    const student = await ensureCourseTestStudent(tx, courseId);
    const expiresAt = new Date(Math.min(parent.expiresAt.getTime(), now.getTime() + MAX_AGE_MS));
    // Create both records atomically: no issued token can outlive a failed lease acquisition.
    const session = await tx.session.create({
      data: { userId: student.id, expiresAt, token: randomBytes(32).toString("hex") },
    });
    const lease = await tx.studentPreviewSession.create({
      data: {
        courseId,
        testUserId: student.id,
        instructorUserId: parent.userId,
        instructorSessionId,
        testSessionId: session.id,
        expiresAt,
      },
    });
    return { status: "started", lease, session } as const;
  });
}

/** Validate live parent session and teaching authority on each synthetic session read, not just at entry. */
export async function livePreviewLease(
  sessionId: string,
  testUserId: string,
  db: TxClient = prisma,
) {
  const now = new Date();
  const lease = await db.studentPreviewSession.findFirst({
    where: {
      testSessionId: sessionId,
      testUserId,
      endedAt: null,
      expiresAt: { gt: now },
      testSession: {
        userId: testUserId,
        expiresAt: { gt: now },
        user: { isTestStudent: true, isActive: true, role: "STUDENT" },
      },
      instructorSession: {
        expiresAt: { gt: now },
        user: {
          isTestStudent: false,
          emailVerified: true,
          isActive: true,
          accounts: {
            none: {
              providerId: "credential",
              passwordChangedAt: { lt: passwordExpiryCutoff(now) },
            },
          },
        },
      },
    },
    select: { id: true, courseId: true, instructorUserId: true, expiresAt: true },
  });
  if (!lease) return null;
  const course = await db.course.findFirst({
    where: {
      id: lease.courseId,
      deletedAt: null,
      isPublished: true,
      testStudent: { id: testUserId },
      AND: [
        {
          enrollments: {
            some: { userId: lease.instructorUserId, role: "INSTRUCTOR", isActive: true },
          },
        },
        { enrollments: { some: { userId: testUserId, role: "STUDENT", isActive: true } } },
      ],
    },
    select: { name: true },
  });
  return course
    ? {
        leaseId: lease.id,
        courseId: lease.courseId,
        courseName: course.name,
        expiresAt: lease.expiresAt,
      }
    : null;
}

/** Capture this from the authenticated request, never from the request body or the current course owner. */
export type PreviewWriter = { sessionId: string; testUserId: string };

/** Serialize just the final DB write with exit; never hold the course lock while calling an AI provider. */
export function writeWithPreviewSession<T>(
  writer: PreviewWriter,
  write: (tx: TxClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    // Temporary identities are never shared. Lock the user through the write so the
    // expiry reaper cannot delete it between authorization and persistence.
    const temporary = await tx.user.findFirst({
      where: { id: writer.testUserId, isTemporaryTestUser: true },
      select: { id: true },
    });
    if (temporary) {
      await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ${writer.testUserId} FOR UPDATE`;
      const session = await tx.session.findFirst({
        where: { id: writer.sessionId, userId: writer.testUserId, expiresAt: { gt: new Date() } },
        select: { id: true },
      });
      if (!session || !(await liveTemporaryTestUser(writer.testUserId, tx)))
        throw new ForbiddenError("Temporary test user expired");
      return write(tx);
    }
    const lease = await tx.studentPreviewSession.findUnique({
      where: { testSessionId: writer.sessionId },
      select: { courseId: true },
    });
    if (!lease) throw new ForbiddenError("Student preview ended");
    await lockCourseEnrollmentMutations(tx, lease.courseId);
    if (!(await livePreviewLease(writer.sessionId, writer.testUserId, tx)))
      throw new ForbiddenError("Student preview ended");
    return write(tx);
  });
}

const cleanupReceipt = z.object({
  leaseId: z.string(),
  courseId: z.string(),
  testUserId: z.string(),
});

/** Retry only an already-wiped lease. Missing Tutor configuration, transport errors and stale receipts leave it locked. */
export async function retryPreviewCleanup(id: string): Promise<boolean> {
  const url = process.env.AI_TUTOR_SERVER_URL?.trim();
  const key = process.env.EDUAI_API_KEY?.trim();
  if (!url || !key) return false;
  const lease = await prisma.studentPreviewSession.findFirst({
    where: { id, endedAt: { not: null } },
    select: { courseId: true, testUserId: true },
  });
  if (!lease) return false;
  try {
    // Never forward the service key on a redirect. A 2xx or a not-found response is not proof of erasure.
    const response = await fetch(
      `${url.replace(/\/$/, "")}/api/internal/student-preview/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(lease),
      },
    );
    if (response.status !== 200) return false;
    const receipt = cleanupReceipt.safeParse(await response.json());
    if (
      !receipt.success ||
      receipt.data.leaseId !== id ||
      receipt.data.courseId !== lease.courseId ||
      receipt.data.testUserId !== lease.testUserId
    )
      return false;
  } catch {
    return false;
  }
  // A delayed acknowledgment must never release the next instructor's lock.
  const result = await prisma.studentPreviewSession.deleteMany({
    where: { id, ...lease, endedAt: { not: null } },
  });
  return result.count === 1;
}

/** Revoke and wipe Core-owned learning records; retain the lease as a fence until Tutor has purged its data. */
export async function revokePreviewLease(id: string) {
  const revoked = await prisma.$transaction(async (tx) => {
    const lease = await tx.studentPreviewSession.findUnique({ where: { id } });
    if (!lease) return null;
    await lockCourseEnrollmentMutations(tx, lease.courseId);
    // A delayed retry must not operate on a later preview of the same permanent account.
    if (!(await tx.studentPreviewSession.findUnique({ where: { id } }))) return null;
    await tx.studentPreviewSession.update({
      where: { id },
      data: { endedAt: lease.endedAt ?? new Date() },
    });
    const where = { userId: lease.testUserId };
    // Never wipe an ordinary user on a mismatched cleanup record. A deleted course may already
    // have cascaded its learner; its Tutor cleanup record must still be handed back for retry.
    const learner = await tx.user.findUnique({
      where: { id: lease.testUserId },
      select: { isTestStudent: true, testStudentCourseId: true },
    });
    if (learner && (!learner.isTestStudent || learner.testStudentCourseId !== lease.courseId))
      throw new Error("Preview cleanup identity mismatch");
    await tx.session.deleteMany({ where });
    await tx.chat.deleteMany({ where }); // ChatMessage rows cascade from their thread.
    await tx.assistiveEvent.deleteMany({ where });
    await tx.aIInteraction.deleteMany({ where });
    await tx.userPreference.deleteMany({ where });
    await tx.userProviderSettings.deleteMany({ where });
    return { id, courseId: lease.courseId, testUserId: lease.testUserId };
  });
  if (revoked) await retryPreviewCleanup(id);
  return revoked;
}

/** Reap abandoned sessions. Report row errors to the scheduler only after other leases get their turn. */
export async function reapInvalidPreviewLeases(signal?: AbortSignal) {
  let after: string | undefined;
  let revoked = 0;
  let failed = 0;
  for (;;) {
    signal?.throwIfAborted();
    const rows: {
      id: string;
      endedAt: Date | null;
      testSessionId: string | null;
      testUserId: string;
    }[] = await prisma.studentPreviewSession.findMany({
      // Keyset pagination remains valid when earlier leases are revoked during this sweep.
      where: { id: after ? { gt: after } : undefined },
      orderBy: { id: "asc" },
      take: 100,
      select: { id: true, endedAt: true, testSessionId: true, testUserId: true },
    });
    if (!rows.length) break;
    for (const row of rows) {
      signal?.throwIfAborted();
      try {
        if (row.endedAt) {
          await retryPreviewCleanup(row.id);
        } else if (
          !row.testSessionId ||
          !(await livePreviewLease(row.testSessionId, row.testUserId))
        ) {
          if (await revokePreviewLease(row.id)) revoked++;
        }
      } catch (error) {
        signal?.throwIfAborted();
        failed++;
        // Advance this sweep past the failed lease. The next sweep retries it from the beginning.
        console.error("[PREVIEW_LEASE_REAP_FAILED]", {
          leaseId: row.id,
          error: redactErrorForConsole(error),
        });
      }
      after = row.id;
    }
  }
  if (failed)
    throw new Error(`Preview cleanup failed for ${failed} ${failed === 1 ? "lease" : "leases"}`);
  return revoked;
}
