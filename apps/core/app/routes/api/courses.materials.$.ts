/**
 * Course materials API. DELETE uses soft-delete (sets deletedAt/deletedBy).
 * One-way contract: material deletes are NEVER propagated to Canvas — Core owns the deletion.
 * Extensions may rely on deletedAt being set to detect EduAI-side removals.
 */

import { resolveMaterialMimeType } from "~/lib/materials/accepted-types";
import type { Prisma } from "@prisma/client";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createHash } from "crypto";
import { validateUploadedFile } from "~/lib/ai/file-processing";
import prisma from "~/lib/prisma.server";
import {
  EXTRACTION_LEASE_MS,
  PENDING_CHECKSUM_PREFIX,
  ensureMaterialSweeperRunning,
  isChecksumConflict,
  persistUploadBlob,
  startMaterialExtraction,
  startMaterialReembed,
  toBytesColumn,
} from "~/lib/materials/extraction-job.server";
import {
  hasIndexableText,
  selectMaterialIdsWithIndexableText,
} from "~/lib/materials/indexable-text.server";
import {
  resolveCourseAccessGate,
  wantsIncludeDeleted,
  type AccessLevel,
} from "~/lib/auth/course-access.server";
import { getPolicy, denyByPolicy } from "~/lib/policy.server";
import { canViewMaterial } from "~/lib/rbac/permissions";
import type { Session } from "~/lib/auth/server";
import { toMaterialUploadUserMessage } from "~/lib/material-upload-errors";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";
import type { RequestContext } from "~/lib/request-context.server";
import { MAX_LIST_LIMIT, parseCursorParams, splitPage } from "~/lib/cursor-list.server";
import {
  MultipartBodyInvalidError,
  MultipartBodyTooLargeError,
  readBoundedFormData,
} from "~/lib/multipart.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { MATERIAL_UPLOAD_BODY_MAX_BYTES } from "~/lib/materials/constants";
import { removeOrphanedSuggestions } from "~/lib/topics/orphaned-suggestions.server";
import { topicsForMaterials, type MaterialTopic } from "~/lib/topics/material-topics.server";
import type { JsonResponseBody } from "~/lib/api/json-response.server";
import { z } from "zod";
import {
  resuggestCategoryOnRename,
  suggestMaterialCategory,
  type MaterialCategory,
} from "~/lib/materials/material-category";
import { withErrorResponse } from "~/lib/errors.server";
import {
  previewExcerpt,
  readMaterialForViewer,
  materialGateFor,
} from "~/lib/materials/viewable-material.server";

function json(status: number, body: JsonResponseBody) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Audit `details` for a material edit. Every field past `courseId` is optional
 * because a rename and a visibility change are recorded independently — the
 * absent keys are what tell a reader which half of the edit did not happen.
 */
type MaterialEditAuditDetails = {
  courseId: string;
  previousTitle?: string;
  newTitle?: string;
  previousVisibleToStudents?: boolean;
  newVisibleToStudents?: boolean;
  previousAvailableAt?: Date | null;
  newAvailableAt?: Date | null;
  previousCategory?: MaterialCategory;
  newCategory?: MaterialCategory;
};

/**
 * Categories an instructor may pick (#1910). UNSURE is only ever the rules'
 * "no match"; choosing a category is what confirms it, so it is not offered.
 */
const settableCategory = z.enum(["LECTURE", "ASSIGNMENT", "SOLUTION", "QUIZ"]);

/**
 * Shared auth resolution for all material routes: session + §7 course access.
 * Returns a Response on failure, or the session user + access on success.
 *
 * #1962: a course's files are staff-only by default — course chat is a
 * student's way into a course. #2002: a course may share its files with
 * students, and then a student may READ them (list, `?ids=` re-read, preview)
 * in a published course, still through the per-file student gate. Upload,
 * rename, delete and reprocess stay staff-only. `canViewMaterial` is an
 * allow-list, so a level added later is refused until it is named there. A
 * refusal is audited like the policy denials it replaced: a student request
 * the course does not allow is a stale client or a probe.
 */
async function resolveMaterialsAccess(
  request: Request,
  courseId: string,
): Promise<
  | { response: Response; user?: never; access?: never }
  | { response?: never; user: Session["user"]; access: AccessLevel }
> {
  const session = await getRequestSession(request);
  if (!session?.user) {
    return { response: json(401, { error: "Unauthorized" }) };
  }

  const { course, access } = await resolveCourseAccessGate(session.user, courseId);
  if (!course) {
    return { response: json(404, { error: "COURSE_NOT_FOUND" }) };
  }
  if (!access) {
    return { response: json(403, { error: "Forbidden" }) };
  }
  const allowed =
    canViewMaterial(access.level, course) &&
    (access.level !== "student" || request.method === "GET");
  if (!allowed) {
    const { fireAndForget, logSecurityEvent } = await import("~/lib/logging.server");
    fireAndForget(
      logSecurityEvent({
        ...getActorContext(session.user),
        ...getRequestContext(request),
        actionCode: "MATERIALS_ACCESS_DENIED",
        outcome: "DENIED",
        entityType: "Course",
        entityId: courseId,
        details: { level: access.level },
      }),
    );
    return { response: json(403, { error: "Forbidden" }) };
  }

  return { user: session.user, access };
}

