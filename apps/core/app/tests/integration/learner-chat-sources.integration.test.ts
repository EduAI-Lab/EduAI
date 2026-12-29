// @vitest-environment node
//
// #1963: what a student's course chat may say about where an answer came from.
// Real Postgres + pgvector; only the embedding provider call is mocked, with one
// fixed vector for the seeded chunk and every query (similarity is always 1).

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import prisma from "~/lib/prisma.server";

const FIXED_EMBEDDING = vi.hoisted(() => Array.from({ length: 1024 }, (_, i) => (i + 1) * 0.0001));

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);
vi.mock("ai", () => ({
  embed: vi.fn().mockResolvedValue({ embedding: FIXED_EMBEDDING }),
  embedMany: vi.fn(),
}));
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: vi.fn(() => ({ embedding: vi.fn(() => ({})) })),
}));
vi.mock("@ai-sdk/google", () => ({ createGoogleGenerativeAI: vi.fn() }));
vi.mock("ollama-ai-provider", () => ({ createOllama: vi.fn() }));

import { findRelevantContent } from "~/lib/ai/embedding";
import { loadLearnerTopicsByMaterial } from "~/lib/chat/learner-sources.server";
import { seedCourse, cleanupRbac } from "../helpers/rbac";
import { seedMaterial, seedMaterialChunkWithEmbedding } from "../helpers/materials";
import { seedTestDisciplines } from "../helpers/disciplines";

const seededCourseIds: string[] = [];
const ORIGINAL_ENV = {
  EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
  EMBEDDING_DIMENSION: process.env.EMBEDDING_DIMENSION,
  RAG_HYBRID_BM25: process.env.RAG_HYBRID_BM25,
};

beforeAll(async () => {
  await seedTestDisciplines();
  process.env.EMBEDDING_PROVIDER = "cloud";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.EMBEDDING_DIMENSION = "1024";
  delete process.env.OLLAMA_BASE_URL;
});

afterAll(async () => {
  await prisma.courseTopic.deleteMany({ where: { courseId: { in: seededCourseIds } } });
  await prisma.courseMaterial.deleteMany({ where: { courseId: { in: seededCourseIds } } });
  await cleanupRbac({ courseIds: seededCourseIds });
  await prisma.$disconnect();
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  delete process.env.RAG_HYBRID_BM25;
});

async function seedCourseWithChunk(title: string) {
  const course = await seedCourse({ isPublished: true, department: "COSC" });
  seededCourseIds.push(course.id);
  const material = await seedMaterial({ courseId: course.id, title });
  await seedMaterialChunkWithEmbedding(material.id, FIXED_EMBEDDING, `chunk of ${title}`);
  return { course, material };
}

describe("findRelevantContent names the material each hit came from (#1963)", () => {
  it.each([
    ["vector", ""],
    ["hybrid BM25", "1"],
  ])("on the %s path", async (_path, hybrid) => {
    process.env.RAG_HYBRID_BM25 = hybrid;
    const { course, material } = await seedCourseWithChunk(`Lecture ${hybrid || "v"}.pdf`);

    const hits = await findRelevantContent(`chunk of Lecture ${hybrid || "v"}.pdf`, course.id, 4);

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ materialId: material.id, materialTitle: material.title });
  });
});

describe("findRelevantContent and material categories (#1910)", () => {
  async function seedCategorized(title: string, category: "QUIZ" | "SOLUTION") {
    const seeded = await seedCourseWithChunk(title);
    await prisma.courseMaterial.update({ where: { id: seeded.material.id }, data: { category } });
    return seeded;
  }

  it.each([
    ["vector", ""],
    ["hybrid BM25", "1"],
  ])("never returns a quiz to a student on the %s path", async (_path, hybrid) => {
    process.env.RAG_HYBRID_BM25 = hybrid;
    const { course } = await seedCategorized(`Quiz ${hybrid || "v"}`, "QUIZ");

    const hits = await findRelevantContent(
      `chunk of Quiz ${hybrid || "v"}`,
      course.id,
      4,
      undefined,
      true,
    );

    expect(hits).toEqual([]);
  });

  it("still returns a quiz to staff", async () => {
    const { course, material } = await seedCategorized("Quiz staff", "QUIZ");

    const hits = await findRelevantContent("chunk of Quiz staff", course.id, 4);

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ materialId: material.id, category: "QUIZ" });
  });

  it.each([
    ["vector", ""],
    ["hybrid BM25", "1"],
  ])("tells a student turn each hit's category on the %s path", async (_path, hybrid) => {
    process.env.RAG_HYBRID_BM25 = hybrid;
    const { course, material } = await seedCategorized(`Sol ${hybrid || "v"}`, "SOLUTION");

    const hits = await findRelevantContent(
      `chunk of Sol ${hybrid || "v"}`,
      course.id,
      4,
      undefined,
      true,
    );

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ materialId: material.id, category: "SOLUTION" });
  });
});

