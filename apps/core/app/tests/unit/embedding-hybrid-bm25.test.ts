// @vitest-environment node
/**
 * Unit tests for the hybrid BM25+vector retrieval path in findRelevantContent (#432).
 *
 * Covers:
 *  - isHybridBm25Enabled() reads RAG_HYBRID_BM25 correctly
 *  - RAG_HYBRID_BM25=1 → GIN lexical candidates unioned with bounded ANN candidates
 *  - RAG_HYBRID_BM25 unset → ANN vector candidates followed by thresholding
 *  - RAG_HYBRID_BM25_ALPHA env var adjusts the vector/BM25 weights
 *  - Return shape is identical ({content, similarity, materialTitle}) regardless of path
 *  - #941: the hybrid path reads the stored/GIN-indexed `content_tsv` column
 *    instead of recomputing `to_tsvector(content)` inline on every query
 */

import type { JsonValue } from "~/lib/json-value";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mocks ────────────────────────────────────────────────────────────────────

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
    // findRelevantContent (#940) wraps a single chained `SELECT set_config(...)`
    // GUC statement + the query in a transaction so both run on the same
    // pooled connection in 2 round trips instead of 3+ separate `SET`
    // statements. The real PrismaClient accepts an array of pending raw-query
    // promises; mimic that by resolving each entry and returning the results array.
    $executeRaw: executeRawMock,
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    course: { findUnique: courseFindUniqueMock },
  },
}));

// embed returns 3 elements to match EMBEDDING_DIMENSION=3 set below.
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
    embedding: vi.fn(() => ({ provider: "openai-mock" })),
  })),
}));

vi.mock("ollama-ai-provider", () => ({
  createOllama: vi.fn(() => ({ embedding: vi.fn(() => ({})) })),
}));

// Force cloud path (non-1024 branch → Google) so generateEmbedding goes through
// the AI SDK embed mock instead of Ollama's native fetch.
// Match EMBEDDING_DIMENSION to the 3-element embedding returned by the mock above.
process.env.EMBEDDING_PROVIDER = "cloud";
process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-google-key";
process.env.EMBEDDING_DIMENSION = "3";
delete process.env.OLLAMA_BASE_URL;

// ── Module import (after mocks) ───────────────────────────────────────────────

const {
  findRelevantContent,
  isHybridBm25Enabled,
  resolveIvfflatProbes,
  __resetPgvectorIterativeScanCacheForTests,
} = await import("~/lib/ai/embedding");

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Join the TemplateStringsArray from a $queryRaw tagged-template call so we can
 * assert that the correct SQL fragments are present. `pgvectorSupportsIterativeScan()`
 * issues its own one-time, process-cached `$queryRaw` version check (reset via
 * `__resetPgvectorIterativeScanCacheForTests()` below), so retrieval-query calls
 * are always at index 1, not 0.
 * calls[n][0] is the TemplateStringsArray; [1..] are interpolated values.
 */
const RETRIEVAL_QUERY_CALL_INDEX = 1;

/**
 * Renders an interpolated value for SQL-text assertions: nested `Prisma.sql`
 * fragments (e.g. canvasPublishFilter/visibilityFilter, spliced in as values
 * rather than template-string literals) are inlined recursively so their SQL
 * text is visible; every other value collapses to a placeholder.
 */
/** A nested `Prisma.sql` fragment: its literal text, and the values between. */
type SqlFragment = { strings: readonly string[]; values: SqlValue[] };

/** Either a nested fragment or a bound parameter value. */
type SqlValue = SqlFragment | JsonValue | undefined;

function isSqlFragment(value: SqlValue): value is SqlFragment {
  return value instanceof Object && "strings" in value && "values" in value;
}

function renderSqlValue(value: SqlValue): string {
  if (isSqlFragment(value)) {
    const frag = value;
    return frag.strings
      .map((s, i) => s + (i < frag.values.length ? renderSqlValue(frag.values[i]) : ""))
      .join("");
  }
  return "__param__";
}

