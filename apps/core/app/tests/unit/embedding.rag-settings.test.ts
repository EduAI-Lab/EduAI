// @vitest-environment node
/**
 * Unit tests for the course-level RAG settings path in findRelevantContent.
 *
 * Resolution order under test:
 *   1. courseSettings.ragTopK / ragSimilarityThreshold (highest priority)
 *   2. caller-supplied limit / similarityThreshold arguments
 *   3. global env default (RAG_SIMILARITY_THRESHOLD, falls back to 0.5)
 */

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

// ---------------------------------------------------------------------------
// Mocks — must be hoisted before any imports that pull in the modules
// ---------------------------------------------------------------------------

// Mock getCourseRagSettings directly — this keeps the embedding tests isolated
// from the cache layer and avoids cross-test state bleed through the module-level Map.
const getCourseRagSettingsMock = vi.hoisted(() => vi.fn());

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);
vi.mock("~/lib/courses/server", () => ({
  getCourseRagSettings: getCourseRagSettingsMock,
}));

const queryRawMock = vi.hoisted(() => vi.fn());
const executeRawMock = vi.hoisted(() => vi.fn());
const courseFindUniqueMock = vi.hoisted(() => vi.fn());

vi.mock("~/lib/prisma.server", () => ({
  default: {
    $queryRaw: queryRawMock,
    // findRelevantContent (#940) wraps a chained `SELECT set_config(...)` GUC
    // statement + the query in a transaction so both run on the same pooled
    // connection. The real PrismaClient accepts an array of pending raw-query
    // promises; mimic that by resolving each entry and returning the results.
    // The version-gate check for ivfflat.iterative_scan / max_probes also goes
    // through $queryRaw (SELECT extversion ...), so default it to a pgvector
    // 0.8+ row; individual tests can override via queryRawMock.mockResolvedValueOnce.
    $executeRaw: executeRawMock,
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    // loadEffectiveEmbeddingSettings inside generateEmbedding also hits prisma.course.findUnique
    // (for embeddingProvider / embeddingModel). Return null so it falls through to server defaults.
    course: { findUnique: courseFindUniqueMock },
  },
}));

// Mock the AI SDK so generateEmbedding never hits the network.
vi.mock("ai", () => ({
  embed: vi.fn().mockResolvedValue({ embedding: [0.1, 0.2, 0.3] }),
  embedMany: vi.fn(),
}));

vi.mock("@ai-sdk/google", () => ({
  createGoogleGenerativeAI: vi.fn(() => ({
    embedding: vi.fn(() => ({ provider: "google-mock", modelId: "gemini-embedding-001" })),
  })),
}));

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: vi.fn(() => ({
    embedding: vi.fn(() => ({ provider: "openai-mock", modelId: "text-embedding-3-small" })),
  })),
}));

// Provide a fake API key so getEmbeddingModel() takes the Google branch.
// EMBEDDING_DIMENSION=3 keeps the expected dimension in sync with our 3-value mock
// embedding and forces getCloudEmbeddingModel into the non-1024 branch that actually
// uses Google (the 1024 branch only accepts OpenRouter / OpenAI).
process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-google-key";
process.env.EMBEDDING_DIMENSION = "3";
const originalEmbeddingProvider = process.env.EMBEDDING_PROVIDER;

import { embed } from "ai";
import {
  findRelevantContent,
  __resetPgvectorIterativeScanCacheForTests,
  clearCourseEmbeddingSettingsCache,
} from "~/lib/ai/embedding";
import { cloudProvidersState } from "../helpers/cloud-providers";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Pull the interpolated values out of the retrieval query's tagged-template
 * mock call. `pgvectorSupportsIterativeScan()` also issues a one-time,
 * process-cached `SELECT extversion ...` via `$queryRaw` — reset via
 * `__resetPgvectorIterativeScanCacheForTests()` in `beforeEach` and always
 * skip that call (index 0) so this keeps pointing at the retrieval query
 * regardless of call order.
 */
function getQueryArgs(callIndex = 0): unknown[] {
  const retrievalCallIndex = callIndex + 1;
  return queryRawMock.mock.calls[retrievalCallIndex].slice(1);
}

beforeEach(() => {
  // Vite loads the developer's apps/core/.env during unit tests. Keep this
  // mocked cloud-provider suite independent of a local Ollama configuration.
  process.env.EMBEDDING_PROVIDER = "cloud";
  vi.clearAllMocks();
  __resetPgvectorIterativeScanCacheForTests();
  // First $queryRaw call in every test is the cached pgvector version check
  // (`SELECT extversion FROM pg_extension ...`); report 0.8.0 so iterative
  // scanning is enabled, matching the repository's minimum supported image.
  queryRawMock.mockResolvedValueOnce([{ extversion: "0.8.0" }]);
  queryRawMock.mockResolvedValue([]);
  // loadEffectiveEmbeddingSettings needs a course row; null = use server-level defaults.
  courseFindUniqueMock.mockResolvedValue(null);
});

afterAll(() => {
  cloudProvidersState.enabled = true;
  if (originalEmbeddingProvider === undefined) delete process.env.EMBEDDING_PROVIDER;
  else process.env.EMBEDDING_PROVIDER = originalEmbeddingProvider;
});

// ---------------------------------------------------------------------------
// Course-level ragTopK
// ---------------------------------------------------------------------------

