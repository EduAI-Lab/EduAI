import type { Prisma } from "@prisma/client";
import type { JsonObject } from "~/lib/json-value";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/auth/guards.server", () => ({}));

vi.mock("~/lib/auth/course-access.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/auth/course-access.server")>()),
  resolveCourseAccessGate: vi.fn(),
}));

vi.mock("~/lib/prisma.server", () => {
  const client: any = {
    courseMaterial: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    materialUploadBlob: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      findUnique: vi.fn(),
    },
    canvasMaterialExclusion: {
      findMany: vi.fn(),
    },
    course: {
      findUnique: vi.fn(),
    },
  };
  // Interactive transaction: hand the callback the same client the assertions
  // read, so a write made inside the reclaim transaction is still observable.
  client.$transaction = vi.fn(async (fn: any) => fn(client));
  // #1749: the list's retryability probe is raw SQL, because the trimming rule
  // it shares with the reprocess route is not expressible as a Prisma filter.
  client.$queryRaw = vi.fn();
  return { default: client };
});

vi.mock("~/lib/ai/embedding", () => ({
  processMaterialEmbeddings: vi.fn().mockResolvedValue(undefined),
  // #1791: the extraction job asks whether a dead embedding was transient, so it
  // can record MATERIAL_EMBED_RATE_LIMITED instead of a flat embed failure.
  isTransientEmbeddingError: vi.fn().mockReturnValue(false),
  isEmbeddingTimeoutError: vi.fn().mockReturnValue(false),
  isEmbeddingProviderUnavailableError: vi.fn().mockReturnValue(false),
}));

// #1624: every material that reaches READY gets topic analysis, including one
// recovered by the #1749 retry (#1795 review round 3).
vi.mock("~/lib/topics/job.server", () => ({
  startTopicAnalysis: vi.fn(),
}));

vi.mock("~/lib/topics/orphaned-suggestions.server", () => ({
  removeOrphanedSuggestions: vi.fn().mockResolvedValue(0),
}));

// #1965: staff rows carry each material's topics.
vi.mock("~/lib/topics/material-topics.server", () => ({
  topicsForMaterials: vi.fn(async () => new Map([["mat-1", [{ id: "t1", name: "Limits" }]]])),
}));

vi.mock("~/lib/ai/file-processing", () => ({
  processUploadedFile: vi.fn(),
  validateUploadedFile: vi.fn(),
  extractUploadedFileContent: vi.fn(),
  // A real class: the job uses `instanceof` to tell a capacity failure (retry it)
  // from a bad file (fail it).
  PdfExtractionBusyError: class PdfExtractionBusyError extends Error {
    constructor(message = "PDF extraction busy") {
      super(message);
      this.name = "PdfExtractionBusyError";
    }
  },
}));

// getPolicy resolves to each flag's real code default unless a test overrides it.
vi.mock("~/lib/policy.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/policy.server")>();
  return {
    ...actual,
    getPolicy: vi.fn(
      async (key: keyof typeof actual.POLICY_FLAGS) => actual.POLICY_FLAGS[key].default,
    ),
    logPolicyDenial: vi.fn(),
  };
});

// The rest of the logging facade stays real; only the security-event write is
// observed, for the audited student refusal (#1962).
vi.mock("~/lib/logging.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/logging.server")>()),
  logSecurityEvent: vi.fn().mockResolvedValue(undefined),
  logAuditAction: vi.fn().mockResolvedValue(undefined),
}));

import { loader, action } from "~/routes/api/courses.materials.$";
import { MATERIAL_UPLOAD_BODY_MAX_BYTES } from "~/lib/materials/constants";
import { auth } from "~/lib/auth/server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import prisma from "~/lib/prisma.server";
import { processMaterialEmbeddings } from "~/lib/ai/embedding";
import { startTopicAnalysis } from "~/lib/topics/job.server";
import { removeOrphanedSuggestions } from "~/lib/topics/orphaned-suggestions.server";
import {
  extractUploadedFileContent,
  processUploadedFile,
  validateUploadedFile,
} from "~/lib/ai/file-processing";
import { getPolicy, POLICY_FLAGS } from "~/lib/policy.server";
import { logAuditAction, logSecurityEvent } from "~/lib/logging.server";
import type { CourseGateFixture, RouteRequestBody } from "../helpers/route-fixtures";

const COURSE_ID = "course-1";
const COURSE = { id: COURSE_ID, isPublished: true, department: null };

type Access = { level: string; rank: number } | null;

function mockAccess(access: Access, course: CourseGateFixture | null = COURSE) {
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({
    course: course as never,
    access: access as never,
  });
}

function makeRequest(method: string, body?: BodyInit, headers?: Record<string, string>) {
  return new Request(`http://localhost/api/courses/${COURSE_ID}/materials`, {
    method,
    body,
    headers,
  });
}

function makeArgs(method: string, body?: BodyInit, headers?: Record<string, string>) {
  return {
    request: makeRequest(method, body, headers),
    params: { courseId: COURSE_ID },
    context: {} as never,
  } as any;
}

function makePreviewArgs(materialId: string) {
  return {
    request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials/${materialId}`, {
      method: "GET",
    }),
    params: { courseId: COURSE_ID, materialId },
    context: {} as never,
  } as any;
}

function makeDeleteArgs(materialId: string) {
  return {
    request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials/${materialId}`, {
      method: "DELETE",
    }),
    params: { courseId: COURSE_ID, materialId },
    context: {} as never,
  } as any;
}

function makeRenameArgs(materialId: string, body: RouteRequestBody) {
  return {
    request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials/${materialId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { courseId: COURSE_ID, materialId },
    context: {} as never,
  } as any;
}

function mockSession(role: string, id = "user-1") {
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id, role },
  } as never);
}

/** Stub request whose formData() resolves to a file upload (jsdom-safe). */
function stubUploadArgs(fileName = "file.pdf") {
  const mockFormData = new FormData();
  mockFormData.append("file", new File(["content"], fileName, { type: "application/pdf" }));
  mockFormData.append("apiKeys", "{}");
  const stubRequest = {
    // The collection URL a real upload arrives on: the action reads the matched
    // path to tell an upload from a reprocess (#1795 review), and
    // `withErrorResponse` reads it when logging a 500.
    url: `http://localhost/api/courses/${COURSE_ID}/materials`,
    method: "POST",
    headers: new Headers(),
    formData: () => Promise.resolve(mockFormData),
  } as Request;
  return { request: stubRequest, params: { courseId: COURSE_ID }, context: {} as never } as any;
}

/**
 * The upload action starts `processMaterialAsync` with `void` and returns 202
 * immediately (#949). Yielding to the macrotask queue lets the whole chain of
 * already-resolved mock promises settle before assertions run.
 */
async function flushBackgroundWork() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Standard extracted-content stub for the background half of an upload. */
function mockExtraction(overrides: JsonObject = {}) {
  vi.mocked(extractUploadedFileContent).mockResolvedValue({
    checksum: "content-checksum",
    title: "file",
    mimeType: "application/pdf",
    fileSize: 100,
    content: "text",
    ...overrides,
  } as never);
}

/**
 * The upload path issues two distinct conditional `updateMany` claims, told
 * apart by their predicate: reclaiming a stranded provisional row asks for
 * anything *not* live-PROCESSING, while taking the extraction lease asks for a
 * PROCESSING row whose lease is absent or expired.
 */
function isReclaimClaim(where: any): boolean {
  return (
    Array.isArray(where?.OR) &&
    // The restore claim carries a `status: { not: 'PROCESSING' }` arm too, but
    // only ever paired with `deletedAt` (#1494 review) — that pairing is what
    // separates the two.
    where.OR.some((c: any) => c?.status?.not === "PROCESSING" && c?.deletedAt === undefined)
  );
}

/**
 * Restore-claim `updateMany` calls — the conditional un-delete that takes the
 * restore target's lease. Told apart from the reclaim claim by its
 * soft-delete arm (#1494 review).
 */
function restoreClaims(): Array<{ where?: any; data?: any }> {
  return vi
    .mocked(prisma.courseMaterial.updateMany)
    .mock.calls.map(([arg]) => arg as any)
    .filter(
      (arg) =>
        Array.isArray(arg?.where?.OR) && arg.where.OR.some((c: any) => c?.deletedAt?.not === null),
    );
}

/** Reclaim-claim `updateMany` calls only, in call order. */
function reclaimClaims(): Array<{ where?: any; data?: any }> {
  return vi
    .mocked(prisma.courseMaterial.updateMany)
    .mock.calls.map(([arg]) => arg as any)
    .filter((arg) => isReclaimClaim(arg?.where));
}

/**
 * Drive the reclaim claim's outcome per call (1 = won, 0 = lost), leaving the
 * lease claim to always succeed so tests can isolate reclaim contention.
 */
function mockReclaim(...counts: number[]): void {
  let index = 0;
  vi.mocked(prisma.courseMaterial.updateMany).mockImplementation((async (args: any) => {
    if (!isReclaimClaim(args?.where)) return { count: 1 };
    const count = counts[Math.min(index, counts.length - 1)] ?? 1;
    index += 1;
    return { count };
  }) as never);
}

/** Every `courseMaterial.update` argument object, in call order. */
function updateCalls(): Array<{ where?: any; data?: any }> {
  return vi.mocked(prisma.courseMaterial.update).mock.calls.map(([arg]) => arg as any);
}

/** Index of the first `update` matching `predicate`, or -1. */
function updateCallIndex(predicate: (call: { where?: any; data?: any }) => boolean): number {
  return updateCalls().findIndex(predicate);
}