function capturedSql(callIndex = RETRIEVAL_QUERY_CALL_INDEX): string {
  const [templateStrings, ...values] = queryRawMock.mock.calls[callIndex] as [
    string[],
    ...SqlValue[],
  ];
  return templateStrings
    .map((s, i) => s + (i < values.length ? renderSqlValue(values[i]) : ""))
    .join("");
}

/** Interpolated values passed to $queryRaw (everything after the template strings). */
function capturedParams(callIndex = RETRIEVAL_QUERY_CALL_INDEX): unknown[] {
  return (queryRawMock.mock.calls[callIndex] as unknown[]).slice(1);
}

const COURSE_ID = "course-test-1";
const QUERY = "What is assignment 4 about?";

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  __resetPgvectorIterativeScanCacheForTests();
  // First $queryRaw call in every test is the cached pgvector version check;
  // report 0.8.0 so iterative scanning is enabled (repository's documented
  // minimum supported pgvector version).
  queryRawMock.mockResolvedValueOnce([{ extversion: "0.8.0" }]);
  getCourseRagSettingsMock.mockResolvedValue({ ragTopK: null, ragSimilarityThreshold: null });
  courseFindUniqueMock.mockResolvedValue(null);
  delete process.env.RAG_HYBRID_BM25;
  delete process.env.RAG_HYBRID_BM25_ALPHA;
});

afterEach(() => {
  delete process.env.RAG_HYBRID_BM25;
  delete process.env.RAG_HYBRID_BM25_ALPHA;
  delete process.env.RAG_IVFFLAT_PROBES;
});

describe("resolveIvfflatProbes()", () => {
  it("allows probes up to the migration's 100 IVFFlat lists (probes == lists is a valid full-index scan)", () => {
    process.env.RAG_IVFFLAT_PROBES = "100";
    expect(resolveIvfflatProbes()).toBe(100);
  });

  it("clamps above 100 back down to the lists count", () => {
    process.env.RAG_IVFFLAT_PROBES = "500";
    expect(resolveIvfflatProbes()).toBe(100);
  });
});

// ── isHybridBm25Enabled ───────────────────────────────────────────────────────

describe("isHybridBm25Enabled()", () => {
  it('returns true when RAG_HYBRID_BM25="1"', () => {
    process.env.RAG_HYBRID_BM25 = "1";
    expect(isHybridBm25Enabled()).toBe(true);
  });

  it("returns false when RAG_HYBRID_BM25 is not set", () => {
    expect(isHybridBm25Enabled()).toBe(false);
  });

  it('returns false for any value other than "1"', () => {
    process.env.RAG_HYBRID_BM25 = "true";
    expect(isHybridBm25Enabled()).toBe(false);
    process.env.RAG_HYBRID_BM25 = "0";
    expect(isHybridBm25Enabled()).toBe(false);
  });
});

// ── Hybrid BM25 path ─────────────────────────────────────────────────────────

