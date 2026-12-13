// @vitest-environment node
/** A provisioned learner has course access, but is neither a reportable participant nor a roster target. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import prisma from "~/lib/prisma.server";
import { ensureCourseTestStudent } from "~/lib/courses/test-student.server";
import { getCourseEnrollments, getCourseEnrollmentForUser } from "~/lib/courses/enrollments.server";
import { importEnrollmentRows } from "~/lib/courses/enrollments-csv.server";
import { addCourseTA } from "~/lib/courses/tas.server";
import { updateCourse } from "~/lib/courses/server";
import { ensureInstructorEnrollment } from "~/lib/canvas/courses.server";
import { createBugReport } from "~/lib/bug-reports/server";
import {
  linkEnrollmentsFromStagingForCourse,
  resolveCanvasEnrollmentsForUser,
} from "~/lib/canvas/enrollment-link.server";
import { listChats, resolveChatReadAccess } from "~/lib/chat-history/server";
import {
  getInteractionCountsByModel,
  getPeakUsageHours,
} from "~/lib/db.ai-interaction-stats.server";
import { cleanupRbac, enroll, mockSession, seedCourse, seedUser } from "../helpers/rbac";

vi.mock("~/lib/auth/server", () => ({ auth: { api: { getSession: vi.fn() } } }));

let courseId: string, humanId: string, previewId: string, previewEmail: string, adminId: string;
beforeAll(async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("hex"));
  courseId = (await seedCourse()).id;
  adminId = (await seedUser({ role: "ADMIN" })).id;
  humanId = (await seedUser()).id;
  await enroll(courseId, humanId, "STUDENT");
  previewId = (await prisma.$transaction((tx) => ensureCourseTestStudent(tx, courseId))).id;
  previewEmail = (await prisma.user.findUniqueOrThrow({ where: { id: previewId } })).email;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.chat.deleteMany({ where: { courseId } });
  await cleanupRbac({ courseIds: [courseId], userIds: [humanId, adminId] });
});

it("exports only the real roster but authorizes the preview learner by exact id", async () => {
  expect((await getCourseEnrollments(courseId)).map((row) => row.userId)).toEqual([humanId]);
  expect(await getCourseEnrollmentForUser(courseId, previewId)).toMatchObject({
    role: "STUDENT",
    isActive: true,
  });
});

it("does not let CSV, the TA picker or primary-instructor assignment reassign the learner", async () => {
  const csv = await importEnrollmentRows(
    courseId,
    [{ line: 2, email: previewEmail, role: "TA" }],
    [],
    4,
  );
  expect(csv).toMatchObject({ failed: 1, imported: 0, errors: [{ code: "USER_NOT_FOUND" }] });
  expect(await addCourseTA(courseId, { userId: previewId })).toEqual({ error: "User not found" });
  mockSession({ id: adminId, role: "ADMIN" });
  const response = await updateCourse(
    new Request(`http://localhost/api/courses/${courseId}`, {
      method: "PATCH",
      body: JSON.stringify({ instructorId: previewId }),
    }),
    courseId,
  );
  expect(response.status).toBe(422);
  expect(await getCourseEnrollmentForUser(courseId, previewId)).toMatchObject({
    role: "STUDENT",
    isActive: true,
  });
  expect(
    (await prisma.course.findUniqueOrThrow({ where: { id: courseId } })).instructorId,
  ).toBeNull();
});

it("ignores a matching Canvas identity on both bulk and single-user reconciliation", async () => {
  // Simulate legacy identity data: an empty student number alone is not a protection.
  const studentId = "12345678";
  await prisma.user.update({
    where: { id: previewId },
    data: { studentId, studentIdVerifiedAt: new Date() },
  });
  await prisma.canvasRosterMember.create({
    data: {
      courseId,
      canvasUserId: "preview-fixture",
      sisUserId: studentId,
      email: previewEmail,
      role: "TA",
      lastSeenAt: new Date(),
    },
  });
  expect(await linkEnrollmentsFromStagingForCourse(courseId)).toEqual({
    linked: 0,
    skippedUncorroborated: 0,
  });
  expect(await resolveCanvasEnrollmentsForUser(previewId)).toBe(0);
  await expect(ensureInstructorEnrollment(courseId, previewId)).rejects.toMatchObject({
    code: "P2025",
  });
  expect(await getCourseEnrollmentForUser(courseId, previewId)).toMatchObject({
    role: "STUDENT",
    isActive: true,
  });
});

it("keeps preview chat out of admin history and oversight without hiding it from its owner", async () => {
  const realChat = await prisma.chat.create({ data: { userId: humanId, courseId } });
  const previewChat = await prisma.chat.create({ data: { userId: previewId, courseId } });
  const admin = { id: adminId, role: "ADMIN" };
  expect((await listChats(admin, { courseId })).map((row) => row.id)).toEqual([realChat.id]);
  expect(await resolveChatReadAccess(admin, previewChat.id)).toBeNull();
  expect(
    await resolveChatReadAccess({ id: previewId, role: "STUDENT" }, previewChat.id),
  ).toMatchObject({ isOwner: true });
});

it("does not create a durable support report under a shared reporter identity", async () => {
  expect(
    await createBugReport({ source: "CORE", userId: previewId, description: "Preview fixture" }),
  ).toMatchObject({ ok: false, error: "USER_NOT_FOUND" });
});

it("omits preview turns from both usage reports but retains unattributed historical turns", async () => {
  const createdAt = new Date("2001-02-03T04:00:00Z");
  const modelUsed = `preview-fixture-${courseId}`;
  try {
    await prisma.aIInteraction.createMany({
      data: [humanId, previewId, null].map((userId) => ({
        userId,
        courseId,
        modelUsed,
        createdAt,
        query: "",
        response: "",
      })),
    });
    const window = { dateFrom: createdAt, dateTo: createdAt };
    expect(await getInteractionCountsByModel(window)).toMatchObject([{ modelUsed, count: 2 }]);
    expect((await getPeakUsageHours(window))[4]).toEqual({ hour: 4, count: 2 });
  } finally {
    await prisma.aIInteraction.deleteMany({ where: { courseId, modelUsed } });
  }
});
