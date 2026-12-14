// @vitest-environment node
/** Core provisioning contract: co-instructors share one synthetic learner, never a credential. */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import prisma from "~/lib/prisma.server";
import { ensureCourseTestStudent } from "~/lib/courses/test-student.server";
import {
  addEnrollment,
  deactivateEnrollment,
  getCourseEnrollmentsPage,
  updateEnrollmentRole,
} from "~/lib/courses/enrollments.server";

it("provisions once under concurrency and removes only the synthetic learner on course deletion", async () => {
  const course = await prisma.course.create({
    data: {
      name: "Preview fixture",
      code: randomUUID(),
      section: "001",
      term: "W1",
      year: 2026,
      startDate: new Date(),
    },
  });
  try {
    const provision = () => prisma.$transaction((tx) => ensureCourseTestStudent(tx, course.id));
    const [first, second] = await Promise.all([provision(), provision()]);
    expect(second).toEqual(first);
    const learner = await prisma.user.findUniqueOrThrow({
      where: { id: first.id },
      include: { accounts: true, enrollments: true },
    });
    expect(learner).toMatchObject({
      role: "STUDENT",
      isTestStudent: true,
      testStudentCourseId: course.id,
      accounts: [],
      enrollments: [{ courseId: course.id, role: "STUDENT", isActive: true }],
    });
    // The identity participates in student authorization, not in roster management.
    expect(await getCourseEnrollmentsPage(course.id, { cursor: null, limit: 10 })).toMatchObject({
      page: [],
      total: 0,
    });
    const enrollmentId = learner.enrollments[0]!.id;
    expect((await updateEnrollmentRole(course.id, enrollmentId, { role: "TA" })).status).toBe(
      "404",
    );
    expect((await deactivateEnrollment(course.id, enrollmentId)).status).toBe("404");
    expect((await addEnrollment(course.id, { userId: first.id, role: "TA" }, 4)).status).toBe(
      "422",
    );
    await prisma.course.delete({ where: { id: course.id } });
    expect(await prisma.user.findUnique({ where: { id: first.id } })).toBeNull();
  } finally {
    // Remove the fixture even when a concurrency assertion fails.
    await prisma.course.deleteMany({ where: { id: course.id } });
  }
});
