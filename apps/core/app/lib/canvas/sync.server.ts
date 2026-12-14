import { REAL_PARTICIPANT_WHERE } from "~/lib/courses/real-participant";
import { EnrollmentRole, Prisma } from "@prisma/client";
import type { CanvasCourseApi } from "~/lib/canvas/client.server";
import {
  CANVAS_EXTERNAL_SOURCE,
  getCanvasCourseWithTerm,
  listTeacherCanvasCourses,
} from "~/lib/canvas/client.server";
import {
  ensureInstructorEnrollment,
  getInstructorSyncedCanvasExternalIds,
  requireCanvasCredentials,
  upsertCoreCourseFromCanvas,
} from "~/lib/canvas/courses.server";
import {
  deactivateDroppedCanvasEnrollments,
  linkEnrollmentsFromStagingForCourse,
} from "~/lib/canvas/enrollment-link.server";
import { deactivateCourseRoster, syncCourseRoster } from "~/lib/canvas/roster.server";
import type {
  SyncCanvasCourseResult,
  SyncCanvasCoursesResult,
  UnsyncCanvasCourseResult,
} from "~/lib/canvas/schemas";
import prisma from "~/lib/prisma.server";

async function findCanvasCourseByExternalId(
  canvasCourseId: string,
  fetchImpl: typeof fetch,
  userId: string,
): Promise<CanvasCourseApi | null> {
  const credentials = await requireCanvasCredentials(userId);
  return getCanvasCourseWithTerm(credentials, canvasCourseId, fetchImpl);
}

