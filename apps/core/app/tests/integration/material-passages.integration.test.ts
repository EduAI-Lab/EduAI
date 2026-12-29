// @vitest-environment node
//
// #2387: which course passages reach the AI Tutor's tutor and supervisor.
// Real Postgres + pgvector; only the embedding provider call is mocked, with one
// fixed vector for every chunk and query, so visibility and category rules are
// the only things deciding what comes back.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { embed } from "ai";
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

import { findTutorPassages } from "~/lib/materials/tutor-passages.server";
import { seedCourse, cleanupRbac } from "../helpers/rbac";
import {
  seedMaterial,
  seedMaterialChunkWithEmbedding,
  type SeedMaterialOpts,
} from "../helpers/materials";
import { seedTestDisciplines } from "../helpers/disciplines";

const seededCourseIds: string[] = [];
const ORIGINAL_ENV = {
  EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
  EMBEDDING_DIMENSION: process.env.EMBEDDING_DIMENSION,
};

type Fixture = Record<
  | "visibleLecture"
  | "hiddenLecture"
  | "assignment"
  | "hiddenSolution"
  | "futureSolution"
  | "unsure"
  | "quiz"
  | "otherCourseSolution",
  string
>;
let courseId = "";
const ids = {} as Fixture;

async function seedWithChunk(key: keyof Fixture, opts: SeedMaterialOpts) {
  const material = await seedMaterial({ title: key, ...opts });
  await seedMaterialChunkWithEmbedding(material.id, FIXED_EMBEDDING, `chunk of ${key}`);
  ids[key] = material.id;
}

beforeAll(async () => {
  await seedTestDisciplines();
  process.env.EMBEDDING_PROVIDER = "cloud";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.EMBEDDING_DIMENSION = "1024";
  delete process.env.OLLAMA_BASE_URL;

  const course = await seedCourse({ isPublished: true, department: "COSC" });
  const other = await seedCourse({ isPublished: true, department: "COSC" });
  seededCourseIds.push(course.id, other.id);
  courseId = course.id;
  const tomorrow = new Date(Date.now() + 86_400_000);
  await seedWithChunk("visibleLecture", { courseId, category: "LECTURE" });
  await seedWithChunk("hiddenLecture", { courseId, category: "LECTURE", visibleToStudents: false });
  await seedWithChunk("assignment", { courseId, category: "ASSIGNMENT" });
  await seedWithChunk("hiddenSolution", {
    courseId,
    category: "SOLUTION",
    visibleToStudents: false,
  });
  await seedWithChunk("futureSolution", { courseId, category: "SOLUTION", availableAt: tomorrow });
  await seedWithChunk("unsure", { courseId, category: "UNSURE" });
  await seedWithChunk("quiz", { courseId, category: "QUIZ" });
  await seedWithChunk("otherCourseSolution", { courseId: other.id, category: "SOLUTION" });
});

afterAll(async () => {
  await prisma.courseMaterial.deleteMany({ where: { courseId: { in: seededCourseIds } } });
  await cleanupRbac({ courseIds: seededCourseIds });
  await prisma.$disconnect();
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const idsOf = (passages: { materialId: string }[]) =>
  passages.map((passage) => passage.materialId).sort();

describe("findTutorPassages (#2387)", () => {
  it("gives a student only visible lecture and assignment passages for the tutor", async () => {
    const { tutorPassages } = await findTutorPassages(courseId, "chunk of", true, 10);
    expect(idsOf(tutorPassages)).toEqual([ids.visibleLecture, ids.assignment].sort());
  });

  it("gives the supervisor hidden and unreleased solutions and unsure files", async () => {
    const { supervisorPassages } = await findTutorPassages(courseId, "chunk of", true, 10);
    expect(idsOf(supervisorPassages)).toEqual(
      [ids.hiddenSolution, ids.futureSolution, ids.unsure].sort(),
    );
    expect(supervisorPassages.every((p) => p.category !== "LECTURE")).toBe(true);
  });

  it.each([
    ["student", true],
    ["staff", false],
  ])("never returns a quiz or another course's material to %s", async (_who, isStudent) => {
    const { tutorPassages, supervisorPassages } = await findTutorPassages(
      courseId,
      "chunk of",
      isStudent,
      10,
    );
    const all = [...tutorPassages, ...supervisorPassages];
    expect(all.map((p) => p.materialId)).not.toContain(ids.quiz);
    expect(all.map((p) => p.materialId)).not.toContain(ids.otherCourseSolution);
    expect(all.every((p) => p.category !== "QUIZ")).toBe(true);
  });

  it("embeds the turn's query once for both searches", async () => {
    vi.mocked(embed).mockClear();

    await findTutorPassages(courseId, "chunk of (one embedding)", true, 10);

    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("lets staff tutor passages include a hidden lecture", async () => {
    const { tutorPassages } = await findTutorPassages(courseId, "chunk of", false, 10);
    expect(idsOf(tutorPassages)).toContain(ids.hiddenLecture);
  });
});