/**
 * Updates that write the duplicate receipt onto *this upload's* provisional row
 * (`mat-restore` in the restore tests) — as opposed to the restored original.
 */
function receiptUpdates(): Array<{ where?: any; data?: any }> {
  return updateCalls().filter((c) => c.where?.id === "mat-restore");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(validateUploadedFile).mockResolvedValue(undefined);
  mockExtraction();
  vi.mocked(processMaterialEmbeddings).mockResolvedValue(undefined);
  // Two different conditional updateMany claims now run per upload: reclaiming a
  // stranded `pending:` row, and taking the extraction lease. Default both to
  // "this caller won"; contention tests override via `mockReclaim`.
  vi.mocked(prisma.courseMaterial.updateMany).mockResolvedValue({ count: 1 } as never);
  vi.mocked(prisma.materialUploadBlob.upsert).mockResolvedValue({} as never);
  vi.mocked(prisma.materialUploadBlob.deleteMany).mockResolvedValue({ count: 1 } as never);
  vi.mocked(prisma.canvasMaterialExclusion.findMany).mockResolvedValue([]);
  mockAccess({ level: "instructor", rank: 2 });
  // Reset to code defaults so per-test overrides don't leak across tests.
  vi.mocked(getPolicy).mockImplementation(async (key) => POLICY_FLAGS[key].default);
});

// ---------------------------------------------------------------------------
// #1962: by default students never see a course's files. One gate in the
// shared access step refuses them on every materials path, before any read or
// write. (A course that shares its files is covered at the end, #2002.)
// ---------------------------------------------------------------------------

describe("students are refused on every materials path (#1962)", () => {
  const STUDENT = { level: "student", rank: 0 } as const;

  function makeIdsArgs() {
    return {
      request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials?ids=mat-1`, {
        method: "GET",
      }),
      params: { courseId: COURSE_ID },
      context: {} as never,
    } as any;
  }

  function makeReprocessArgs() {
    return {
      request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials/mat-1/reprocess`, {
        method: "POST",
      }),
      params: { courseId: COURSE_ID, materialId: "mat-1" },
      context: {} as never,
    } as any;
  }

  const paths: Array<[string, () => Promise<Response>]> = [
    ["GET list", () => loader(makeArgs("GET"))],
    ["GET ?ids= re-read", () => loader(makeIdsArgs())],
    ["GET preview", () => loader(makePreviewArgs("mat-1"))],
    ["POST upload", () => action(stubUploadArgs())],
    ["PATCH rename", () => action(makeRenameArgs("mat-1", { title: "New name" }))],
    ["PATCH visibility", () => action(makeRenameArgs("mat-1", { visibleToStudents: false }))],
    ["DELETE", () => action(makeDeleteArgs("mat-1"))],
    ["POST reprocess", () => action(makeReprocessArgs())],
  ];

  it.each(paths)("%s → 403 Forbidden, touching no material row", async (_path, call) => {
    mockSession("STUDENT", "student-user");
    mockAccess(STUDENT);
    // The student's own FAILED duplicate receipt — the shape the old carve-outs
    // let through. The gate must refuse before ever reading it.
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "student-user",
      status: "FAILED",
      duplicateOfId: "winner-1",
      rawText: "extracted text",
    } as never);

    const res = await call();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.findFirst).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.create).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a student in an unpublished course the same way", async () => {
    mockSession("STUDENT");
    mockAccess(STUDENT, { ...COURSE, isPublished: false });

    const res = await loader(makeArgs("GET"));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
  });

  it("audits the refusal as a security event, since no student UI calls this API", async () => {
    mockSession("STUDENT", "student-user");
    mockAccess(STUDENT);

    await loader(makePreviewArgs("mat-1"));

    expect(logSecurityEvent).toHaveBeenCalledTimes(1);
    expect(logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "student-user",
        actionCode: "MATERIALS_ACCESS_DENIED",
        outcome: "DENIED",
        entityType: "Course",
        entityId: COURSE_ID,
        details: { level: "student" },
      }),
    );
  });

  it("refuses a level the staff allow-list does not name, rather than letting it through", async () => {
    mockSession("STUDENT");
    mockAccess({ level: "observer", rank: 0 });

    expect((await loader(makeArgs("GET"))).status).toBe(403);
    expect((await action(stubUploadArgs())).status).toBe(403);
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.create).not.toHaveBeenCalled();
  });

  it("refuses by role alone, consulting no policy flag", async () => {
    mockSession("STUDENT");
    mockAccess(STUDENT);
    vi.mocked(getPolicy).mockResolvedValue(true);

    expect((await loader(makeArgs("GET"))).status).toBe(403);
    expect((await action(stubUploadArgs())).status).toBe(403);
    expect(getPolicy).not.toHaveBeenCalled();
  });

  it.each([
    ["ta", 1, "STUDENT"],
    ["instructor", 2, "INSTRUCTOR"],
    ["unit", 3, "UNIT_ADMIN"],
    ["admin", 4, "ADMIN"],
  ] as const)("still lists materials for %s", async (level, rank, role) => {
    mockSession(role);
    mockAccess({ level, rank });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "mat-1", status: "READY", _count: { chunks: 1 } },
    ] as never);

    const res = await loader(makeArgs("GET"));

    expect(res.status).toBe(200);
    expect((await res.json()).materials).toHaveLength(1);
    expect(logSecurityEvent).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// loader
// ---------------------------------------------------------------------------

describe("GET /api/courses/:courseId/materials loader", () => {
  it("returns 401 when unauthenticated", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);
    const res = await loader(makeArgs("GET"));
    expect(res.status).toBe(401);
  });

  it("passes request.headers into getSession (not the raw Request)", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([] as never);
    const args = makeArgs("GET");
    await loader(args);
    expect(auth.api.getSession).toHaveBeenCalledWith({ headers: args.request.headers });
    expect(auth.api.getSession).not.toHaveBeenCalledWith(args.request);
  });

  it("returns 404 when course not found", async () => {
    mockSession("STUDENT");
    mockAccess(null, null);
    const res = await loader(makeArgs("GET"));
    expect(res.status).toBe(404);
  });

  it("returns 403 when user has no course relationship", async () => {
    mockSession("STUDENT");
    mockAccess(null);
    const res = await loader(makeArgs("GET"));
    expect(res.status).toBe(403);
  });

  it("returns 200 for a TA even in an unpublished course", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 }, { ...COURSE, isPublished: false });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    const res = await loader(makeArgs("GET"));
    expect(res.status).toBe(200);
  });

  it("does not filter unpublished materials for an instructor (#777 publish-aware sync)", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    const res = await loader(makeArgs("GET"));
    expect(res.status).toBe(200);
    const call = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0] as {
      where: Prisma.CourseMaterialWhereInput;
    };
    expect(call.where).toEqual({ courseId: COURSE_ID, deletedAt: null });
    expect("unpublishedAt" in call.where).toBe(false);
  });

  it("does not apply the exclusion filter for an instructor read", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.canvasMaterialExclusion.findMany).mockResolvedValue([
      { canvasFileId: "1001" },
    ] as never);
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    const res = await loader(makeArgs("GET"));
    expect(res.status).toBe(200);
    const call = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0] as {
      where: Prisma.CourseMaterialWhereInput;
    };
    expect("OR" in call.where).toBe(false);
  });

  it("calls getSession with a plain { headers } object, not the raw Request — better-auth rejects a raw Request (#1049)", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    const args = makeArgs("GET");
    const res = await loader(args);
    expect(res.status).toBe(200);
    const callArg = vi.mocked(auth.api.getSession).mock.calls[0][0] as { headers: Headers };
    expect(callArg).not.toBeInstanceOf(Request);
    expect(Object.keys(callArg)).toEqual(["headers"]);
    expect(callArg.headers).toBe(args.request.headers);
  });
});

describe("GET /api/courses/:courseId/materials/:materialId loader (preview)", () => {
  it("returns 404 when material not found", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    const res = await loader(makePreviewArgs("mat-missing"));
    expect(res.status).toBe(404);
  });

  it("returns 409 when material is not READY", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      title: "Slides",
      mimeType: "application/pdf",
      fileSize: 100,
      status: "PROCESSING",
      createdAt: new Date(),
      rawText: "hello",
    } as never);
    const res = await loader(makePreviewArgs("mat-1"));
    expect(res.status).toBe(409);
  });

  it("returns excerpt for READY material", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      title: "Syllabus",
      mimeType: "application/pdf",
      fileSize: 2048,
      status: "READY",
      createdAt: new Date(),
      rawText: "Course overview text",
    } as never);
    const res = await loader(makePreviewArgs("mat-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.excerpt).toBe("Course overview text");
    expect(body.truncated).toBe(false);
    expect(body.material.title).toBe("Syllabus");
  });

  it("does not filter unpublished materials for an instructor (#777 publish-aware sync)", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      title: "Syllabus",
      mimeType: "application/pdf",
      fileSize: 2048,
      status: "READY",
      createdAt: new Date(),
      rawText: "Course overview text",
    } as never);
    const res = await loader(makePreviewArgs("mat-1"));
    expect(res.status).toBe(200);
    const call = vi.mocked(prisma.courseMaterial.findFirst).mock.calls[0][0] as {
      where: Prisma.CourseMaterialWhereInput;
    };
    expect(call.where).toEqual({ id: "mat-1", courseId: COURSE_ID, deletedAt: null });
    expect("unpublishedAt" in call.where).toBe(false);
  });

  it("does not apply the exclusion filter for an instructor preview read", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.canvasMaterialExclusion.findMany).mockResolvedValue([
      { canvasFileId: "1001" },
    ] as never);
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      title: "Syllabus",
      mimeType: "application/pdf",
      fileSize: 2048,
      status: "READY",
      createdAt: new Date(),
      rawText: "Course overview text",
    } as never);
    const res = await loader(makePreviewArgs("mat-1"));
    expect(res.status).toBe(200);
    const call = vi.mocked(prisma.courseMaterial.findFirst).mock.calls[0][0] as {
      where: Prisma.CourseMaterialWhereInput;
    };
    expect("OR" in call.where).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// action — POST upload
