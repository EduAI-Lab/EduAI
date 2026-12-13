/** Core provisioning for course-owned preview identities; never creates a credential or login. */
import { randomUUID } from "node:crypto";
import { lockCourseEnrollmentMutations, type TxClient } from "./enrollments.server";

/** Keep provisioning dormant until both apps can exclude and clean up learner data. */
export function courseTestStudentsEnabled() {
  return process.env.STUDENT_PREVIEW_PROVISIONING === "1";
}

/** Within the caller's transaction, allocate the course's single synthetic learner and enrollment. */
export async function ensureCourseTestStudent(tx: TxClient, courseId: string) {
  // Serialize concurrent starts/backfills on the same course, not across the whole platform.
  await lockCourseEnrollmentMutations(tx, courseId);
  const existing = await tx.user.findUnique({
    where: { testStudentCourseId: courseId },
    select: { id: true },
  });
  if (existing) return existing;

  // A reserved, non-deliverable address satisfies the identity schema without borrowing a student number.
  // The nested enrollment is part of creating this internal identity, never a caller-selected role or user.
  return tx.user.create({
    data: {
      name: "Test Student",
      email: `preview-${randomUUID()}@preview.eduai.invalid`,
      role: "STUDENT",
      authorizedUnits: [],
      emailVerified: true,
      isTestStudent: true,
      testStudentCourseId: courseId,
      enrollments: { create: { courseId, role: "STUDENT" } },
    },
    select: { id: true },
  });
}
