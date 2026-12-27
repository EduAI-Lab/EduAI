import { processMaterialEmbeddings } from "~/lib/ai/embedding";
import { processUploadedFile } from "~/lib/ai/file-processing";
import {
  CANVAS_EXTERNAL_SOURCE,
  type CanvasFileApi,
  type CanvasIntegrationCredentials,
  computeCanvasFilePublishState,
  downloadCanvasFile,
  listCanvasCourseFiles,
} from "~/lib/canvas/client.server";
import {
  requireCanvasCredentials,
  validateInstructorCanvasCourseIds,
} from "~/lib/canvas/courses.server";
import {
  ACCEPTED_MATERIAL_MIME_TYPES,
  MATERIAL_MIME_BY_EXTENSION,
  isImageMaterialMimeType,
} from "~/lib/materials/accepted-types";
import { isChecksumConflict } from "~/lib/materials/extraction-job.server";
import type {
  CanvasMaterialDiscoverItem,
  CanvasMaterialImportStatus,
  SyncCanvasMaterialsResult,
} from "@eduai/types";
import prisma from "~/lib/prisma.server";
import type { Prisma } from "@prisma/client";
import { suggestMaterialCategory } from "~/lib/materials/material-category";
import { startTopicAnalysis } from "~/lib/topics/job.server";

// Both derive from the shared list (#1785) so Canvas cannot drift from what
// the upload route accepts. The extension map is a `Map` because the key is a
// filename suffix, not a union: the loop below walks every entry looking for
// the one a given name ends with.
//
// Images (#1903) are upload-only. Each one costs a vision-model call and a
// Canvas course's Files tab is full of lecture figures, and the Canvas download
// path (`SUPPORTED_CANVAS_FILE_MIME_BY_EXTENSION` in client.server.ts) has no
// image entries, so listing them here would offer files the importer then fails on.
const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set(
  ACCEPTED_MATERIAL_MIME_TYPES.filter((mimeType) => !isImageMaterialMimeType(mimeType)),
);
const EXTENSION_MIME: ReadonlyMap<string, string> = new Map(
  [...MATERIAL_MIME_BY_EXTENSION].filter(([, mimeType]) => !isImageMaterialMimeType(mimeType)),
);

export class CanvasMaterialSyncError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "CanvasMaterialSyncError";
    this.statusCode = statusCode;
  }
}

function normalizeMimeType(file: CanvasFileApi): string | null {
  // The filename selects the parser, while the bounded download path verifies
  // that the response MIME and file signature agree with this choice. Canvas
  // and CDN metadata commonly fall back to application/octet-stream.
  const lowerName = (file.display_name || file.filename || "").toLowerCase();
  for (const [ext, mime] of EXTENSION_MIME) {
    if (lowerName.endsWith(ext)) {
      return mime;
    }
  }

  const raw = file["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (ALLOWED_MIME_TYPES.has(raw)) {
    return raw;
  }

  return null;
}

function dedupeCanvasFiles(files: CanvasFileApi[]): CanvasFileApi[] {
  const byId = new Map<string, CanvasFileApi>();
  for (const file of files) {
    byId.set(String(file.id), file);
  }
  return [...byId.values()];
}

async function listImportableCanvasFiles(
  credentials: CanvasIntegrationCredentials,
  canvasCourseId: string,
  fetchImpl: typeof fetch,
): Promise<CanvasFileApi[]> {
  const courseFiles = await listCanvasCourseFiles(credentials, canvasCourseId, fetchImpl);
  return dedupeCanvasFiles(courseFiles).filter((file) => normalizeMimeType(file) != null);
}

function resolveImportStatus(
  canvasUpdatedAt: Date,
  material: { id: string; canvasUpdatedAt: Date | null } | undefined,
): CanvasMaterialImportStatus {
  if (!material) {
    return "not_imported";
  }
  if (material.canvasUpdatedAt !== null && canvasUpdatedAt > material.canvasUpdatedAt) {
    return "updated_on_canvas";
  }
  return "imported";
}