async function syncSingleCanvasCourse(
  userId: string,
  canvasCourseId: string,
  fetchImpl: typeof fetch,
): Promise<Omit<SyncCanvasCourseResult, "canvasId">> {
  const credentials = await requireCanvasCredentials(userId);
  const canvasCourse = await findCanvasCourseByExternalId(canvasCourseId, fetchImpl, userId);

  if (!canvasCourse) {
    throw new Error(`Canvas course ${canvasCourseId} not found or not taught by this account`);
  }

  // CANVAS-04 (#225 / #1195): serialize concurrent instructor syncs for the same
  // Core course with a Postgres transaction-scoped advisory lock so lastSeenAt /
  // deactivation sweeps cannot race. Capture the sweep boundary *after* the
  // lock so a waiting sync cannot preserve rows written by the preceding sync
  // (those rows would have lastSeenAt newer than a pre-lock syncStartedAt).
  const runSyncTransaction = () =>
    prisma.$transaction(
      async (tx) => {
        // Lock the stable external identity before touching the course row. Unsync
        // takes the same lock first, preventing row-lock/advisory-lock inversion.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`canvas-course:${canvasCourseId}`}))`;
        const coreCourse = await upsertCoreCourseFromCanvas(canvasCourse, tx);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`canvas-sync:${coreCourse.id}`}))`;
        await ensureInstructorEnrollment(coreCourse.id, userId, tx);
        const syncStartedAt = new Date();

        const rosterMembersSynced = await syncCourseRoster({
          credentials,
          coreCourseId: coreCourse.id,
          canvasCourseId,
          syncedByUserId: userId,
          syncStartedAt,
          fetchImpl,
          db: tx,
        });

        const { linked, skippedUncorroborated } = await linkEnrollmentsFromStagingForCourse(
          coreCourse.id,
          tx,
        );
        await deactivateDroppedCanvasEnrollments(coreCourse.id, tx);

        return {
          coreCourseId: coreCourse.id,
          rosterMembersSynced,
          enrollmentsLinked: linked,
          enrollmentsSkipped: skippedUncorroborated,
        };
      },
      { maxWait: 15_000, timeout: 120_000 },
    );

  try {
    return await runSyncTransaction();
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }

    // The failed transaction has rolled back. Retry once from the lock onward
    // so a concurrent winner can be adopted without weakening roster atomicity.
    return runSyncTransaction();
  }
}

async function unsyncSingleCanvasCourse(
  userId: string,
  canvasCourseId: string,
): Promise<Omit<UnsyncCanvasCourseResult, "canvasId">> {
  const course = await prisma.course.findFirst({
    where: {
      externalSource: CANVAS_EXTERNAL_SOURCE,
      externalId: canvasCourseId,
      deletedAt: null,
      enrollments: {
        some: {
          userId,
          role: EnrollmentRole.INSTRUCTOR,
          isActive: true,
        },
      },
    },
    select: { id: true },
  });

  if (!course) {
    throw new Error(`Synced course ${canvasCourseId} not found for this instructor`);
  }

  // Serialize sync and unsync decisions for a shared Core course. Instructors
  // can independently connect the same Canvas course, so student/TA and roster
  // state is course-owned and must only be torn down by the final instructor.
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`canvas-course:${canvasCourseId}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`canvas-sync:${course.id}`}))`;

      await tx.enrollment.updateMany({
        where: {
          courseId: course.id,
          userId,
          role: EnrollmentRole.INSTRUCTOR,
        },
        data: { isActive: false },
      });

      const activeInstructors = await tx.enrollment.count({
        where: {
          courseId: course.id,
          role: EnrollmentRole.INSTRUCTOR,
          isActive: true,
        },
      });

      if (activeInstructors > 0) {
        return;
      }

      await tx.enrollment.updateMany({
        where: {
          courseId: course.id,
          externalSource: CANVAS_EXTERNAL_SOURCE,
          user: REAL_PARTICIPANT_WHERE,
          role: { in: [EnrollmentRole.STUDENT, EnrollmentRole.TA] },
          isActive: true,
        },
        data: { isActive: false },
      });

      await deactivateCourseRoster(course.id, tx);

      await tx.course.update({
        where: { id: course.id },
        data: { isActive: false, deletedAt: new Date() },
      });
    },
    { maxWait: 15_000, timeout: 30_000 },
  );

  return { coreCourseId: course.id };
}

/**
 * Pure delta between currently synced Canvas ids and the instructor's new selection.
 *
 * `liveCanvasIds` restricts unsyncing to courses still visible in the instructor's live
 * Canvas course list. A synced course that has dropped out of that list (term ended, access
 * revoked, etc.) is left untouched rather than unsynced, since the instructor never had a
 * chance to see it in the picker and choose to omit it.
 */
/** Which Canvas courses this save should start syncing, and which to drop. */
export type CanvasSyncDelta = { toSync: string[]; toUnsync: string[] };

export function computeCanvasSyncDelta(
  currentlySynced: Iterable<string>,
  canvasCourseIds: string[],
  liveCanvasIds: Iterable<string>,
): CanvasSyncDelta {
  const syncedSet = new Set(currentlySynced);
  const requested = new Set(canvasCourseIds);
  const liveSet = new Set(liveCanvasIds);

  return {
    toSync: canvasCourseIds,
    toUnsync: [...syncedSet].filter(
      (canvasId) => !requested.has(canvasId) && liveSet.has(canvasId),
    ),
  };
}

/**
 * Syncs checked Canvas courses and unsyncs any the instructor previously synced but omitted,
 * excluding courses that have dropped out of the instructor's live Canvas course list.
 */
export async function syncCanvasCourses(
  userId: string,
  canvasCourseIds: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<SyncCanvasCoursesResult> {
  const credentials = await requireCanvasCredentials(userId);
  const [currentlySynced, liveCourses] = await Promise.all([
    getInstructorSyncedCanvasExternalIds(userId),
    listTeacherCanvasCourses(credentials, fetchImpl),
  ]);
  const liveCanvasIds = liveCourses.map((course) => String(course.id));
  const { toSync, toUnsync } = computeCanvasSyncDelta(
    currentlySynced,
    canvasCourseIds,
    liveCanvasIds,
  );

  const result: SyncCanvasCoursesResult = {
    synced: [],
    unsynced: [],
    errors: [],
  };

  for (const canvasId of toSync) {
    try {
      const syncResult = await syncSingleCanvasCourse(userId, canvasId, fetchImpl);
      result.synced.push({
        canvasId,
        coreCourseId: syncResult.coreCourseId,
        rosterMembersSynced: syncResult.rosterMembersSynced,
        enrollmentsLinked: syncResult.enrollmentsLinked,
        enrollmentsSkipped: syncResult.enrollmentsSkipped,
      });
    } catch (error) {
      result.errors.push({
        canvasId,
        message: error instanceof Error ? error.message : "Sync failed",
      });
    }
  }

  for (const canvasId of toUnsync) {
    try {
      const unsyncResult = await unsyncSingleCanvasCourse(userId, canvasId);
      result.unsynced.push({
        canvasId,
        coreCourseId: unsyncResult.coreCourseId,
      });
    } catch (error) {
      result.errors.push({
        canvasId,
        message: error instanceof Error ? error.message : "Unsync failed",
      });
    }
  }

  return result;
}
