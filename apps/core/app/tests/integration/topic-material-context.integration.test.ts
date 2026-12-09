// @vitest-environment node
// Only session lookup is substituted. Topic links, access checks, full-text
// ranking, generated tsvectors, and fallback reads use the real test database.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));
import prisma from "~/lib/prisma.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { getTopicMaterialContext } from "~/lib/materials/topic-context.server";
import { action } from "~/routes/api/courses.topic-material-context";

vi.setConfig({ hookTimeout: 60000, testTimeout: 30000 });

let courseId: string, foreignCourseId: string, userId: string;
let a: string, b: string, empty: string, unrelated: string, foreign: string;
let linked: string, secondary: string, shared: string;

async function topic(name: string, course = courseId) {
  return (await prisma.courseTopic.create({ data: { courseId: course, name } })).id;
}
async function file(
  title: string,
  topicIds: string[],
  options: {
    courseId?: string;
    deletedAt?: Date;
    status?: "READY" | "FAILED";
    text?: string;
    chunks?: string[];
  } = {},
) {
  const { chunks = [options.text ?? title], ...extra } = options;
  const { text, ...metadata } = extra;
  const material = await prisma.courseMaterial.create({
    data: {
      courseId,
      title,
      mimeType: "text/plain",
      fileSize: 100,
      checksum: randomUUID(),
      status: "READY",
      rawText: text ?? title,
      ...metadata,
      derivedTopics: { create: topicIds.map((topicId) => ({ topicId })) },
    },
  });
  for (const [index, content] of chunks.entries()) await insertChunk(material.id, index, content);
  return material;
}
async function insertChunk(materialId: string, index: number, content: string) {
  // Required generated tsvector columns intentionally disable Prisma create inputs.
  await prisma.$executeRaw`INSERT INTO material_chunks (id, "materialId", "index", content, "createdAt") VALUES (${randomUUID()}, ${materialId}, ${index}, ${content}, NOW())`;
}
beforeEach(async () => {
  const suffix = randomUUID();
  userId = (
    await prisma.user.create({
      data: { email: `${suffix}@test.ubc.ca`, name: "Context tester", role: "ADMIN" },
    })
  ).id;
  const createCourse = (code: string) =>
    prisma.course.create({
      data: {
        name: code,
        code,
        section: "001",
        term: "W1",
        year: 2026,
        startDate: new Date("2026-09-08"),
      },
    });
  courseId = (await createCourse(`topic-${suffix}`)).id;
  foreignCourseId = (await createCourse(`foreign-${suffix}`)).id;
  a = await topic("Trees");
  b = await topic("Sorting");
  empty = await topic("No files");
  unrelated = await topic("Astronomy");
  foreign = await topic("Foreign", foreignCourseId);
  linked = (
    await file("Trees.txt", [a], {
      text: "TREE_ONLY_CANARY: a tree is an acyclic connected graph.",
    })
  ).id;
  secondary = (
    await file("Sorting.txt", [b], {
      text: "SORT_ONLY_CANARY: mergesort divides and merges sorted sequences.",
    })
  ).id;
  shared = (
    await file("Shared.txt", [a, b], { text: "SHARED_CANARY: compare search trees with sorting." })
  ).id;
  await file("Unrelated.txt", [unrelated], { text: "UNRELATED_CANARY: stellar evolution." });
  await file("Deleted.txt", [a], { deletedAt: new Date(), text: "DELETED_CANARY" });
  await file("Failed.txt", [a], { status: "FAILED", text: "FAILED_CANARY" });
  // Deliberately malformed cross-course link: filtering topicId alone leaks it.
  await file("Foreign.txt", [a], { courseId: foreignCourseId, text: "FOREIGN_CANARY" });
  vi.mocked(getRequestSession).mockResolvedValue({ user: { id: userId, role: "ADMIN" } } as never);
});
afterEach(async () => {
  await prisma.course.deleteMany({
    where: { id: { in: [courseId, foreignCourseId].filter(Boolean) } },
  });
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  vi.clearAllMocks();
});

