// @vitest-environment node
//
// Integration test for material_embeddings vector insert via processMaterialEmbeddings (#54).
// Uses real Postgres + pgvector; mocks only the remote embed API.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";

const EMBEDDING_DIMENSION = 1024;

function makeEmbedding(seed: number): number[] {
  return Array.from({ length: EMBEDDING_DIMENSION }, (_, i) => (seed + i) * 0.0001);
}

const embedMany = vi.fn(async ({ values }: { values: string[] }) => ({
  embeddings: values.map((_, index) => makeEmbedding(index + 1)),
}));

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);
vi.mock("ai", () => ({
  embed: vi.fn(),
  embedMany: (...args: unknown[]) => embedMany(...(args as [Parameters<typeof embedMany>[0]])),
}));

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: vi.fn(() => ({
    embedding: vi.fn(() => ({})),
  })),
}));
vi.mock("@ai-sdk/google", () => ({ createGoogleGenerativeAI: vi.fn() }));
vi.mock("ollama-ai-provider", () => ({ createOllama: vi.fn() }));

import prisma from "~/lib/prisma.server";
import { processMaterialEmbeddings, resetMaterialEmbedLimitForTests } from "~/lib/ai/embedding";
import { generateChecksum, joinSemanticChunks } from "~/lib/ai/file-processing";
import { cleanupRbac, seedCourse } from "../helpers/rbac";

let courseId: string;

beforeAll(async () => {
  const course = await seedCourse({ name: "Vector insert integration" });
  courseId = course.id;
});

afterAll(async () => {
  await cleanupRbac({ courseIds: [courseId] });
  await prisma.$disconnect();
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.EMBEDDING_PROVIDER = "cloud";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.EMBEDDING_DIMENSION = String(EMBEDDING_DIMENSION);
});

describe("processMaterialEmbeddings vector insert (#54)", () => {
  it("persists one embedding row per chunk via $executeRaw", async () => {
    const content =
      "Chapter one covers binary trees and graph traversal. ".repeat(20) +
      "\n\n" +
      "Chapter two covers dynamic programming and memoization. ".repeat(20);

    const material = await prisma.courseMaterial.create({
      data: {
        courseId,
        title: `vector-insert-${Date.now()}`,
        mimeType: "text/plain",
        fileSize: content.length,
        checksum: generateChecksum(content),
        rawText: content,
        status: "PROCESSING",
      },
    });

    await processMaterialEmbeddings(material.id, content);

    const chunkCount = await prisma.materialChunk.count({ where: { materialId: material.id } });
    const embeddingRows = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM material_embeddings me
      JOIN material_chunks mc ON me."chunkId" = mc.id
      WHERE mc."materialId" = ${material.id}
    `;
    const embeddingCount = embeddingRows[0]?.count ?? 0;

    expect(chunkCount).toBeGreaterThan(0);
    expect(embeddingCount).toBe(chunkCount);
    expect(embedMany).toHaveBeenCalled();
  });
});

describe("processMaterialEmbeddings with the local CMPS embedding model (#1931)", () => {
  const LOCAL_ENV = {
    EMBEDDING_PROVIDER: "local",
    VLLM_EMBEDDING_BASE_URL: "http://cmps01.ok.ubc.ca:8001/v1",
    CMPS01_INTERNAL_BASE_URL: "http://cmps01.ok.ubc.ca:8001",
    VLLM_API_KEY: "cmps-test-key",
  } as const;
  const saved: Record<string, string | undefined> = {};
  // Its own course: embedding settings are cached per course, and the cloud
  // test above has already cached `wantsLocal: false` for the shared one.
  let localCourseId: string;

  beforeAll(async () => {
    const course = await seedCourse({ name: "Local embedding chunk limit" });
    localCourseId = course.id;
  });

  afterAll(async () => {
    await cleanupRbac({ courseIds: [localCourseId] });
  });

  beforeEach(() => {
    for (const [key, value] of Object.entries(LOCAL_ENV)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("never sends a semantic chunk wider than the local model's limit", async () => {
    // Upload-path semantic chunks run to 1500 chars; a code-heavy slide of that
    // width exceeds mxbai-embed-large's 512 tokens and failed on every attempt.
    const codeSlide = Array.from(
      { length: 30 },
      (_, i) => `class Shape${i} extends Base { int area() { return w*h; } }`,
    ).join("\n");
    const content = joinSemanticChunks(["# Inheritance\n\nShort intro.", codeSlide]);

    const material = await prisma.courseMaterial.create({
      data: {
        courseId: localCourseId,
        title: `local-chunk-limit-${Date.now()}`,
        mimeType: "application/pdf",
        fileSize: content.length,
        checksum: generateChecksum(content),
        rawText: content,
        status: "PROCESSING",
      },
    });

    await processMaterialEmbeddings(material.id, content);

    const sent = embedMany.mock.calls.flatMap(([args]) => args.values);
    expect(sent.length).toBeGreaterThan(2);
    for (const value of sent) expect(value.length).toBeLessThanOrEqual(480);
    expect(sent.join("\n")).toContain("class Shape29 extends Base");
  });
});

describe("processMaterialEmbeddings shares the embedding slots (#1876)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetMaterialEmbedLimitForTests();
    // clearAllMocks keeps implementations; restore the file's default embedder.
    embedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map((_, index) => makeEmbedding(index + 1)),
    }));
  });

  it("never embeds more materials at once than MATERIAL_EMBED_MAX_CONCURRENT", async () => {
    vi.stubEnv("MATERIAL_EMBED_MAX_CONCURRENT", "1");
    resetMaterialEmbedLimitForTests();

    let active = 0;
    let peak = 0;
    embedMany.mockImplementation(async ({ values }: { values: string[] }) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return { embeddings: values.map((_, index) => makeEmbedding(index + 1)) };
    });

    const materials = await Promise.all(
      [1, 2, 3].map((n) => {
        const content = `Material ${n} covers sorting and searching. `.repeat(10);
        return prisma.courseMaterial.create({
          data: {
            courseId,
            title: `embed-slot-${n}-${Date.now()}`,
            mimeType: "text/plain",
            fileSize: content.length,
            checksum: generateChecksum(content),
            rawText: content,
            status: "PROCESSING",
          },
        });
      }),
    );

    await Promise.all(materials.map((m) => processMaterialEmbeddings(m.id, m.rawText ?? "")));

    expect(peak).toBe(1);
    for (const m of materials) {
      expect(await prisma.materialChunk.count({ where: { materialId: m.id } })).toBeGreaterThan(0);
    }
  });
});