describe("findRelevantContent category allow-list (#2387)", () => {
  // One course holding a lecture and a solution chunk with the same embedding,
  // so only the category filter can separate them.
  async function seedLectureAndSolution(tag: string) {
    const { course, material: lecture } = await seedCourseWithChunk(`Lecture ${tag}`);
    const solution = await seedMaterial({
      courseId: course.id,
      title: `Solution ${tag}`,
      category: "SOLUTION",
    });
    await seedMaterialChunkWithEmbedding(solution.id, FIXED_EMBEDDING, `chunk of Solution ${tag}`);
    return { course, lecture, solution };
  }

  it.each([
    ["vector", ""],
    ["hybrid BM25", "1"],
  ])("ranks only the requested categories on the %s path", async (_path, hybrid) => {
    process.env.RAG_HYBRID_BM25 = hybrid;
    const { course, solution } = await seedLectureAndSolution(`only ${hybrid || "v"}`);

    const hits = await findRelevantContent("chunk of", course.id, 6, undefined, false, undefined, {
      categories: ["SOLUTION"],
    });

    expect(hits.map((hit) => hit.materialId)).toContain(solution.id);
    expect(hits.every((hit) => hit.category === "SOLUTION")).toBe(true);
  });

  it.each([
    ["vector", ""],
    ["hybrid BM25", "1"],
  ])("applies no category filter when none is given on the %s path", async (_path, hybrid) => {
    process.env.RAG_HYBRID_BM25 = hybrid;
    const { course, lecture, solution } = await seedLectureAndSolution(`all ${hybrid || "v"}`);

    const hits = await findRelevantContent("chunk of", course.id, 6);

    expect(hits.map((hit) => hit.materialId)).toEqual(
      expect.arrayContaining([lecture.id, solution.id]),
    );
  });
});

describe("loadLearnerTopicsByMaterial against real rows (#1963)", () => {
  it("returns only accepted, live, non-fallback topics of this course", async () => {
    const { course, material } = await seedCourseWithChunk("Lab 14.pdf");
    const other = await seedCourseWithChunk("Other.pdf");
    const linked = (
      name: string,
      extra: Partial<{ reviewStatus: "SUGGESTED"; deletedAt: Date }> = {},
    ) =>
      prisma.courseTopic.create({
        data: {
          courseId: course.id,
          name,
          sources: { create: [{ materialId: material.id }] },
          ...extra,
        },
      });
    await linked("Data cleaning");
    await linked("Labs");
    await linked("Unreviewed", { reviewStatus: "SUGGESTED" });
    await linked("Uncategorized");
    await linked("Gone", { deletedAt: new Date() });
    await prisma.courseTopic.create({
      data: {
        courseId: other.course.id,
        name: "Elsewhere",
        sources: { create: [{ materialId: other.material.id }] },
      },
    });

    const topics = await loadLearnerTopicsByMaterial(course.id, [
      { content: "c", similarity: 1, materialTitle: "Lab 14.pdf", materialId: material.id },
      { content: "c", similarity: 1, materialTitle: "Other.pdf", materialId: other.material.id },
    ]);

    expect(topics.get(material.id)).toEqual(["Data cleaning", "Labs"]);
    expect(topics.has(other.material.id)).toBe(false);
  });
});