describe("selected-topic file context with PostgreSQL", () => {
  it("excludes other topics, other courses, failed and deleted materials", async () => {
    const { sources } = await getTopicMaterialContext(courseId, [a], "trees");
    expect(sources.map((source) => source.id).sort()).toEqual([linked, shared].sort());
    expect(JSON.stringify(sources)).not.toMatch(
      /UNRELATED_CANARY|DELETED_CANARY|FAILED_CANARY|FOREIGN_CANARY|SORT_ONLY_CANARY/,
    );
  });
  it("uses the union of primary and secondary files and deduplicates shared files", async () => {
    const { sources } = await getTopicMaterialContext(courseId, [a, b], "search and sorting");
    expect(sources.map((source) => source.id).sort()).toEqual([linked, secondary, shared].sort());
    expect(sources.find((source) => source.id === shared)?.topicIds.sort()).toEqual([a, b].sort());
  });
  it("finds a relevant passage beyond the first four chunks using the real generated tsvector", async () => {
    await prisma.materialChunk.deleteMany({ where: { materialId: linked } });
    for (const row of [
      ...Array.from({ length: 7 }, (_, index) => ({
        materialId: linked,
        index,
        content: "unrelated introduction astronomy planets",
      })),
      {
        materialId: linked,
        index: 7,
        content: "LATE_PASSAGE_CANARY: trees traversal searches vertices of an acyclic graph.",
      },
    ])
      await insertChunk(row.materialId, row.index, row.content);
    const result = await getTopicMaterialContext(
      courseId,
      [a],
      "Please generate a question about trees traversal with clear answers",
    );
    expect(result.sources.find((source) => source.id === linked)?.text).toContain(
      "LATE_PASSAGE_CANARY",
    );
  });
  it("falls back to raw text only for an eligible linked file", async () => {
    await prisma.materialChunk.deleteMany({ where: { materialId: linked } });
    const { sources } = await getTopicMaterialContext(courseId, [a], "");
    expect(sources.find((source) => source.id === linked)?.text).toContain("TREE_ONLY_CANARY");
  });
  it("fails closed when any selected topic lacks usable files", async () => {
    await expect(getTopicMaterialContext(courseId, [a, empty], "")).rejects.toMatchObject({
      code: "SELECTED_TOPICS_HAVE_NO_USABLE_FILES",
      status: 422,
    });
  });
  it("rejects foreign, suggested and deleted topic IDs", async () => {
    await expect(getTopicMaterialContext(courseId, [foreign], "")).rejects.toMatchObject({
      code: "INVALID_SELECTED_TOPICS",
    });
    await prisma.courseTopic.update({ where: { id: a }, data: { reviewStatus: "SUGGESTED" } });
    await expect(getTopicMaterialContext(courseId, [a], "")).rejects.toMatchObject({
      code: "INVALID_SELECTED_TOPICS",
    });
    await prisma.courseTopic.update({
      where: { id: a },
      data: { reviewStatus: "ACCEPTED", deletedAt: new Date() },
    });
    await expect(getTopicMaterialContext(courseId, [a], "")).rejects.toMatchObject({
      code: "INVALID_SELECTED_TOPICS",
    });
  });
  it("enforces the total file-content budget", async () => {
    await prisma.materialChunk.updateMany({
      where: { materialId: { in: [linked, shared] } },
      data: { content: "Trees ".repeat(20000) },
    });
    const result = await getTopicMaterialContext(courseId, [a], "trees");
    expect(result.sources.reduce((sum, source) => sum + source.text.length, 0)).toBeLessThanOrEqual(
      48000,
    );
  });
});

describe("topic context route with real course access", () => {
  const request = () =>
    action({
      request: new Request(`http://localhost/api/courses/${courseId}/topic-material-context`, {
        method: "POST",
        body: JSON.stringify({ topicIds: [a] }),
      }),
      params: { courseId },
      context: {},
    } as never);
  it("returns authorized file passages without cacheable responses", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(
      (await response.json()).sources.map((source: { id: string }) => source.id).sort(),
    ).toEqual([linked, shared].sort());
  });
  it("rejects unauthenticated requests", async () => {
    vi.mocked(getRequestSession).mockResolvedValue(null);
    expect((await request()).status).toBe(401);
  });
  it("denies an enrolled student and permits the same user after becoming a TA", async () => {
    await prisma.user.update({ where: { id: userId }, data: { role: "STUDENT" } });
    const enrollment = await prisma.enrollment.create({
      data: { courseId, userId, role: "STUDENT" },
    });
    vi.mocked(getRequestSession).mockResolvedValue({
      user: { id: userId, role: "STUDENT" },
    } as never);
    expect((await request()).status).toBe(403);
    await prisma.enrollment.update({ where: { id: enrollment.id }, data: { role: "TA" } });
    expect((await request()).status).toBe(200);
  });
});
