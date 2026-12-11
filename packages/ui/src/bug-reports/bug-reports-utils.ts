/**
 * @file Shared types, constants, and pure helpers for the bug-report triage UI.
 *
 * Responsibility: framework-free building blocks used by `BugReportsTab` and its
 *   child components (toolbar, table, viewers) — filter/sort types, status &
 *   type label maps, badge-variant lookups, the reporter/context/path
 *   formatters, the clipboard dossier builder, and the sort comparator.
 * Gotchas:
 *   - **Sort**: `createdAt` sorts as Date timestamps; everything else uses
 *     `String(...).localeCompare` (case-insensitive via locale). Null/undefined
 *     fields fall through to `''` to keep them at the start of asc / end of desc.
 *   - The clipboard helper falls back to a hidden textarea + execCommand for
 *     contexts where `navigator.clipboard` is unavailable (older Safari,
 *     non-secure contexts).
 *   - The copy dossier respects anonymity: identifying fields are omitted
 *     from the raw appendix when `report.isAnonymous` is true.
 */

import { hasAttachmentContent, type JsonObject, type JsonValue } from "@eduai/types";

import type { BadgeVariant } from "../ui/badge";

import type { AdminBugReportRow, BugReportContext, BugReportStatus, BugReportType } from "./types";
import { hasDocument, hasNavigator } from "../lib/runtime-env";

export type StatusFilter = BugReportStatus | "all";
export type TypeFilter = BugReportType | "all";
export type ReporterFilter = "all" | "named" | "anonymous";

export type SortKey =
  | "status"
  | "description"
  | "reporter"
  | "role"
  | "createdAt"
  | "context"
  | "page"
  | "bugType"
  | "source";
export type SortDirection = "asc" | "desc";
export type ReportSection = "active" | "archived";
export type ViewerType = "description" | "console" | "network" | "screenshot" | null;

export type ConsoleLogEntry = {
  level?: string;
  message?: string;
  timestamp?: string;
  stack?: string;
};

export type NetworkLogEntry = {
  method?: string;
  url?: string;
  status?: number | null;
  durationMs?: number;
  timestamp?: string;
  requestHeaders?: Record<string, string> | null;
  responseHeaders?: Record<string, string> | null;
  requestBody?: unknown;
  responseBody?: unknown;
};

export const STATUS_OPTIONS: BugReportStatus[] = ["unhandled", "in progress", "resolved"];
export const STATUS_LABELS = {
  unhandled: "Unhandled",
  "in progress": "In progress",
  resolved: "Resolved",
} satisfies Record<BugReportStatus, string>;
// Traffic-light triage semantics: unhandled needs attention (red), in progress
// is underway (amber), resolved is done (green). Drives the Badge rendered
// inside the status Select's trigger.
export const STATUS_BADGE_VARIANT = {
  unhandled: "destructive",
  "in progress": "warning",
  resolved: "success",
} satisfies Record<BugReportStatus, BadgeVariant>;

export const BUG_TYPE_LABELS = {
  UI_DISPLAY: "UI / display",
  FEATURE_NOT_WORKING: "Feature not working",
  PERFORMANCE: "Performance",
  CONTENT_ERROR: "Content error",
  ACCESS_PERMISSION: "Access / permission",
  OTHER: "Other",
} satisfies Record<BugReportType, string>;
export const CONSOLE_LEVELS = ["all", "log", "warn", "error"] as const;
export const NETWORK_TABS = ["meta", "request", "response", "headers"] as const;
export const CONSOLE_LEVEL_OPTIONS = CONSOLE_LEVELS.map((level) => ({
  value: level,
  label: level,
}));
export const NETWORK_TAB_OPTIONS = NETWORK_TABS.map((tab) => ({ value: tab, label: tab }));
/**
 * A captured console entry carries whatever `level` string the page logged, so
 * this is a function rather than a table: the lookup key is not a domain union
 * and every unrecognised level has to land somewhere.
 */
export function consoleLevelBadgeVariant(level: string): BadgeVariant {
  switch (level) {
    case "error":
      return "destructive";
    case "warn":
      return "warning";
    default:
      return "muted";
  }
}
export const COPY_FEEDBACK_DURATION_MS = 2_000;

