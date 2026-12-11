import { beforeEach, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    courseOffering: { findUnique: vi.fn() },
    module: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    topic: { findMany: vi.fn() },
    lesson: { findFirst: vi.fn(), findMany: vi.fn() },
    activity: { findMany: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock("../../src/config/database.js", () => ({ prisma: db }));

import { loadStudentPreview } from "../../src/services/studentPreview.js";

const course = { id: "course", name: "DATA 301" };

beforeEach(() => {
  vi.resetAllMocks();
  db.courseOffering.findUnique.mockResolvedValue({ id: 5, coreOfferingId: "course" });
});

it("requires published, course-scoped ancestors and strips answer keys", async () => {
  db.module.findFirst.mockResolvedValue({ id: 8, title: "Module" });
  db.lesson.findFirst.mockResolvedValue({ id: 9, title: "Lesson", contentMd: null });
  db.activity.findMany.mockResolvedValue([
    {
      id: 4,
      title: "Practice",
      instructionsMd: "Try this",
      config: { question: "What is 1+1?", options: ["1", "2"], answer: "2" },
    },
  ]);
  const result = await loadStudentPreview(course, {
    moduleId: 8,
    lessonId: 9,
    page: 1,
  });
  expect(db.module.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: 8, courseOfferingId: 5, isPublished: true },
    }),
  );
  expect(db.lesson.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ id: 9, moduleId: 8, isPublished: true }),
    }),
  );
  expect(result.data.rows).toEqual([
    {
      id: 4,
      title: "Practice",
      instructionsMd: "Try this",
      question: "What is 1+1?",
      options: { choices: ["1", "2"] },
      hints: [],
      figure: null,
    },
  ]);
});

it("builds the course overview from learner-visible topics and published modules", async () => {
  db.module.findMany.mockResolvedValue([{ id: 8, title: "Module" }]);
  db.module.count.mockResolvedValue(1);
  db.topic.findMany.mockResolvedValue([{ name: "Python" }]);
  const result = await loadStudentPreview(course, { page: 1 });
  expect(db.topic.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { courseOfferingId: 5, learnerVisible: true },
    }),
  );
  expect(db.module.count).toHaveBeenCalledWith({
    where: { courseOfferingId: 5, isPublished: true },
  });
  expect(result.data).toMatchObject({
    course: { id: 5, title: "DATA 301" },
    topics: ["Python"],
    modulesTotal: 1,
  });
});

it("scopes a requested figure to the selected published lesson and offering", async () => {
  db.module.findFirst.mockResolvedValue({ id: 8, title: "Module" });
  db.lesson.findFirst.mockResolvedValue({ id: 9, title: "Lesson", contentMd: null });
  db.activity.findFirst.mockResolvedValue(null);
  const result = await loadStudentPreview(course, {
    moduleId: 8,
    lessonId: 9,
    figureId: 12,
    page: 1,
  });
  expect(db.activity.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        id: 12,
        lessonId: 9,
        lesson: {
          isPublished: true,
          moduleId: 8,
          module: { courseOfferingId: 5, isPublished: true },
        },
      },
    }),
  );
  expect(result).toEqual({ status: 404 });
});
