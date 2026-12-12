/** Core owns preview authorization. A test account or enrollment by itself is never a login. */
import { randomBytes } from "node:crypto";
import prisma from "~/lib/prisma.server";
import { ensureCourseTestStudent } from "~/lib/courses/test-student.server";
import { lockCourseEnrollmentMutations } from "~/lib/courses/enrollments.server";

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
export async function livePreviewLease(sessionId: string, testUserId: string) {
  const now = new Date();
  const lease = await prisma.studentPreviewSession.findFirst({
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
        user: { isTestStudent: false, emailVerified: true, isActive: true },
      },
    },
    select: { courseId: true, instructorUserId: true, expiresAt: true },
  });
  if (!lease) return null;
  const course = await prisma.course.findFirst({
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
    ? { courseId: lease.courseId, courseName: course.name, expiresAt: lease.expiresAt }
    : null;
}

/** Revoke and wipe Core-owned learning records; retain the lease as a fence until Tutor has purged its data. */
export async function revokePreviewLease(id: string) {
  return prisma.$transaction(async (tx) => {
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
}

/** Reap abandoned sessions even when logout never reached Core (closed browser, expiry, or revocation). */
export async function reapInvalidPreviewLeases(signal?: AbortSignal) {
  let after: string | undefined;
  let revoked = 0;
  for (;;) {
    signal?.throwIfAborted();
    const rows: { id: string; testSessionId: string | null; testUserId: string }[] =
      await prisma.studentPreviewSession.findMany({
        // Keyset pagination remains valid when earlier leases are revoked during this sweep.
        where: after ? { endedAt: null, id: { gt: after } } : { endedAt: null },
        orderBy: { id: "asc" },
        take: 100,
        select: { id: true, testSessionId: true, testUserId: true },
      });
    if (!rows.length) return revoked;
    for (const row of rows) {
      signal?.throwIfAborted();
      if (!row.testSessionId || !(await livePreviewLease(row.testSessionId, row.testUserId))) {
        if (await revokePreviewLease(row.id)) revoked++;
      }
      after = row.id;
    }
  }
}
