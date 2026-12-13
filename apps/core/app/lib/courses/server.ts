import { REAL_PARTICIPANT_WHERE } from "~/lib/courses/real-participant";
import type { JsonValue } from "~/lib/json-value";
import { Prisma, UserRole } from "@prisma/client";
import { compareByTerm } from "@eduai/ui/term";
import prisma from "~/lib/prisma.server";
import {
  paginatedResponse,
  parseIdsParam,
  parsePaginationParams,
  parseSearchParam,
  unpagedResponse,
  type Pagination,
} from "~/lib/pagination.server";
import { auth } from "~/lib/auth/server";
import { enforceAdminIfApiKey, requireServiceKey } from "~/lib/auth/guards.server";
import { apiError, jsonResponse, validationErrorFromZod } from "~/lib/api-error.server";
import {
  buildCourseListFilter,
  getAuthorizedUnits,
  resolveCourseAccessGate,
  wantsIncludeDeleted,
} from "~/lib/auth/course-access.server";
import { getPolicy, denyByPolicy } from "~/lib/policy.server";
import { assertValidDepartment } from "~/lib/disciplines/guards.server";
import { canCreateCourse } from "~/lib/rbac/permissions";
import type { RbacUser } from "~/lib/rbac/types";
import { INSTRUCTOR_CANDIDATE_ROLES } from "~/lib/rbac/instructor-candidates";
import { cascadeDeleteToExtensions } from "./cascadeDelete.server";
import {
  canRestoreCourse,
  findDuplicateWarnings,
  identityWhere,
  liveIdentityWhere,
  type CourseIdentity,
} from "./duplicates.server";
import { getCourseInstructors } from "./instructors.server";
import { ensureDefaultBank } from "~/lib/question-banks/server";
import { courseTestStudentsEnabled, ensureCourseTestStudent } from "./test-student.server";
import { ensureCourseHasTopic, FALLBACK_TOPIC_NAME } from "~/lib/topics/fallback.server";
import { LEARNER_TOPIC_WHERE } from "~/lib/topics/learner-view.server";
import {
  COURSE_PUBLIC_SELECT,
  COURSE_SERVICE_SELECT,
  COURSE_STAFF_SELECT,
  serializeCourseForApi,
} from "./dto.server";
import {
  CreateCourseSchema,
  UpdateCourseSchema,
  CreateCourseTopicSchema,
  UpdateCourseTopicSchema,
  DeleteCourseTopicSchema,
  type CreateCourseInput,
  type CreateCourseTopicInput,
  type UpdateCourseTopicInput,
  type DeleteCourseTopicInput,
} from "./schemas";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { asJsonObject } from "~/lib/json-value";

async function parseCreateCourseBody(
  request: Request,
  opts?: { forceInstructorUserIds?: string[] },
) {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    let body: JsonValue;
    try {
      // SAFETY: `Request#json` resolves to whatever the client sent; naming it
      // `JsonValue` claims only what JSON parsing already guarantees.
      body = (await request.json()) as JsonValue;
    } catch {
      return {
        ok: false as const,
        response: apiError(422, "VALIDATION_ERROR", { body: "invalid JSON" }),
      };
    }
    const bodyFields = asJsonObject(body);
    if (opts?.forceInstructorUserIds?.length && bodyFields) {
      body = { ...bodyFields, instructorUserIds: opts.forceInstructorUserIds };
    }
    const parsed = CreateCourseSchema.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false as const,
        response: validationErrorFromZod(parsed.error),
      };
    }
    return { ok: true as const, data: parsed.data };
  }

  const formData = await request.formData();
  const instructorUserIds = formData
    .getAll("instructorUserIds")
    .map((value) => String(value))
    .filter(Boolean);

  if (instructorUserIds.length === 0) {
    const rawInstructorUserIds = formData.get("instructorUserIds");
    if (!(rawInstructorUserIds instanceof File) && rawInstructorUserIds) {
      try {
        const parsed = JSON.parse(rawInstructorUserIds);
        if (Array.isArray(parsed)) {
          instructorUserIds.push(...parsed.map(String).filter(Boolean));
        } else {
          instructorUserIds.push(rawInstructorUserIds);
        }
      } catch {
        instructorUserIds.push(rawInstructorUserIds);
      }
    }
  }

  if (opts?.forceInstructorUserIds?.length) {
    instructorUserIds.length = 0;
    instructorUserIds.push(...opts.forceInstructorUserIds);
  }

  const data = {
    name: formData.get("name"),
    code: formData.get("code"),
    section: formData.get("section"),
    term: formData.get("term"),
    year: Number(formData.get("year")),
    startDate: formData.get("startDate"),
    endDate: formData.get("endDate") || undefined,
    department: formData.get("department") || undefined,
    description: formData.get("description") || undefined,
    isPublished: formData.get("isPublished") ?? undefined,
    aiInstructions: formData.get("aiInstructions") || "",
    instructorUserIds,
    duplicateResolution: formData.get("duplicateResolution") || undefined,
    restoreCourseId: formData.get("restoreCourseId") || undefined,
  };

  const parsed = CreateCourseSchema.safeParse(data);
  if (!parsed.success) {
    return {
      ok: false as const,
      response: validationErrorFromZod(parsed.error),
    };
  }
  return { ok: true as const, data: parsed.data };
}

// ---------------------------------------------------------------------------
// Per-course RAG settings cache
//
// Avoids a DB round-trip on every findRelevantContent call (one per RAG query).
// TTL defaults to 60 min; tune with COURSE_RAG_SETTINGS_CACHE_TTL_MS.
// Invalidated explicitly on PATCH /api/courses/:id/rag-settings.
// ---------------------------------------------------------------------------

type RagSettingsCacheEntry = {
  value: {
    ragTopK: number | null;
    ragSimilarityThreshold: number | null;
  } | null;
  expiresAt: number;
};

const ragSettingsCache = new Map<string, RagSettingsCacheEntry>();

const COURSE_RAG_SETTINGS_CACHE_TTL_MS = Math.min(
  7_200_000, // 2 h ceiling
  Math.max(5_000, Number(process.env.COURSE_RAG_SETTINGS_CACHE_TTL_MS) || 3_600_000),
);

/** Remove all entries whose TTL has elapsed. */
function pruneRagSettingsCache(): void {
  const now = Date.now();
  for (const [key, entry] of ragSettingsCache) {
    if (entry.expiresAt <= now) ragSettingsCache.delete(key);
  }
}

/** Drop a single course's entry so the next read fetches fresh data from DB. */
export function invalidateCourseRagSettingsCache(courseId: string): void {
  ragSettingsCache.delete(courseId);
}

