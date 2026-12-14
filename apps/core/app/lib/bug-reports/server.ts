import type { JsonValue } from "~/lib/json-value";
import { z } from "zod";
import { BUG_REPORT_SCREENSHOT_MAX_CHARS } from "@eduai/ui/bug-report-limits";
import { jsonObjectSchema } from "~/lib/json-value";
import { Prisma, BugReportType } from "@prisma/client";
import prisma from "~/lib/prisma.server";
import { REAL_PARTICIPANT_WHERE } from "~/lib/courses/real-participant";
import { sendEmail } from "~/lib/email/mailer.server";
import { buildBugReportUpdateEmail } from "~/lib/email/templates/bug-report-update";
import { redactDiagnosticLogString, sanitizeSensitiveData } from "~/lib/redact.server";

const VALID_SOURCES = ["CORE", "AI_TUTOR", "QUESTION_MAKER"] as const;

const VALID_BUG_TYPES = Object.values(BugReportType);

/**
 * A screenshot is a base64 image data URL captured client-side. Anything else
 * (a `javascript:`/`http(s):`/arbitrary string) is rejected at write (#1570):
 * the value is later rendered to an admin as an `<a href>`, so an unvalidated
 * scheme is an admin-clickable link-injection sink. Only these image data URLs
 * are stored; other values drop to null (the report itself still persists).
 */
const SCREENSHOT_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif|avif);base64,/i;

/** Field size caps (#979) — bound storage and admin-list payload amplification. */
export const BUG_REPORT_FIELD_LIMITS = {
  description: 2000,
  consoleLogs: 100_000,
  networkLogs: 100_000,
  /** Dropped (not truncated) when oversized — truncating base64 corrupts the image. */
  screenshot: BUG_REPORT_SCREENSHOT_MAX_CHARS,
  pageUrl: 2048,
  userAgent: 512,
  contextJson: 8_192,
} as const;

export type CreateBugReportResult =
  | { ok: true; report: { id: string } }
  | { ok: false; status: 422; error: "VALIDATION_ERROR"; fields: Record<string, string> }
  | { ok: false; status: 422; error: "USER_NOT_FOUND" };

function validationError(fields: Record<string, string>): CreateBugReportResult {
  return { ok: false, status: 422, error: "VALIDATION_ERROR", fields };
}

/**
 * A field that survived the size cap, or the reason it did not. `value` is null
 * when the payload simply did not carry a string there.
 */
type CappedString = { ok: true; value: string | null } | { ok: false; reason: string };

/**
 * Optional string fields: non-strings are ignored (null), oversized values rejected.
 * Matches prior createBugReport coercion while adding #979 size caps.
 */
function optionalCappedString(value: JsonValue | undefined, maxChars: number): CappedString {
  const text = z.string().safeParse(value);
  if (!text.success) {
    return { ok: true, value: null };
  }
  if (text.data.length > maxChars) {
    return { ok: false, reason: `exceeds ${maxChars} chars` };
  }
  return { ok: true, value: text.data };
}

/** A diagnostic blob after redaction and truncation; null when there was none. */
type PreparedDiagnosticLogs = { ok: true; value: string | null };

/**
 * Redact then truncate diagnostic log blobs. Truncation is safe for triage text;
 * secrets must be scrubbed first so a cut mid-token cannot leave a partial secret.
 */
function prepareDiagnosticLogs(
  value: JsonValue | undefined,
  maxChars: number,
): PreparedDiagnosticLogs {
  const text = z.string().safeParse(value);
  if (!text.success) {
    return { ok: true, value: null };
  }
  const redacted = redactDiagnosticLogString(text.data);
  return {
    ok: true,
    value: redacted.length > maxChars ? redacted.slice(0, maxChars) : redacted,
  };
}

/**
 * Context is diagnostic garnish — never fail the whole submission over it.
 * Oversized or non-serializable context is dropped to DbNull so the
 * description and logs still persist (#1116 review).
 */
function prepareContext(
  value: JsonValue | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  // Non-object / array context was previously coerced to DbNull — keep that behavior.
  const envelope = jsonObjectSchema.safeParse(value);
  if (!envelope.success) {
    return Prisma.DbNull;
  }

  const sanitized = sanitizeSensitiveData(envelope.data);
  let serialized: string;
  try {
    serialized = JSON.stringify(sanitized);
  } catch {
    return Prisma.DbNull;
  }

  if (serialized.length > BUG_REPORT_FIELD_LIMITS.contextJson) {
    return Prisma.DbNull;
  }

  return sanitized as Prisma.InputJsonValue;
}

