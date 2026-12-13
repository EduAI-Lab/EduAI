/** Learner loaders must not admit a staff session as a substitute for a Core-issued learner. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireClientUser = vi.fn().mockResolvedValue({ id: "u1", name: "Viewer", role: "STUDENT" });

vi.mock("~/lib/client-auth", () => ({
  requireClientUser: (...args: unknown[]) => requireClientUser(...args),
}));

vi.mock("~/lib/api", () => ({
  default: {
    courseById: vi.fn().mockResolvedValue({ id: 1, title: "Course 1" }),
    modulesForCourse: vi.fn().mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 25 }),
    moduleById: vi.fn().mockResolvedValue({ id: 10, title: "Module A", courseOfferingId: 1 }),
    lessonsForModule: vi.fn().mockResolvedValue({ data: [], total: 0 }),
    moduleContext: vi.fn().mockResolvedValue({ moduleOrdinal: 1 }),
    lessonById: vi.fn().mockResolvedValue({ id: 3, title: "Lesson 1", moduleId: 10 }),
    activitiesForLesson: vi.fn().mockResolvedValue({ data: [], total: 0 }),
  },
  FULL_TREE_READ_PAGE_SIZE: 200,
}));

const LEARNER_ROLES = ["STUDENT", "TA"];

beforeEach(() => {
  requireClientUser.mockClear();
});

describe("student.course clientLoader role gate (#1660)", () => {
  it("admits only STUDENT and TA", async () => {
    const { clientLoader } = await import("~/routes/student.course");
    await clientLoader({
      params: { courseId: "1" },
      request: new Request("http://x/student/courses/1"),
    } as never);
    expect(requireClientUser).toHaveBeenCalledWith(LEARNER_ROLES);
  });
});

describe("student.module clientLoader role gate (#1660)", () => {
  it("admits only STUDENT and TA", async () => {
    const { clientLoader } = await import("~/routes/student.module");
    await clientLoader({ params: { moduleId: "10" } } as never);
    expect(requireClientUser).toHaveBeenCalledWith(LEARNER_ROLES);
  });
});

describe("student.lesson clientLoader role gate (#1660)", () => {
  it("admits only STUDENT and TA", async () => {
    const { clientLoader } = await import("~/routes/student.lesson");
    await clientLoader({ params: { lessonId: "3" } } as never);
    expect(requireClientUser).toHaveBeenCalledWith(LEARNER_ROLES);
  });
});