// ---------------------------------------------------------------------------
// Per-course topic-name cache
//
// Course-scope classification (course-scope-guardrail.ts) loads topic names
// on every browser course-chat turn. Same TTL/invalidation shape as the RAG
// settings cache above to avoid a DB round-trip on that critical path.
// ---------------------------------------------------------------------------

/**
 * Live topic names, both minus the "Uncategorized" fallback: `accepted` is what
 * the chat prompt lists; `suggested` is classifier-only — unreviewed
 * suggestions, plus on a learner read the topics hidden from students (#2002).
 */
export type CourseTopicNames = { accepted: string[]; suggested: string[] };

type CourseTopicNamesCacheEntry = {
  value: CourseTopicNames;
  expiresAt: number;
};

const courseTopicNamesCache = new Map<string, CourseTopicNamesCacheEntry>();

/**
 * Bumped on every invalidation (#2002). A read caches its result only if the
 * course's generation is unchanged since the read began, so a read already in
 * flight when a topic was hidden cannot cache the old list after the
 * invalidation has run.
 */
const courseTopicNamesGeneration = new Map<string, number>();

function pruneCourseTopicNamesCache(): void {
  const now = Date.now();
  for (const [key, entry] of courseTopicNamesCache) {
    if (entry.expiresAt <= now) courseTopicNamesCache.delete(key);
  }
}

/**
 * Drop a single course's cached topic names, staff and learner, so the next
 * read fetches fresh data. Call it after the write has committed.
 */
export function invalidateCourseTopicNamesCache(courseId: string): void {
  courseTopicNamesGeneration.set(courseId, (courseTopicNamesGeneration.get(courseId) ?? 0) + 1);
  courseTopicNamesCache.delete(courseId);
  courseTopicNamesCache.delete(`${courseId}:learner`);
}

/**
 * Cached topic-name lookup for a course. Backed by getCourseTopics so it stays
 * consistent with the deletedAt: null filter used everywhere else. Cached in
 * memory for COURSE_RAG_SETTINGS_CACHE_TTL_MS (reuses the RAG settings TTL —
 * both are low-churn, read-heavy per-course settings) to avoid a DB
 * round-trip on every course-chat turn.
 *
 * Split by review state (#1936): the chat prompt lists only accepted topics,
 * since a small chat model reads that list as course content, while the scope
 * classifier also gets unreviewed suggestions so a course nobody has reviewed
 * yet still has a scope. The "Uncategorized" fallback is in neither.
 *
 * A `learner` read (a student's turn) lists the learner view (#1937), the same
 * set as LEARNER_TOPIC_WHERE: a topic the instructor hid from students (#2002)
 * leaves the prompt's list but stays in the classifier's. A question about it
 * is still about the course; since #2061 retrieval leaves the topic's files
 * out (HIDDEN_TOPIC_WHERE), so chat answers it without them and the name is
 * never shown to the student.
 */
export async function getCourseTopicNamesCached(
  courseId: string,
  learner = false,
): Promise<CourseTopicNames> {
  const cacheKey = learner ? `${courseId}:learner` : courseId;
  pruneCourseTopicNamesCache();

  const now = Date.now();
  const cached = courseTopicNamesCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const generation = courseTopicNamesGeneration.get(courseId) ?? 0;
  const topics = await getCourseTopics(courseId);
  const value: CourseTopicNames = { accepted: [], suggested: [] };
  for (const topic of topics) {
    if (topic.name === FALLBACK_TOPIC_NAME) continue;
    const listed = topic.reviewStatus === "ACCEPTED" && (!learner || topic.visibleToStudents);
    (listed ? value.accepted : value.suggested).push(topic.name);
  }

  if ((courseTopicNamesGeneration.get(courseId) ?? 0) === generation) {
    courseTopicNamesCache.set(cacheKey, {
      value,
      expiresAt: now + COURSE_RAG_SETTINGS_CACHE_TTL_MS,
    });
  }
  return value;
}

// ---------------------------------------------------------------------------
// Course-list search + filter parsing (#1263)
//
// Repeated `status`, `term`, and `department` query params narrow the WHOLE
// accessible dataset before `count`/`skip`/`take`, so a match that sorts past
// page 1 is found instead of being reported absent. Values use the same
// `<term>::<year>` key shape `buildTermFilterGroup` emits in packages/ui.
// ---------------------------------------------------------------------------

/** The two values the Status dimension accepts (mirrors buildStatusFilterGroup). */
const COURSE_STATUS_VALUES = ["published", "draft"] as const;

/** Upper bound on how many values one repeatable filter param may carry. */
const MAX_FILTER_VALUES = 25;

/** Parse a `<term>::<year>` filter key into its parts, or null when malformed. */
function parseTermKey(value: string): { term: string; year: number } | null {
  const parts = value.split("::");
  if (parts.length !== 2) return null;
  const term = parts[0].trim();
  const year = Number(parts[1].trim());
  if (!term || !Number.isInteger(year) || year < 0) return null;
  return { term, year };
}