describe("findRelevantContent — hybrid path (RAG_HYBRID_BM25=1)", () => {
  beforeEach(() => {
    process.env.RAG_HYBRID_BM25 = "1";
    queryRawMock.mockResolvedValue([
      { content: "Assignment 4 covers BFS and DFS.", score: 0.85, material_title: "Assignment 4" },
      { content: "Graph traversal algorithms.", score: 0.72, material_title: "Week 9 Lecture" },
    ]);
  });

  it("uses ts_rank and plainto_tsquery against the stored content_tsv column", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).toContain("ts_rank");
    expect(sql).toContain("plainto_tsquery");
    expect(sql).toContain("content_tsv");
    expect(sql).toContain("content_tsv @@");
  });

  it("unions GIN-eligible lexical candidates with semantic-threshold candidates", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).toContain("candidate_chunks AS");
    expect(sql).toContain("content_tsv @@");
    expect(sql).toContain("UNION");
    expect(sql).toContain("WHERE 1 - distance >");
  });

  it("keeps visibility and deletion filters in both UNION arms", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4, undefined, true);
    const sql = capturedSql();
    // Both filters belong to the vector_candidates and lexical_candidates CTEs,
    // which appear before the UNION that combines them into candidate_chunks.
    // Count occurrences in the complete query rather than splitting at UNION;
    // the post-UNION projection intentionally references candidate_chunks only.
    expect(sql.match(/cm\."deletedAt" IS NULL/g)).toHaveLength(2);
    expect(sql.match(/cm\."visibleToStudents" = true/g)).toHaveLength(2);
  });

  // #941: content_tsv is a GENERATED ALWAYS ... STORED column (GIN-indexed) derived
  // from content via to_tsvector('english', ...); the hybrid query must read that
  // stored column instead of recomputing to_tsvector(content) inline on every query.
  it("does not recompute to_tsvector(content) inline — reads the stored content_tsv column", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).not.toContain("to_tsvector");
    expect(sql).toContain("mc.content_tsv");
  });

  it("unions GIN lexical candidates with ANN semantic candidates before hybrid reranking", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).toContain("WITH vector_candidates AS MATERIALIZED");
    expect(sql).toMatch(/ORDER BY me\.embedding <=> __param__::vector ASC\s+LIMIT __param__/);
    expect(sql.indexOf("ORDER BY me.embedding <=>")).toBeLessThan(
      sql.indexOf("ORDER BY score DESC"),
    );
    expect(sql).toContain("ORDER BY score DESC");
    expect(sql).toContain("WHERE 1 - distance >");
    expect(capturedParams()).toContain(16);
  });

  it("uses bounded iterative ANN scanning so course filters retain recall", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    // The probes/iterative-scan GUCs are chained into one `SELECT set_config(...)`
    // statement (single round trip) rather than separate `SET LOCAL` calls.
    const guCsFragment = executeRawMock.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(guCsFragment.sql).toContain("set_config('ivfflat.probes'");
    expect(guCsFragment.sql).toContain(
      "set_config('ivfflat.iterative_scan', 'relaxed_order', true)",
    );
    expect(guCsFragment.sql).toContain("set_config('ivfflat.max_probes'");
    // max_probes must be >= the index's lists=100 (pgvector's own default is
    // 32768), not one below it.
    expect(guCsFragment.values).toContain("32768");
  });

  // #315: soft-deleted materials must never leak into RAG context, including on
  // the hybrid path (the pure-vector path already filtered this).
  it('filters soft-deleted materials with cm."deletedAt" IS NULL', async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).toContain('cm."deletedAt" IS NULL');
  });

  it("passes the effective similarity threshold to the hybrid query", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4, 0.62);
    const params = capturedParams();
    expect(params).toContain(0.62);
  });

  it("maps the score column to the similarity field in the returned shape", async () => {
    const results = await findRelevantContent(QUERY, COURSE_ID, 4);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      content: "Assignment 4 covers BFS and DFS.",
      similarity: 0.85,
      materialTitle: "Assignment 4",
    });
    expect(results[1]).toEqual({
      content: "Graph traversal algorithms.",
      similarity: 0.72,
      materialTitle: "Week 9 Lecture",
    });
  });

  it("defaults to alpha=0.7 (vector) and bm25Weight=0.3", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const params = capturedParams();
    const queryParamIndex = params.lastIndexOf(QUERY);
    expect(params[queryParamIndex - 1]).toBeCloseTo(0.7);
    expect(params[queryParamIndex + 1]).toBeCloseTo(0.3);
  });

  it("respects RAG_HYBRID_BM25_ALPHA for the vector/BM25 weight split", async () => {
    process.env.RAG_HYBRID_BM25_ALPHA = "0.5";
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const params = capturedParams();
    const queryParamIndex = params.lastIndexOf(QUERY);
    expect(params[queryParamIndex - 1]).toBeCloseTo(0.5);
    expect(params[queryParamIndex + 1]).toBeCloseTo(0.5);
  });

  it("respects the caller-supplied limit", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 6);
    const params = capturedParams();
    expect(params[params.length - 1]).toBe(6);
  });

  it("respects per-course ragTopK override over the caller limit", async () => {
    getCourseRagSettingsMock.mockResolvedValue({ ragTopK: 2, ragSimilarityThreshold: null });
    await findRelevantContent(QUERY, COURSE_ID, 6);
    const params = capturedParams();
    expect(params[params.length - 1]).toBe(2);
  });
});