export async function action({ request, params }: ActionFunctionArgs) {
  return withErrorResponse(
    async () => {
      const courseId = params.courseId;
      if (!courseId) {
        return json(400, { error: "Course ID is required" });
      }

      const resolved = await resolveMaterialsAccess(request, courseId);
      if (resolved.response) return resolved.response;
      const { user, access } = resolved;

      const requestContext = getRequestContext(request);

      // #1749: `.../:materialId/reprocess` retries a failed material from the
      // text already on the row. Three routes map to this module and two of
      // them supply `params.materialId`, so the param cannot tell them apart
      // (#1795 review) — keying off it made `POST /materials/:id` a second,
      // untested spelling of reprocess, and let DELETE/PATCH on the reprocess
      // path act on the material as though the last segment were not there.
      // The matched path is the discriminator; the loader already reads
      // `request.url` for its cursor params, so nothing new is assumed of it.
      const isReprocessRoute = new URL(request.url).pathname.endsWith("/reprocess");
      if (isReprocessRoute && request.method !== "POST") {
        return json(405, { error: "METHOD_NOT_ALLOWED" });
      }

      switch (request.method) {
        case "POST": {
          // Reprocess is dispatched after the upload gate below because it
          // needs everything that gate establishes — but that gate is not the
          // whole story for a retry. `reprocessMaterial` applies the stricter
          // DELETE-shaped ownership check on top, because re-embedding
          // rewrites an existing row's RAG content rather than adding a new
          // row (#1795 review round 2).

          // §7: upload is ADMIN / UNIT_ADMIN(D) / INSTRUCTOR(C) / TA(C). Students
          // were refused in resolveMaterialsAccess (#1962), so every caller here
          // already has rank ≥ 1.
          // Gate: a TA is allowed by default; deny only when the gate is off.
          if (access.level === "ta" && !(await getPolicy("tas.canManageMaterials"))) {
            return denyByPolicy({
              request,
              policyKey: "tas.canManageMaterials",
              user,
              action: "material.upload",
              courseId,
            });
          }
          if (isReprocessRoute) {
            const reprocessMaterialId = params.materialId;
            if (!reprocessMaterialId) {
              return json(400, { error: "MATERIAL_ID_REQUIRED" });
            }
            return reprocessMaterial(
              courseId,
              reprocessMaterialId,
              access,
              user.id,
              requestContext,
            );
          }
          return uploadMaterial(request, courseId, user, requestContext);
        }

        case "PATCH":
        case "PUT": {
          const materialId = params.materialId;
          if (!materialId) {
            return json(400, { error: "MATERIAL_ID_REQUIRED" });
          }

          let body: {
            title?: unknown;
            visibleToStudents?: unknown;
            availableAt?: unknown;
            category?: unknown;
          };
          try {
            body = await request.json();
          } catch {
            return json(400, { error: "INVALID_BODY" });
          }

          const hasTitle = body.title !== undefined;
          const hasVisibility = body.visibleToStudents !== undefined;
          const hasAvailableAt = body.availableAt !== undefined;
          const hasCategory = body.category !== undefined;

          // Only the fields the request actually carried are written, so this
          // starts empty and is filled key by key below.
          const data: Prisma.CourseMaterialUpdateInput = {};
          // The validated new title, kept as a string for the rename re-suggest.
          let newTitle: string | null = null;

          if (hasTitle) {
            const rawTitle = z.string().safeParse(body.title).data?.trim() ?? "";
            if (!rawTitle) {
              return json(400, { error: "TITLE_REQUIRED" });
            }
            if (rawTitle.length > 255) {
              return json(400, { error: "TITLE_TOO_LONG" });
            }
            data.title = rawTitle;
            newTitle = rawTitle;
          }

          if (hasVisibility) {
            const visibleToStudents = z.boolean().safeParse(body.visibleToStudents);
            if (!visibleToStudents.success) {
              return json(400, { error: "INVALID_VISIBILITY" });
            }
            data.visibleToStudents = visibleToStudents.data;
          }

          if (hasAvailableAt) {
            // null clears the schedule; a valid ISO string sets a future/past reveal.
            const availableAt = z.string().safeParse(body.availableAt);
            if (body.availableAt === null) {
              data.availableAt = null;
            } else if (availableAt.success) {
              const parsed = new Date(availableAt.data);
              if (Number.isNaN(parsed.getTime())) {
                return json(400, { error: "INVALID_AVAILABLE_AT" });
              }
              data.availableAt = parsed;
            } else {
              return json(400, { error: "INVALID_AVAILABLE_AT" });
            }
          }

          if (hasCategory) {
            const category = settableCategory.safeParse(body.category);
            if (!category.success) {
              return json(400, { error: "INVALID_CATEGORY" });
            }
            // Picking a category confirms it: a Canvas re-sync never changes it again.
            data.category = category.data;
            data.categoryConfirmedAt = new Date();
            data.categoryConfirmedBy = user.id;
          }

          if (Object.keys(data).length === 0) {
            return json(400, { error: "NO_FIELDS" });
          }

          const material = await prisma.courseMaterial.findFirst({
            where: { id: materialId, courseId, deletedAt: null },
            select: {
              id: true,
              uploadedBy: true,
              title: true,
              visibleToStudents: true,
              availableAt: true,
              category: true,
              categoryConfirmedAt: true,
            },
          });
          if (!material) {
            return json(404, { error: "MATERIAL_NOT_FOUND" });
          }

          // #1910 review: a rename re-runs the keyword rules on an unconfirmed
          // guess (never loosening a solution or quiz guess). A confirmed
          // category, or one set in this same request, is left alone.
          const renamedCategory =
            newTitle !== null && !hasCategory && !material.categoryConfirmedAt
              ? resuggestCategoryOnRename(material.category, newTitle)
              : material.category;
          const categoryChanged = hasCategory || renamedCategory !== material.category;
          if (!hasCategory && categoryChanged) data.category = renamedCategory;

          // §7: edit mirrors delete — ADMIN / UNIT_ADMIN(D) / INSTRUCTOR(C), plus
          // the TA own-only carve-out via uploadedBy. Null uploadedBy = no owner, TA denied.
          // The TA carve-out covers renames only; student-visibility controls
          // (visibleToStudents / availableAt) require instructor/admin/unit access,
          // matching the UI that hides the visibility eye from TAs.
          // #1910: a category decides what a student's course chat may reveal, so
          // it is a student-protection control like visibility: no TA carve-out.
          const changesVisibility = hasVisibility || hasAvailableAt || hasCategory;
          const isOwnTaEdit =
            access.level === "ta" && material.uploadedBy === user.id && !changesVisibility;
          if (access.rank < 2 && !isOwnTaEdit) {
            return json(403, { error: "Forbidden" });
          }

          const updated = await prisma.courseMaterial.update({
            where: { id: materialId },
            data,
            select: {
              id: true,
              title: true,
              visibleToStudents: true,
              availableAt: true,
              category: true,
              categoryConfirmedAt: true,
            },
          });

          // Distinguish a pure rename from a visibility change so the audit trail
          // stays legible; a combined edit records under MATERIAL_UPDATED.
          const visibilityChanged = hasVisibility || hasAvailableAt;
          const changedParts = [hasTitle, visibilityChanged, hasCategory].filter(Boolean).length;
          const actionCode =
            changedParts > 1
              ? "MATERIAL_UPDATED"
              : hasCategory
                ? "MATERIAL_CATEGORY_CHANGED"
                : visibilityChanged
                  ? "MATERIAL_VISIBILITY_CHANGED"
                  : "MATERIAL_RENAMED";

          // The audit entry records only the fields this edit actually changed, so a
          // rename does not leave visibility columns in the trail and vice versa.
          const details: MaterialEditAuditDetails = { courseId };
          if (hasTitle) {
            details.previousTitle = material.title;
            details.newTitle = updated.title;
          }
          if (visibilityChanged) {
            details.previousVisibleToStudents = material.visibleToStudents;
            details.newVisibleToStudents = updated.visibleToStudents;
            details.previousAvailableAt = material.availableAt;
            details.newAvailableAt = updated.availableAt;
          }
          if (categoryChanged) {
            details.previousCategory = material.category;
            details.newCategory = updated.category;
          }

          const { fireAndForget, logAuditAction } = await import("~/lib/logging.server");
          fireAndForget(
            logAuditAction({
              ...getActorContext(user ?? null),
              ...requestContext,
              actionCode,
              category: "MATERIAL",
              entityType: "CourseMaterial",
              entityId: materialId,
              entityLabel: updated.title,
              details,
            }),
          );

          const { categoryConfirmedAt, ...updatedFields } = updated;
          return json(200, {
            success: true,
            material: { ...updatedFields, categoryConfirmed: Boolean(categoryConfirmedAt) },
          });
        }

        case "DELETE": {
          const materialId = params.materialId;
          if (!materialId) {
            return json(400, { error: "MATERIAL_ID_REQUIRED" });
          }

          const material = await prisma.courseMaterial.findFirst({
            where: { id: materialId, courseId, deletedAt: null },
            select: {
              id: true,
              uploadedBy: true,
              title: true,
            },
          });
          if (!material) {
            return json(404, { error: "MATERIAL_NOT_FOUND" });
          }

          // tas.canManageMaterials is a single gate covering upload AND delete, so
          // an off flag must also block TA deletes (including own uploads).
          if (access.level === "ta" && !(await getPolicy("tas.canManageMaterials"))) {
            return denyByPolicy({
              request,
              policyKey: "tas.canManageMaterials",
              user,
              action: "material.delete",
              courseId,
            });
          }

          // §7: delete is ADMIN / UNIT_ADMIN(D) / INSTRUCTOR(C), plus the TA
          // own-only carve-out via uploadedBy (#294). Null uploadedBy = no owner,
          // TA denied.
          const isOwnTa = access.level === "ta" && material.uploadedBy === user.id;

          if (access.rank < 2 && !isOwnTa) {
            return json(403, { error: "Forbidden" });
          }

          // Soft delete: set deletedAt and deletedBy. One-way: never propagated to Canvas.
          // #1937: suggestions read only from this file go with it, atomically.
          await prisma.$transaction(async (tx) => {
            await tx.courseMaterial.update({
              where: { id: materialId },
              data: { deletedAt: new Date(), deletedBy: user.id },
            });
            await removeOrphanedSuggestions(courseId, tx);
          });

          const { fireAndForget: fireAndForgetDelete, logAuditAction: logAuditActionDelete } =
            await import("~/lib/logging.server");
          fireAndForgetDelete(
            logAuditActionDelete({
              ...getActorContext(user ?? null),
              ...requestContext,
              actionCode: "MATERIAL_DELETED",
              category: "MATERIAL",
              entityType: "CourseMaterial",
              entityId: materialId,
              entityLabel: material.title,
              details: { courseId },
            }),
          );

          return new Response(null, { status: 204 });
        }

        default:
          return json(405, { error: "Method not allowed" });
      }
    },
    { request },
  );
}