async function assertCanvasLinkedCourse(courseId: string, userId: string) {
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { id: true, externalId: true, externalSource: true },
  });

  if (!course) {
    throw new CanvasMaterialSyncError("Course not found", 404);
  }

  if (course.externalSource !== CANVAS_EXTERNAL_SOURCE || !course.externalId) {
    throw new CanvasMaterialSyncError("Course is not linked to Canvas", 400);
  }

  await validateInstructorCanvasCourseIds(userId, [course.externalId]);

  return course;
}

/** Lists Canvas files available for import with local import status. */
export async function discoverCanvasMaterialsForCourse(
  userId: string,
  courseId: string,
  fetchImpl: typeof fetch = fetch,
  options: { recheckPublishState?: boolean } = {},
): Promise<CanvasMaterialDiscoverItem[]> {
  const course = await assertCanvasLinkedCourse(courseId, userId);
  const credentials = await requireCanvasCredentials(userId);

  const canvasFiles = await listImportableCanvasFiles(credentials, course.externalId!, fetchImpl);

  const [imported, exclusions] = await Promise.all([
    prisma.courseMaterial.findMany({
      where: {
        courseId,
        externalSource: CANVAS_EXTERNAL_SOURCE,
        externalId: { not: null },
        // Soft-deleted rows are EduAI-side removals — never resurface them as
        // "imported"; they should read back as available to (re-)import.
        deletedAt: null,
      },
      select: { id: true, externalId: true, canvasUpdatedAt: true, unpublishedAt: true },
    }),
    prisma.canvasMaterialExclusion.findMany({
      where: { courseId },
      select: { canvasFileId: true },
    }),
  ]);

  const importedByExternalId = new Map(
    imported
      .filter((row) => row.externalId != null)
      .map((row) => [
        row.externalId as string,
        row as { id: string; canvasUpdatedAt: Date | null; unpublishedAt: Date | null },
      ]),
  );
  const excludedIds = new Set(exclusions.map((row) => row.canvasFileId));

  // The GET loader stays read-only. The sync dialog explicitly opts into this
  // reconciliation through its CSRF-protected POST action.
  if (options.recheckPublishState) {
    await syncUnpublishedState(canvasFiles, importedByExternalId);
  }

  return canvasFiles.map((file) => {
    const canvasFileId = String(file.id);
    const mimeType = normalizeMimeType(file)!;
    const material = importedByExternalId.get(canvasFileId);
    const canvasUpdatedAt = new Date(file.updated_at);
    const { isPublished } = computeCanvasFilePublishState(file);

    return {
      canvasFileId,
      displayName: file.display_name || file.filename,
      mimeType,
      sizeBytes: file.size,
      canvasUpdatedAt: canvasUpdatedAt.toISOString(),
      importStatus: resolveImportStatus(canvasUpdatedAt, material),
      coreMaterialId: material?.id ?? null,
      isPublished,
      isExcluded: excludedIds.has(canvasFileId),
    };
  });
}

/**
 * Re-checks publish state for already-imported materials against the freshly
 * fetched Canvas file list, setting/clearing `unpublishedAt`. Runs as a side
 * effect of discovery (the natural manual re-sync trigger) rather than a
 * separate scheduled job — see issue #777 criterion 3.
 */
async function syncUnpublishedState(
  canvasFiles: CanvasFileApi[],
  importedByExternalId: Map<string, { id: string; unpublishedAt: Date | null }>,
): Promise<void> {
  const canvasFileById = new Map(canvasFiles.map((file) => [String(file.id), file]));

  const toUnpublishIds: string[] = [];
  const toRepublishIds: string[] = [];

  for (const [canvasFileId, material] of importedByExternalId) {
    const file = canvasFileById.get(canvasFileId);
    // CANVAS-05 (#225 / #1195): a file missing from Canvas is treated as
    // unpublished so imported materials stop being RAG-visible.
    if (!file) {
      if (!material.unpublishedAt) {
        toUnpublishIds.push(material.id);
      }
      continue;
    }

    const { isPublished } = computeCanvasFilePublishState(file);

    if (!isPublished && !material.unpublishedAt) {
      toUnpublishIds.push(material.id);
    } else if (isPublished && material.unpublishedAt) {
      toRepublishIds.push(material.id);
    }
  }

  await Promise.all([
    toUnpublishIds.length
      ? prisma.courseMaterial.updateMany({
          where: { id: { in: toUnpublishIds } },
          data: { unpublishedAt: new Date() },
        })
      : Promise.resolve(),
    toRepublishIds.length
      ? prisma.courseMaterial.updateMany({
          where: { id: { in: toRepublishIds } },
          data: { unpublishedAt: null },
        })
      : Promise.resolve(),
  ]);
}