// ---------------------------------------------------------------------------

describe("POST /api/courses/:courseId/materials action", () => {
  it("returns 401 when unauthenticated", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);
    const res = await action(makeArgs("POST"));
    expect(res.status).toBe(401);
  });

  it("returns HTTP 413 for an oversized declared multipart body before formData parsing", async () => {
    mockSession("INSTRUCTOR");
    expect(MATERIAL_UPLOAD_BODY_MAX_BYTES).toBe(52 * 1024 * 1024);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("--boundary\r\n"));
        controller.close();
      },
    });
    const oversizedRequest = {
      url: `http://localhost/api/courses/${COURSE_ID}/materials`,
      method: "POST",
      headers: new Headers({
        "Content-Type": "multipart/form-data; boundary=boundary",
        "Content-Length": String(52 * 1024 * 1024 + 1),
      }),
      body,
      signal: new AbortController().signal,
    } as Request;
    expect(oversizedRequest.headers.get("content-length")).toBe(String(52 * 1024 * 1024 + 1));
    const res = await action({
      request: oversizedRequest,
      params: { courseId: COURSE_ID },
      context: {} as never,
    } as any);
    const responseBody = await res.text();
    expect(responseBody).toContain("PAYLOAD_TOO_LARGE");
    expect(res.status).toBe(413);
    expect(processUploadedFile).not.toHaveBeenCalled();
  });

  it("returns HTTP 413 for chunked overflow, cancels the source, and never double-reads it", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    const cancel = vi.fn();
    let index = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = index++ === 0 ? "x".repeat(52 * 1024 * 1024) : "y";
          controller.enqueue(new TextEncoder().encode(chunk));
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const formData = vi.fn(() => Promise.reject(new Error("formData must not be called")));
    const result = await action({
      request: {
        url: `http://localhost/api/courses/${COURSE_ID}/materials`,
        method: "POST",
        headers: new Headers({ "Content-Type": "multipart/form-data; boundary=boundary" }),
        body,
        signal: new AbortController().signal,
        formData,
      } as unknown as Request,
      params: { courseId: COURSE_ID },
      context: {} as never,
    } as any);
    expect(result.status).toBe(413);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(formData).not.toHaveBeenCalled();
    expect(processUploadedFile).not.toHaveBeenCalled();
  });

  it("returns 404 when course not found", async () => {
    mockSession("INSTRUCTOR");
    mockAccess(null, null);
    const res = await action(makeArgs("POST"));
    expect(res.status).toBe(404);
  });

  it("returns 403 for an enrolled STUDENT (#300 — students cannot upload)", async () => {
    mockSession("STUDENT");
    mockAccess({ level: "student", rank: 0 });
    const res = await action(makeArgs("POST"));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.create).not.toHaveBeenCalled();
  });

  it("admits a TA upload (rank 1)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-1" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-1" } as never);
    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();
  });

  it("suggests the new material's category from its file name (#1910)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-1" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-1" } as never);
    const res = await action(stubUploadArgs("Assignment 2 Solutions.pdf"));
    expect(res.status).toBe(202);
    expect(prisma.courseMaterial.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ category: "SOLUTION" }) }),
    );
    await flushBackgroundWork();
  });

  it("returns 403 for a TA upload when tas.canManageMaterials is off", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(getPolicy).mockResolvedValue(false);
    const res = await action(makeArgs("POST"));
    expect(res.status).toBe(403);
    expect(getPolicy).toHaveBeenCalledWith("tas.canManageMaterials");
    expect(prisma.courseMaterial.create).not.toHaveBeenCalled();
  });

  it("returns 400 when no file provided", async () => {
    mockSession("INSTRUCTOR");
    const form = new FormData();
    form.append("apiKeys", "{}");
    const res = await action({
      request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials`, {
        method: "POST",
        body: form,
      }),
      params: { courseId: COURSE_ID },
      context: {} as never,
    } as any);
    expect(res.status).toBe(400);
  });

  it("returns 400 when the file fails validation or MIME sniffing (stays synchronous)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(validateUploadedFile).mockRejectedValueOnce(
      new Error(
        "File type application/zip is not supported. Supported types: PDF, TXT, MD, DOCX, PPTX",
      ),
    );

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(400);
    // Nothing is persisted for a file that never passes the gate.
    expect(prisma.courseMaterial.create).not.toHaveBeenCalled();
    expect(extractUploadedFileContent).not.toHaveBeenCalled();
  });

  it("returns 202 with a PROCESSING row before extraction runs (#949)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-202" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-202" } as never);

    const res = await action(stubUploadArgs());

    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.materialId).toBe("mat-202");
    expect(body.status).toBe("PROCESSING");
    // The row is persisted with the provisional byte-hash checksum and no text.
    expect(prisma.courseMaterial.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PROCESSING",
          rawText: null,
          checksum: expect.stringMatching(/^pending:[0-9a-f]{64}$/),
        }),
      }),
    );
    await flushBackgroundWork();
  });

  it("finalizes the checksum and rawText in the background, then marks READY", async () => {
    mockSession("INSTRUCTOR");
    mockExtraction({ checksum: "final-checksum", content: "extracted text", title: "file" });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-ok" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-ok" } as never);

    await action(stubUploadArgs());
    await flushBackgroundWork();

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-ok" },
        data: expect.objectContaining({
          checksum: "final-checksum",
          rawText: "extracted text",
        }),
      }),
    );
    // `replace: true` even on a first run: the embed commits before the READY
    // update, so a resumed row must not append a second set of chunks.
    expect(processMaterialEmbeddings).toHaveBeenCalledWith("mat-ok", "extracted text", {
      replace: true,
    });
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-ok" },
        data: expect.objectContaining({ status: "READY" }),
      }),
    );
  });

  it("marks the row FAILED in the background when extraction dies (#1018)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(extractUploadedFileContent).mockRejectedValueOnce(
      new Error(
        "Failed to process file file.pdf: PDF extraction worker was killed (signal SIGABRT)",
      ),
    );
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-failed" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-failed" } as never);

    // The caller is already gone by the time extraction dies — the row, not the
    // response, is the auditable record now.
    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith({
      where: { id: "mat-failed" },
      // The lease is released alongside the terminal status so the sweeper does
      // not later mistake a settled row for an abandoned one, and the reason is
      // recorded on the row itself (#1791) — it is the only thing the client can
      // read, and a dead PDF worker is not the same as a rate limit.
      data: {
        status: "FAILED",
        failureCode: "MATERIAL_EXTRACT_FAILED",
        extractionLeaseUntil: null,
      },
    });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("marks the row FAILED in the background when embedding fails (#54)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-embed" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-embed" } as never);
    vi.mocked(processMaterialEmbeddings).mockRejectedValue(
      new Error("Invalid `prisma.$executeRaw()` invocation:\nRaw query failed."),
    );

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith({
      where: { id: "mat-embed" },
      // The lease is released alongside the terminal status so the sweeper does
      // not later mistake a settled row for an abandoned one. A raw-query
      // failure is not transient, so it stays a plain embed failure (#1791).
      data: {
        status: "FAILED",
        failureCode: "MATERIAL_EMBED_FAILED",
        extractionLeaseUntil: null,
      },
    });
  });

  it("persists uploadedBy as the session user on create (#294)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-1" } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-1" } as never);

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    expect(prisma.courseMaterial.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ uploadedBy: "user-1" }),
      }),
    );
    await flushBackgroundWork();
  });

  it("leaves a FAILED receipt pointing at the winner when the content is a late duplicate", async () => {
    mockSession("ADMIN");
    mockAccess({ level: "admin", rank: 4 });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-dupe" } as never);
    // Post-extraction lookup finds an existing, live row with the same content.
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "existing-mat",
      deletedAt: null,
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "mat-dupe" } as never);

    // The old synchronous 409 is now a 202 whose outcome lands on the row.
    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-dupe" },
        data: expect.objectContaining({
          status: "FAILED",
          duplicateOfId: "existing-mat",
        }),
      }),
    );
    // The duplicate's content must never be embedded a second time.
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("restores a soft-deleted material in the background, re-embedding with replace (#685)", async () => {
    mockSession("ADMIN");
    mockAccess({ level: "admin", rank: 4 });
    mockExtraction({ checksum: "abc123", content: "text" });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-restore" } as never);
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "existing-mat",
      deletedAt: new Date(),
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "existing-mat" } as never);

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();

    // The soft-deleted original comes back — as a conditional claim that takes a
    // lease in the same write, so a crash mid-restore is recoverable rather than
    // leaving the target PROCESSING with nothing owning it (#1494 review).
    expect(restoreClaims()).toHaveLength(1);
    expect(restoreClaims()[0].data).toEqual(
      expect.objectContaining({
        deletedAt: null,
        deletedBy: null,
        status: "PROCESSING",
        extractionLeaseUntil: expect.any(Date),
      }),
    );
    // ...and its stale chunks are replaced rather than appended (#685 review).
    expect(processMaterialEmbeddings).toHaveBeenCalledWith("existing-mat", "text", {
      replace: true,
    });
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "existing-mat" },
        data: expect.objectContaining({ status: "READY" }),
      }),
    );
    // This upload's own row becomes the receipt pointing at the restored one.
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-restore" },
        data: expect.objectContaining({ duplicateOfId: "existing-mat" }),
      }),
    );
  });

  it("resumes a restore whose worker died instead of resolving the receipt (#1494 review)", async () => {
    mockSession("ADMIN");
    mockAccess({ level: "admin", rank: 4 });
    mockExtraction({ checksum: "abc123", content: "text" });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-restore" } as never);
    // A previous attempt un-deleted the target and then died: it is PROCESSING,
    // no longer soft-deleted, and its lease has lapsed. Reading "not deleted" as
    // "settled" would resolve the receipt and strand the target forever — the
    // receipt is the only thing that can reach it, because the target carries a
    // content checksum the sweeper's `pending:` scan cannot see.
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "existing-mat",
      deletedAt: null,
      status: "PROCESSING",
      extractionLeaseUntil: new Date(Date.now() - 60_000),
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "existing-mat" } as never);

    await action(stubUploadArgs());
    await flushBackgroundWork();

    expect(restoreClaims()).toHaveLength(1);
    expect(processMaterialEmbeddings).toHaveBeenCalledWith("existing-mat", "text", {
      replace: true,
    });
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "existing-mat" },
        data: expect.objectContaining({ status: "READY" }),
      }),
    );
    // Only now does the receipt resolve.
    expect(receiptUpdates()).toHaveLength(1);
  });

  it("leaves the receipt open while another worker's restore is still live (#1494 review)", async () => {
    mockSession("ADMIN");
    mockAccess({ level: "admin", rank: 4 });
    mockExtraction({ checksum: "abc123", content: "text" });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-restore" } as never);
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "existing-mat",
      deletedAt: null,
      status: "PROCESSING",
      extractionLeaseUntil: new Date(Date.now() + 60_000),
    } as never);

    await action(stubUploadArgs());
    await flushBackgroundWork();

    // Pointing the receipt at a target that is still mid-flight would promise a
    // settled winner that is not one. Wait; a later sweep sees the truth.
    expect(restoreClaims()).toHaveLength(0);
    expect(receiptUpdates()).toHaveLength(0);
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("keeps the receipt PROCESSING until a slow restore settles (#1494 review)", async () => {
    mockSession("ADMIN");
    mockAccess({ level: "admin", rank: 4 });
    mockExtraction({ checksum: "abc123", content: "text" });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-restore" } as never);
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "existing-mat",
      deletedAt: new Date(),
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "existing-mat" } as never);
    // Re-embedding the restored material is still in flight.
    let finishEmbedding: () => void = () => {};
    vi.mocked(processMaterialEmbeddings).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishEmbedding = () => resolve();
        }),
    );

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();

    // Marking the receipt terminal here would tell a polling client "duplicate,
    // nothing was added" while the restored row is still PROCESSING — and the
    // client deletes the receipt on that outcome, losing the later truth.
    expect(receiptUpdates()).toHaveLength(0);

    finishEmbedding();
    await flushBackgroundWork();
    expect(receiptUpdates()).toHaveLength(1);
    expect(receiptUpdates()[0].data).toEqual(
      expect.objectContaining({ status: "FAILED", duplicateOfId: "existing-mat" }),
    );
  });

  it("resolves the receipt only after a failing restore has landed FAILED (#1494 review)", async () => {
    mockSession("ADMIN");
    mockAccess({ level: "admin", rank: 4 });
    mockExtraction({ checksum: "abc123", content: "text" });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "mat-restore" } as never);
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "existing-mat",
      deletedAt: new Date(),
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "existing-mat" } as never);
    vi.mocked(processMaterialEmbeddings).mockRejectedValue(new Error("embedding provider down"));

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    await flushBackgroundWork();

    // The restored row records the failure...
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "existing-mat" },
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    // ...and only then does the receipt resolve, so the client's poll observes
    // the settled outcome rather than a premature "nothing was added".
    const restoreFailedAt = updateCallIndex(
      (c) => c.where?.id === "existing-mat" && c.data?.status === "FAILED",
    );
    const receiptAt = updateCallIndex((c) => c.where?.id === "mat-restore");
    expect(receiptAt).toBeGreaterThan(restoreFailedAt);
  });

  it("returns 409 when the identical bytes are already being processed", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    // The colliding `pending:` row is still mid-flight → a genuine concurrent
    // upload of the same file, which still fails fast exactly as before #949.
    // The conditional claim matches nothing because the row is live PROCESSING.
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "inflight-mat",
    } as never);
    mockReclaim(0);

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.materialId).toBe("inflight-mat");
    expect(extractUploadedFileContent).not.toHaveBeenCalled();
  });

  it("reclaims and retries a stranded pending row instead of 409ing", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    // A previous attempt died and left the row FAILED — re-uploading the same
    // bytes is the recovery path for the fire-and-forget hole.
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValueOnce({
      id: "stranded-mat",
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "stranded-mat" } as never);

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.materialId).toBe("stranded-mat");
    expect(reclaimClaims()).toHaveLength(1);
    expect(reclaimClaims()[0].data).toEqual(
      expect.objectContaining({
        status: "PROCESSING",
        duplicateOfId: null,
        // The reclaimed row must come back as a fresh job, not one strike from
        // the sweeper abandoning it.
        extractionAttempts: 0,
        extractionLeaseUntil: null,
      }),
    );
    // The bytes are replaced too, so a resume re-runs what this caller uploaded.
    expect(prisma.materialUploadBlob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { materialId: "stranded-mat" } }),
    );
    await flushBackgroundWork();
    expect(extractUploadedFileContent).toHaveBeenCalled();
  });

  it("commits the reclaim and the replacement bytes together (#1494 review)", async () => {
    // Two statements left a window: fail between the claim and the blob upsert
    // and the row is PROCESSING with no bytes — the sweeper skips it for want of
    // a blob, and an identical retry answers 409. Permanently stranded, with no
    // recovery path at all. Claim and blob now share one transaction.
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValueOnce({
      id: "stranded-mat",
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "stranded-mat" } as never);

    const res = await action(stubUploadArgs());

    expect(res.status).toBe(202);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Both writes ran against the transaction client, not the base one.
    const tx = vi.mocked(prisma.$transaction).mock.calls[0][0];
    expect(tx).toEqual(expect.any(Function));
    expect(prisma.materialUploadBlob.upsert).toHaveBeenCalledTimes(1);
    await flushBackgroundWork();
  });

  it("leaves the loser's bytes alone when the reclaim claim is lost (#1494 review)", async () => {
    // Overwriting the blob after losing the claim would swap the bytes out from
    // under the run the winner just started.
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "stranded-mat",
    } as never);
    mockReclaim(0);

    const res = await action(stubUploadArgs());

    expect(res.status).toBe(409);
    expect(prisma.materialUploadBlob.upsert).not.toHaveBeenCalled();
  });

  it("claims a stranded row conditionally, not with a blind update (#1494 review)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValueOnce({
      id: "stranded-mat",
    } as never);

    await action(stubUploadArgs());

    // Every condition that made the row reclaimable must live in the UPDATE's
    // WHERE, so the database — not a stale read — decides who gets the row.
    expect(reclaimClaims()[0].where).toEqual(
      expect.objectContaining({
        id: "stranded-mat",
        // Pins the row to the provisional state the lookup saw it in.
        checksum: expect.stringMatching(/^pending:/),
        OR: [{ status: { not: "PROCESSING" } }, { extractionLeaseUntil: { lt: expect.any(Date) } }],
      }),
    );
  });

  it("does not reclaim a row a worker finalized between the read and the write (#1494 review)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "finalized-mat",
    } as never);
    // The row's worker finalized it in the gap: its `pending:` checksum is now
    // the real content hash, so the claim's checksum condition matches nothing.
    // Without that condition the UPDATE would reset a READY row to PROCESSING
    // with a null rawText.
    mockReclaim(0);

    const res = await action(stubUploadArgs());

    expect(res.status).toBe(409);
    expect((await res.json()).materialId).toBe("finalized-mat");
    expect(reclaimClaims()[0].where.checksum).toEqual(expect.stringMatching(/^pending:/));
    expect(extractUploadedFileContent).not.toHaveBeenCalled();
  });

  it("does not hand a soft-deleted row to a second worker while the first still holds it (#1494 review)", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      }),
    );
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "deleted-inflight-mat",
    } as never);
    mockReclaim(0);

    const res = await action(stubUploadArgs());

    // A DELETE issued mid-processing used to make the row reclaimable on
    // `deletedAt != null` alone, so a re-upload could start a second worker on a
    // row the first was still writing to. Reclaim now requires the lease to have
    // expired, soft-deleted or not — the live case is a 409.
    expect(res.status).toBe(409);
    expect(reclaimClaims()[0].where.OR).toEqual([
      { status: { not: "PROCESSING" } },
      { extractionLeaseUntil: { lt: expect.any(Date) } },
    ]);
    expect(extractUploadedFileContent).not.toHaveBeenCalled();
  });

  it("409s the loser when two identical retries race for the same stranded row (#1494 review)", async () => {
    mockSession("INSTRUCTOR");
    const p2002 = () =>
      Object.assign(new Error("Unique constraint failed on the fields: (`courseId`,`checksum`)"), {
        code: "P2002",
      });
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(p2002());
    // Both retries read the row as reclaimable...
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "stranded-mat",
    } as never);
    // ...but the conditional claim only matches for the first one.
    mockReclaim(1, 0);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({ id: "stranded-mat" } as never);

    const [first, second] = await Promise.all([action(stubUploadArgs()), action(stubUploadArgs())]);

    expect(first.status).toBe(202);
    expect(second.status).toBe(409);
    expect((await second.json()).materialId).toBe("stranded-mat");
    await flushBackgroundWork();
    // Exactly one background run against the shared row — the whole point of
    // the atomic claim is that the loser never starts a second extraction.
    expect(extractUploadedFileContent).toHaveBeenCalledTimes(1);
  });

  it("returns 500 for a create() failure unrelated to the checksum unique constraint", async () => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.create).mockRejectedValue(new Error("connection refused"));

    const res = await action(stubUploadArgs());
    expect(res.status).toBe(500);
    // Only the checksum-conflict path re-queries; any other create() failure
    // must not trigger the reclaim lookup.
    expect(prisma.courseMaterial.findFirst).not.toHaveBeenCalled();
    expect(extractUploadedFileContent).not.toHaveBeenCalled();
  });

  it("turns a finalize-time unique violation into a receipt (#225 RAG-04, deferred)", async () => {
    mockSession("INSTRUCTOR");
    mockExtraction({ checksum: "race-checksum" });
    vi.mocked(prisma.courseMaterial.create).mockResolvedValue({ id: "loser-mat" } as never);
    vi.mocked(prisma.courseMaterial.findFirst)
      // The duplicate pre-check sees nothing (the race window)...
      .mockResolvedValueOnce(null)
      // ...but a concurrent finalize committed first, so the winner is only
      // visible after our own update is rejected by the unique index.
      .mockResolvedValueOnce({ id: "winner-mat" } as never);
    vi.mocked(prisma.courseMaterial.update)
      .mockRejectedValueOnce(
        Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
      )
      .mockResolvedValue({ id: "loser-mat" } as never);

    await action(stubUploadArgs());
    await flushBackgroundWork();

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "loser-mat" },
        data: expect.objectContaining({
          status: "FAILED",
          duplicateOfId: "winner-mat",
        }),
      }),
    );
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// action — DELETE (#300 new route)
// ---------------------------------------------------------------------------

describe("DELETE /api/courses/:courseId/materials/:materialId action", () => {
  beforeEach(() => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "someone-else",
    } as never);
  });

  it("returns 404 when the material does not exist in the course", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    const res = await action(makeDeleteArgs("missing"));
    expect(res.status).toBe(404);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 204 for an enrolled INSTRUCTOR (soft-deletes any material)", async () => {
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "other-user",
    } as never);
    const res = await action(makeDeleteArgs("mat-1"));
    expect(res.status).toBe(204);
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-1" },
        data: { deletedAt: expect.any(Date), deletedBy: expect.any(String) },
      }),
    );
  });

  it("removes the suggestions only this material produced, in the delete's transaction (#1937)", async () => {
    mockAccess({ level: "instructor", rank: 2 });

    const res = await action(makeDeleteArgs("mat-1"));

    expect(res.status).toBe(204);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // The mock hands the callback the shared client, so "same transaction"
    // shows up as the cleanup receiving that client rather than the default.
    expect(removeOrphanedSuggestions).toHaveBeenCalledWith(COURSE_ID, prisma);
  });

  it("returns 403 for an enrolled STUDENT", async () => {
    mockSession("STUDENT");
    mockAccess({ level: "student", rank: 0 });
    const res = await action(makeDeleteArgs("mat-1"));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    expect(removeOrphanedSuggestions).not.toHaveBeenCalled();
  });

  it("returns 403 for a TA deleting another user's material (§7 own-only)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    const res = await action(makeDeleteArgs("mat-1"));
    expect(res.status).toBe(403);
  });

  it("returns 204 for a TA deleting their OWN material (§7 own-only)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
    } as never);
    const res = await action(makeDeleteArgs("mat-1"));
    expect(res.status).toBe(204);
  });

  it("returns 403 for a TA on an ownerless material (null uploadedBy)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: null,
    } as never);
    const res = await action(makeDeleteArgs("mat-1"));
    expect(res.status).toBe(403);
  });

  it("returns 403 for a TA deleting their OWN material when tas.canManageMaterials is off", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
    } as never);
    vi.mocked(getPolicy).mockResolvedValue(false);
    const res = await action(makeDeleteArgs("mat-1"));
    expect(res.status).toBe(403);
    expect(getPolicy).toHaveBeenCalledWith("tas.canManageMaterials");
    expect(prisma.courseMaterial.delete).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// action — PATCH (rename)
// ---------------------------------------------------------------------------

describe("PATCH /api/courses/:courseId/materials/:materialId action", () => {
  beforeEach(() => {
    mockSession("INSTRUCTOR");
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "other-user",
      title: "Old name",
      // A confirmed category, so a rename here never re-suggests it (#1910).
      category: "LECTURE",
      categoryConfirmedAt: new Date("2026-12-26T00:00:00.000Z"),
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({
      id: "mat-1",
      title: "New name",
    } as never);
  });

  it("returns 400 when title is missing/blank", async () => {
    const res = await action(makeRenameArgs("mat-1", { title: "   " }));
    expect(res.status).toBe(400);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 400 when title exceeds 255 chars", async () => {
    const res = await action(makeRenameArgs("mat-1", { title: "x".repeat(256) }));
    expect(res.status).toBe(400);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the material does not exist in the course", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);
    const res = await action(makeRenameArgs("missing", { title: "New name" }));
    expect(res.status).toBe(404);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 200 for an enrolled INSTRUCTOR (renames any material, trims title)", async () => {
    const res = await action(makeRenameArgs("mat-1", { title: "  New name  " }));
    expect(res.status).toBe(200);
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-1" },
        data: { title: "New name" },
      }),
    );
  });

  it("returns 403 for an enrolled STUDENT", async () => {
    mockSession("STUDENT");
    mockAccess({ level: "student", rank: 0 });
    const res = await action(makeRenameArgs("mat-1", { title: "New name" }));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 403 for a TA renaming another user's material (§7 own-only)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    const res = await action(makeRenameArgs("mat-1", { title: "New name" }));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 200 for a TA renaming their OWN material (§7 own-only)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
      title: "Old name",
    } as never);
    const res = await action(makeRenameArgs("mat-1", { title: "New name" }));
    expect(res.status).toBe(200);
  });

  it("returns 403 for a TA on an ownerless material (null uploadedBy)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: null,
      title: "Old name",
    } as never);
    const res = await action(makeRenameArgs("mat-1", { title: "New name" }));
    expect(res.status).toBe(403);
  });

  it("returns 403 for a TA changing student visibility on their OWN material (§7 rename-only)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
      title: "Old name",
      visibleToStudents: true,
      availableAt: null,
    } as never);
    const res = await action(makeRenameArgs("mat-1", { visibleToStudents: false }));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 403 for a TA scheduling availableAt on their OWN material (§7 rename-only)", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
      title: "Old name",
      visibleToStudents: true,
      availableAt: null,
    } as never);
    const res = await action(makeRenameArgs("mat-1", { availableAt: "2099-01-01T00:00:00.000Z" }));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// loader — staff read every material, unfiltered (#839)
// ---------------------------------------------------------------------------

describe("GET materials — staff see every material (#839)", () => {
  it("does NOT apply the visibility filter for staff (instructor sees everything)", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    await loader(makeArgs("GET"));
    const where = (vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0] as any).where;
    expect(where.visibleToStudents).toBeUndefined();
    expect(where.OR).toBeUndefined();
  });

  it("exposes scheduling fields to staff", async () => {
    const row = {
      id: "mat-1",
      title: "Week 5 slides",
      visibleToStudents: false,
      availableAt: new Date("2099-01-01"),
      topicsSetManuallyAt: null,
      _count: { chunks: 3 },
    };
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([row] as never);
    const staffBody = await (await loader(makeArgs("GET"))).json();
    expect(staffBody.materials[0]).toHaveProperty("visibleToStudents", false);
    expect(staffBody.materials[0]).toHaveProperty("availableAt");
    expect(staffBody.materials[0]).toMatchObject({
      topics: [{ id: "t1", name: "Limits" }],
      topicsSetManually: false,
    });
  });
});

// ---------------------------------------------------------------------------
// loader — list payload excludes rawText (#948)
// ---------------------------------------------------------------------------

describe("GET materials — list payload excludes rawText (#948)", () => {
  /** Every column list responses are contracted to carry. */
  const EXPECTED_LIST_COLUMNS = [
    "id",
    "courseId",
    "title",
    "mimeType",
    "fileSize",
    "checksum",
    "status",
    "externalId",
    "externalSource",
    "canvasUpdatedAt",
    "uploadedBy",
    "visibleToStudents",
    "availableAt",
    "deletedAt",
    "deletedBy",
    "unpublishedAt",
    "createdAt",
    "updatedAt",
    "processedAt",
  ];

  function listSelect() {
    return (vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0] as any).select;
  }

  it("selects an explicit column set with rawText omitted (student/staff loader path)", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    await loader(makeArgs("GET"));

    const args = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0] as any;
    // `include` and `select` cannot coexist at the same level in Prisma.
    expect(args.include).toBeUndefined();
    expect(listSelect()).toBeDefined();
    expect(listSelect().rawText).toBeUndefined();
    for (const col of EXPECTED_LIST_COLUMNS) {
      expect(listSelect()[col]).toBe(true);
    }
    expect(listSelect()._count).toEqual({ select: { chunks: true } });
  });

  it("keeps visibleToStudents/availableAt selected so the staff branch does not emit undefined", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    await loader(makeArgs("GET"));
    expect(listSelect().visibleToStudents).toBe(true);
    expect(listSelect().availableAt).toBe(true);
  });

  it("uses the same select on the ADMIN includeDeleted list path (no drift)", async () => {
    mockSession("ADMIN");
    vi.mocked(prisma.course.findUnique).mockResolvedValue({ id: COURSE_ID } as never);
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    await loader({
      request: new Request(
        `http://localhost/api/courses/${COURSE_ID}/materials?includeDeleted=true`,
        { method: "GET" },
      ),
      params: { courseId: COURSE_ID },
      context: {} as never,
    } as any);

    const args = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0] as any;
    expect(args.include).toBeUndefined();
    expect(args.select.rawText).toBeUndefined();
    for (const col of EXPECTED_LIST_COLUMNS) {
      expect(args.select[col]).toBe(true);
    }
  });

  it("never serializes rawText into the list response body", async () => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    // Simulate a driver that ignored the select and handed back rawText anyway:
    // the response must still not carry it for a staff caller.
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "mat-1", title: "Slides", _count: { chunks: 2 } },
    ] as never);
    const body = await (await loader(makeArgs("GET"))).json();
    expect(body.materials[0]).not.toHaveProperty("rawText");
    expect(body.materials[0].chunkCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// action — PATCH visibility scheduling (#839)
// ---------------------------------------------------------------------------

describe("PATCH materials — visibility scheduling (#839)", () => {
  beforeEach(() => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "other-user",
      title: "Slides",
      visibleToStudents: true,
      availableAt: null,
      // A confirmed category, so a rename here never re-suggests it (#1910).
      category: "LECTURE",
      categoryConfirmedAt: new Date("2026-12-26T00:00:00.000Z"),
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({
      id: "mat-1",
      title: "Slides",
      visibleToStudents: false,
      availableAt: null,
    } as never);
  });

  it("hides a material from students (visibleToStudents=false)", async () => {
    const res = await action(makeRenameArgs("mat-1", { visibleToStudents: false }));
    expect(res.status).toBe(200);
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-1" },
        data: { visibleToStudents: false },
      }),
    );
  });

  it("schedules a future reveal (availableAt as ISO string → Date)", async () => {
    const iso = "2099-01-01T00:00:00.000Z";
    const res = await action(makeRenameArgs("mat-1", { availableAt: iso }));
    expect(res.status).toBe(200);
    const data = vi.mocked(prisma.courseMaterial.update).mock.calls[0][0].data;
    expect(data.availableAt).toBeInstanceOf(Date);
    expect((data.availableAt as Date).toISOString()).toBe(iso);
  });

  it("clears a schedule when availableAt is null", async () => {
    const res = await action(makeRenameArgs("mat-1", { availableAt: null }));
    expect(res.status).toBe(200);
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { availableAt: null } }),
    );
  });

  it("returns 400 for an invalid availableAt", async () => {
    const res = await action(makeRenameArgs("mat-1", { availableAt: "not-a-date" }));
    expect(res.status).toBe(400);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-boolean visibleToStudents", async () => {
    const res = await action(makeRenameArgs("mat-1", { visibleToStudents: "yes" }));
    expect(res.status).toBe(400);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 400 when no editable fields are provided", async () => {
    const res = await action(makeRenameArgs("mat-1", {}));
    expect(res.status).toBe(400);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("returns 403 when a STUDENT tries to change visibility", async () => {
    mockSession("STUDENT");
    mockAccess({ level: "student", rank: 0 });
    const res = await action(makeRenameArgs("mat-1", { visibleToStudents: false }));
    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("updates both title and visibility together", async () => {
    const res = await action(
      makeRenameArgs("mat-1", { title: "New name", visibleToStudents: false }),
    );
    expect(res.status).toBe(200);
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { title: "New name", visibleToStudents: false },
      }),
    );
  });
});