/**
 * The submitted body, checked only for being a plain object.
 *
 * Deliberately shallow. `context` is diagnostic garnish that can legitimately
 * carry a value JSON cannot hold — a `BigInt` out of a caller's telemetry, say
 * — and `prepareContext` drops that to `DbNull` rather than losing the report
 * over it. Walking the whole tree here would reject the submission instead, so
 * each field is decoded on its own below. Values are `JsonValue` because that
 * is what `createBugReport` accepts.
 */
const bugReportBodySchema = z.record(z.custom<JsonValue | undefined>());

export async function createBugReport(raw: JsonValue | undefined): Promise<CreateBugReportResult> {
  const envelope = bugReportBodySchema.safeParse(raw);
  if (!envelope.success) {
    return validationError({ body: "invalid payload" });
  }

  const p = envelope.data;

  const source = z.enum(VALID_SOURCES).safeParse(p.source);
  if (!source.success) {
    return validationError({ source: "must be AI_TUTOR or QUESTION_MAKER" });
  }

  const userId = z.string().trim().min(1).safeParse(p.userId);
  if (!userId.success) {
    return validationError({ userId: "required string" });
  }

  const description = z.string().safeParse(p.description);
  if (!description.success) {
    return validationError({ description: "required string" });
  }

  if (description.data.length > BUG_REPORT_FIELD_LIMITS.description) {
    return validationError({
      description: `exceeds ${BUG_REPORT_FIELD_LIMITS.description} chars`,
    });
  }

  let bugType: BugReportType | null = null;
  if (p.bugType !== undefined && p.bugType !== null) {
    const decoded = z.nativeEnum(BugReportType).safeParse(p.bugType);
    if (!decoded.success) {
      return validationError({ bugType: `must be one of: ${VALID_BUG_TYPES.join(", ")}` });
    }
    bugType = decoded.data;
  }

  const consoleLogs = prepareDiagnosticLogs(p.consoleLogs, BUG_REPORT_FIELD_LIMITS.consoleLogs);
  const networkLogs = prepareDiagnosticLogs(p.networkLogs, BUG_REPORT_FIELD_LIMITS.networkLogs);

  // Oversized screenshot is dropped, not rejected: truncating a data URL yields
  // a broken image, and failing the submit would lose the description + logs
  // with it (full-page captures trip the cap easily — #1116 review).
  // Empty strings are stored as null so has* flags stay consistent.
  // Non-image-data-URL values are also dropped to null (#1570): the screenshot
  // is rendered to an admin as an `<a href>`, so only a real base64 image data
  // URL may be stored — never a `javascript:`/`http(s):`/arbitrary string.
  const screenshot = z.string().safeParse(p.screenshot);
  const screenshotValue =
    screenshot.success &&
    screenshot.data.length > 0 &&
    screenshot.data.length <= BUG_REPORT_FIELD_LIMITS.screenshot &&
    SCREENSHOT_DATA_URL_RE.test(screenshot.data)
      ? screenshot.data
      : null;

  const pageUrl = optionalCappedString(p.pageUrl, BUG_REPORT_FIELD_LIMITS.pageUrl);
  if (!pageUrl.ok) {
    return validationError({ pageUrl: pageUrl.reason });
  }

  const userAgent = optionalCappedString(p.userAgent, BUG_REPORT_FIELD_LIMITS.userAgent);
  if (!userAgent.ok) {
    return validationError({ userAgent: userAgent.reason });
  }

  const context = prepareContext(p.context);

  const user = await prisma.user.findUnique({
    // Reporter notes and mail persist after preview; never attribute them to a shared identity.
    where: { id: userId.data, ...REAL_PARTICIPANT_WHERE },
    select: { id: true },
  });
  if (!user) {
    return { ok: false, status: 422, error: "USER_NOT_FOUND" };
  }

  const report = await prisma.bugReport.create({
    data: {
      source: source.data,
      userId: userId.data,
      description: description.data,
      bugType,
      isAnonymous: z.boolean().catch(false).parse(p.isAnonymous),
      consoleLogs: consoleLogs.value,
      networkLogs: networkLogs.value,
      screenshot: screenshotValue,
      pageUrl: pageUrl.value,
      userAgent: userAgent.value,
      context,
    },
  });

  return { ok: true, report: { id: report.id } };
}