const DUPLICATE_CONTENT_MESSAGE = "A file with identical content already exists in this course";

/**
 * Resolve a `(courseId, pending:<bytehash>)` collision — two uploads of the
 * exact same bytes to the same course.
 *
 * A `pending:` checksum only survives while a row is mid-flight or has died
 * before finalization, so the collision is meaningful rather than incidental:
 *
 *   - still PROCESSING → a genuine concurrent upload of the same file. 409,
 *     which keeps byte-identical re-uploads failing fast exactly as they did
 *     before #949; only content-identical-but-byte-different duplicates became
 *     asynchronous.
 *   - FAILED or soft-deleted → a stranded row from an earlier attempt (failed
 *     extraction, or a process that died mid-run). Reclaim it and retry. This
 *     is the user-driven half of recovery; the sweeper
 *     (`lib/materials/extraction-job.server.ts`) is the automatic half, and
 *     neither depends on the other.
 *
 * The claim is a single conditional `updateMany` rather than a read followed by
 * an unconditional `update` (#1494 review): two identical retries can both read
 * the row as FAILED, and an unconditional update would let both start embedding
 * the same materialId, leaving the final status nondeterministic. Restating the
 * "not already claimed" predicate in the UPDATE's WHERE makes the database
 * serialize them on the row lock — exactly one gets `count === 1` and proceeds,
 * and the loser falls through to the same 409 a live concurrent upload returns.
 */