describe("PATCH materials — category (#1910)", () => {
  beforeEach(() => {
    mockSession("INSTRUCTOR", "instructor-1");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
      title: "Quiz 1",
      visibleToStudents: true,
      availableAt: null,
      category: "UNSURE",
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({
      id: "mat-1",
      title: "Quiz 1",
      visibleToStudents: true,
      availableAt: null,
      category: "QUIZ",
      categoryConfirmedAt: new Date("2026-12-26T00:00:00.000Z"),
    } as never);
  });

  it("sets and confirms the category for an instructor", async () => {
    const res = await action(makeRenameArgs("mat-1", { category: "QUIZ" }));

    expect(res.status).toBe(200);
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-1" },
        data: {
          category: "QUIZ",
          categoryConfirmedAt: expect.any(Date),
          categoryConfirmedBy: "instructor-1",
        },
      }),
    );
    expect((await res.json()).material).toMatchObject({
      category: "QUIZ",
      categoryConfirmed: true,
    });
  });

  it("audits the change with the old and new category", async () => {
    await action(makeRenameArgs("mat-1", { category: "QUIZ" }));

    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: "MATERIAL_CATEGORY_CHANGED",
        entityId: "mat-1",
        details: { courseId: COURSE_ID, previousCategory: "UNSURE", newCategory: "QUIZ" },
      }),
    );
  });

  // A rename re-runs the keyword rules on an unconfirmed guess, so "Week 3
  // notes" renamed to an answer key stops being cited to students.
  function existing(category: string, categoryConfirmedAt: Date | null, title = "Week 3 notes") {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      uploadedBy: "ta-user",
      title,
      visibleToStudents: true,
      availableAt: null,
      category,
      categoryConfirmedAt,
    } as never);
  }

  it("re-suggests an unconfirmed category when the file is renamed", async () => {
    existing("LECTURE", null);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({
      id: "mat-1",
      title: "Week 3 answer key",
      visibleToStudents: true,
      availableAt: null,
      category: "SOLUTION",
      categoryConfirmedAt: null,
    } as never);

    await action(makeRenameArgs("mat-1", { title: "Week 3 answer key" }));

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { title: "Week 3 answer key", category: "SOLUTION" } }),
    );
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ previousCategory: "LECTURE", newCategory: "SOLUTION" }),
      }),
    );
  });

  it("keeps a confirmed category when the file is renamed", async () => {
    existing("LECTURE", new Date("2026-12-26T00:00:00.000Z"));

    await action(makeRenameArgs("mat-1", { title: "Week 3 answer key" }));

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { title: "Week 3 answer key" } }),
    );
  });

  it("never loosens a solution or quiz guess on rename", async () => {
    // The upload's guess may have come from a filename the rename can't see.
    existing("SOLUTION", null, "Assignment 2");

    await action(makeRenameArgs("mat-1", { title: "Assignment 2 (Fall)" }));

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { title: "Assignment 2 (Fall)" } }),
    );
  });

  it("refuses a TA, even on their own upload", async () => {
    mockSession("STUDENT", "ta-user");
    mockAccess({ level: "ta", rank: 1 });

    const res = await action(makeRenameArgs("mat-1", { category: "LECTURE" }));

    expect(res.status).toBe(403);
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it.each(["UNSURE", "HOMEWORK", 3])("rejects %s as a category", async (category) => {
    const res = await action(makeRenameArgs("mat-1", { category }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_CATEGORY" });
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("shows staff each material's category and whether it was confirmed", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      {
        id: "mat-1",
        title: "Quiz 1",
        topicsSetManuallyAt: null,
        category: "QUIZ",
        categoryConfirmedAt: null,
        _count: { chunks: 1 },
      },
    ] as never);

    const body = await (await loader(makeArgs("GET"))).json();

    expect(body.materials[0]).toMatchObject({ category: "QUIZ", categoryConfirmed: false });
    expect(body.materials[0]).not.toHaveProperty("categoryConfirmedAt");
  });
});

// #1749: a FAILED material offered no way forward but re-uploading the file.
// When extraction succeeded and only indexing failed, `rawText` is still on the
// row (runMaterialExtraction writes it before embedding) and
// processMaterialEmbeddings is idempotent under `replace: true` — so the retry
// can run straight from the database. These pin that the endpoint only accepts
// the cases where that is actually true, rather than accepting everything and
// failing later.
describe("POST /api/courses/:courseId/materials/:materialId/reprocess (#1749)", () => {
  function makeReprocessArgs(materialId: string) {
    return {
      request: new Request(
        `http://localhost/api/courses/${COURSE_ID}/materials/${materialId}/reprocess`,
        { method: "POST" },
      ),
      params: { courseId: COURSE_ID, materialId },
      context: {} as never,
    } as any;
  }

  /** The columns reprocessMaterial selects off the row it is asked to retry. */
  type RetryCandidateRow = {
    id: string;
    courseId: string;
    status: string;
    duplicateOfId: string | null;
    rawText: string | null;
  };

  /** A FAILED row whose text survived — the only retryable shape. */
  function mockRetryableMaterial(overrides: Partial<RetryCandidateRow> = {}) {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "mat-1",
      courseId: COURSE_ID,
      status: "FAILED",
      duplicateOfId: null,
      rawText: "extracted lecture text",
      ...overrides,
    } as never);
  }

  beforeEach(() => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "user-1", role: "INSTRUCTOR" },
    } as never);
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({} as never);
    // The claim is a conditional write; by default it wins.
    vi.mocked(prisma.courseMaterial.updateMany).mockResolvedValue({ count: 1 } as never);
  });

  it("accepts a failed material whose extracted text survived", async () => {
    mockRetryableMaterial();

    const res = await action(makeReprocessArgs("mat-1"));

    expect(res.status).toBe(202);
  });

  it("returns the row to PROCESSING so the list's existing poll picks up the outcome", async () => {
    mockRetryableMaterial();

    await action(makeReprocessArgs("mat-1"));

    expect(prisma.courseMaterial.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "mat-1" }),
        data: expect.objectContaining({ status: "PROCESSING" }),
      }),
    );
  });

  // #1795 review: the read and the write had nothing between them, so two
  // requests that both read FAILED both proceeded and two replace-mode embeds
  // raced on the same chunk set. `replace: true` makes the final state
  // converge, but the interleaving leaves a window where the row reads READY
  // over a half-replaced chunk set. The `retrying` flag only guards one tab.
  it("claims the row with a conditional write, not a read followed by a blind update", async () => {
    mockRetryableMaterial();

    await action(makeReprocessArgs("mat-1"));

    const [claim] = vi.mocked(prisma.courseMaterial.updateMany).mock.calls[0] as [any];
    // FAILED is in the WHERE, so the second of two concurrent claims matches
    // no row rather than starting a second embed.
    expect(claim.where).toEqual(
      expect.objectContaining({ id: "mat-1", courseId: COURSE_ID, status: "FAILED" }),
    );
  });

  it("starts no work when another request claimed the row first", async () => {
    mockRetryableMaterial();
    vi.mocked(prisma.courseMaterial.updateMany).mockResolvedValue({ count: 0 } as never);

    const res = await action(makeReprocessArgs("mat-1"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "MATERIAL_NOT_FAILED" });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  // #1795 review: the retry hands its work to a fire-and-forget in-process job.
  // A restart between the claim and the end of embedding used to leave the row
  // PROCESSING with no recovery path — the sweeper could not see it, the
  // popover was gone (the status is no longer FAILED) and the only escape was
  // delete + re-upload. Taking a lease is what makes the row sweepable.
  it("takes an extraction lease on the claim so a dead worker's row can be recovered", async () => {
    mockRetryableMaterial();

    await action(makeReprocessArgs("mat-1"));

    const [claim] = vi.mocked(prisma.courseMaterial.updateMany).mock.calls[0] as [any];
    expect(claim.data.extractionLeaseUntil).toBeInstanceOf(Date);
    expect(claim.data.extractionLeaseUntil.getTime()).toBeGreaterThan(Date.now());
  });

  it("re-embeds from the stored text, so the instructor never re-uploads the file", async () => {
    mockRetryableMaterial();

    await action(makeReprocessArgs("mat-1"));
    // The worker is fire-and-forget, so let its first await settle.
    await new Promise((resolve) => setImmediate(resolve));

    expect(processMaterialEmbeddings).toHaveBeenCalledWith("mat-1", "extracted lecture text", {
      replace: true,
    });
  });

  it("marks the material READY again once the retried embedding succeeds", async () => {
    mockRetryableMaterial();

    await action(makeReprocessArgs("mat-1"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(prisma.courseMaterial.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mat-1" },
        data: expect.objectContaining({ status: "READY" }),
      }),
    );
  });

  // #1795 review round 3. A retried material is indexed and readable exactly as
  // an uploaded one is, so #1624 applies to it identically — without this, every
  // material rescued by "Try again" is absent from the course's topics.
  it("starts topic analysis once the retried material is READY (#1624)", async () => {
    mockRetryableMaterial();

    await action(makeReprocessArgs("mat-1"));
    await new Promise((resolve) => setImmediate(resolve));

    // The course from the route and the instructor who asked for the retry —
    // not the original uploader, who is not the actor here.
    expect(startTopicAnalysis).toHaveBeenCalledWith({
      courseId: COURSE_ID,
      userId: "user-1",
      materialIds: ["mat-1"],
    });
  });

  it("starts no topic analysis when the retried embedding fails again (#1624)", async () => {
    mockRetryableMaterial();
    vi.mocked(processMaterialEmbeddings).mockRejectedValueOnce(new Error("provider down"));

    await action(makeReprocessArgs("mat-1"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(startTopicAnalysis).not.toHaveBeenCalled();
  });

  it("refuses a material that is not in a failed state", async () => {
    mockRetryableMaterial({ status: "READY" });

    const res = await action(makeReprocessArgs("mat-1"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "MATERIAL_NOT_FAILED" });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("refuses a duplicate receipt, where retrying would only duplicate again", async () => {
    mockRetryableMaterial({ duplicateOfId: "mat-winner" });

    const res = await action(makeReprocessArgs("mat-1"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "MATERIAL_DUPLICATE" });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("refuses a material with no extracted text, whose upload bytes were discarded", async () => {
    // failMaterial calls discardUploadBlob, so an extraction failure has
    // nothing left to re-run against — the honest answer is re-upload.
    mockRetryableMaterial({ rawText: null });

    const res = await action(makeReprocessArgs("mat-1"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "MATERIAL_TEXT_UNAVAILABLE" });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("refuses the empty text every text-free upload carried before #1797", async () => {
    // An image-only PDF scan, a figures-only DOCX and a blank .txt were all
    // promoted with `rawText: ""` and then failed at embedding. Those rows are
    // FAILED in every existing course, and the list must not offer them a
    // retry the route would refuse (#1795 review).
    mockRetryableMaterial({ rawText: "" });

    const res = await action(makeReprocessArgs("mat-1"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "MATERIAL_TEXT_UNAVAILABLE" });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("refuses whitespace-only text rather than starting an embed that cannot chunk", async () => {
    // `generateChunks` trims before it splits, so this reaches
    // `processMaterialEmbeddings` only to throw "No content chunks generated"
    // and land the row straight back in FAILED.
    mockRetryableMaterial({ rawText: "  \n\t " });

    const res = await action(makeReprocessArgs("mat-1"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "MATERIAL_TEXT_UNAVAILABLE" });
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("404s a material that is not on this course", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);

    const res = await action(makeReprocessArgs("mat-elsewhere"));

    expect(res.status).toBe(404);
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  it("denies a student, who cannot manage materials even in a published course", async () => {
    mockAccess({ level: "student", rank: 0 });
    mockRetryableMaterial();

    const res = await action(makeReprocessArgs("mat-1"));

    expect(res.status).toBe(403);
    expect(processMaterialEmbeddings).not.toHaveBeenCalled();
  });

  // #1795 review round 2: reprocess was dispatched under the *upload* gate, so
  // anything that may upload could retry anything. But a retry re-embeds an
  // existing row with `replace: true` — that is the delete/edit blast radius,
  // not the upload one, and every sibling mutation on this resource checks
  // `uploadedBy`. PATCH uses `rank < 2 && !isOwnTaEdit`; DELETE uses
  // `rank < 2 && !isOwnTa`. Reprocess checked nothing.
  describe("ownership, not just the upload gate (#1795 review round 2)", () => {
    it("denies a TA retrying a material it did not upload", async () => {
      // A TA may rename or delete only its own material; re-embedding someone
      // else's is strictly larger than either.
      vi.mocked(getPolicy).mockResolvedValue(true);
      mockAccess({ level: "ta", rank: 1 });
      mockRetryableMaterial({ uploadedBy: "instructor-9" } as never);

      const res = await action(makeReprocessArgs("mat-1"));

      expect(res.status).toBe(403);
      expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
      expect(processMaterialEmbeddings).not.toHaveBeenCalled();
    });

    it("allows a TA retrying its own material, mirroring the DELETE carve-out", async () => {
      vi.mocked(getPolicy).mockResolvedValue(true);
      mockAccess({ level: "ta", rank: 1 });
      mockRetryableMaterial({ uploadedBy: "user-1" } as never);

      const res = await action(makeReprocessArgs("mat-1"));

      expect(res.status).toBe(202);
    });

    it("allows an instructor regardless of who uploaded the material", async () => {
      mockAccess({ level: "instructor", rank: 2 });
      mockRetryableMaterial({ uploadedBy: "someone-else" } as never);

      const res = await action(makeReprocessArgs("mat-1"));

      expect(res.status).toBe(202);
    });

    it("reads uploadedBy off the row so the gate has something to check", async () => {
      mockRetryableMaterial();

      await action(makeReprocessArgs("mat-1"));

      expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ uploadedBy: true }),
        }),
      );
    });
  });

  // #1795 review: reprocess was dispatched on `params.materialId` being
  // present, but `/api/courses/:courseId/materials/:materialId` maps to this
  // same module and supplies that param too. The matched path is the real
  // discriminator; the param cannot tell the two routes apart.
  describe("which route actually matched", () => {
    it("leaves a POST to the material itself as an upload, not a silent reprocess", async () => {
      mockRetryableMaterial();

      const res = await action({
        request: new Request(`http://localhost/api/courses/${COURSE_ID}/materials/mat-1`, {
          method: "POST",
        }),
        params: { courseId: COURSE_ID, materialId: "mat-1" },
        context: {} as never,
      } as any);

      expect(res.status).not.toBe(202);
      expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
      expect(processMaterialEmbeddings).not.toHaveBeenCalled();
    });

    it("refuses a DELETE aimed at the reprocess path instead of deleting the material", async () => {
      mockRetryableMaterial();

      const res = await action({
        request: new Request(
          `http://localhost/api/courses/${COURSE_ID}/materials/mat-1/reprocess`,
          { method: "DELETE" },
        ),
        params: { courseId: COURSE_ID, materialId: "mat-1" },
        context: {} as never,
      } as any);

      expect(res.status).toBe(405);
      expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    });

    it("refuses a PATCH aimed at the reprocess path instead of renaming the material", async () => {
      mockRetryableMaterial();

      const res = await action({
        request: new Request(
          `http://localhost/api/courses/${COURSE_ID}/materials/mat-1/reprocess`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: "renamed" }),
          },
        ),
        params: { courseId: COURSE_ID, materialId: "mat-1" },
        context: {} as never,
      } as any);

      expect(res.status).toBe(405);
      expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    });
  });
});

// #1749: the failed badge needs to know whether a retry is even possible, and
// that turns on whether `rawText` survived. The text itself must never reach
// the list payload (#948), so the flag is resolved by a separate id-only query
// over just the failed rows on the page.
describe("GET materials — hasExtractedText on failed rows (#1749)", () => {
  /** The fields the list loader reads off each page row before responding. */
  type ListPageRow = { id: string; status: string; _count: { chunks: number } };

  function mockListPage(rows: ListPageRow[]) {
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValueOnce(rows as never);
  }

  /** The ids the retryability probe reports as still holding indexable text. */
  function mockProbeResult(ids: string[]) {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(ids.map((id) => ({ id })) as never);
  }

  beforeEach(() => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.$queryRaw).mockReset();
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
  });

  it("marks a failed material whose extracted text survived as retryable", async () => {
    mockListPage([{ id: "mat-failed", status: "FAILED", _count: { chunks: 0 } }]);
    mockProbeResult(["mat-failed"]);

    const body = await (await loader(makeArgs("GET"))).json();

    expect(body.materials[0].hasExtractedText).toBe(true);
  });

  it("marks a failed material whose extraction never produced text as not retryable", async () => {
    mockListPage([{ id: "mat-failed", status: "FAILED", _count: { chunks: 0 } }]);
    mockProbeResult([]);

    const body = await (await loader(makeArgs("GET"))).json();

    expect(body.materials[0].hasExtractedText).toBe(false);
  });

  it("omits the flag for materials that have not failed, where it means nothing", async () => {
    mockListPage([{ id: "mat-ready", status: "READY", _count: { chunks: 3 } }]);

    const body = await (await loader(makeArgs("GET"))).json();

    expect(body.materials[0]).not.toHaveProperty("hasExtractedText");
  });

  it("skips the extra query entirely when no row on the page has failed", async () => {
    mockListPage([{ id: "mat-ready", status: "READY", _count: { chunks: 3 } }]);

    await loader(makeArgs("GET"));

    expect(prisma.courseMaterial.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("probes retryability without ever selecting the document text", async () => {
    // #948's contract: rawText must not enter the list payload. The probe asks
    // the database the yes/no question instead of fetching the text to answer
    // it here.
    mockListPage([{ id: "mat-failed", status: "FAILED", _count: { chunks: 0 } }]);
    mockProbeResult([]);

    await loader(makeArgs("GET"));

    const [strings] = vi.mocked(prisma.$queryRaw).mock.calls[0] as [TemplateStringsArray];
    expect(strings.join(" ? ")).toMatch(/SELECT\s+"id"\s+FROM/);
  });

  it("holds the list to the same trimming rule the reprocess route applies", async () => {
    // #1795 review: `{ not: null }` here against `!material.rawText` there let
    // a `rawText: ""` row be offered a retry the route answered 409 to. Both
    // sides now go through `hasIndexableText` / its SQL twin.
    //
    // Round 2: that twin was `btrim("rawText") <> ''`, which trims U+0020 and
    // nothing else, so `"\n\n\n"` drifted back the same way. Asserted as shape
    // here; the two predicates are actually run against each other in
    // `material-indexable-text.integration.test.ts`.
    mockListPage([{ id: "mat-failed", status: "FAILED", _count: { chunks: 0 } }]);
    mockProbeResult([]);

    await loader(makeArgs("GET"));

    const [strings] = vi.mocked(prisma.$queryRaw).mock.calls[0] as [TemplateStringsArray];
    expect(strings.join(" ? ")).toMatch(/"rawText"\s+~\s+\?/);
  });
});

/**
 * #1795 review round 3. A retried material is the first PROCESSING row that can
 * live past page 1, and the 30s poll only ever re-read page 1 — so the row sat
 * on "Processing" until a full page reload. The client settles those rows by
 * asking for them by id, which needs the list to answer that question.
 */
describe("GET materials — ?ids= re-read (#1795 review round 3)", () => {
  function makeIdsArgs(ids: string) {
    return {
      request: new Request(
        `http://localhost/api/courses/${COURSE_ID}/materials?ids=${encodeURIComponent(ids)}`,
        { method: "GET" },
      ),
      params: { courseId: COURSE_ID },
      context: {} as never,
    } as any;
  }

  beforeEach(() => {
    mockSession("INSTRUCTOR");
    mockAccess({ level: "instructor", rank: 2 });
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.$queryRaw).mockReset();
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
  });

  it("returns only the requested rows, scoped to the course", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "mat-old", status: "READY", _count: { chunks: 4 } },
    ] as never);

    const body = await (await loader(makeIdsArgs("mat-old"))).json();

    const [args] = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0] as [any];
    expect(args.where).toEqual(
      expect.objectContaining({ courseId: COURSE_ID, deletedAt: null, id: { in: ["mat-old"] } }),
    );
    expect(body.materials.map((m: any) => m.id)).toEqual(["mat-old"]);
  });

  it("is not a page, so it never hands back a cursor to walk", async () => {
    // A targeted re-read must not look like page 1 to the caller, or merging it
    // would discard the pages the user actually loaded.
    const body = await (await loader(makeIdsArgs("mat-old"))).json();

    expect(body.nextCursor).toBeNull();
    const [args] = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0] as [any];
    expect(args.cursor).toBeUndefined();
    expect(args.skip).toBeUndefined();
  });

  it("carries the same hasExtractedText answer the paged list gives", async () => {
    // The retry affordance is decided by this flag, so a row re-read by id must
    // not answer differently from the same row on a page.
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "mat-failed", status: "FAILED", _count: { chunks: 0 } },
    ] as never);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "mat-failed" }] as never);

    const body = await (await loader(makeIdsArgs("mat-failed"))).json();

    expect(body.materials[0].hasExtractedText).toBe(true);
  });

  it("bounds the number of ids it will look up in one request", async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `mat-${i}`);

    await loader(makeIdsArgs(ids.join(",")));

    const [args] = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0] as [any];
    expect(args.where.id.in.length).toBeLessThanOrEqual(100);
  });

  it("ignores blank entries rather than querying for empty ids", async () => {
    await loader(makeIdsArgs("mat-a,,  ,mat-b"));

    const [args] = vi.mocked(prisma.courseMaterial.findMany).mock.calls[0] as [any];
    expect(args.where.id.in).toEqual(["mat-a", "mat-b"]);
  });

  it("answers an all-blank ids param with an empty list and no query", async () => {
    const body = await (await loader(makeIdsArgs(" , "))).json();

    expect(body).toEqual({ materials: [], nextCursor: null });
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #2002: a course that shares its files lets its students READ them — list,
// `?ids=` re-read and preview — through each file's own student gate. Every
// write stays staff-only, and an unpublished course stays closed.
// ---------------------------------------------------------------------------

describe("a course that shares its files with students (#2002)", () => {
  const SHARED = { ...COURSE, studentFilesVisible: true };
  const STUDENT = { level: "student", rank: 0 } as const;
  const ROW = {
    id: "mat-1",
    title: "Lecture 1",
    mimeType: "text/plain",
    fileSize: 10,
    status: "READY",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    uploadedBy: "instructor-1",
    externalId: null,
    failureCode: null,
    visibleToStudents: true,
    availableAt: null,
    _count: { chunks: 3 },
  };

  beforeEach(() => {
    mockSession("STUDENT", "student-user");
    mockAccess(STUDENT, SHARED);
    vi.mocked(prisma.canvasMaterialExclusion.findMany).mockResolvedValue([
      { canvasFileId: "excluded-canvas-file" },
    ] as never);
  });

  it("lists files through the student gate, without upload or filing details", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([ROW] as never);

    const res = await loader(makeArgs("GET"));

    expect(res.status).toBe(200);
    expect(prisma.courseMaterial.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          courseId: COURSE_ID,
          deletedAt: null,
          unpublishedAt: null,
          visibleToStudents: true,
          // A FAILED or PROCESSING row is a broken title to a student.
          status: "READY",
          AND: expect.any(Array),
        }),
      }),
    );
    expect((await res.json()).materials).toEqual([
      {
        id: "mat-1",
        title: "Lecture 1",
        mimeType: "text/plain",
        fileSize: 10,
        status: "READY",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });

  it("re-reads by ids through the same gate", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([]);
    const args = makeArgs("GET");
    args.request = new Request(`http://localhost/api/courses/${COURSE_ID}/materials?ids=mat-1`);

    expect((await loader(args)).status).toBe(200);
    expect(prisma.courseMaterial.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ["mat-1"] },
          visibleToStudents: true,
          status: "READY",
        }),
      }),
    );
  });

  it("previews a file the student may see, and 404s one the gate hides", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValueOnce({
      id: "mat-1",
      title: "Lecture 1",
      status: "READY",
      rawText: "Preview text",
    } as never);

    const shown = await loader(makePreviewArgs("mat-1"));
    expect(shown.status).toBe(200);
    expect((await shown.json()).excerpt).toBe("Preview text");
    expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ visibleToStudents: true }) }),
    );

    // Gated off, though the row exists.
    vi.mocked(prisma.courseMaterial.findFirst)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "mat-2" } as never);
    expect((await loader(makePreviewArgs("mat-2"))).status).toBe(404);
  });

  it.each<[string, () => Promise<Response>]>([
    ["POST upload", () => action(stubUploadArgs())],
    ["PATCH rename", () => action(makeRenameArgs("mat-1", { title: "New name" }))],
    ["DELETE", () => action(makeDeleteArgs("mat-1"))],
  ])("still refuses %s", async (_path, call) => {
    expect((await call()).status).toBe(403);
    expect(prisma.courseMaterial.create).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
  });

  it("stays closed while the course is unpublished", async () => {
    mockAccess(STUDENT, { ...SHARED, isPublished: false });

    expect((await loader(makeArgs("GET"))).status).toBe(403);
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
  });
});