// ── Pure-vector path (baseline) ───────────────────────────────────────────────

describe("findRelevantContent — pure-vector path (RAG_HYBRID_BM25 not set)", () => {
  beforeEach(() => {
    queryRawMock.mockResolvedValue([
      {
        content: "Dijkstra finds shortest paths.",
        similarity: 0.91,
        material_title: "Week 9 Lecture",
      },
    ]);
  });

  it("does not use ts_rank or plainto_tsquery", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).not.toContain("ts_rank");
    expect(sql).not.toContain("plainto_tsquery");
  });

  it("orders ANN candidates by cosine distance before applying the threshold", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const sql = capturedSql();
    expect(sql).toContain("WITH vector_candidates AS MATERIALIZED");
    expect(sql).toMatch(/ORDER BY me\.embedding <=> __param__::vector ASC\s+LIMIT __param__/);
    expect(sql).toContain("WHERE 1 - distance >");
    expect(sql).toContain("ORDER BY distance ASC");
  });

  it("uses bounded iterative ANN scanning before applying the course filter", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const guCsFragment = executeRawMock.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(guCsFragment.sql).toContain("set_config('ivfflat.probes'");
    expect(guCsFragment.sql).toContain(
      "set_config('ivfflat.iterative_scan', 'relaxed_order', true)",
    );
    expect(guCsFragment.sql).toContain("set_config('ivfflat.max_probes'");
    // max_probes must be >= the index's lists=100 (pgvector's own default is
    // 32768), not one below it.
    expect(guCsFragment.values).toContain("32768");
  });

  it("maps the similarity column correctly", async () => {
    const results = await findRelevantContent(QUERY, COURSE_ID, 4);
    expect(results[0]).toEqual({
      content: "Dijkstra finds shortest paths.",
      similarity: 0.91,
      materialTitle: "Week 9 Lecture",
    });
  });
});

// ── Student-visibility gate (#839) ────────────────────────────────────────────

/**
 * Concatenate the SQL text of every Prisma.Sql fragment interpolated into the
 * query. Duck-typed on `.strings` (a Prisma.Sql fragment) rather than
 * `instanceof`, which isn't reliable across the generated client build.
 */
function capturedFragmentSql(callIndex = RETRIEVAL_QUERY_CALL_INDEX): string {
  return capturedParams(callIndex)
    .filter(
      (p): p is { strings: string[] } =>
        p instanceof Object && Array.isArray((p as { strings?: unknown }).strings),
    )
    .map((f) => f.strings.join(" "))
    .join(" ");
}