async function reclaimProvisionalRow(
  courseId: string,
  provisionalChecksum: string,
  userId: string,
  upload: { bytes: Buffer; fileName: string; mimeType: string },
): Promise<{ outcome: "conflict" | "reclaimed"; materialId: string } | null> {
  const existing = await prisma.courseMaterial.findFirst({
    where: { courseId, checksum: provisionalChecksum },
    select: { id: true },
  });
  if (!existing) return null;

  const now = new Date();
  // The claim and the blob replacement commit together (#1494 review). The row
  // is flipped to PROCESSING here and the dead attempt's bytes are replaced with
  // this caller's; if those were two statements, a crash between them would
  // leave a pending row with no blob — invisible to the sweeper, which requires
  // one, and unreachable by retry, since identical bytes answer 409. The row
  // would be stranded with no recovery path at all.
  const claimed = await prisma.$transaction(async (tx) => {
    const result = await tx.courseMaterial.updateMany({
      // Every condition that made this row reclaimable is restated here, not
      // just the status one (#1494 review) — the lookup above and this write are
      // not atomic, so anything read outside the WHERE can change underneath us:
      //
      //   - `checksum` pins the row to the *provisional* state we found it in. A
      //     worker that finalizes between the read and this update replaces the
      //     `pending:` checksum with the real content hash, and without this the
      //     UPDATE would happily match that now-READY row and reset it back to
      //     PROCESSING with a null rawText.
      //   - a PROCESSING row is reclaimable only once its extraction lease has
      //     expired, soft-deleted or not. `deletedAt != null` alone used to be
      //     enough, which let a DELETE issued during processing hand the row to
      //     a second worker while the first was still writing to it.
      //
      // A row that fails these is either live or already finalized; both are the
      // 409 below.
      where: {
        id: existing.id,
        checksum: provisionalChecksum,
        OR: [{ status: { not: "PROCESSING" } }, { extractionLeaseUntil: { lt: now } }],
      },
      data: {
        status: "PROCESSING",
        uploadedBy: userId,
        deletedAt: null,
        deletedBy: null,
        processedAt: null,
        duplicateOfId: null,
        duplicateResolution: null,
        // The row is leaving FAILED, so the reason it failed goes with it
        // (#1791) — a stale code would be read as this attempt's outcome.
        failureCode: null,
        rawText: null,
        // Hand the row back as a fresh job: clear the dead attempt's lease and
        // reset its attempt count, or a row reclaimed after two failures would
        // start one strike from being abandoned by the sweeper.
        extractionLeaseUntil: null,
        extractionAttempts: 0,
      },
    });

    // Only the winner replaces the bytes: a loser's UPDATE matched nothing, and
    // overwriting the blob would corrupt the run the winner is about to start.
    if (result.count > 0) {
      await persistUploadBlob(existing.id, upload.bytes, upload.fileName, upload.mimeType, tx);
    }
    return result;
  });

  if (claimed.count === 0) {
    // Either the row was live PROCESSING all along, or a concurrent retry won
    // the claim a moment ago. Both mean "someone else is already processing
    // these bytes", which is the 409 case.
    return { outcome: "conflict", materialId: existing.id };
  }
  return { outcome: "reclaimed", materialId: existing.id };
}