/** The toolbar's Sort choices; a column-header sort that matches none shows the placeholder. */
export const SORT_PRESETS = {
  newest: { label: "Newest first", key: "createdAt", direction: "desc" },
  oldest: { label: "Oldest first", key: "createdAt", direction: "asc" },
  status: { label: "Status", key: "status", direction: "asc" },
  type: { label: "Type", key: "bugType", direction: "asc" },
} satisfies Record<string, { label: string; key: SortKey; direction: SortDirection }>;

export type SortPreset = keyof typeof SORT_PRESETS;

/** Archive is offered on resolved reports; Unarchive on any archived one. */
export function canToggleArchive(report: AdminBugReportRow) {
  return Boolean(report.archivedAt) || report.status === "resolved";
}

export function findSortPreset(key: SortKey, direction: SortDirection): SortPreset | null {
  const match = Object.entries(SORT_PRESETS).find(
    ([, preset]) => preset.key === key && preset.direction === direction,
  );
  return match ? (match[0] as SortPreset) : null;
}

export function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function getReporterLabel(report: AdminBugReportRow) {
  if (report.isAnonymous) return "Anonymous";
  const name = report.reporterName ?? report.userName ?? report.user?.name ?? null;
  const email = report.reporterEmail ?? report.userEmail ?? report.user?.email ?? null;
  if (name && email) return `${name} (${email})`;
  return name ?? email ?? report.userId;
}

/** The reporter's name alone (email as a fallback), for a narrow column. */
export function getReporterName(report: AdminBugReportRow) {
  if (report.isAnonymous) return "Anonymous";
  return (
    report.reporterName ??
    report.userName ??
    report.user?.name ??
    report.reporterEmail ??
    report.userEmail ??
    report.user?.email ??
    report.userId
  );
}

export function getReporterEmail(report: AdminBugReportRow) {
  if (report.isAnonymous) return null;
  return report.reporterEmail ?? report.userEmail ?? report.user?.email ?? null;
}

/** "Sep 16": month and day only, for the compact table (the panel shows the full time). */
export function formatShortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function getReporterRole(report: AdminBugReportRow) {
  return report.reporterRole ?? report.role ?? report.user?.role ?? null;
}

export function getContextLabel(report: AdminBugReportRow) {
  const parts = [
    report.courseTitle,
    report.moduleTitle,
    report.lessonTitle,
    report.activityTitle,
  ].filter(Boolean) as string[];

  if (parts.length > 0) return parts.join(" / ");

  const ids = [
    report.courseOfferingId ? `Course #${report.courseOfferingId}` : null,
    report.moduleId ? `Module #${report.moduleId}` : null,
    report.lessonId ? `Lesson #${report.lessonId}` : null,
    report.activityId ? `Activity #${report.activityId}` : null,
  ].filter(Boolean);

  return ids.length > 0 ? ids.join(" / ") : "-";
}

export function getPathLabel(pageUrl: string | null | undefined) {
  if (!pageUrl) return "-";
  try {
    const url = new URL(pageUrl);
    return url.pathname + url.search;
  } catch {
    return pageUrl;
  }
}

function buildContextSummary(report: AdminBugReportRow) {
  const parts = [
    report.courseTitle ? `Course: ${report.courseTitle}` : null,
    report.moduleTitle ? `Module: ${report.moduleTitle}` : null,
    report.lessonTitle ? `Lesson: ${report.lessonTitle}` : null,
    report.activityTitle ? `Activity: ${report.activityTitle}` : null,
  ].filter(Boolean);

  if (parts.length > 0) {
    return parts;
  }

  return [
    report.courseOfferingId ? `Course ID: ${report.courseOfferingId}` : null,
    report.moduleId ? `Module ID: ${report.moduleId}` : null,
    report.lessonId ? `Lesson ID: ${report.lessonId}` : null,
    report.activityId ? `Activity ID: ${report.activityId}` : null,
  ].filter(Boolean);
}

