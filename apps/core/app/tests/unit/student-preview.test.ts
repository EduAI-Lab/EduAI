// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  course: { findFirst: vi.fn(), findMany: vi.fn() },
  courseTopic: { findMany: vi.fn() },
  enrollment: { findMany: vi.fn() },
  courseMaterial: { findMany: vi.fn() },
  canvasMaterialExclusion: { findMany: vi.fn() },
}));

vi.mock("~/lib/prisma.server", () => ({ default: db }));
vi.mock("~/lib/courses/instructors.server", () => ({
  getCourseInstructors: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("~/lib/courses/dto.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/courses/dto.server")>()),
  serializeCourseForApi: vi.fn().mockReturnValue({ name: "Course" }),
}));

import { serializeCourseForApi } from "~/lib/courses/dto.server";
import {
  canStartStudentPreview,
  endStudentPreview,
  hasStudentPreview,
  loadStudentPreview,
  startStudentPreview,
} from "~/lib/courses/student-preview.server";

const url = new URL("http://localhost/student-preview/course");
const teaching = {
  deletedAt: null,
  enrollments: { some: { userId: "instructor", isActive: true, role: "INSTRUCTOR" } },
};

describe("student preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.course.findMany.mockResolvedValue([]);
    db.courseTopic.findMany.mockResolvedValue([]);
    db.enrollment.findMany.mockResolvedValue([]);
    db.courseMaterial.findMany.mockResolvedValue([]);
    db.canvasMaterialExclusion.findMany.mockResolvedValue([{ canvasFileId: "excluded-file" }]);
    vi.stubEnv("BETTER_AUTH_SECRET", "student-preview-test-secret");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("binds the signed cookie to the current session and expires it after 30 minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const cookie = await startStudentPreview("session-1");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    const request = new Request(url, { headers: { Cookie: cookie.split(";")[0] } });

    await expect(hasStudentPreview(request, "session-1")).resolves.toBe(true);
    await expect(hasStudentPreview(request, "session-2")).resolves.toBe(false);
    await expect(hasStudentPreview(new Request(url), "session-1")).resolves.toBe(false);
    vi.setSystemTime(new Date("2026-12-01T00:30:00Z"));
    await expect(hasStudentPreview(request, "session-1")).resolves.toBe(false);
    await expect(endStudentPreview()).resolves.toContain("Max-Age=0");
  });

  it("requires an active instructor enrollment at entry and when loading any preview course", async () => {
    db.course.findFirst.mockResolvedValue(null);
    await expect(canStartStudentPreview("instructor", "course")).resolves.toBe(false);
    await expect(loadStudentPreview("instructor", "course", url)).resolves.toBeNull();
    expect(db.course.findFirst).toHaveBeenCalledTimes(2);
    for (const call of db.course.findFirst.mock.calls) {
      expect(call[0].where).toEqual({ ...teaching, id: "course" });
    }
    expect(db.course.findMany).not.toHaveBeenCalled();
  });

  it("shows unpublished courses in the switcher without fetching their student content", async () => {
    db.course.findFirst.mockResolvedValue({ id: "course", name: "Course", isPublished: false });
    db.course.findMany.mockResolvedValue([
      { id: "course", name: "Course", code: "C1", isPublished: false },
      { id: "other", name: "Other", code: "C2", isPublished: true },
    ]);
    const result = await loadStudentPreview("instructor", "course", url);
    expect(result?.courses.map(({ id }) => id)).toEqual(["course", "other"]);
    expect(result?.view).toBeNull();
    expect(db.course.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: teaching }));
    expect(db.courseTopic.findMany).not.toHaveBeenCalled();
    expect(db.courseMaterial.findMany).not.toHaveBeenCalled();
  });

  it("uses the student projection and filters file and topic visibility", async () => {
    db.course.findFirst.mockResolvedValue({
      id: "course",
      name: "Course",
      isPublished: true,
      studentFilesVisible: true,
    });
    await loadStudentPreview("instructor", "course", url);
    expect(serializeCourseForApi).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ audience: "student", detail: true }),
    );
    expect(db.courseTopic.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          courseId: "course",
          deletedAt: null,
          reviewStatus: "ACCEPTED",
          visibleToStudents: true,
        }),
      }),
    );
    expect(db.courseMaterial.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          courseId: "course",
          deletedAt: null,
          status: "READY",
          visibleToStudents: true,
          unpublishedAt: null,
          derivedTopics: { none: { topic: expect.objectContaining({ visibleToStudents: false }) } },
          AND: expect.arrayContaining([
            { OR: [{ externalId: null }, { externalId: { notIn: ["excluded-file"] } }] },
          ]),
        }),
      }),
    );
  });

  it("does not look up a direct file request when students cannot browse files", async () => {
    db.course.findFirst.mockResolvedValue({
      id: "course",
      name: "Course",
      isPublished: true,
      studentFilesVisible: false,
    });
    const result = await loadStudentPreview(
      "instructor",
      "course",
      new URL("?file=staff-file", url),
    );
    expect(result?.view?.file).toBeNull();
    expect(db.courseMaterial.findMany).not.toHaveBeenCalled();
    expect(db.canvasMaterialExclusion.findMany).not.toHaveBeenCalled();
  });
});

it("uses the auth cookie domain and separates development and production cookie names", async () => {
  vi.stubEnv("BETTER_AUTH_SECRET", "student-preview-test-secret");
  vi.stubEnv("COOKIE_DOMAIN", ".eduai.ok.ubc.ca");
  vi.stubEnv("COOKIE_PREFIX", "eduai-dev");
  const cookie = await startStudentPreview("session");
  expect(cookie).toContain("Domain=.eduai.ok.ubc.ca");
  expect(cookie).toMatch(/^eduai-dev\.eduai_student_preview_session=/);
  expect(await endStudentPreview()).toContain("Domain=.eduai.ok.ubc.ca");
  vi.unstubAllEnvs();
});