/** Read a repeatable multi-select param, de-duped and blank-stripped. */
function parseRepeatedValues(searchParams: URLSearchParams, key: string): string[] {
  return [
    ...new Set(
      searchParams
        .getAll(key)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * GET /api/courses — list active courses.
 *
 * Auth:
 *   - Service key (Authorization: Bearer EDUAI_API_KEY): unrestricted — used by AI Tutor
 *     to list importable courses without requiring an admin session.
 *   - User session: scoped to the caller (§5): ADMIN all;
 *     UNIT_ADMIN authorized units; INSTRUCTOR/TA enrolled; STUDENT enrolled + published.
 *
 * Paging (#1041): `page` and `pageSize` are required and the response is the
 * standard `{ data, total, page, pageSize }` envelope. `?ids=` and `?search=`
 * are the lookup surfaces (#1125); `ids` replaces paging rather than combining
 * with it. Access scoping is applied before the selectors, so `ids`/`search`
 * can never widen what a caller may see.
 */
export async function getCourses(request: Request) {
  const searchParams = new URL(request.url).searchParams;

  // Authenticate before parsing: an anonymous caller must see 401, not a 400
  // describing which query params this endpoint wants.
  type SessionUser = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>["user"];
  type Caller = { kind: "serviceKey" } | { kind: "session"; user: SessionUser };

  let caller: Caller;
  if (request.headers.get("Authorization")?.startsWith("Bearer ")) {
    const serviceKeyGuard = await requireServiceKey(request);
    if (serviceKeyGuard) return serviceKeyGuard;
    caller = { kind: "serviceKey" };
  } else {
    const session = await getRequestSession(request);
    if (!session?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" } as const,
      });
    }
    caller = { kind: "session", user: session.user };
  }

  // #1041: `page`/`pageSize` are required; `?ids=` is the unpaged batch-lookup
  // escape hatch for callers resolving a known set of courses (#1125).
  const idsResult = parseIdsParam(searchParams);
  if ("response" in idsResult) return idsResult.response;

  const search = parseSearchParam(searchParams);

  let pagination: Pagination | null = null;
  if (!idsResult.ids) {
    const paginationResult = parsePaginationParams(searchParams);
    if ("response" in paginationResult) return paginationResult.response;
    pagination = paginationResult.pagination;
  }

  const isActiveParam = searchParams.get("isActive");

  // #1263: parse repeatable filter params and validate before any query so a
  // malformed value 400s instead of silently narrowing (or widening) the set.
  const statusValues = parseRepeatedValues(searchParams, "status");
  const termValues = parseRepeatedValues(searchParams, "term");
  const departmentValues = parseRepeatedValues(searchParams, "department");

  if (
    statusValues.length > MAX_FILTER_VALUES ||
    termValues.length > MAX_FILTER_VALUES ||
    departmentValues.length > MAX_FILTER_VALUES
  ) {
    return apiError(400, "FILTER_TOO_MANY", {
      filters: `At most ${MAX_FILTER_VALUES} values per filter`,
    });
  }
  for (const value of statusValues) {
    if (!(COURSE_STATUS_VALUES as readonly string[]).includes(value)) {
      return apiError(400, "FILTER_INVALID", { status: `Unsupported value "${value}"` });
    }
  }
  const termKeys: { term: string; year: number }[] = [];
  for (const value of termValues) {
    const key = parseTermKey(value);
    if (!key) {
      return apiError(400, "FILTER_INVALID", { term: 'Expected "<term>::<year>"' });
    }
    termKeys.push(key);
  }

  /** Narrow an access-scoped filter with the caller's `ids`/`search`/filter selectors. */
  const withSelectors = (base: Prisma.CourseWhereInput): Prisma.CourseWhereInput => {
    const and: Prisma.CourseWhereInput[] = [base];
    if (idsResult.ids) and.push({ id: { in: idsResult.ids } });
    if (isActiveParam !== null) and.push({ isActive: isActiveParam === "true" });
    if (search) {
      and.push({
        OR: [
          { code: { contains: search, mode: "insensitive" } },
          { name: { contains: search, mode: "insensitive" } },
        ],
      });
    }
    // #1263: OR within a group, AND across groups, AND with the auth scope.
    if (statusValues.length > 0) {
      and.push({ OR: statusValues.map((v) => ({ isPublished: v === "published" })) });
    }
    if (termKeys.length > 0) {
      and.push({ OR: termKeys.map(({ term, year }) => ({ term, year })) });
    }
    if (departmentValues.length > 0) {
      and.push({ department: { in: departmentValues } });
    }
    return and.length === 1 ? base : { AND: and };
  };

  // STUDENT accounts can hold a TA enrollment on one course and a STUDENT
  // enrollment on another.  The list itself only needs public metadata for a
  // platform-STUDENT caller; the role-aware detail endpoint provides the
  // staff configuration for an actual TA course.  Other session roles use the
  // staff projection because their course-management list edits AI settings.
  const select =
    caller.kind === "serviceKey"
      ? COURSE_SERVICE_SELECT
      : caller.user.role === "STUDENT"
        ? COURSE_PUBLIC_SELECT
        : COURSE_STAFF_SELECT;

  const listCourses = async (where: Prisma.CourseWhereInput) => {
    if (!pagination) {
      const rows = await prisma.course.findMany({
        where,
        orderBy: { code: "asc" },
        select,
      });
      return { rows, total: rows.length };
    }
    const [total, rows] = await prisma.$transaction([
      prisma.course.count({ where }),
      prisma.course.findMany({
        where,
        orderBy: { code: "asc" },
        skip: pagination.skip,
        take: pagination.take,
        select,
      }),
    ]);
    return { rows, total };
  };

  // Service key path: AI Tutor and other extensions call this with Authorization: Bearer
  if (caller.kind === "serviceKey") {
    const { rows, total } = await listCourses(withSelectors({ deletedAt: null }));
    const data = rows.map((row) => serializeCourseForApi(row, { audience: "service" }));
    return pagination ? paginatedResponse(data, total, pagination) : unpagedResponse(data);
  }

  // §19 forensics opt-in (#315): ADMIN may pass ?includeDeleted=true to surface
  // soft-deleted courses. The flag is a no-op for every non-ADMIN caller.
  const includeDeleted = wantsIncludeDeleted(request, caller.user);

  const { rows: courses, total } = await listCourses(
    withSelectors(await buildCourseListFilter(caller.user, includeDeleted)),
  );

  const enrollmentRows = await prisma.enrollment.findMany({
    where: {
      userId: caller.user.id,
      isActive: true,
      courseId: { in: courses.map((course) => course.id) },
    },
    select: { courseId: true, role: true },
  });
  const roleByCourseId = new Map(enrollmentRows.map((row) => [row.courseId, row.role]));
  // #1841: one batched lookup for the page, so a card can say "3 instructors"
  // rather than naming the single `Course.instructorId`. Bounded by `pageSize`,
  // not by the course count. The list projection is deliberately narrow and
  // omits `instructorId`, so the course heads are resolved inside the helper.
  const instructorsByCourseId = await getCourseInstructors(courses.map((course) => course.id));
  const coursesWithCallerRole = courses.map((course) => {
    const callerEnrollmentRole = roleByCourseId.get(course.id) ?? null;
    // Audience follows the resolved course relationship, not merely the
    // platform role.  A platform INSTRUCTOR/UNIT_ADMIN can still hold a
    // STUDENT enrollment on another course; that row must remain public.
    const audience =
      caller.user.role === "ADMIN" ||
      (caller.user.role === "UNIT_ADMIN" && callerEnrollmentRole !== "STUDENT") ||
      callerEnrollmentRole === "TA" ||
      callerEnrollmentRole === "INSTRUCTOR"
        ? "staff"
        : "student";
    return serializeCourseForApi(course, {
      audience,
      callerEnrollmentRole,
      instructors: instructorsByCourseId.get(course.id) ?? [],
    });
  });

  return pagination
    ? paginatedResponse(coursesWithCallerRole, total, pagination)
    : unpagedResponse(coursesWithCallerRole);
}

/**
 * GET /api/courses/facets — filter option values for the course list (#1263).
 *
 * Returns `{ status: string[], term: string[], department: string[] }`, keyed by
 * the filter-group ids `CourseListView` consumes. Values come from the caller's
 * WHOLE accessible set (reusing `buildCourseListFilter`, never the current
 * page) so a dropdown cannot offer — or leak — metadata from a course the
 * caller cannot see. Scalar-only projection: no full Course rows are fetched.
 */
export async function getCourseFacets(request: Request) {
  const session = await getRequestSession(request);
  if (!session?.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  // Same scope as the list response, so facets can never disagree with (or
  // widen) what `getCourses` would return for this caller.
  const where = await buildCourseListFilter(session.user, false);

  const rows = await prisma.course.findMany({
    where,
    select: { isPublished: true, term: true, year: true, department: true },
  });

  const statuses = new Set<string>();
  const termByKey = new Map<string, { term: string; year: number }>();
  const departments = new Set<string>();

  for (const row of rows) {
    statuses.add(row.isPublished ? "published" : "draft");
    if (row.term && row.year != null) {
      // Key shape must byte-match `buildTermFilterGroup` (`${term}::${year}`).
      const key = `${row.term}::${row.year}`;
      if (!termByKey.has(key)) termByKey.set(key, { term: row.term, year: row.year });
    }
    if (row.department) departments.add(row.department);
  }

  // Most-recent-first terms (mirrors the list's term section order); the client
  // still re-sorts via `optionSortKey`, so this only pins a stable order.
  const term = [...termByKey.values()]
    .sort(compareByTerm)
    .map(({ term: t, year }) => `${t}::${year}`);
  const department = [...departments].sort((a, b) => a.localeCompare(b));

  return jsonResponse(200, {
    status: COURSE_STATUS_VALUES.filter((value) => statuses.has(value)),
    term,
    department,
  });
}

/**
 * POST /api/courses — create a course.
 *
 * Authorized for ADMIN and UNIT_ADMIN (within their authorized units). An
 * INSTRUCTOR may also self-create when the `instructors.canCreateCourses` policy
 * flag is enabled; they are auto-enrolled as the course instructor.
 */
export async function createCourse(request: Request) {
  const session = await getRequestSession(request);
  const role = session?.user?.role ?? "";
  const canCreate =
    (session?.user != null && canCreateCourse(session.user as RbacUser)) ||
    (role === "INSTRUCTOR" && (await getPolicy("instructors.canCreateCourses")));
  if (!session?.user || !canCreate) {
    if (session?.user && role === "INSTRUCTOR") {
      return denyByPolicy({
        request,
        policyKey: "instructors.canCreateCourses",
        user: session.user,
        action: "course.create",
      });
    }
    return apiError(403, "Forbidden");
  }

  const parsedBody = await parseCreateCourseBody(
    request,
    session.user.role === "INSTRUCTOR" ? { forceInstructorUserIds: [session.user.id] } : undefined,
  );
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const result = { success: true as const, data: parsedBody.data };

  // §541: department must be a known discipline. The FK enforces this too, but
  // an explicit check returns a clean 400 instead of a raw constraint error.
  const deptGuard = await assertValidDepartment(result.data.department);
  if (deptGuard) return deptGuard;

  // §5/§19 unit lock: a UNIT_ADMIN can only create courses inside their
  // authorized units — a missing department is never a match.
  if (session.user.role === "UNIT_ADMIN") {
    const units = await getAuthorizedUnits(session.user);
    if (!result.data.department || !units.includes(result.data.department)) {
      return apiError(403, "DEPARTMENT_NOT_AUTHORIZED");
    }
  }

  const instructors = await prisma.user.findMany({
    where: {
      id: { in: result.data.instructorUserIds },
      role: { in: [...INSTRUCTOR_CANDIDATE_ROLES] },
    },
    select: { id: true },
  });

  if (instructors.length !== result.data.instructorUserIds.length) {
    return apiError(422, "INVALID_INSTRUCTOR");
  }

  // SAFETY: same session shape canCreateCourse already accepted above.
  const user = session.user as RbacUser;
  const identity = result.data;
  const live = await prisma.course.findFirst({
    where: liveIdentityWhere(identity),
    select: { name: true },
  });
  if (live) return identityTakenError(identity, live.name);

  if (result.data.duplicateResolution === "restore") {
    return restoreDeletedCourse(user, result.data);
  }

  // #1811: a soft-deleted copy or a near-duplicate needs an explicit answer
  // (restore it, or `duplicateResolution: "create"`) before a new row is inserted.
  if (result.data.duplicateResolution !== "create") {
    const warnings = await findDuplicateWarnings(user, identity, result.data.instructorUserIds);
    if (warnings.deletedMatches.length > 0 || warnings.similarCourses.length > 0) {
      return jsonResponse(409, { error: "COURSE_POSSIBLE_DUPLICATE", ...warnings });
    }
  }

  let course;
  try {
    course = await prisma.$transaction(async (tx) => {
      const created = await tx.course.create({
        data: {
          name: result.data.name,
          code: result.data.code,
          section: result.data.section,
          term: result.data.term,
          year: result.data.year,
          startDate: result.data.startDate,
          endDate: result.data.endDate,
          department: result.data.department,
          description: result.data.description,
          isPublished: result.data.isPublished,
          aiInstructions: result.data.aiInstructions,
          instructorId: result.data.instructorUserIds[0],
        },
      });

      await tx.enrollment.createMany({
        data: result.data.instructorUserIds.map((userId) => ({
          courseId: created.id,
          userId,
          role: "INSTRUCTOR" as const,
          isActive: true,
        })),
      });

      await ensureDefaultBank(created.id, tx);
      if (courseTestStudentsEnabled()) await ensureCourseTestStudent(tx, created.id);

      return created;
    });
  } catch (error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
    return identityTakenOrRethrow(error, identity);
  }

  // #1624: a course must never exist with zero topics — Question Maker requires
  // one to author against. Canvas-imported courses get this from the import
  // path; a hand-created course has no material and so no analysis job, which is
  // exactly the case that was left with nothing.
  await ensureCourseHasTopic(course.id);

  return jsonResponse(201, serializeCourseForApi(course, { audience: "staff", detail: true }));
}

/**
 * #1811: bring a soft-deleted course back in place of creating a second row,
 * keeping its materials and enrollments and applying the submitted details.
 */
async function restoreDeletedCourse(user: RbacUser, data: CreateCourseInput) {
  if (!data.restoreCourseId) {
    return apiError(422, "VALIDATION_ERROR", { restoreCourseId: "Required when restoring" });
  }
  const target = await prisma.course.findFirst({
    where: { id: data.restoreCourseId, ...identityWhere(data), deletedAt: { not: null } },
    select: { id: true, department: true },
  });
  if (!target) return apiError(404, "COURSE_NOT_FOUND");
  if (!(await canRestoreCourse(user, target))) return apiError(403, "Forbidden");
  // §6, as in updateCourse: only ADMIN or the course's own UNIT_ADMIN may move it to another unit.
  const canChangeDepartment =
    user.role === "ADMIN" ||
    (user.role === "UNIT_ADMIN" &&
      target.department != null &&
      (await getAuthorizedUnits(user)).includes(target.department));

  let course;
  try {
    course = await prisma.$transaction(async (tx) => {
      const restored = await tx.course.update({
        where: { id: target.id },
        data: {
          deletedAt: null,
          isActive: true,
          name: data.name,
          startDate: data.startDate,
          endDate: data.endDate,
          department: canChangeDepartment ? data.department : undefined,
          description: data.description,
          // isPublished is left out: the create form never sends it, so the default would unpublish.
          // Empty means "not filled in" on the create form; keep the old instructions.
          aiInstructions: data.aiInstructions || undefined,
          instructorId: data.instructorUserIds[0],
        },
      });
      for (const userId of data.instructorUserIds) {
        await tx.enrollment.upsert({
          where: { courseId_userId: { courseId: target.id, userId } },
          create: { courseId: target.id, userId, role: "INSTRUCTOR", isActive: true },
          update: { role: "INSTRUCTOR", isActive: true },
        });
      }
      await ensureDefaultBank(target.id, tx);
      if (courseTestStudentsEnabled()) await ensureCourseTestStudent(tx, target.id);
      return restored;
    });
  } catch (error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
    return identityTakenOrRethrow(error, data);
  }

  await ensureCourseHasTopic(course.id);
  return jsonResponse(200, serializeCourseForApi(course, { audience: "staff", detail: true }));
}

function pickIdentity(data: Partial<CourseIdentity>): Partial<CourseIdentity> {
  return Object.fromEntries(
    (["code", "section", "year", "term"] as const)
      .filter((key) => data[key] !== undefined)
      .map((key) => [key, data[key]]),
  );
}

function identityTakenError(identity: CourseIdentity, blockingName: string) {
  return apiError(409, "COURSE_IDENTITY_TAKEN", {
    code: `${identity.code} section ${identity.section} (${identity.term} ${identity.year}) is already used by "${blockingName}"`,
  });
}

/**
 * Map a P2002 on the partial identity index to COURSE_IDENTITY_TAKEN. Looks the
 * live row up rather than parsing `error.meta`; a P2002 on another constraint is rethrown.
 */
async function identityTakenOrRethrow(
  error: Prisma.PrismaClientKnownRequestError,
  identity: CourseIdentity,
) {
  const blocking = await prisma.course.findFirst({
    where: liveIdentityWhere(identity),
    select: { name: true },
  });
  if (!blocking) throw error;
  return identityTakenError(identity, blocking.name);
}

/**
 * PATCH /api/courses/:id — update a course. Admits ADMIN, UNIT_ADMIN(D),
 * INSTRUCTOR(C) per §5 (rank >= 2).
 */
export async function updateCourse(request: Request, courseId: string) {
  const session = await getRequestSession(request);
  if (!session?.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  const user = session.user;

  const body = await request.json();
  const result = UpdateCourseSchema.safeParse(body);

  if (!result.success) {
    return validationErrorFromZod(result.error);
  }

  const { course, access } = await resolveCourseAccessGate(user, courseId);

  if (!course) {
    return new Response(JSON.stringify({ error: "COURSE_NOT_FOUND" }), {
      status: 404,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  // TA carve-out (tas.canSetAiInstructions, grant): a TA may PATCH the
  // `aiInstructions` field ONLY, and only when the flag is on. Any other field
  // in the payload — or the flag being off — keeps the existing 403, so the
  // grant cannot be ridden into editing the rest of the course.
  if (access && access.level === "ta") {
    const taCanSetAi = await getPolicy("tas.canSetAiInstructions");
    const keys = Object.keys(result.data);
    const aiInstructionsOnly = keys.length > 0 && keys.every((key) => key === "aiInstructions");
    if (!taCanSetAi || !aiInstructionsOnly) {
      return denyByPolicy({
        request,
        policyKey: "tas.canSetAiInstructions",
        user,
        action: "course.update",
        courseId,
      });
    }
    const updated = await prisma.course.update({
      where: { id: courseId },
      data: {
        aiInstructions: result.data.aiInstructions,
      },
    });
    return new Response(
      JSON.stringify(serializeCourseForApi(updated, { audience: "staff", detail: true })),
      {
        status: 200,
        headers: { "Content-Type": "application/json" } as const,
      },
    );
  }

  if (!access || access.rank < 2) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  // §6: only ADMIN / UNIT_ADMIN may reassign instructors or change department.
  const updateData: Partial<typeof result.data> = { ...result.data };
  if (access.rank < 3) {
    delete (updateData as any).instructorId;
    delete (updateData as any).department;
  }

  // §5: a UNIT_ADMIN cannot move a course to a unit outside their authorized
  // list (nor strip its department, which would orphan it from their scope).
  if (
    access.level === "unit" &&
    "department" in updateData &&
    updateData.department !== course.department
  ) {
    const units = await getAuthorizedUnits(user);
    if (!updateData.department || !units.includes(updateData.department)) {
      return new Response(JSON.stringify({ error: "DEPARTMENT_NOT_AUTHORIZED" }), {
        status: 403,
        headers: { "Content-Type": "application/json" } as const,
      });
    }
  }

  // §541: a department change must target a known discipline (FK-backed).
  if ("department" in updateData && updateData.department) {
    const deptGuard = await assertValidDepartment(updateData.department);
    if (deptGuard) return deptGuard;
  }

  const newInstructorId = (updateData as any).instructorId as string | undefined;
  const instructorChanging =
    newInstructorId !== undefined && newInstructorId !== course.instructorId;

  // Primary assignment upserts the enrollment directly, outside the normal roster writer.
  if (
    instructorChanging &&
    !(await prisma.user.findUnique({
      where: { id: newInstructorId, ...REAL_PARTICIPANT_WHERE },
      select: { id: true },
    }))
  )
    return apiError(422, "INVALID_INSTRUCTOR");

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      if (instructorChanging) {
        // #1840: naming a primary instructor is NOT a move. This used to
        // deactivate the sitting instructor's enrollment first, so the only
        // control the UI offered was a silent demotion — assigning Dr. Mostafa
        // would have stripped Dr. Abdallah. A course may hold any number of
        // active INSTRUCTOR enrollments, so the previous instructor keeps theirs;
        // `Course.instructorId` only records which of them is the course head.
        // Removing an instructor is a separate, explicit action through
        // DELETE /api/courses/:id/enrollments/:enrollmentId, which is where the
        // instructor-floor invariant is enforced.
        await tx.enrollment.upsert({
          where: { courseId_userId: { courseId, userId: newInstructorId! } },
          create: {
            courseId,
            userId: newInstructorId!,
            role: "INSTRUCTOR",
            isActive: true,
          },
          update: { role: "INSTRUCTOR", isActive: true },
        });
      }
      return tx.course.update({
        where: { id: courseId },
        data: updateData,
      });
    });
  } catch (error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
    const current = await prisma.course.findUniqueOrThrow({
      where: { id: courseId },
      select: { code: true, section: true, year: true, term: true },
    });
    return identityTakenOrRethrow(error, { ...current, ...pickIdentity(updateData) });
  }

  return new Response(
    JSON.stringify(serializeCourseForApi(updated, { audience: "staff", detail: true })),
    {
      status: 200,
      headers: { "Content-Type": "application/json" } as const,
    },
  );
}

/**
 * DELETE /api/courses/:id — soft-delete (sets `deletedAt`). Admits ADMIN,
 * UNIT_ADMIN(D), INSTRUCTOR(C) per §5.
 */
export async function deleteCourse(request: Request, courseId: string) {
  const session = await getRequestSession(request);
  if (!session?.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  const { course, access } = await resolveCourseAccessGate(session.user, courseId);

  if (!course) {
    return new Response(JSON.stringify({ error: "COURSE_NOT_FOUND" }), {
      status: 404,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  if (!access || access.rank < 2) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  // Policy gate: INSTRUCTOR delete is conditional; ADMIN/UNIT_ADMIN unaffected
  // by this flag (the service-key/enforceAdminIfApiKey path never reaches here
  // as an instructor).
  if (access.level === "instructor" && !(await getPolicy("instructors.canDeleteCourses"))) {
    return denyByPolicy({
      request,
      policyKey: "instructors.canDeleteCourses",
      user: session.user,
      action: "course.delete",
      courseId,
    });
  }

  // Policy gate: UNIT_ADMIN delete is conditional; ADMIN is always allowed.
  if (access.level === "unit" && !(await getPolicy("unitAdmins.canDeleteCourses"))) {
    return denyByPolicy({
      request,
      policyKey: "unitAdmins.canDeleteCourses",
      user: session.user,
      action: "course.delete",
      courseId,
    });
  }

  await prisma.course.update({
    where: { id: courseId },
    data: { deletedAt: new Date() },
  });

  // Best-effort cascade to extensions (§802) — fire-and-forget so it never blocks
  // the delete response; failures are logged and self-heal via each extension's
  // reconcile job. cascadeDeleteToExtensions never throws (each push is wrapped
  // in try/catch + logSystemError), so there's no unhandled-rejection risk.
  void cascadeDeleteToExtensions(courseId);

  return new Response(null, { status: 204 });
}

/**
 * PATCH /api/courses/:id/publish|unpublish — set published state (§5).
 * Accepts service key (extensions) or user session (ADMIN / UNIT_ADMIN(D) /
 * INSTRUCTOR(C) — rank >= 2, same gate as updateCourse).
 */
export async function setPublishState(request: Request, courseId: string, publish: boolean) {
  // A forwarded user session remains the actor even when a trusted extension
  // also supplies its service key as server provenance. Resolve the session
  // once so bearer presence cannot bypass user access or publish policy.
  const session = await getRequestSession(request);

  // Service-only requests retain trusted extension access. Invalid bearer
  // credentials still fail the guard.
  if (!session?.user && request.headers.get("Authorization")?.startsWith("Bearer ")) {
    const serviceKeyGuard = await requireServiceKey(request);
    if (serviceKeyGuard) return serviceKeyGuard;

    const course = await prisma.course.findFirst({
      where: { id: courseId, deletedAt: null },
      select: { id: true },
    });
    if (!course) {
      return new Response(JSON.stringify({ error: "COURSE_NOT_FOUND" }), {
        status: 404,
        headers: { "Content-Type": "application/json" } as const,
      });
    }

    const updated = await prisma.course.update({
      where: { id: courseId },
      data: { isPublished: publish },
    });
    return new Response(
      JSON.stringify(serializeCourseForApi(updated, { audience: "service", detail: true })),
      {
        status: 200,
        headers: { "Content-Type": "application/json" } as const,
      },
    );
  }

  // User session path (admin UI / direct API access)
  if (!session?.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  const { course, access } = await resolveCourseAccessGate(session.user, courseId);

  if (!course) {
    return new Response(JSON.stringify({ error: "COURSE_NOT_FOUND" }), {
      status: 404,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  if (!access || access.rank < 2) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" } as const,
    });
  }

  // Policy gate: an INSTRUCTOR may publish only when the flag is on; higher
  // ranks (ADMIN / UNIT_ADMIN) are always allowed.
  if (access.level === "instructor" && !(await getPolicy("instructors.canPublishCourses"))) {
    return denyByPolicy({
      request,
      policyKey: "instructors.canPublishCourses",
      user: session.user,
      action: "course.publish",
      courseId,
    });
  }

  const updated = await prisma.course.update({
    where: { id: courseId },
    data: { isPublished: publish },
  });
  return new Response(
    JSON.stringify(serializeCourseForApi(updated, { audience: "staff", detail: true })),
    {
      status: 200,
      headers: { "Content-Type": "application/json" } as const,
    },
  );
}

export async function getCourse(courseId: string, includeDeleted = false) {
  return prisma.course.findFirst({
    // An `undefined` filter is Prisma's "no constraint", so the soft-delete
    // gate is stated on the field rather than hidden behind a spread.
    where: { id: courseId, deletedAt: includeDeleted ? undefined : null },
  });
}

/**
 * Returns the `code`s of courses the given user may select in chat.
 *
 * Admins can access every course; everyone else can access only courses they
 * teach, TA, or are actively enrolled in. Used to validate the persisted
 * `lastCourseCode` on restore so a course the user can no longer access is not
 * brought back (#420 review — scope to the user, not the whole database).
 */
export async function getAccessibleCourseCodes(user: {
  id: string;
  role: UserRole | string | null | undefined;
  authorizedUnits?: string[] | null;
}): Promise<string[]> {
  // Reuse the same scoping as GET /api/courses so UNIT_ADMINs (whose access is
  // unit-based, not enrollment-based) don't lose a saved lastCourseCode on chat
  // restore. Covers admin, unit, instructor, TA, and student access uniformly.
  const where = await buildCourseListFilter(user);
  const courses = await prisma.course.findMany({
    where,
    select: { code: true },
  });
  return courses.map((course) => course.code);
}

/** A course row plus the caller's enrollment role on it, as `listCoursesForUser` returns. */
type CourseWithCallerRole = Prisma.CourseGetPayload<object> & {
  callerEnrollmentRole: Prisma.EnrollmentGetPayload<object>["role"] | null;
};

/**
 * Data-only course listing for in-process server callers (the dashboard loader)
 * that already hold the session user and need the same access-scoped page +
 * `total` GET /api/courses returns, without an HTTP round trip.
 *
 * Mirrors the session path of {@link getCourses}: `buildCourseListFilter` access
 * scoping, an optional `isActive` narrowing, and the per-row caller-enrollment
 * annotation. It deliberately omits the `?ids=`/`?search=`/`includeDeleted`
 * lookup surfaces and the service-key path — those are HTTP-only concerns the
 * dashboard never uses. Pass `countOnly: true` for a `total`-only read: it skips
 * the page fetch and the enrollment annotation entirely and returns `courses: []`.
 */
export async function listCoursesForUser(
  // Same access-scoping input `buildCourseListFilter` takes (a session user
  // satisfies it) — deliberately its loose `RbacUser`, not `rbac/types`'.
  user: Parameters<typeof buildCourseListFilter>[0],
  opts: { page?: number; pageSize?: number; isActive?: boolean; countOnly?: boolean } = {},
) {
  const { page = 1, pageSize = 25, isActive, countOnly = false } = opts;

  const base = await buildCourseListFilter(user);
  const where: Prisma.CourseWhereInput =
    isActive === undefined ? base : { AND: [base, { isActive }] };

  if (countOnly) {
    return { courses: [] as CourseWithCallerRole[], total: await prisma.course.count({ where }) };
  }

  const [total, rows] = await prisma.$transaction([
    prisma.course.count({ where }),
    prisma.course.findMany({
      where,
      orderBy: { code: "asc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  // No rows means no enrollment annotation to build — an `in: []` lookup would
  // round-trip to Postgres only to return nothing.
  if (rows.length === 0) {
    return { courses: rows.map((course) => ({ ...course, callerEnrollmentRole: null })), total };
  }

  const enrollmentRows = await prisma.enrollment.findMany({
    where: {
      userId: user.id,
      isActive: true,
      courseId: { in: rows.map((course) => course.id) },
    },
    select: { courseId: true, role: true },
  });
  const roleByCourseId = new Map(enrollmentRows.map((row) => [row.courseId, row.role]));
  const courses = rows.map((course) => ({
    ...course,
    callerEnrollmentRole: roleByCourseId.get(course.id) ?? null,
  }));

  return { courses, total };
}

/**
 * Returns only the RAG-tuning fields for a course.
 * Both fields are nullable — callers should fall back to global defaults when null.
 *
 * Results are cached in-memory for COURSE_RAG_SETTINGS_CACHE_TTL_MS (default 60 min)
 * to avoid a DB round-trip on every RAG query. Call invalidateCourseRagSettingsCache()
 * after any write to keep the cache consistent.
 */
export async function getCourseRagSettings(courseId: string): Promise<{
  ragTopK: number | null;
  ragSimilarityThreshold: number | null;
} | null> {
  pruneRagSettingsCache();

  const now = Date.now();
  const cached = ragSettingsCache.get(courseId);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const value = await prisma.course.findUnique({
    where: { id: courseId },
    select: { ragTopK: true, ragSimilarityThreshold: true },
  });

  ragSettingsCache.set(courseId, {
    value,
    expiresAt: now + COURSE_RAG_SETTINGS_CACHE_TTL_MS,
  });
  return value;
}

/**
 * How many source materials a topic reports (#1624).
 *
 * Bounded because provenance is a review aid, not a manifest: a reviewer needs
 * to see what a suggestion came from, and an AI-derived topic can cite its whole
 * sampled set. The count below is returned unbounded so the UI can say "and 3
 * more" rather than silently truncating.
 */
export const TOPIC_SOURCE_PROJECTION_LIMIT = 5;

/**
 * The materials a generated topic was derived from, shaped for the review UI.
 *
 * Empty for human-created topics and for the SYSTEM fallback, which have no
 * sources — so this adds nothing to the shape of a pre-#1624 topic.
 */
const topicSourceInclude = {
  sources: {
    // #1937: a deleted file is not where a topic "came from" any more.
    where: { material: { deletedAt: null } },
    take: TOPIC_SOURCE_PROJECTION_LIMIT,
    orderBy: { createdAt: "asc" },
    select: {
      materialId: true,
      material: { select: { title: true } },
    },
  },
  _count: { select: { sources: { where: { material: { deletedAt: null } } } } },
} as const;

type TopicWithSourceRows = {
  sources: { materialId: string; material: { title: string } | null }[];
  _count: { sources: number };
};

/** Flatten Prisma's nested source rows into the `{ materialId, title }` the client reads. */
function withSourceProjection<T extends TopicWithSourceRows>(topic: T) {
  const { sources, _count, ...rest } = topic;
  return {
    ...rest,
    sources: sources.map((source) => ({
      materialId: source.materialId,
      title: source.material?.title ?? null,
    })),
    sourceCount: _count.sources,
  };
}

/**
 * Who a topic read is for (#1937). Staff (and the service-key extensions, which
 * author against topics) see every live topic, suggestions included, because
 * reviewing them is their job. Learners see only what describes the course.
 */
export type TopicAudience = "staff" | "learner";

/**
 * A topic as the topics API serves it. Staff reads carry the source projection
 * (#1624); learner reads never do (#1962), so both fields are optional — the
 * same contract the client's `CourseTopic` type already states.
 */
export type ServedCourseTopic = Prisma.CourseTopicGetPayload<object> & {
  sources?: { materialId: string; title: string | null }[];
  sourceCount?: number;
};

function audienceWhere(audience: TopicAudience): Prisma.CourseTopicWhereInput {
  return audience === "learner" ? LEARNER_TOPIC_WHERE : {};
}

/**
 * Topics for a course, without provenance.
 *
 * Deliberately lean, and kept that way: the hot callers are the agent tools,
 * which want names and nothing else. Joining every topic's source materials
 * onto those reads would buy them a per-topic join and a count they never look
 * at — provenance is a review concern, so the review-facing reads opt into it
 * through the `WithSources` variants below.
 */
export async function getCourseTopics(courseId: string, includeDeleted = false) {
  return prisma.courseTopic.findMany({
    where: { courseId, deletedAt: includeDeleted ? undefined : null },
    orderBy: { name: "asc" },
  });
}

/**
 * Topics for a course, each carrying the bounded source projection (#1624).
 *
 * The learner view carries no projection at all (#1962): a topic's sources are
 * course files, and students never see those.
 */
export async function getCourseTopicsWithSources(
  courseId: string,
  includeDeleted = false,
  audience: TopicAudience = "staff",
): Promise<ServedCourseTopic[]> {
  const where: Prisma.CourseTopicWhereInput = {
    courseId,
    deletedAt: includeDeleted ? undefined : null,
    ...audienceWhere(audience),
  };
  if (audience === "learner") {
    return prisma.courseTopic.findMany({ where, orderBy: { name: "asc" } });
  }
  const topics = await prisma.courseTopic.findMany({
    where,
    orderBy: { name: "asc" },
    include: topicSourceInclude,
  });
  return topics.map(withSourceProjection);
}

export async function getCourseTopic(courseId: string, topicId: string, includeDeleted = false) {
  return prisma.courseTopic.findFirst({
    where: {
      id: topicId,
      courseId,
      deletedAt: includeDeleted ? undefined : null,
    },
  });
}

/** One topic, carrying the bounded source projection (#1624) — none for learners (#1962). */
export async function getCourseTopicWithSources(
  courseId: string,
  topicId: string,
  includeDeleted = false,
  audience: TopicAudience = "staff",
): Promise<ServedCourseTopic | null> {
  const where: Prisma.CourseTopicWhereInput = {
    id: topicId,
    courseId,
    deletedAt: includeDeleted ? undefined : null,
    ...audienceWhere(audience),
  };
  if (audience === "learner") {
    return prisma.courseTopic.findFirst({ where });
  }
  const topic = await prisma.courseTopic.findFirst({ where, include: topicSourceInclude });
  return topic ? withSourceProjection(topic) : null;
}

export async function createCourseTopic(
  courseId: string,
  payload: CreateCourseTopicInput,
  // #294: null on the service-key path (no user); routes treat a null
  // createdBy as "no owner — TA delete not permitted".
  createdBy: string | null = null,
) {
  const parsed = CreateCourseTopicSchema.safeParse(payload);

  if (!parsed.success) {
    return {
      status: "400",
      details: parsed.error.flatten(),
    } as const;
  }

  const course = await prisma.course.findFirst({
    where: { id: courseId, deletedAt: null },
    select: { id: true },
  });
  if (!course) {
    return { status: "404" } as const;
  }

  try {
    const topic = await prisma.courseTopic.create({
      data: {
        courseId,
        name: parsed.data.name.trim(),
        createdBy,
      },
    });

    invalidateCourseTopicNamesCache(courseId);
    return { status: "201", topic } as const;
  } catch (error: any) {
    if (error?.code === "P2002") {
      const existing = await prisma.courseTopic.findFirst({
        where: { courseId, name: parsed.data.name.trim(), deletedAt: null },
        select: { id: true },
      });
      return {
        status: "409",
        existingId: existing?.id ?? null,
      } as const;
    }
    throw error;
  }
}

export async function updateCourseTopic(
  courseId: string,
  topicId: string,
  payload: UpdateCourseTopicInput,
) {
  const parsed = UpdateCourseTopicSchema.safeParse(payload);

  if (!parsed.success) {
    return {
      status: "400",
      details: parsed.error.flatten(),
    } as const;
  }

  const existing = await prisma.courseTopic.findFirst({
    where: { id: topicId, courseId, deletedAt: null },
    select: { id: true },
  });
  if (!existing) {
    return { status: "404" } as const;
  }

  try {
    const topic = await prisma.courseTopic.update({
      where: { id: topicId },
      data: { name: parsed.data.name.trim() },
    });
    invalidateCourseTopicNamesCache(courseId);
    return { status: "200", topic } as const;
  } catch (error: any) {
    if (error?.code === "P2002") {
      const duplicate = await prisma.courseTopic.findFirst({
        where: { courseId, name: parsed.data.name.trim(), deletedAt: null },
        select: { id: true },
      });
      return {
        status: "409",
        existingId: duplicate?.id ?? null,
      } as const;
    }
    throw error;
  }
}

export async function deleteCourseTopic(
  courseId: string,
  payload: DeleteCourseTopicInput,
  deletedBy?: string | null,
) {
  const parsed = DeleteCourseTopicSchema.safeParse(payload);

  if (!parsed.success) {
    return {
      status: "400",
      details: parsed.error.flatten(),
    } as const;
  }

  const { topicId, name } = parsed.data;

  // Resolve the concrete row first so the deleted topic's id and name are
  // available for the audit log regardless of whether the caller passed an id
  // or a name (a soft delete leaves nothing to read back afterwards).
  const target = await prisma.courseTopic.findFirst({
    where: {
      courseId,
      deletedAt: null,
      // Whichever identifier the caller supplied narrows the lookup; the other
      // stays `undefined`, which Prisma reads as "no constraint".
      id: topicId || undefined,
      name: name || undefined,
    },
    select: { id: true, name: true },
  });

  if (!target) {
    return { status: "404" } as const;
  }

  // #1624: a course must never reach zero live topics — Question Maker needs one
  // to author against. Deleting a real topic is fine, because the fallback is
  // recreated underneath (below). Deleting the fallback when it is all that is
  // left is refused outright: a freshly created course holds exactly
  // `Uncategorized` and nothing else, so this is reachable, and the alternative
  // — soft-deleting it and letting `ensureCourseHasTopic` restore the very same
  // row — would report 204 for a delete that achieved nothing.
  if (target.name === FALLBACK_TOPIC_NAME) {
    const otherLiveTopic = await prisma.courseTopic.findFirst({
      where: { courseId, deletedAt: null, id: { not: target.id } },
      select: { id: true },
    });
    if (!otherLiveTopic) {
      return { status: "409", error: "LAST_TOPIC_PROTECTED" } as const;
    }
  }

  await prisma.$transaction([
    prisma.courseTopic.update({
      where: { id: target.id },
      data: { deletedAt: new Date(), deletedBy: deletedBy || null },
    }),
    prisma.$executeRaw`
      UPDATE "question_banks"
      SET "topicIds" = array_remove("topicIds", ${target.id}), "updatedAt" = NOW()
      WHERE "courseId" = ${courseId} AND ${target.id} = ANY("topicIds")
    `,
  ]);

  // Deleting a real topic may have emptied the course; the fallback comes back
  // underneath so authoring is never blocked. Not called for the fallback
  // itself: it only gets here with another live topic present, and recreating
  // it would undo the instructor's deliberate removal of an unused row.
  if (target.name !== FALLBACK_TOPIC_NAME) {
    await ensureCourseHasTopic(courseId);
  }

  invalidateCourseTopicNamesCache(courseId);
  return { status: "204", topic: target } as const;
}