describe("findRelevantContent — ragTopK", () => {
  it("uses course ragTopK when set, ignoring the caller-supplied limit", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: 3,
      ragSimilarityThreshold: null,
    });

    await findRelevantContent("test query", "course-1", 6);

    const args = getQueryArgs();
    // Last interpolated arg is Number(effectiveLimit)
    const limitArg = args[args.length - 1];
    expect(limitArg).toBe(3);
  });

  it("falls back to the caller-supplied limit when course ragTopK is null", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });

    await findRelevantContent("test query", "course-1", 8);

    const args = getQueryArgs();
    const limitArg = args[args.length - 1];
    expect(limitArg).toBe(8);
  });

  it("falls back to the default limit (6) when course ragTopK is null and no limit passed", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });

    await findRelevantContent("test query", "course-1");

    const args = getQueryArgs();
    const limitArg = args[args.length - 1];
    expect(limitArg).toBe(6);
  });

  it("falls back gracefully when the course row does not exist (null from DB)", async () => {
    getCourseRagSettingsMock.mockResolvedValue(null);

    await findRelevantContent("test query", "missing-course", 4);

    const args = getQueryArgs();
    const limitArg = args[args.length - 1];
    expect(limitArg).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Course-level ragSimilarityThreshold
// ---------------------------------------------------------------------------

describe("findRelevantContent — ragSimilarityThreshold", () => {
  it("uses course ragSimilarityThreshold when set", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: 0.7,
    });

    await findRelevantContent("test query", "course-1");

    const args = getQueryArgs();
    // Interpolation order: queryEmbedding, courseId, queryEmbedding, threshold, limit
    // threshold is the second-to-last arg
    const thresholdArg = args[args.length - 2];
    expect(thresholdArg).toBe(0.7);
  });

  it("falls back to the caller-supplied threshold when course value is null", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });

    await findRelevantContent("test query", "course-1", 6, 0.8);

    const args = getQueryArgs();
    const thresholdArg = args[args.length - 2];
    expect(thresholdArg).toBe(0.8);
  });

  it("falls back to the global env default (0.5) when course value and caller arg are both absent", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });
    delete process.env.RAG_SIMILARITY_THRESHOLD;

    await findRelevantContent("test query", "course-1");

    const args = getQueryArgs();
    const thresholdArg = args[args.length - 2];
    expect(thresholdArg).toBe(0.5);
  });

  it("reads RAG_SIMILARITY_THRESHOLD env var when course and caller values are absent", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });
    process.env.RAG_SIMILARITY_THRESHOLD = "0.65";

    await findRelevantContent("test query", "course-1");

    const args = getQueryArgs();
    const thresholdArg = args[args.length - 2];
    expect(thresholdArg).toBe(0.65);

    delete process.env.RAG_SIMILARITY_THRESHOLD;
  });
});

// ---------------------------------------------------------------------------
// getCourseRagSettings is called with the correct courseId
// ---------------------------------------------------------------------------

describe("findRelevantContent — DB lookup", () => {
  it("calls prisma.course.findUnique with the correct courseId to fetch settings", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });

    await findRelevantContent("test query", "course-abc");

    // getCourseRagSettings is mocked at the module boundary; verify it was called
    // with the correct courseId — the cache + DB logic is tested separately.
    expect(getCourseRagSettingsMock).toHaveBeenCalledWith("course-abc");
  });

  it("maps DB results to { content, similarity, materialTitle }", async () => {
    getCourseRagSettingsMock.mockResolvedValue({
      ragTopK: null,
      ragSimilarityThreshold: null,
    });
    queryRawMock.mockResolvedValue([
      { content: "hello world", similarity: 0.9, material_title: "Lecture 1" },
    ]);

    const results = await findRelevantContent("test query", "course-1");

    expect(results).toEqual([
      { content: "hello world", similarity: 0.9, materialTitle: "Lecture 1" },
    ]);
  });
});

function courseRow(embeddingProvider: string | null, embeddedWithProvider: string | null) {
  return {
    embeddingProvider,
    embeddingModel: null,
    embeddedWithProvider,
    embeddedWithModel: embeddedWithProvider ? "indexed-model" : null,
    lastEmbeddedAt: null,
  };
}

describe("findRelevantContent — index/query provider mismatch (#2275)", () => {
  beforeEach(() => {
    cloudProvidersState.enabled = false;
    clearCourseEmbeddingSettingsCache();
    getCourseRagSettingsMock.mockResolvedValue({ ragTopK: null, ragSimilarityThreshold: null });
  });

  afterAll(() => {
    cloudProvidersState.enabled = true;
  });

  it("skips retrieval without embedding the query when the index came from a cloud model", async () => {
    courseFindUniqueMock.mockResolvedValue(courseRow(null, "cloud"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const results = await findRelevantContent("what is recursion", "course-cloud");

    expect(results).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("indexed by a different embedding provider"),
      expect.objectContaining({ courseId: "course-cloud" }),
    );
    warn.mockRestore();
  });

  it("skips retrieval for an unrecorded index when the server default is cloud", async () => {
    courseFindUniqueMock.mockResolvedValue(courseRow(null, null));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await findRelevantContent("q", "course-legacy")).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("still searches a cloud index while cloud providers are on", async () => {
    cloudProvidersState.enabled = true;
    courseFindUniqueMock.mockResolvedValue(courseRow(null, "cloud"));

    await findRelevantContent("q", "course-cloud-on");

    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("skips a cloud index while cloud is on when queries now resolve to local", async () => {
    cloudProvidersState.enabled = true;
    vi.stubEnv("EMBEDDING_PROVIDER", "local");
    courseFindUniqueMock.mockResolvedValue(courseRow(null, "cloud"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await findRelevantContent("q", "course-env-moved")).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ courseId: "course-env-moved", queryProvider: "local" }),
    );
    warn.mockRestore();
    vi.unstubAllEnvs();
  });

  it("skips a local index once the course is switched to cloud", async () => {
    cloudProvidersState.enabled = true;
    courseFindUniqueMock.mockResolvedValue(courseRow("cloud", "local"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await findRelevantContent("q", "course-to-cloud")).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