const VALID_STATUSES = ["UNHANDLED", "IN_PROGRESS", "RESOLVED"] as const;
type BugReportStatus = (typeof VALID_STATUSES)[number];

export function isBugReportStatus(value: JsonValue | undefined): value is BugReportStatus {
  return z.enum(VALID_STATUSES).safeParse(value).success;
}

const ADMIN_LIST_SOURCES = ["CORE", "AI_TUTOR", "QUESTION_MAKER"] as const;

export function isBugReportSource(
  value: JsonValue | undefined,
): value is (typeof ADMIN_LIST_SOURCES)[number] {
  return z.enum(ADMIN_LIST_SOURCES).safeParse(value).success;
}

function maskReporter(r: {
  isAnonymous: boolean;
  userId: string | null;
  userEmail?: string | null;
  userName?: string | null;
  user?: { email: string | null; name: string | null } | null;
}) {
  const email = r.userEmail ?? r.user?.email ?? null;
  const name = r.userName ?? r.user?.name ?? null;
  return {
    userId: r.isAnonymous ? null : r.userId,
    userEmail: r.isAnonymous ? null : email,
    userName: r.isAnonymous ? null : name,
  };
}

/** Non-empty attachment presence — matches AI Tutor / QM mappers (`!= null && !== ''`). */
function hasAttachment(value: string | null | undefined): boolean {
  return value != null && value !== "";
}

type ListBugReportRow = {
  id: string;
  source: string;
  status: string;
  description: string;
  bugType: string | null;
  isAnonymous: boolean;
  userId: string | null;
  pageUrl: string | null;
  userAgent: string | null;
  context: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
  hasConsoleLogs: boolean;
  hasNetworkLogs: boolean;
  hasScreenshot: boolean;
  userEmail: string | null;
  userName: string | null;
  reporterNoteSubject: string | null;
  reporterNote: string | null;
  reporterNoteUpdatedAt: Date | null;
  reporterNoteEmailedAt: Date | null;
  archivedAt: Date | null;
};

/**
 * The admin's status note, as the triage view shows it. `reporterReachable`
 * says whether a note can be emailed at all (the reporter's account still
 * exists and has an address) without revealing an anonymous reporter's email.
 */
function reporterNoteFields(r: {
  reporterNoteSubject: string | null;
  reporterNote: string | null;
  reporterNoteUpdatedAt: Date | null;
  reporterNoteEmailedAt: Date | null;
  reporterEmail: string | null;
}) {
  return {
    reporterNoteSubject: r.reporterNoteSubject,
    reporterNote: r.reporterNote,
    reporterNoteUpdatedAt: r.reporterNoteUpdatedAt,
    reporterNoteEmailedAt: r.reporterNoteEmailedAt,
    reporterReachable: Boolean(r.reporterEmail),
  };
}

/**
 * GET /api/admin/bug-reports (#304, §11) — admin listing with source/status
 * filters and pagination. Heavy diagnostic blobs are omitted from the list
 * payload (#979); use {@link getBugReportById} when a viewer needs them.
 * When `isAnonymous=true`, the reporter's identity is masked in the response.
 *
 * Presence flags are computed in the same query (`IS NOT NULL AND <> ''`) so
 * we do not pay a second round-trip or load TEXT blobs into the Node heap.
 */