// Builds the plain-text dossier copied to the clipboard. Honors anonymity by
// omitting reporter name/email (but keeping the internal userId for triage).
export function buildBugReportCopyText(report: AdminBugReportRow) {
  const includeReporterIdentity = !report.isAnonymous;
  const reporterLabel = getReporterLabel(report);
  const reporterRole = getReporterRole(report);
  const contextLines = buildContextSummary(report);
  const parsedConsole = safeJsonParse<ConsoleLogEntry[]>(report.consoleLogs, []);
  const parsedNetwork = safeJsonParse<NetworkLogEntry[]>(report.networkLogs, []);

  const summaryLines = [
    `Bug Report`,
    ``,
    `Summary`,
    `- Report ID: ${report.id}`,
    `- Status: ${report.status}`,
    report.bugType ? `- Type: ${BUG_TYPE_LABELS[report.bugType]}` : null,
    `- Created At: ${formatDateTime(report.createdAt)}`,
    report.updatedAt ? `- Updated At: ${formatDateTime(report.updatedAt)}` : null,
    `- Reporter: ${reporterLabel}`,
    `- Internal User ID: ${report.userId}`,
    reporterRole ? `- Reporter Role: ${reporterRole}` : null,
    report.isAnonymous ? `- Anonymous: yes` : null,
    report.pageUrl ? `- Page URL: ${report.pageUrl}` : null,
    report.userAgent ? `- User Agent: ${report.userAgent}` : null,
    contextLines.length > 0 ? `- Context:` : null,
    ...contextLines.map((line) => `  - ${line}`),
    report.consoleLogs ? `- Console Entries: ${parsedConsole.length}` : null,
    report.networkLogs ? `- Network Entries: ${parsedNetwork.length}` : null,
    report.screenshot ? `- Screenshot: included as data URL in raw appendix` : null,
    ``,
    `Description`,
    report.description,
  ].filter(Boolean);

  const requiredAppendix = {
    id: report.id,
    status: report.status,
    description: report.description,
    userId: report.userId,
    isAnonymous: report.isAnonymous,
  };

  // The rest of the appendix is filled key by key, so it is a `JsonObject`
  // accumulator: everything that lands in it is a scalar off the row and goes
  // straight back out through `JSON.stringify`.
  const optionalAppendix: JsonObject = {};

  if (report.createdAt) optionalAppendix.createdAt = report.createdAt;
  if (report.updatedAt) optionalAppendix.updatedAt = report.updatedAt;
  if (includeReporterIdentity && report.reporterName)
    optionalAppendix.reporterName = report.reporterName;
  if (includeReporterIdentity && report.reporterEmail)
    optionalAppendix.reporterEmail = report.reporterEmail;
  if (reporterRole) optionalAppendix.reporterRole = reporterRole;
  if (report.pageUrl) optionalAppendix.pageUrl = report.pageUrl;
  if (report.userAgent) optionalAppendix.userAgent = report.userAgent;
  if (report.courseOfferingId !== null && report.courseOfferingId !== undefined) {
    optionalAppendix.courseOfferingId = report.courseOfferingId;
  }
  if (report.moduleId !== null && report.moduleId !== undefined) {
    optionalAppendix.moduleId = report.moduleId;
  }
  if (report.lessonId !== null && report.lessonId !== undefined) {
    optionalAppendix.lessonId = report.lessonId;
  }
  if (report.activityId !== null && report.activityId !== undefined) {
    optionalAppendix.activityId = report.activityId;
  }
  if (report.courseTitle) optionalAppendix.courseTitle = report.courseTitle;
  if (report.moduleTitle) optionalAppendix.moduleTitle = report.moduleTitle;
  if (report.lessonTitle) optionalAppendix.lessonTitle = report.lessonTitle;
  if (report.activityTitle) optionalAppendix.activityTitle = report.activityTitle;
  if (report.consoleLogs) optionalAppendix.consoleLogs = report.consoleLogs;
  if (report.networkLogs) optionalAppendix.networkLogs = report.networkLogs;
  if (report.screenshot) optionalAppendix.screenshot = report.screenshot;

  return `${summaryLines.join("\n")}\n\nRaw Appendix\n${JSON.stringify({ ...requiredAppendix, ...optionalAppendix }, null, 2)}`;
}