const MAX_CANVAS_FILE_SIZE = 50 * 1024 * 1024; // 50 MB — matches file-processing.ts cap

export async function importSingleCanvasFile(
  courseId: string,
  userId: string,
  file: CanvasFileApi,
  credentials: CanvasIntegrationCredentials,
  fetchImpl: typeof fetch,
  excludedIds: Set<string>,
): Promise<
  "imported" | "updated" | "skipped-not-modified" | "skipped-unpublished" | "skipped-excluded"
> {
  const mimeType = normalizeMimeType(file);
  if (!mimeType) {
    throw new Error("Unsupported file type");
  }

  if (file.size > MAX_CANVAS_FILE_SIZE) {
    throw new Error(
      `File too large (${(file.size / 1024 / 1024).toFixed(1)} MB; max ${MAX_CANVAS_FILE_SIZE / 1024 / 1024} MB)`,
    );
  }

  const canvasFileId = String(file.id);

  if (excludedIds.has(canvasFileId)) {
    return "skipped-excluded";
  }

  if (!computeCanvasFilePublishState(file).isPublished) {
    return "skipped-unpublished";
  }

  const existing = await prisma.courseMaterial.findFirst({
    where: {
      courseId,
      externalSource: CANVAS_EXTERNAL_SOURCE,
      externalId: canvasFileId,
    },
    select: {
      id: true,
      status: true,
      canvasUpdatedAt: true,
      deletedAt: true,
      deletedBy: true,
      unpublishedAt: true,
      categoryConfirmedAt: true,
    },
  });

  const canvasUpdatedAt = new Date(file.updated_at);
  if (
    existing &&
    existing.deletedAt === null &&
    existing.unpublishedAt === null &&
    existing.canvasUpdatedAt !== null &&
    canvasUpdatedAt <= existing.canvasUpdatedAt &&
    existing.status === "READY"
  ) {
    return "skipped-not-modified";
  }

  const bytes = await downloadCanvasFile(credentials, file, fetchImpl);
  const displayName = file.display_name || file.filename || "canvas-file";
  const uploadFile = new File([new Uint8Array(bytes)], displayName, {
    type: mimeType,
  });

  // Persist PROCESSING *before* extraction so a killed PDF worker cannot leave an
  // existing Canvas material stuck at READY, and new imports still get a FAILED row (#1018).
  let materialId: string;
  const provisionalTitle = displayName.replace(/\.[^/.]+$/, "") || displayName;
  // #1910: rules-only suggestion. A re-sync may refresh it (the Canvas name can
  // change) but never replaces a category an instructor confirmed.
  const suggestedCategory = suggestMaterialCategory(provisionalTitle, file.filename || "");

  if (existing) {
    const data: Prisma.CourseMaterialUncheckedUpdateInput = {
      status: "PROCESSING",
      uploadedBy: userId,
      canvasUpdatedAt,
    };
    if (!existing.categoryConfirmedAt) data.category = suggestedCategory;
    await prisma.courseMaterial.update({ where: { id: existing.id }, data });
    materialId = existing.id;
  } else {
    try {
      const created = await prisma.courseMaterial.create({
        data: {
          courseId,
          title: provisionalTitle,
          category: suggestedCategory,
          mimeType,
          fileSize: bytes.length,
          // Stable provisional checksum until extraction supplies the content hash.
          checksum: `canvas-pending:${canvasFileId}`,
          rawText: null,
          status: "PROCESSING",
          uploadedBy: userId,
          externalSource: CANVAS_EXTERNAL_SOURCE,
          externalId: canvasFileId,
          canvasUpdatedAt,
        },
      });
      materialId = created.id;
    } catch (error) {
      // A concurrent sync of the same Canvas file already claimed the
      // provisional `canvas-pending:<id>` checksum. The pre-check saw no row
      // because both raced past it — the unique constraint is the real guard.
      // Defer to the winner (the concurrent import of this same `externalId`) and
      // skip this loser rather than surface a raw P2002 — but only to a *healthy*
      // winner, matching the finalize path's check. If the winner vanished (rolled
      // back after the collision) or is itself `FAILED` (its importer died after
      // claiming the provisional row), there is no usable import in flight to
      // finish this file, so surface it as failed instead of reporting a skip that
      // hides missing content. `#1495`
      if (isChecksumConflict(error)) {
        const winner = await prisma.courseMaterial.findFirst({
          where: { courseId, externalSource: CANVAS_EXTERNAL_SOURCE, externalId: canvasFileId },
          select: { id: true, status: true },
        });
        if (winner && winner.status !== "FAILED") {
          return "skipped-not-modified";
        }
        throw new Error(
          "Concurrent Canvas import collided but left no usable material; retry the sync",
        );
      }
      throw error;
    }
  }

  let fileInfo;
  try {
    fileInfo = await processUploadedFile(uploadFile);
  } catch (error) {
    await prisma.courseMaterial.update({
      where: { id: materialId },
      data: { status: "FAILED" },
    });
    throw error;
  }

  // Drop the loser's provisional row (new import) or revert the pre-extraction
  // PROCESSING flip (re-import), leaving the winning material's content untouched.
  const revertLoser = async (): Promise<void> => {
    if (!existing) {
      await prisma.courseMaterial.delete({ where: { id: materialId } });
    } else {
      await prisma.courseMaterial.update({
        where: { id: materialId },
        data: {
          status: existing.status,
          canvasUpdatedAt: existing.canvasUpdatedAt,
          deletedAt: existing.deletedAt,
          deletedBy: existing.deletedBy,
          unpublishedAt: existing.unpublishedAt,
        },
      });
    }
  };

  const markFailed = async (): Promise<void> => {
    await prisma.courseMaterial.update({
      where: { id: materialId },
      data: { status: "FAILED" },
    });
  };

  // Resolve a lost `(courseId, checksum)` race by deferring to the row that won
  // the unique index — but only if there really is a healthy winner to defer to.
  // The winner can be absent (deleted or rolled back between the collision and
  // this lookup) or itself `FAILED`; in either case there is no good surviving
  // copy of this content, so dropping our row would make the file vanish
  // silently. Mark it `FAILED` and surface it as a failed item instead, rather
  // than reporting a skip that hides missing content. `#1495`
  const resolveChecksumConflict = async (checksum: string): Promise<"skipped-not-modified"> => {
    const winner = await prisma.courseMaterial.findFirst({
      where: { courseId, checksum, id: { not: materialId } },
      select: { id: true, status: true },
    });
    if (!winner || winner.status === "FAILED") {
      await markFailed();
      throw new Error(
        "Content duplicate collided with a missing or failed material; marked for re-sync",
      );
    }
    await revertLoser();
    return "skipped-not-modified";
  };

  const duplicateByChecksum = await prisma.courseMaterial.findFirst({
    where: { courseId, checksum: fileInfo.checksum, id: { not: materialId } },
    select: { id: true, status: true },
  });

  if (duplicateByChecksum) {
    return resolveChecksumConflict(fileInfo.checksum);
  }

  try {
    await prisma.courseMaterial.update({
      where: { id: materialId },
      data: {
        title: fileInfo.title,
        mimeType: fileInfo.mimeType,
        fileSize: fileInfo.fileSize,
        checksum: fileInfo.checksum,
        rawText: fileInfo.content,
        status: "PROCESSING",
        uploadedBy: userId,
        canvasUpdatedAt,
      },
    });
  } catch (error) {
    // The pre-check and this write are not atomic: a concurrent import of a
    // file with identical extracted text can win the content hash between them.
    // The unique constraint is the real guard — resolve against the winner
    // instead of leaking a raw P2002 and stranding the row in PROCESSING.
    if (isChecksumConflict(error)) {
      return resolveChecksumConflict(fileInfo.checksum);
    }
    await markFailed();
    throw error;
  }

  try {
    await processMaterialEmbeddings(materialId, fileInfo.content, { replace: Boolean(existing) });
    await prisma.courseMaterial.update({
      where: { id: materialId },
      data: {
        status: "READY",
        processedAt: new Date(),
        deletedAt: null,
        deletedBy: null,
        unpublishedAt: null,
      },
    });
  } catch (error) {
    await prisma.courseMaterial.update({
      where: { id: materialId },
      data: { status: "FAILED" },
    });
    throw error;
  }

  return existing ? "updated" : "imported";
}