describe("findRelevantContent — student-visibility gate (#839)", () => {
  beforeEach(() => {
    queryRawMock.mockResolvedValue([]);
  });

  it("excludes hidden/scheduled materials when restrictToStudentVisible=true (pure-vector)", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4, undefined, true);
    const frag = capturedFragmentSql();
    expect(frag).toContain('"visibleToStudents"');
    expect(frag).toContain('"availableAt"');
    expect(frag).toContain("NOW()");
  });

  it("excludes hidden/scheduled materials when restrictToStudentVisible=true (hybrid)", async () => {
    process.env.RAG_HYBRID_BM25 = "1";
    await findRelevantContent(QUERY, COURSE_ID, 4, undefined, true);
    const frag = capturedFragmentSql();
    expect(frag).toContain('"visibleToStudents"');
    expect(frag).toContain('"availableAt"');
  });

  it("does not restrict visibility for staff callers (default)", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const frag = capturedFragmentSql();
    expect(frag).not.toContain("visibleToStudents");
    expect(frag).not.toContain("unpublishedAt");
    expect(frag).not.toContain("canvas_material_exclusions");
  });

  // Canvas-unpublished / retroactively-excluded materials are a student-only
  // gate, same as visibleToStudents/availableAt — mirrors the REST route's
  // studentVisibilityWhere (courses.materials.$.ts), which staff bypass
  // entirely. Applying it unconditionally would make a material an instructor
  // can read directly invisible to that same instructor in RAG.
  it("excludes Canvas-unpublished and retroactively-excluded materials when restrictToStudentVisible=true (pure-vector)", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4, undefined, true);
    const frag = capturedFragmentSql();
    expect(frag).toContain('"unpublishedAt"');
    expect(frag).toContain("NOT EXISTS");
    expect(frag).toContain("canvas_material_exclusions");
  });

  it("excludes Canvas-unpublished and retroactively-excluded materials when restrictToStudentVisible=true (hybrid)", async () => {
    process.env.RAG_HYBRID_BM25 = "1";
    await findRelevantContent(QUERY, COURSE_ID, 4, undefined, true);
    const frag = capturedFragmentSql();
    expect(frag).toContain('"unpublishedAt"');
    expect(frag).toContain("NOT EXISTS");
    expect(frag).toContain("canvas_material_exclusions");
  });

  it("always filters soft-deleted materials in BOTH paths", async () => {
    await findRelevantContent(QUERY, COURSE_ID, 4);
    expect(capturedSql()).toContain('cm."deletedAt" IS NULL');

    // vi.clearAllMocks() wipes queryRawMock.mock.calls, but the pgvector
    // version-gate check is cached at module scope (not per-test) and was
    // already resolved by the call above — the second findRelevantContent()
    // call below issues only the retrieval query, landing back at index 0.
    vi.clearAllMocks();
    queryRawMock.mockResolvedValue([]);
    process.env.RAG_HYBRID_BM25 = "1";
    await findRelevantContent(QUERY, COURSE_ID, 4);
    expect(capturedSql(0)).toContain('cm."deletedAt" IS NULL');
  });
});

describe("findRelevantContent — course scope (#1785)", () => {
  it("filters both retrieval paths to the requested courseId so another course is never retrieved", async () => {
    // Own the default rather than inherit it from whichever test ran before.
    queryRawMock.mockResolvedValue([]);
    await findRelevantContent(QUERY, COURSE_ID, 4);
    expect(capturedSql()).toContain('cm."courseId" =');
    expect(capturedParams()).toContain(COURSE_ID);
    // The marker used below must be specific to the hybrid path, or finding "the
    // hybrid query" could quietly land on this one.
    expect(capturedSql()).not.toContain("ts_rank(");

    // Find the hybrid query by what only it contains, not by its position: a
    // cached or reset pgvector version check (or any other preliminary query)
    // would shift a fixed index and fail with an unrelated "undefined" error.
    process.env.RAG_HYBRID_BM25 = "1";
    await findRelevantContent(QUERY, COURSE_ID, 4);
    const hybridCallIndex = queryRawMock.mock.calls.findIndex((_call, index) =>
      capturedSql(index).includes("ts_rank("),
    );
    expect(hybridCallIndex).toBeGreaterThanOrEqual(0);
    expect(capturedSql(hybridCallIndex).match(/cm\."courseId" =/g)).toHaveLength(2);
    expect(capturedParams(hybridCallIndex)).toContain(COURSE_ID);
  });
});