export async function copyTextToClipboard(text: string) {
  if (hasNavigator() && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  if (!hasDocument()) {
    throw new Error("Clipboard is not available");
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);

  try {
    const copied = document.execCommand("copy");
    if (!copied) {
      throw new Error("Clipboard copy failed");
    }
  } finally {
    document.body.removeChild(textarea);
  }
}

const byNewest = (a: AdminBugReportRow, b: AdminBugReportRow) =>
  new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();

// Generic sort across heterogeneous columns. Date compares by epoch, status by
// workflow order, the rest by locale-aware string compare; ties go newest first.
export function sortReports(rows: AdminBugReportRow[], key: SortKey, direction: SortDirection) {
  const dir = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "status") {
      const diff = STATUS_OPTIONS.indexOf(a.status) - STATUS_OPTIONS.indexOf(b.status);
      return diff !== 0 ? diff * dir : byNewest(a, b);
    }
    const av =
      key === "description"
        ? a.description
        : key === "reporter"
          ? getReporterLabel(a)
          : key === "role"
            ? (getReporterRole(a) ?? "")
            : key === "context"
              ? getContextLabel(a)
              : key === "page"
                ? getPathLabel(a.pageUrl)
                : key === "bugType"
                  ? (a.bugType ?? "")
                  : key === "source"
                    ? (a.source ?? "")
                    : a.createdAt;
    const bv =
      key === "description"
        ? b.description
        : key === "reporter"
          ? getReporterLabel(b)
          : key === "role"
            ? (getReporterRole(b) ?? "")
            : key === "context"
              ? getContextLabel(b)
              : key === "page"
                ? getPathLabel(b.pageUrl)
                : key === "bugType"
                  ? (b.bugType ?? "")
                  : key === "source"
                    ? (b.source ?? "")
                    : b.createdAt;

    if (key === "createdAt") {
      const at = new Date(av).getTime();
      const bt = new Date(bv).getTime();
      if (at === bt) return 0;
      return at > bt ? dir : -dir;
    }

    return String(av).localeCompare(String(bv)) * dir || byNewest(a, b);
  });
}

/**
 * Core stores and returns the Prisma enum form; the UI renders the lowercase
 * form (note the space in 'in progress'). QM and AI Tutor each carried their
 * own copy of this mapping — this is the single shared one.
 *
 * The deeper fix is to put Core's enum on the wire everywhere and do casing
 * only in STATUS_LABELS, which would delete this map entirely; that requires
 * changing AI Tutor's server-side mapper and is deliberately not done here.
 */
// A `Map` rather than an object because the key is whatever string arrives on
// the wire, not a union this package controls: `get` answers "unknown status"
// with `undefined` where an index signature would have promised a value.
export const CORE_STATUS_TO_UI = new Map<string, BugReportStatus>([
  ["UNHANDLED", "unhandled"],
  ["IN_PROGRESS", "in progress"],
  ["RESOLVED", "resolved"],
]);

export const UI_STATUS_TO_CORE = {
  unhandled: "UNHANDLED",
  "in progress": "IN_PROGRESS",
  resolved: "RESOLVED",
} satisfies Record<BugReportStatus, string>;

/** Tolerates either casing, so callers can pass raw API payloads. */
export function toUiStatus(status: string): BugReportStatus {
  return CORE_STATUS_TO_UI.get(status) ?? (status as BugReportStatus);
}

/**
 * Core's admin payload, as it comes off the wire. Every field is optional
 * because the list endpoint omits the diagnostic blobs (#979) and the extension
 * proxies pass the body through untouched, and every field is a `JsonValue`
 * because this is the shape straight out of `JSON.parse` — the coercers below
 * are what turn it into an `AdminBugReportRow`.
 */
export type RawAdminBugReport = {
  id?: JsonValue;
  description?: JsonValue;
  bugType?: JsonValue;
  status?: JsonValue;
  source?: JsonValue;
  consoleLogs?: JsonValue;
  networkLogs?: JsonValue;
  screenshot?: JsonValue;
  hasConsoleLogs?: JsonValue;
  hasNetworkLogs?: JsonValue;
  hasScreenshot?: JsonValue;
  pageUrl?: JsonValue;
  userAgent?: JsonValue;
  isAnonymous?: JsonValue;
  userId?: JsonValue;
  userName?: JsonValue;
  userEmail?: JsonValue;
  createdAt?: JsonValue;
  updatedAt?: JsonValue;
  context?: JsonValue;
  reporterNoteSubject?: JsonValue;
  reporterNote?: JsonValue;
  reporterNoteUpdatedAt?: JsonValue;
  reporterNoteEmailedAt?: JsonValue;
  reporterReachable?: JsonValue;
  archivedAt?: JsonValue;
};

/**
 * One named decoder per JSON primitive Core can put in an admin row.
 *
 * `packages/ui` carries no zod — it is a browser bundle shared by all three
 * apps and deliberately dependency-light — so these are the parse step for this
 * boundary rather than a shortcut past one. That makes them the standing
 * `anti-slop/no-runtime-typeof` exemption for this file, suppressed per-line so
 * the rule can still reach zero elsewhere (#1599). Everything downstream reads
 * the decoded value, never the raw field.
 */
function optionalString(value: JsonValue | undefined): string | null {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof
  return typeof value === "string" ? value : null;
}