/** Imports selected Canvas files into Core course materials. */
export async function syncSelectedCanvasMaterials(
  userId: string,
  courseId: string,
  canvasFileIds: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<SyncCanvasMaterialsResult> {
  const course = await assertCanvasLinkedCourse(courseId, userId);
  const credentials = await requireCanvasCredentials(userId);

  const [available, exclusions] = await Promise.all([
    listImportableCanvasFiles(credentials, course.externalId!, fetchImpl),
    prisma.canvasMaterialExclusion.findMany({
      where: { courseId },
      select: { canvasFileId: true },
    }),
  ]);
  const availableById = new Map(available.map((file) => [String(file.id), file]));
  const excludedIds = new Set(exclusions.map((row) => row.canvasFileId));

  const result: SyncCanvasMaterialsResult = {
    imported: 0,
    updated: 0,
    skipped: 0,
    skippedItems: [],
    failed: [],
  };

  for (const canvasFileId of canvasFileIds) {
    const file = availableById.get(canvasFileId);
    if (!file) {
      result.failed.push({
        canvasFileId,
        message: "File not found or not importable for this course",
      });
      continue;
    }

    try {
      const outcome = await importSingleCanvasFile(
        courseId,
        userId,
        file,
        credentials,
        fetchImpl,
        excludedIds,
      );
      if (outcome === "imported") {
        result.imported += 1;
      } else if (outcome === "updated") {
        result.updated += 1;
      } else {
        result.skipped += 1;
        const reason =
          outcome === "skipped-unpublished"
            ? "unpublished"
            : outcome === "skipped-excluded"
              ? "excluded"
              : "not-modified";
        result.skippedItems.push({ canvasFileId, reason });
      }
    } catch (error) {
      result.failed.push({
        canvasFileId,
        message: error instanceof Error ? error.message : "Import failed",
      });
    }
  }

  // #1624: provision topics for the batch, but only once material actually
  // landed — a sync that imported nothing has no new structure to read, and
  // re-deriving from unchanged content is exactly what the checksum-keyed job
  // record exists to avoid.
  if (result.imported + result.updated > 0) {
    await startTopicAnalysisForCanvasBatch(courseId, userId, canvasFileIds, course.externalId!);
  }

  return result;
}

/**
 * Kick off topic analysis for the materials a Canvas batch just produced.
 *
 * The importer reports outcomes, not row ids, so the batch is re-read here by
 * Canvas file id. Only READY rows are passed on: topic analysis reads `rawText`,
 * which a still-processing or failed material does not reliably have.
 */
async function startTopicAnalysisForCanvasBatch(
  courseId: string,
  userId: string,
  canvasFileIds: string[],
  canvasCourseId: string,
): Promise<void> {
  const materials = await prisma.courseMaterial.findMany({
    where: {
      courseId,
      externalSource: CANVAS_EXTERNAL_SOURCE,
      externalId: { in: canvasFileIds },
      status: "READY",
      deletedAt: null,
    },
    select: { id: true },
  });
  if (materials.length === 0) return;

  startTopicAnalysis({
    courseId,
    userId,
    materialIds: materials.map((material) => material.id),
    canvasCourseId,
  });
}

/** Marks a Canvas file as permanently excluded from sync for this course. */
export async function excludeCanvasMaterial(
  userId: string,
  courseId: string,
  canvasFileId: string,
): Promise<void> {
  await assertCanvasLinkedCourse(courseId, userId);
  await prisma.canvasMaterialExclusion.upsert({
    where: { courseId_canvasFileId: { courseId, canvasFileId } },
    create: { courseId, canvasFileId, excludedByUserId: userId },
    update: {},
  });
}

/** Removes a Canvas file's exclusion, making it importable again. */
export async function unexcludeCanvasMaterial(
  userId: string,
  courseId: string,
  canvasFileId: string,
): Promise<void> {
  await assertCanvasLinkedCourse(courseId, userId);
  await prisma.canvasMaterialExclusion.deleteMany({
    where: { courseId, canvasFileId },
  });
}