export async function listBugReports(params: {
  source?: (typeof ADMIN_LIST_SOURCES)[number];
  status?: BugReportStatus;
  /** true: archived only; false: active only; omitted: both (#2210). */
  archived?: boolean;
  limit?: number;
  offset?: number;
}) {
  const { source, status, archived, limit = 50, offset = 0 } = params;
  const clampedLimit = Math.min(Math.max(limit, 1), 200);

  const where = {
    ...(source !== undefined && { source }),
    ...(status !== undefined && { status }),
    ...(archived !== undefined && { archivedAt: archived ? { not: null } : null }),
  };

  const conditions: Prisma.Sql[] = [];
  if (source !== undefined) {
    conditions.push(Prisma.sql`br.source = ${source}::"BugReportSource"`);
  }
  if (status !== undefined) {
    conditions.push(Prisma.sql`br.status = ${status}::"BugReportStatus"`);
  }
  if (archived !== undefined) {
    conditions.push(
      archived ? Prisma.sql`br."archivedAt" IS NOT NULL` : Prisma.sql`br."archivedAt" IS NULL`,
    );
  }
  const whereSql =
    conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.sql``;

  const [reports, total] = await Promise.all([
    prisma.$queryRaw<ListBugReportRow[]>`
      SELECT
        br.id,
        br.source::text AS source,
        br.status::text AS status,
        br.description,
        br."bugType"::text AS "bugType",
        br."isAnonymous",
        br."userId",
        br."pageUrl",
        br."userAgent",
        br.context,
        br."createdAt",
        br."updatedAt",
        (br."consoleLogs" IS NOT NULL AND br."consoleLogs" <> '') AS "hasConsoleLogs",
        (br."networkLogs" IS NOT NULL AND br."networkLogs" <> '') AS "hasNetworkLogs",
        (br.screenshot IS NOT NULL AND br.screenshot <> '') AS "hasScreenshot",
        u.email AS "userEmail",
        u.name AS "userName",
        br."reporterNoteSubject",
        br."reporterNote",
        br."reporterNoteUpdatedAt",
        br."reporterNoteEmailedAt",
        br."archivedAt"
      FROM bug_reports br
      LEFT JOIN "user" u ON u.id = br."userId"
      ${whereSql}
      ORDER BY br."createdAt" DESC
      LIMIT ${clampedLimit}
      OFFSET ${offset}
    `,
    prisma.bugReport.count({ where }),
  ]);

  return {
    reports: reports.map((r) => ({
      id: r.id,
      source: r.source,
      status: r.status,
      description: r.description,
      bugType: r.bugType ?? null,
      isAnonymous: r.isAnonymous,
      ...maskReporter(r),
      // Bodies omitted from list; flags drive UI enablement. Full blobs via getBugReportById.
      consoleLogs: null as string | null,
      networkLogs: null as string | null,
      screenshot: null as string | null,
      hasConsoleLogs: Boolean(r.hasConsoleLogs),
      hasNetworkLogs: Boolean(r.hasNetworkLogs),
      hasScreenshot: Boolean(r.hasScreenshot),
      pageUrl: r.pageUrl,
      userAgent: r.userAgent,
      context: r.context,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      archivedAt: r.archivedAt,
      ...reporterNoteFields({ ...r, reporterEmail: r.userEmail }),
    })),
    total,
    limit: clampedLimit,
    offset,
  };
}

/** GET /api/admin/bug-reports/:id — full report including diagnostic blobs. */
export async function getBugReportById(id: string) {
  const r = await prisma.bugReport.findUnique({
    where: { id },
    include: { user: { select: { email: true, name: true } } },
  });
  if (!r) return null;

  return {
    id: r.id,
    source: r.source,
    status: r.status,
    description: r.description,
    bugType: r.bugType ?? null,
    isAnonymous: r.isAnonymous,
    ...maskReporter(r),
    consoleLogs: r.consoleLogs,
    networkLogs: r.networkLogs,
    screenshot: r.screenshot,
    // Presence means non-empty — matches the list SQL flags and the AI Tutor /
    // QM mappers (`!= null && !== ''`) so viewers never open on an empty blob.
    hasConsoleLogs: hasAttachment(r.consoleLogs),
    hasNetworkLogs: hasAttachment(r.networkLogs),
    hasScreenshot: hasAttachment(r.screenshot),
    pageUrl: r.pageUrl,
    userAgent: r.userAgent,
    context: r.context,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    archivedAt: r.archivedAt,
    ...reporterNoteFields({ ...r, reporterEmail: r.user?.email ?? null }),
  };
}

/** Limits on the admin's note, matching the columns. */
export const REPORTER_NOTE_LIMITS = { subject: 200, body: 5000 } as const;

export const reporterNoteSchema = z.object({
  subject: z.string().trim().min(1, "required").max(REPORTER_NOTE_LIMITS.subject),
  body: z.string().trim().min(1, "required").max(REPORTER_NOTE_LIMITS.body),
});

/**
 * - `sent`: the reporter was emailed.
 * - `no-recipient`: saved, but there is no one to email (the account was
 *   deleted or has no address).
 * - `not-sent`: saved, but the email didn't go out (SMTP unset or failing).
 */