function optionalInt(value: JsonValue | undefined): number | null {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof
  if (typeof value === "number" && Number.isFinite(value)) return value;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function optionalBoolean(value: JsonValue | undefined): boolean | undefined {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof
  return typeof value === "boolean" ? value : undefined;
}

/**
 * An ISO timestamp, from either the string Core sends or a `Date` a caller has
 * already revived.
 */
function optionalIsoString(value: JsonValue | undefined): string | null {
  if (value instanceof Date) return value.toISOString();
  return optionalString(value);
}

/** Core stores per-app context as a `Json?` column; non-objects mean "no context". */
function readContext(value: JsonValue | undefined): BugReportContext {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as BugReportContext;
}

/**
 * Turn Core's raw admin payload into an `AdminBugReportRow`.
 *
 * Two things the shared view needs that the wire format does not provide
 * directly, and which every app therefore got wrong in its own way:
 *
 *  - **Reporter identity.** Core names it `userName`/`userEmail`;
 *    `getReporterLabel` reads `reporterName`/`reporterEmail` first and falls
 *    back to `userId`, so an unmapped row copies `Internal User ID: undefined`
 *    into the clipboard dossier.
 *  - **Context.** The course/module/lesson/activity ids live *inside* the
 *    `context` JSON blob, but `getContextLabel` reads them flattened onto the
 *    row — an unmapped row always renders context as `-`.
 *
 * AI Tutor's equivalent lives in its Express layer
 * (`server/src/utils/bugReportMappers.js`) because that mapping happens before
 * the browser sees the payload and cannot import this React package.
 */
export function normalizeAdminBugReportRow(raw: RawAdminBugReport): AdminBugReportRow {
  const context = readContext(raw.context);
  const isAnonymous = Boolean(raw.isAnonymous);
  // Core masks identity server-side for anonymous reports; re-assert it here so
  // a proxy that forgot to mask cannot leak a name through the shared view.
  const userName = isAnonymous ? null : optionalString(raw.userName);
  const userEmail = isAnonymous ? null : optionalString(raw.userEmail);
  const userId = optionalString(raw.userId) ?? "unknown";
  const consoleLogs = optionalString(raw.consoleLogs);
  const networkLogs = optionalString(raw.networkLogs);
  const screenshot = optionalString(raw.screenshot);

  return {
    id: String(raw.id ?? ""),
    description: optionalString(raw.description) ?? "",
    bugType: (raw.bugType as BugReportType | null) ?? null,
    status: toUiStatus(String(raw.status ?? "UNHANDLED")),
    source: optionalString(raw.source),
    consoleLogs,
    networkLogs,
    screenshot,
    hasConsoleLogs: hasAttachmentContent(consoleLogs, optionalBoolean(raw.hasConsoleLogs)),
    hasNetworkLogs: hasAttachmentContent(networkLogs, optionalBoolean(raw.hasNetworkLogs)),
    hasScreenshot: hasAttachmentContent(screenshot, optionalBoolean(raw.hasScreenshot)),
    pageUrl: optionalString(raw.pageUrl),
    userAgent: optionalString(raw.userAgent),
    isAnonymous,
    userId,
    reporterName: isAnonymous ? "Anonymous" : userName,
    reporterEmail: userEmail,
    reporterRole: null,
    user: { id: userId, name: userName, email: userEmail, role: null },
    userName,
    userEmail,
    createdAt: optionalIsoString(raw.createdAt) ?? "",
    updatedAt: optionalIsoString(raw.updatedAt) ?? undefined,
    context,
    courseOfferingId: optionalInt(context.courseOfferingId),
    moduleId: optionalInt(context.moduleId),
    lessonId: optionalInt(context.lessonId),
    activityId: optionalInt(context.activityId),
    courseTitle: optionalString(context.courseTitle),
    moduleTitle: optionalString(context.moduleTitle),
    lessonTitle: optionalString(context.lessonTitle),
    activityTitle: optionalString(context.activityTitle),
    reporterNoteSubject: optionalString(raw.reporterNoteSubject),
    reporterNote: optionalString(raw.reporterNote),
    reporterNoteUpdatedAt: optionalIsoString(raw.reporterNoteUpdatedAt),
    reporterNoteEmailedAt: optionalIsoString(raw.reporterNoteEmailedAt),
    reporterReachable: optionalBoolean(raw.reporterReachable),
    archivedAt: optionalIsoString(raw.archivedAt),
  };
}