/**
 * Retry a failed material's indexing from the text already stored on the row
 * (#1749).
 *
 * Only the embedding step is repeated, and only when repeating it can actually
 * work. `runMaterialExtraction` writes `rawText` before embedding, so a row
 * that failed at the embedding step is complete enough to re-run from the
 * database — but one that failed at extraction is not, and `failMaterial` has
 * already discarded its upload blob, so there are no bytes left either. Each
 * unusable shape is refused with its own code rather than accepted and failed
 * later, so the UI can decide up front whether to offer a retry at all.
 *
 * Answers 202, not 200: the re-embed runs in the background exactly as the
 * upload path does (#949), and the row returns to PROCESSING, which the
 * materials list already polls on.
 */
async function reprocessMaterial(
  courseId: string,
  materialId: string,
  access: { level: string; rank: number },
  userId: string,
  requestContext: RequestContext,
) {
  const material = await prisma.courseMaterial.findFirst({
    where: { id: materialId, courseId, deletedAt: null },
    select: { id: true, status: true, duplicateOfId: true, rawText: true, uploadedBy: true },
  });

  if (!material) {
    return json(404, { error: "MATERIAL_NOT_FOUND" });
  }

  // §7: ownership, not the upload gate (#1795 review round 2). Reaching here
  // means only that the caller may *upload* — instructor and above, or a TA
  // while `tas.canManageMaterials` is on. But a retry re-embeds this row's
  // chunk set with `replace: true`, which is the DELETE/PATCH blast radius
  // rather than the upload one, so it takes the DELETE gate: instructor and
  // above, plus the TA own-material carve-out. A null `uploadedBy` means no
  // owner, so the carve-out cannot match it — same rule as the TA branches above.
  const isOwnMaterial = material.uploadedBy !== null && material.uploadedBy === userId;
  if (access.rank < 2 && !(access.level === "ta" && isOwnMaterial)) {
    return json(403, { error: "Forbidden" });
  }
  if (material.status !== "FAILED") {
    return json(409, { error: "MATERIAL_NOT_FAILED" });
  }
  // A duplicate receipt is not a failure to retry — the content is already on
  // the course, and re-running would only reach the same conclusion.
  if (material.duplicateOfId !== null) {
    return json(409, { error: "MATERIAL_DUPLICATE" });
  }
  // The same predicate the list asked before it offered the button, so a row
  // that was offered a retry is a row this accepts (#1795 review).
  if (!hasIndexableText(material.rawText)) {
    return json(409, { error: "MATERIAL_TEXT_UNAVAILABLE" });
  }

  // Claim conditionally rather than reading FAILED and then writing: two
  // requests that both saw FAILED would otherwise both start a replace-mode
  // embed over the same chunk set, and while `replace: true` converges, the
  // interleaving leaves a window where the row reads READY over a half-replaced
  // set. The `retrying` flag in the UI only guards a single tab. Losing the
  // claim is the same answer as arriving late: the row is no longer FAILED.
  //
  // The lease is what makes the row recoverable: the re-embed below is a
  // fire-and-forget in-process job, so a deploy or an OOM between here and its
  // end would strand the row in PROCESSING. `sweepStrandedMaterialExtractions`
  // picks up an expired lease and resumes it.
  const claimed = await prisma.courseMaterial.updateMany({
    where: { id: materialId, courseId, status: "FAILED" },
    data: {
      status: "PROCESSING",
      processedAt: null,
      // The row is leaving FAILED, so the reason it failed goes with it
      // (#1791) — same reset `reclaimProvisionalRow` and `claimRestoreTarget`
      // make, so a retry that is still running never reads as though it
      // already failed again.
      failureCode: null,
      extractionLeaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS),
    },
  });
  if (claimed.count === 0) {
    return json(409, { error: "MATERIAL_NOT_FAILED" });
  }

  // The caller is the actor for topic analysis, not the original uploader: this
  // is the person who asked for the retry (#1795 review round 3).
  startMaterialReembed(materialId, material.rawText, courseId, userId, requestContext);

  return json(202, { materialId, status: "PROCESSING" });
}

