import { createCookie } from "react-router";
import { z } from "zod";
import { resolveAuthCookieDomain, resolveAuthCookiePrefix } from "~/lib/auth/cookie-domain";
import { accessLevelFor } from "~/lib/auth/course-access.server";
import { COURSE_STAFF_SELECT, serializeCourseForApi } from "~/lib/courses/dto.server";
import { getCourseInstructors } from "~/lib/courses/instructors.server";
import {
  materialGateFor,
  previewExcerpt,
  readMaterialForViewer,
} from "~/lib/materials/viewable-material.server";
import prisma from "~/lib/prisma.server";
import { canViewMaterial } from "~/lib/rbac/permissions";
import { LEARNER_TOPIC_WHERE } from "~/lib/topics/learner-view.server";

const FILE_PAGE_SIZE = 30;

const PREVIEW_SECONDS = 30 * 60;
const previewSession = z.object({ sessionId: z.string(), expiresAt: z.number() });

function previewCookie() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for student preview.");
  const domain = resolveAuthCookieDomain();
  const name = domain
    ? `${resolveAuthCookiePrefix()}.eduai_student_preview_session`
    : "eduai_student_preview_session";
  return createCookie(name, {
    domain,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: PREVIEW_SECONDS,
    secrets: [secret],
  });
}

export async function hasStudentPreview(request: Request, sessionId: string) {
  const header = request.headers.get("Cookie");
  if (!header?.includes("eduai_student_preview_session=")) return false;
  const parsed = previewSession.safeParse(await previewCookie().parse(header));
  return (
    parsed.success && parsed.data.sessionId === sessionId && parsed.data.expiresAt > Date.now()
  );
}

export function startStudentPreview(sessionId: string) {
  return previewCookie().serialize({ sessionId, expiresAt: Date.now() + PREVIEW_SECONDS * 1_000 });
}

export function endStudentPreview() {
  return previewCookie().serialize("", { maxAge: 0 });
}

/** Preview requires a current teaching relationship even for platform and unit admins. */
function teachingCourses(instructorId: string) {
  return {
    deletedAt: null,
    enrollments: { some: { userId: instructorId, isActive: true, role: "INSTRUCTOR" as const } },
  };
}

export async function canStartStudentPreview(instructorId: string, courseId: string) {
  return Boolean(
    await prisma.course.findFirst({
      where: { ...teachingCourses(instructorId), id: courseId },
      select: { id: true },
    }),
  );
}

export function getPublishedStudentPreviewCourse(instructorId: string, courseId: string) {
  return prisma.course.findFirst({
    where: { ...teachingCourses(instructorId), id: courseId, isPublished: true },
    select: { id: true, name: true, code: true, description: true, term: true, year: true },
  });
}

export async function loadStudentPreview(instructorId: string, courseId: string, url: URL) {
  const teaching = teachingCourses(instructorId);
  const course = await prisma.course.findFirst({
    where: { ...teaching, id: courseId },
    select: COURSE_STAFF_SELECT,
  });
  if (!course) return null;

  const courses = await prisma.course.findMany({
    where: teaching,
    select: { id: true, name: true, code: true, isPublished: true },
    orderBy: [{ code: "asc" }, { id: "asc" }],
  });
  const current = { id: course.id, name: course.name, isPublished: course.isPublished };
  if (!course.isPublished) return { courses, current, view: null };

  const requestedPage = Number(url.searchParams.get("page") ?? "1");
  const page =
    Number.isInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 1_000
      ? requestedPage
      : 1;
  const fileId = url.searchParams.get("file");
  const studentAccess = accessLevelFor("student");
  const canReadFiles = canViewMaterial("student", course);
  const [instructors, topics, tas, rows, fileRead] = await Promise.all([
    getCourseInstructors([course.id]),
    prisma.courseTopic.findMany({
      where: { courseId, deletedAt: null, ...LEARNER_TOPIC_WHERE },
      select: { name: true },
      orderBy: { name: "asc" },
    }),
    prisma.enrollment.findMany({
      where: { courseId, isActive: true, role: "TA" },
      select: { id: true, user: { select: { name: true } } },
      orderBy: { enrolledAt: "asc" },
    }),
    canReadFiles
      ? materialGateFor(courseId, studentAccess).then((gate) =>
          prisma.courseMaterial.findMany({
            where: { courseId, deletedAt: null, status: "READY", ...gate },
            select: { id: true, title: true },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * FILE_PAGE_SIZE,
            take: FILE_PAGE_SIZE + 1,
          }),
        )
      : [],
    canReadFiles && fileId
      ? readMaterialForViewer({ courseId, materialId: fileId, access: studentAccess })
      : null,
  ]);
  const material =
    fileRead?.status === "ok" && fileRead.material.status === "READY" ? fileRead.material : null;

  return {
    courses,
    current,
    view: {
      course: serializeCourseForApi(course, {
        audience: "student",
        detail: true,
        instructors: instructors.get(course.id) ?? [],
      }),
      topics,
      tas,
      files: rows.slice(0, FILE_PAGE_SIZE),
      page,
      hasMore: page < 1_000 && rows.length > FILE_PAGE_SIZE,
      file: material ? { title: material.title, ...previewExcerpt(material.rawText) } : null,
      fileUnavailable: Boolean(fileId && !material),
    },
  };
}
