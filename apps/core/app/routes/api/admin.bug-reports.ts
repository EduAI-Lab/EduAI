/**
 * /api/admin/bug-reports (#304, §11) — ADMIN-only triage surface.
 *
 * GET  /api/admin/bug-reports?source=&status=&archived=&limit=&offset=
 *      Lists reports across all three apps (`archived=true|false` splits archived/active). Heavy diagnostic blobs are omitted;
 *      use GET /api/admin/bug-reports/:id for full attachments (#979).
 *      Anonymous reports surface with userId/email/name masked.
 * GET  /api/admin/bug-reports/:id — single report including console/network/screenshot.
 * PATCH /api/admin/bug-reports/:id — change BugReportStatus, or, with
 *      `{ reporterNote: { subject, body } }`, save the admin's status note to
 *      the reporter and email it to them, or, with `{ archived }`, archive/unarchive it.
 * POST /api/admin/bug-reports `{ archiveResolved: true, source? }` — archive every
 *      active resolved report (#2210).
 *
 * AI Tutor's admin bug-report routes proxy here once wired.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";

import { jsonObjectSchema } from "~/lib/json-value";

import {
  archiveResolvedBugReports,
  getBugReportById,
  isBugReportSource,
  isBugReportStatus,
  listBugReports,
  reporterNoteSchema,
  saveReporterNote,
  setBugReportArchived,
  updateBugReportStatus,
} from "~/lib/bug-reports/server";
import { fireAndForget, logAuditAction, logSecurityEvent } from "~/lib/logging.server";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { isActiveAdminUser } from "~/lib/api-keys/access.server";
import type { JsonResponseBody } from "~/lib/api/json-response.server";
import { withErrorResponse } from "~/lib/errors.server";

const noteRequestSchema = z.object({ reporterNote: jsonObjectSchema });
const archiveRequestSchema = z.object({ archived: z.boolean() });
const archiveResolvedRequestSchema = z.object({
  archiveResolved: z.literal(true),
  source: z.string().optional(),
});

function json(status: number, body: JsonResponseBody) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function requireAdmin(request: Request) {
  const requestContext = getRequestContext(request);

  // Records an admin-only access rejection so security triage can spot probing of the bug-report API.
  const logAdminDenied = (actor: { id: string; role?: string | null } | null) =>
    fireAndForget(
      logSecurityEvent({
        ...getActorContext(actor),
        ...requestContext,
        actionCode: "ADMIN_ACCESS_DENIED",
        outcome: "DENIED",
        entityType: "BugReport",
      }),
    );

  const session = await getRequestSession(request);
  if (!session?.user) {
    logAdminDenied(null);
    return { response: json(401, { error: "Unauthorized" }), session: null };
  }
  // Re-checks `isActive` against the DB, not just the session's cached role
  // (#1571, mirrored from `requireAdmin` in `~/lib/auth/guards.server`): a
  // deactivated admin's still-live session must lose bug-report triage access
  // (including full attachments/console/network logs) on their very next
  // request, not only once that session expires.
  if (session.user.role !== "ADMIN" || !(await isActiveAdminUser(session.user.id))) {
    logAdminDenied(session.user);
    return { response: json(403, { error: "Forbidden" }), session: null };
  }
  return { response: null, session };
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  return withErrorResponse(
    async () => {
      const { response } = await requireAdmin(request);
      if (response) return response;

      if (params.id) {
        const report = await getBugReportById(params.id);
        if (!report) {
          return json(404, { error: "REPORT_NOT_FOUND" });
        }
        return json(200, report);
      }

      const url = new URL(request.url);
      const sourceParam = url.searchParams.get("source");
      const statusParam = url.searchParams.get("status");

      let source: Parameters<typeof listBugReports>[0]["source"];
      if (sourceParam !== null) {
        if (!isBugReportSource(sourceParam)) {
          return json(400, { error: "INVALID_SOURCE" });
        }
        source = sourceParam;
      }

      const archivedParam = url.searchParams.get("archived");
      if (archivedParam !== null && archivedParam !== "true" && archivedParam !== "false") {
        return json(400, { error: "INVALID_ARCHIVED" });
      }
      const archived = archivedParam === null ? undefined : archivedParam === "true";

      let status: Parameters<typeof listBugReports>[0]["status"];
      if (statusParam !== null) {
        if (!isBugReportStatus(statusParam)) {
          return json(400, { error: "INVALID_STATUS" });
        }
        status = statusParam;
      }

      const limit = parseInt(url.searchParams.get("limit") ?? "50", 10) || 50;
      const offset = parseInt(url.searchParams.get("offset") ?? "0", 10) || 0;

      const result = await listBugReports({ source, status, archived, limit, offset });

      return json(200, result);
    },
    { request },
  );
}

export async function action({ request, params }: ActionFunctionArgs) {
  return withErrorResponse(
    async () => {
      const isBulk = request.method === "POST" && !params.id;
      if (request.method !== "PATCH" && !isBulk) {
        return json(405, { error: "Method not allowed" });
      }

      const { response, session } = await requireAdmin(request);
      if (response) return response;

      const requestContext = getRequestContext(request);
      const body = await request.json().catch(() => ({}));

      if (isBulk) {
        const parsed = archiveResolvedRequestSchema.safeParse(body);
        if (!parsed.success) {
          return json(422, {
            error: "VALIDATION_ERROR",
            fields: { archiveResolved: "must be true" },
          });
        }
        const { source } = parsed.data;
        if (source !== undefined && !isBugReportSource(source)) {
          return json(400, { error: "INVALID_SOURCE" });
        }
        const result = await archiveResolvedBugReports({ source });
        fireAndForget(
          logAuditAction({
            ...getActorContext(session?.user ?? null),
            ...requestContext,
            actionCode: "BUG_REPORTS_RESOLVED_ARCHIVED",
            category: "BUG_REPORT",
            entityType: "BugReport",
            details: { count: result.ids.length, source: source ?? null },
          }),
        );
        return json(200, { ids: result.ids, archivedAt: result.archivedAt.toISOString() });
      }

      const reportId = params.id;
      if (!reportId) {
        return json(400, { error: "REPORT_ID_REQUIRED" });
      }

      const archiveRequest = archiveRequestSchema.safeParse(body);
      if (archiveRequest.success) {
        const archived = await setBugReportArchived(reportId, archiveRequest.data.archived);
        if (!archived) {
          return json(404, { error: "REPORT_NOT_FOUND" });
        }
        fireAndForget(
          logAuditAction({
            ...getActorContext(session?.user ?? null),
            ...requestContext,
            actionCode: archiveRequest.data.archived
              ? "BUG_REPORT_ARCHIVED"
              : "BUG_REPORT_UNARCHIVED",
            category: "BUG_REPORT",
            entityType: "BugReport",
            entityId: reportId,
          }),
        );
        return json(200, archived);
      }

      // A body carrying `reporterNote` saves the note; anything else is a status change.
      const noteRequest = noteRequestSchema.safeParse(body);
      if (noteRequest.success) {
        const parsed = reporterNoteSchema.safeParse(noteRequest.data.reporterNote);
        if (!parsed.success) {
          const fields = Object.fromEntries(
            parsed.error.issues.map((issue) => [
              String(issue.path[0] ?? "reporterNote"),
              issue.message,
            ]),
          );
          return json(422, { error: "VALIDATION_ERROR", fields });
        }
        const saved = await saveReporterNote(reportId, parsed.data);
        if (!saved) {
          return json(404, { error: "REPORT_NOT_FOUND" });
        }
        // Each note is kept here, since the report only holds the latest one.
        fireAndForget(
          logAuditAction({
            ...getActorContext(session?.user ?? null),
            ...requestContext,
            actionCode: "BUG_REPORT_REPORTER_NOTE_SENT",
            category: "BUG_REPORT",
            entityType: "BugReport",
            entityId: reportId,
            details: {
              subject: parsed.data.subject,
              body: parsed.data.body,
              delivery: saved.delivery,
            },
          }),
        );
        return json(200, saved);
      }

      if (!isBugReportStatus(body?.status)) {
        return json(422, {
          error: "VALIDATION_ERROR",
          fields: { status: "must be UNHANDLED, IN_PROGRESS, or RESOLVED" },
        });
      }

      const result = await updateBugReportStatus(reportId, body.status);
      if (!result) {
        return json(404, { error: "REPORT_NOT_FOUND" });
      }

      fireAndForget(
        logAuditAction({
          ...getActorContext(session?.user ?? null),
          ...requestContext,
          actionCode: "BUG_REPORT_STATUS_CHANGED",
          category: "BUG_REPORT",
          entityType: "BugReport",
          entityId: reportId,
          details: { status: body.status },
        }),
      );

      return json(200, result);
    },
    { request },
  );
}