async function uploadMaterial(
  request: Request,
  courseId: string,
  user: Session["user"],
  requestContext: ReturnType<typeof getRequestContext>,
) {
  let formData: FormData;
  try {
    formData = await readBoundedFormData(request, MATERIAL_UPLOAD_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof MultipartBodyTooLargeError) {
      return json(413, { error: "PAYLOAD_TOO_LARGE" });
    }
    if (error instanceof MultipartBodyInvalidError) {
      return json(400, { error: error.message });
    }
    throw error;
  }
  const file = formData.get("file") as File;

  if (!file) {
    return json(400, { error: "No file provided" });
  }

  // Type/size caps and the #225 RAG-05 magic-byte sniff stay inline: they are
  // cheap, and a rejected file must still fail synchronously with a 400 rather
  // than becoming a background FAILED row the caller has to poll for.
  try {
    await validateUploadedFile(file);
  } catch (validationError) {
    return json(400, { error: toMaterialUploadUserMessage(validationError) });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const provisionalChecksum = `${PENDING_CHECKSUM_PREFIX}${createHash("sha256")
    .update(bytes)
    .digest("hex")}`;
  const title = (file.name || "upload").replace(/\.[^/.]+$/, "") || "upload";

  let materialId: string;
  try {
    // The blob is created *with* the row, not after it (#1494 review): the 202
    // promises the upload survives, so "row is PROCESSING" and "bytes exist to
    // re-run from" must never be observable apart. A nested create is one
    // statement — no partially-persisted upload to reason about.
    const created = await prisma.courseMaterial.create({
      data: {
        courseId,
        title,
        // #1910: rules-only suggestion; an instructor confirms it later.
        category: suggestMaterialCategory(title, file.name || ""),
        mimeType: resolveMaterialMimeType(file) || "application/octet-stream",
        fileSize: file.size || bytes.length,
        checksum: provisionalChecksum,
        rawText: null,
        status: "PROCESSING",
        uploadedBy: user.id, // #294: owner FK for TA own-only delete (§7)
        uploadBlob: {
          create: {
            bytes: toBytesColumn(bytes),
            fileName: file.name || "upload",
            mimeType: resolveMaterialMimeType(file) || "application/octet-stream",
          },
        },
      },
    });
    materialId = created.id;
  } catch (createError) {
    if (isChecksumConflict(createError)) {
      const resolution = await reclaimProvisionalRow(
        courseId,
        provisionalChecksum,
        user.id,
        // The reclaimed row's bytes belong to the attempt that died; the claim
        // replaces them with this caller's in the same commit, so a resume
        // always re-runs against what was actually uploaded.
        {
          bytes,
          fileName: file.name || "upload",
          mimeType: resolveMaterialMimeType(file) || "application/octet-stream",
        },
      );
      if (resolution?.outcome === "conflict") {
        return json(409, {
          error: "This file is already being processed in this course",
          materialId: resolution.materialId,
        });
      }
      if (resolution?.outcome === "reclaimed") {
        materialId = resolution.materialId;
      } else {
        // The colliding row disappeared between the failed insert and the
        // lookup — another request finalized or deleted it. Nothing to reclaim.
        return json(409, {
          error: DUPLICATE_CONTENT_MESSAGE,
        });
      }
    } else {
      console.error("Error persisting material upload:", createError);
      return json(500, { error: toMaterialUploadUserMessage(createError) });
    }
  }

  // Audit the upload as soon as the material row is persisted, independent of
  // extraction and embedding. A material that uploads successfully but later
  // fails to process is still a real upload and must leave an audit trail (the
  // processing failure is recorded separately by `failMaterial`).
  // actorUserId/actorRole come from getActorContext; email/name and the
  // material's type/size go in details so the audit line carries who-added-what.
  const { fireAndForget: fireAndForgetUpload, logAuditAction: logAuditActionUpload } =
    await import("~/lib/logging.server");
  fireAndForgetUpload(
    logAuditActionUpload({
      ...getActorContext(user ?? null),
      ...requestContext,
      actionCode: "MATERIAL_UPLOADED",
      category: "MATERIAL",
      entityType: "CourseMaterial",
      entityId: materialId,
      entityLabel: title,
      details: {
        courseId,
        actorEmail: user.email,
        actorName: user.name,
        mimeType: resolveMaterialMimeType(file) || "application/octet-stream",
        fileSize: file.size || bytes.length,
      },
    }),
  );

  // Run it here and now for the common case, but the 202 no longer depends on
  // this process surviving: the row is leased and the bytes are persisted, so a
  // crash mid-extraction leaves an expired lease the sweeper picks up.
  startMaterialExtraction(materialId, file, courseId, user.id, requestContext);
  // Cheap after the first call — one guarded interval per process.
  ensureMaterialSweeperRunning(requestContext);

  return json(202, {
    success: true,
    materialId,
    status: "PROCESSING",
    message: "Material accepted and is being processed",
  });
}

/**
 * Column set for every materials LIST response (#948). Deliberately an explicit
 * `select` rather than `include`, so `rawText` — the full extracted document
 * text, which can be megabytes per row — never reaches the JSON payload. The
 * single-material preview path selects `rawText` on its own and truncates it to
 * `PREVIEW_EXCERPT_MAX` (see `viewable-material.server.ts`); lists have no use for it at all.
 *
 * MAINTENANCE: this is an allow-list. A new column on `CourseMaterial` will NOT
 * appear in list responses until it is added here explicitly — add it (unless
 * it is another large text blob, in which case leave it out on purpose).
 *
 * `_count` is nested inside the select because Prisma rejects `include` and
 * `select` at the same level. Every list path (the includeDeleted/admin path,
 * the paged read and the `?ids=` re-read) shares this const so they cannot
 * drift; `visibleToStudents`/`availableAt` stay selected because staff edit them.
 */
/**
 * Which of these materials could still be retried without a re-upload (#1749).
 *
 * `rawText` is deliberately absent from `MATERIAL_LIST_SELECT` (#948) — it is
 * the whole document, and the list must not carry it. So the yes/no question
 * is asked of the database directly, ids only, and only about the rows that
 * actually failed: a page with nothing failed costs no extra query at all.
 */
async function resolveRetryableMaterialIds(
  rows: Array<{ id: string; status: string }>,
): Promise<Set<string>> {
  const failedIds = rows.filter((row) => row.status === "FAILED").map((row) => row.id);
  return selectMaterialIdsWithIndexableText(failedIds);
}

/**
 * The ids of a targeted `?ids=` re-read (#1795 review round 3).
 *
 * A retried material is the first PROCESSING row that can sit past page 1 —
 * uploads are newest-first, so they are always on page 1 — and the client's
 * poll only ever re-read page 1, leaving such a row on "Processing" until a
 * full page reload. It now re-reads those rows by id instead.
 *
 * Returns null when the caller asked for no ids at all, which is the ordinary
 * paged list rather than an empty re-read. Bounded by the same ceiling as a
 * page: this is a re-read of rows the client already holds, and that list
 * cannot outgrow the pages it came from.
 */
function parseMaterialIdsParam(searchParams: URLSearchParams): string[] | null {
  const raw = searchParams.get("ids");
  if (raw === null) return null;
  const ids = [
    ...new Set(
      raw
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
  return ids.slice(0, MAX_LIST_LIMIT);
}

/**
 * The one shaping of a list row, shared by every list response: the ADMIN
 * `includeDeleted` read, the paged read and the `?ids=` re-read.
 *
 * Shared rather than written per path on purpose: `hasExtractedText` is what
 * decides whether the UI offers "Try again", and two copies of this mapping is
 * exactly how the list and the route came to disagree about retryability in the
 * first place (#1795 review rounds 1 and 2). Every caller is staff (#1962), so
 * each row keeps its scheduling fields.
 */
async function toMaterialListRows(
  rows: Array<Prisma.CourseMaterialGetPayload<{ select: typeof MATERIAL_LIST_SELECT }>>,
) {
  const retryableIds = await resolveRetryableMaterialIds(rows);
  // #1965: each material's topics, which staff see and edit. Every caller here
  // is staff (#1962), so every row carries them.
  const topicsByMaterial = await topicsForMaterials(rows.map((row) => row.id));
  return rows.map(({ _count, topicsSetManuallyAt, categoryConfirmedAt, ...material }) => {
    const row: typeof material & {
      chunkCount: number;
      hasExtractedText?: boolean;
      topics: MaterialTopic[];
      topicsSetManually: boolean;
      categoryConfirmed: boolean;
    } = {
      ...material,
      chunkCount: _count?.chunks ?? 0,
      topics: topicsByMaterial.get(material.id) ?? [],
      topicsSetManually: topicsSetManuallyAt !== null,
      // #1910: false means the category is only the rules' suggestion.
      categoryConfirmed: Boolean(categoryConfirmedAt),
    };
    // Only meaningful for a failed row; left off entirely elsewhere rather
    // than emitted as a misleading `false` (#1749).
    if (material.status === "FAILED") {
      row.hasExtractedText = retryableIds.has(material.id);
    }
    return row;
  });
}

const MATERIAL_LIST_SELECT = {
  id: true,
  courseId: true,
  title: true,
  mimeType: true,
  fileSize: true,
  checksum: true,
  status: true,
  externalId: true,
  externalSource: true,
  canvasUpdatedAt: true,
  uploadedBy: true,
  visibleToStudents: true,
  availableAt: true,
  deletedAt: true,
  deletedBy: true,
  unpublishedAt: true,
  // #949: how a client polling after a 202 learns its upload resolved to an
  // already-present material instead of a new one.
  duplicateOfId: true,
  // #1791: the two things that make a settled row's outcome legible — whether a
  // receipt's upload restored the material it points at or merely found it, and
  // why a FAILED row failed. Without these the client can only say "processing
  // failed" or "already exists", which is how a rate-limited upload became an
  // unrecoverable one.
  duplicateResolution: true,
  failureCode: true,
  topicsSetManuallyAt: true,
  category: true,
  categoryConfirmedAt: true,
  createdAt: true,
  updatedAt: true,
  processedAt: true,
  _count: { select: { chunks: true } },
} as const;

async function materialsListResponse(
  courseId: string,
  includeDeleted: boolean,
  cursorParams: { cursor: string | null; limit: number },
) {
  const { cursor, limit } = cursorParams;
  const pageArgs = {
    where: includeDeleted ? { courseId } : { courseId, deletedAt: null },
    select: MATERIAL_LIST_SELECT,
    orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
    take: limit + 1,
  };
  // A cursor page resumes past the cursor row itself; the first page sends
  // neither key, so Prisma never sees a half-specified pair.
  const rows = cursor
    ? await prisma.courseMaterial.findMany({ ...pageArgs, cursor: { id: cursor }, skip: 1 })
    : await prisma.courseMaterial.findMany(pageArgs);
  const { page, nextCursor } = splitPage(rows, limit);

  return json(200, { materials: await toMaterialListRows(page), nextCursor });
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  return withErrorResponse(
    async () => {
      const courseId = params.courseId;
      const materialId = params.materialId;
      if (!courseId) {
        return json(400, { error: "Course ID is required" });
      }

      const cursorParams = parseCursorParams(new URL(request.url).searchParams);

      // §19 forensics opt-in (#315): ADMIN may pass ?includeDeleted=true to surface
      // soft-deleted materials — including those in a soft-deleted course. The access
      // resolver filters `deletedAt: null` (→ 404 on deleted courses), so ADMIN reads
      // bypass it here, mirroring courses.id.ts. No-op for every non-ADMIN caller.
      const session = await getRequestSession(request);
      if (wantsIncludeDeleted(request, session?.user)) {
        // The access resolver (skipped here) is what 404s a nonexistent course, so
        // check existence explicitly — otherwise an unknown id returns 200 {[]},
        // indistinguishable from "course exists, no materials". Mirrors courses.id.ts.
        const course = await prisma.course.findUnique({
          where: { id: courseId },
          select: { id: true },
        });
        if (!course) {
          return json(404, { error: "COURSE_NOT_FOUND" });
        }
        return materialsListResponse(courseId, true, cursorParams);
      }

      const resolved = await resolveMaterialsAccess(request, courseId);
      if (resolved.response) return resolved.response;

      // Staff read every live material, unfiltered; a student (only where the
      // course shares its files, #2002) reads through the per-file student gate.
      // The single-material read is shared with the help assistant's material
      // context (#1821), so both ask the identical question.
      if (materialId) {
        const read = await readMaterialForViewer({ courseId, materialId, access: resolved.access });
        // A material the student gate hides answers like a missing one.
        if (read.status !== "ok") {
          return json(404, { error: "Material not found" });
        }
        const { material } = read;

        if (material.status !== "READY") {
          return json(409, { error: "Material is not ready for preview" });
        }

        const { rawText, ...meta } = material;
        return json(200, { material: meta, ...previewExcerpt(rawText) });
      }

      const student = resolved.access.level === "student";
      // Students list only finished files: a FAILED or PROCESSING row (or a #949
      // duplicate) is a broken title they can neither open nor act on.
      const gate = await materialGateFor(courseId, resolved.access);
      const studentGate = student ? { ...gate, status: "READY" as const } : gate;

      // A targeted re-read of rows the client already holds (#1795 review round
      // 3), not a page: no cursor in, no cursor out, so merging the answer
      // cannot disturb the pages the user loaded with "load more".
      const requestedIds = parseMaterialIdsParam(new URL(request.url).searchParams);
      if (requestedIds !== null) {
        if (requestedIds.length === 0) {
          return json(200, { materials: [], nextCursor: null });
        }
        const rows = await prisma.courseMaterial.findMany({
          where: { courseId, deletedAt: null, id: { in: requestedIds }, ...studentGate },
          select: MATERIAL_LIST_SELECT,
          orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
        });
        return json(200, {
          materials: student ? toStudentMaterialRows(rows) : await toMaterialListRows(rows),
          nextCursor: null,
        });
      }

      const { cursor, limit } = cursorParams;
      const pageArgs = {
        where: { courseId, deletedAt: null, ...studentGate },
        select: MATERIAL_LIST_SELECT,
        orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
        take: limit + 1,
      };
      // A cursor page resumes past the cursor row itself; the first page sends
      // neither key, so Prisma never sees a half-specified pair.
      const rows = cursor
        ? await prisma.courseMaterial.findMany({ ...pageArgs, cursor: { id: cursor }, skip: 1 })
        : await prisma.courseMaterial.findMany(pageArgs);
      const { page, nextCursor } = splitPage(rows, limit);

      return json(200, {
        materials: student ? toStudentMaterialRows(page) : await toMaterialListRows(page),
        nextCursor,
      });
    },
    { request },
  );
}

/**
 * A list row as a student sees it (#2002): what the file list draws, and
 * nothing about who uploaded the file, how processing went, when it is
 * scheduled, or which topics it is filed under (some may be hidden from them).
 */
function toStudentMaterialRows(
  rows: Array<Prisma.CourseMaterialGetPayload<{ select: typeof MATERIAL_LIST_SELECT }>>,
) {
  return rows.map(({ id, title, mimeType, fileSize, status, createdAt }) => ({
    id,
    title,
    mimeType,
    fileSize,
    status,
    createdAt,
  }));
}