export type ReporterNoteDelivery = "sent" | "no-recipient" | "not-sent";

/**
 * PATCH /api/admin/bug-reports/:id with `reporterNote` — saves the admin's one
 * status note on the report (replacing the last one) and emails it to the
 * reporter from the server's address, the same sender as the disk-usage
 * alerts. The note is kept even when the email can't be sent.
 *
 * Anonymous reporters are emailed too: anonymity hides who they are from the
 * admin, and the address never leaves the server.
 */
export async function saveReporterNote(
  id: string,
  note: z.infer<typeof reporterNoteSchema>,
  now: Date = new Date(),
) {
  const report = await prisma.bugReport.findUnique({
    where: { id },
    select: { description: true, createdAt: true, user: { select: { email: true } } },
  });
  if (!report) return null;

  await prisma.bugReport.update({
    where: { id },
    data: {
      reporterNoteSubject: note.subject,
      reporterNote: note.body,
      reporterNoteUpdatedAt: now,
      reporterNoteEmailedAt: null,
    },
  });

  const to = report.user?.email ?? null;
  let delivery: ReporterNoteDelivery = "no-recipient";
  if (to) {
    delivery = "not-sent";
    try {
      const { delivered } = await sendEmail(
        buildBugReportUpdateEmail({
          to,
          subject: note.subject,
          body: note.body,
          reportDescription: report.description,
          reportedAt: report.createdAt,
        }),
      );
      if (delivered) delivery = "sent";
    } catch {
      // sendEmail already records the failure in Admin → Logs; the note stays saved.
    }
  }

  const emailedAt = delivery === "sent" ? now : null;
  if (emailedAt) {
    await prisma.bugReport.update({ where: { id }, data: { reporterNoteEmailedAt: emailedAt } });
  }

  return {
    id,
    delivery,
    reporterNoteSubject: note.subject,
    reporterNote: note.body,
    reporterNoteUpdatedAt: now,
    reporterNoteEmailedAt: emailedAt,
    reporterReachable: Boolean(to),
  };
}

/** PATCH /api/admin/bug-reports/:id (#304) — triage status change. */
export async function updateBugReportStatus(id: string, status: BugReportStatus) {
  try {
    return await prisma.bugReport.update({
      where: { id },
      // Reopening un-archives, so an archived row never counts as open (#2210).
      data: { status, ...(status !== "RESOLVED" && { archivedAt: null }) },
      select: { id: true, status: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return null;
    }
    throw err;
  }
}

/** PATCH /api/admin/bug-reports/:id with `archived` — archive or unarchive one report (#2210). */
export async function setBugReportArchived(id: string, archived: boolean, now: Date = new Date()) {
  try {
    return await prisma.bugReport.update({
      where: { id },
      data: { archivedAt: archived ? now : null },
      select: { id: true, archivedAt: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return null;
    }
    throw err;
  }
}

/**
 * POST /api/admin/bug-reports `{ archiveResolved: true }` (#2210) — archives every
 * active RESOLVED report, optionally for one source, and returns their ids.
 */
export async function archiveResolvedBugReports(
  params: { source?: (typeof ADMIN_LIST_SOURCES)[number] },
  now: Date = new Date(),
) {
  const where = {
    status: "RESOLVED" as const,
    archivedAt: null,
    ...(params.source !== undefined && { source: params.source }),
  };
  return prisma.$transaction(async (tx) => {
    const rows = await tx.bugReport.findMany({ where, select: { id: true } });
    let ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      // Re-apply the filter so a row reopened since the read is skipped.
      const { count } = await tx.bugReport.updateMany({
        where: { ...where, id: { in: ids } },
        data: { archivedAt: now },
      });
      if (count < ids.length) {
        const archived = await tx.bugReport.findMany({
          where: { id: { in: ids }, archivedAt: now },
          select: { id: true },
        });
        ids = archived.map((row) => row.id);
      }
    }
    return { ids, archivedAt: now };
  });
}

/** GET /api/bug-reports?mine=true (#304, §11) — own reports for any user. */
export async function listOwnBugReports(userId: string) {
  return prisma.bugReport.findMany({
    where: { userId },
    select: {
      id: true,
      source: true,
      status: true,
      description: true,
      bugType: true,
      isAnonymous: true,
      pageUrl: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}
