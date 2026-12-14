/**
 * @file Admin-only endpoints: user/course inventory, manual enrollment ops,
 *       EduAI API key management, AI model policy, and EduAI enrollment resync.
 *
 * Responsibility: Backstage controls for the admin console — everything that
 *   isn't owned by an instructor or student in their normal flow.
 * Callers: Mounted under `/api`; consumed by the React `app/admin.tsx` page.
 *   The session middleware already restricts ADMIN users to `/api/me` and
 *   `/api/admin/*`, so these handlers don't double-check role beyond `requireRole`.
 * Gotchas:
 *   - User roles are owned by EduAI, NOT this DB. The role-update endpoint is
 *     intentionally a 410 GONE so a future maintainer doesn't try to "fix" it
 *     by writing to local user rows — that would silently diverge from EduAI.
 *   - Manual enrollment endpoints work for any course, but the dedicated
 *     `sync-enrollments` only accepts EduAI-imported courses.
 *   - `GET /admin/courses/:courseId/enrollments` auto-syncs the local mirror
 *     from Core before reading it (#1065) — same throttled sync-before-read
 *     pattern as `routes/topics.js` for #1031. The manual POST
 *     `sync-enrollments` below is now dead code kept for API compatibility,
 *     same treatment as the old `POST .../topics/sync`.
 *   - System settings (`EDUAI_API_KEY`, `AI_MODEL_POLICY`) live in the
 *     `SystemSetting` key/value table, not env vars — admin updates take
 *     effect immediately for subsequent requests.
 * Related: services/systemSettings.js, services/aiModelPolicy.js,
 *   services/enrollmentSync.js, services/eduaiAuth.js, middleware/auth.js
 */

import express from "express";
import { prisma } from "../config/database.js";
import { requireRole, isCourseAdmin } from "../middleware/auth.js";
import { gateCourseById } from "../middleware/liveCoursePrincipal.js";
import {
  SYSTEM_SETTING_KEYS,
  clearSystemSetting,
  getEduAiApiKeyStatus,
  setSystemSetting,
} from "../services/systemSettings.js";
import { SecretEncryptionUnavailableError } from "../utils/encryption.js";
import { getAiModelPolicyState, setAiModelPolicy } from "../services/aiModelPolicy.js";
import { loadAdminDashboard } from "../services/adminDashboard.js";
import { mapCoreAdminUser, mapCourseOffering } from "../utils/mappers.js";
import { parsePaginationParams, paginated, PaginationError } from "../utils/pagination.js";
import { getEduAiCookieForRequest } from "../services/eduaiAuth.js";
import { logSafeError, sendSafeError } from "../utils/safeErrors.js";
import { indexCoreCoursesById, resolveCoreCourseCatalog } from "../services/courseResolver.js";
import {
  AUTO_SYNC_TIMEOUT_MS,
  AUTO_SYNC_TTL_MS,
  syncCourseEnrollments,
} from "../services/enrollmentSync.js";
import { ensureOfferingAnchors } from "../services/importTaughtCoursesService.js";
import {
  CORE_PAGE_SIZE,
  createCoreEnrollment,
  deleteCoreEnrollment,
  listCoreAdminUsers,
  listEduAiCourseEnrollmentsServiceKey,
  patchCoreEnrollmentRole,
} from "../services/eduaiClient.js";

const router = express.Router();

// Enrollment management is course-scoped even though it lives in the admin
// router. Reuse the shared live principal result across every nested endpoint.
router.use("/admin/courses/:courseId", gateCourseById());

router.get("/admin/users", requireRole("ADMIN"), async (req, res) => {
  try {
    // #1041: Core requires paging here, so this route pages too rather than
    // proxying a full table. Paging params pass straight through.
    const cookie = req.headers.cookie ?? "";
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 25;
    const envelope = await listCoreAdminUsers(cookie, {
      page,
      pageSize,
      // An absent filter stays undefined; the client only appends the ones it
      // actually received.
      search: req.query.search ? String(req.query.search) : undefined,
      role: req.query.role ? String(req.query.role) : undefined,
    });
    const rows = Array.isArray(envelope?.data) ? envelope.data : [];
    res.json({
      data: rows.map(mapCoreAdminUser),
      total: envelope?.total ?? rows.length,
      page: envelope?.page ?? page,
      pageSize: envelope?.pageSize ?? pageSize,
      // Platform-wide counts from Core (#1041) — the dashboard's role breakdown
      // used to be derived by counting a full user list.
      stats: envelope?.stats ?? { total: 0, active: 0, byRole: {} },
    });
  } catch (e) {
    const status = typeof e?.status === "number" ? e.status : 500;
    logSafeError("[admin] Core user list failed", e);
    sendSafeError(res, e, "Unable to load users", { status });
  }
});

/**
 * PATCH /admin/users/:userId/role — DEPRECATED, returns 410 GONE.
 *
 * Why: roles are sourced from EduAI; writing them locally would silently
 * diverge on the next sync. Endpoint is kept (rather than deleted) so the
 * frontend gets an explicit signal instead of a 404. Do not "fix" by editing
 * the local DB — change the user's role in EduAI instead.
 */
router.patch("/admin/users/:userId/role", requireRole("ADMIN"), async (req, res) => {
  return res.status(410).json({ error: "Roles are managed in EduAI" });
});

router.get("/admin/courses", requireRole("ADMIN"), async (req, res) => {
  try {
    // #1043: unbounded admin list — require explicit paging (Group A contract).
    const pageParams = parsePaginationParams(req);

    // Unified contract (#1072): fields come from ONE service-key catalog
    // fetch, joined against the local anchors — same read-through shape as
    // `GET /courses`'s ADMIN branch. No cookie-scoped call: nothing here
    // consumes `callerEnrollmentRole`.
    const { courses: catalogCourses, coreUnavailable } = await resolveCoreCourseCatalog();
    const coreCoursesById = indexCoreCoursesById(catalogCourses);
    if (coreUnavailable) {
      res.set("X-Core-Status", "unavailable");
    }
    // Create-on-open (#1072 step 3 / #1074): materialize an anchor for every
    // Core course before listing, so this shows Core's full catalog rather
    // than whatever happened to already have a local row. Anchor creation
    // stays full-set (bounded by the Core catalog); only the response paginates.
    if (!coreUnavailable && catalogCourses.length > 0) {
      await ensureOfferingAnchors(catalogCourses.map((c) => c.id));
    }
    const [total, courses] = await prisma.$transaction([
      prisma.courseOffering.count(),
      prisma.courseOffering.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: pageParams.skip,
        take: pageParams.take,
      }),
    ]);
    res.json(
      paginated(
        courses.map((c) => mapCourseOffering(c, coreCoursesById.get(c.coreOfferingId))),
        total,
        pageParams,
      ),
    );
  } catch (e) {
    if (e instanceof PaginationError) {
      return res.status(e.status).json({ error: e.message, code: e.code });
    }
    sendSafeError(res, e, "Internal server error");
  }
});

/**
 * GET /admin/courses/:courseId/enrollments — list enrolled + addable students.
 *
 * Auth: ADMIN.
 * Returns: `{ courseId, enrolledStudents, availableStudents, availableStudentsPage }`.
 *
 * Why: bundles both lists in one response so the admin enrollment editor can
 * render add/remove pickers without a second roundtrip; `availableStudents`
 * excludes anyone already enrolled. Auto-syncs the local `CourseEnrollment`
 * mirror from Core before reading it (#1065, same sync-before-read pattern as
 * `GET /courses/:courseId/topics` for #1031) — this read path previously
 * served the local mirror directly with no sync, so it could show a student
 * Core had already removed. Throttled to `AUTO_SYNC_TTL_MS` and bounded to
 * `AUTO_SYNC_TIMEOUT_MS`; a failed or timed-out sync falls back to the local
 * mirror rather than failing the request.
 *
 * `availableStudents` is a page of Core's STUDENT list, driven by `?search=`,
 * `?page=`, and `?pageSize=` (#1041). Before pagination the picker read Core's
 * whole user table and filtered client-side, so it must stay reachable past the
 * first page — the caller narrows with `search` or walks `page`, and
 * `availableStudentsPage.total` says how many students matched.
 */
router.get(
  "/admin/courses/:courseId/enrollments",
  requireRole(["ADMIN", "UNIT_ADMIN", "INSTRUCTOR"]),
  async (req, res) => {
    const authUser = req.user;
    const courseId = Number(req.params.courseId);
    if (!Number.isFinite(courseId)) {
      return res.status(400).json({ error: "Invalid course id" });
    }

    const studentSearch = (req.query.search ?? "").toString().trim() || undefined;
    const requestedPage = Number.parseInt(req.query.page, 10);
    const studentPage = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const requestedPageSize = Number.parseInt(req.query.pageSize, 10);
    const studentPageSize =
      Number.isFinite(requestedPageSize) && requestedPageSize > 0
        ? Math.min(requestedPageSize, CORE_PAGE_SIZE)
        : CORE_PAGE_SIZE;

    try {
      const course = await prisma.courseOffering.findUnique({
        where: { id: courseId },
        include: {
          instructors: { select: { userId: true } },
        },
      });

      if (!course) {
        return res.status(404).json({ error: "Course not found" });
      }

      if (!(await isCourseAdmin(authUser, course))) {
        return res.status(403).json({ error: "Not authorized for this course" });
      }

      if (course.coreOfferingId) {
        try {
          await syncCourseEnrollments(courseId, {
            course,
            ttlMs: AUTO_SYNC_TTL_MS,
            signal: AbortSignal.timeout(AUTO_SYNC_TIMEOUT_MS),
          });
        } catch (e) {
          const phase = e?.phase === "write" ? "local write" : "Core fetch";
          logSafeError(`[admin] Enrollment auto-sync (${phase}) failed; serving local mirror`, e);
        }
      }

      const enrollments = await prisma.courseEnrollment.findMany({
        where: { courseOfferingId: courseId },
      });

      // Fetch real names/emails from Core users (primary) and course enrollments (secondary).
      let coreEnrollmentMap = new Map();
      if (course.coreOfferingId) {
        try {
          const coreEnrollments = await listEduAiCourseEnrollmentsServiceKey(
            course.coreOfferingId,
            {
              signal: AbortSignal.timeout(AUTO_SYNC_TIMEOUT_MS),
            },
          );
          for (const e of coreEnrollments) {
            coreEnrollmentMap.set(e.studentId, { name: e.studentName, email: e.studentEmail });
          }
        } catch (err) {
          logSafeError("[admin] Could not fetch Core enrollment names for course", err);
        }
      }

      const enrolledUserIds = new Set(enrollments.map((e) => e.userId));
      let coreUserMap = new Map();
      let availableStudents = [];
      let availableStudentsPage = { total: 0, page: studentPage, pageSize: studentPageSize };

      try {
        const cookie = req.headers.cookie ?? "";
        // #1041/#1125: two targeted reads instead of one full-table fetch —
        // an `?ids=` lookup for the enrolled users' display names, and a
        // searchable, role-scoped page for the "add a student" picker.
        const enrolledIds = [...enrolledUserIds];
        const [enrolledEnvelope, studentEnvelope] = await Promise.all([
          listCoreAdminUsers(cookie, {
            ids: enrolledIds,
            signal: AbortSignal.timeout(AUTO_SYNC_TIMEOUT_MS),
          }),
          listCoreAdminUsers(cookie, {
            role: "STUDENT",
            search: studentSearch,
            page: studentPage,
            pageSize: studentPageSize,
            signal: AbortSignal.timeout(AUTO_SYNC_TIMEOUT_MS),
          }),
        ]);
        for (const user of (enrolledEnvelope?.data ?? []).map(mapCoreAdminUser)) {
          coreUserMap.set(user.id, { name: user.name, email: user.email });
        }
        availableStudents = (studentEnvelope?.data ?? [])
          .map(mapCoreAdminUser)
          .filter((user) => !enrolledUserIds.has(user.id))
          .toSorted((a, b) => a.name.localeCompare(b.name));
        // `total` counts Core's STUDENT matches before the already-enrolled
        // filter above, so the caller can tell "no more pages" from "this page
        // was all enrolled already".
        availableStudentsPage = {
          total: studentEnvelope?.total ?? availableStudents.length,
          page: studentEnvelope?.page ?? studentPage,
          pageSize: studentEnvelope?.pageSize ?? studentPageSize,
        };
      } catch (err) {
        logSafeError("[admin] Could not fetch Core users for enrollment display", err);
      }

      res.json({
        courseId,
        enrolledStudents: enrollments
          .toSorted((a, b) => a.userId.localeCompare(b.userId))
          .map((e) => {
            const userInfo = coreUserMap.get(e.userId) ?? coreEnrollmentMap.get(e.userId);
            const displayName = userInfo?.name?.trim() || e.userId;
            return {
              id: e.userId,
              name: displayName,
              email: userInfo?.email ?? "",
              role: e.role,
              createdAt: e.createdAt,
            };
          }),
        availableStudents,
        availableStudentsPage,
      });
    } catch (e) {
      sendSafeError(res, e, "Internal server error");
    }
  },
);

/**
 * POST /admin/courses/:courseId/enrollments — enroll a student in a course.
 *
 * Auth: ADMIN. Target user must have role STUDENT.
 * Side effects: idempotent upsert into CourseEnrollment.
 *
 * Why: idempotent so accidental double-clicks in the admin UI don't error.
 */
router.post(
  "/admin/courses/:courseId/enrollments",
  requireRole(["ADMIN", "UNIT_ADMIN", "INSTRUCTOR"]),
  async (req, res) => {
    const authUser = req.user;
    const courseId = Number(req.params.courseId);
    const userId =
      typeof req.body?.userId === "string" && req.body.userId.trim().length > 0
        ? req.body.userId.trim()
        : null;
    const rawRole = req.body?.role;
    const enrollmentRole = rawRole === "TA" || rawRole === "STUDENT" ? rawRole : "STUDENT";

    if (!Number.isFinite(courseId)) {
      return res.status(400).json({ error: "Invalid course id" });
    }

    if (!userId) {
      return res.status(400).json({ error: "Invalid user id" });
    }

    try {
      const course = await prisma.courseOffering.findUnique({
        where: { id: courseId },
        include: { instructors: { select: { userId: true } } },
      });

      if (!course) {
        return res.status(404).json({ error: "Course not found" });
      }

      if (!(await isCourseAdmin(authUser, course))) {
        return res.status(403).json({ error: "Not authorized for this course" });
      }

      // Write through to Core first, mirroring DELETE below (#812). A local-only
      // row would grant course access Core's audit trail never recorded — and
      // PATCH .../role refuses to manage an enrolment Core has never heard of,
      // so the admin could create something they then could not change.
      if (course.coreOfferingId) {
        await createCoreEnrollment(
          course.coreOfferingId,
          userId,
          enrollmentRole,
          getEduAiCookieForRequest(req),
        );
      }

      await prisma.courseEnrollment.upsert({
        where: {
          courseOfferingId_userId: {
            courseOfferingId: courseId,
            userId,
          },
        },
        update: { role: enrollmentRole },
        create: {
          courseOfferingId: courseId,
          userId,
          role: enrollmentRole,
        },
      });

      res.status(201).json({ ok: true });
    } catch (e) {
      // Core's refusal is the useful signal (e.g. it rejects an unknown user), so
      // pass its status through — same as the DELETE path below. The body stays
      // generic; `sendSafeError` never serializes the thrown value.
      const status = Number.isInteger(e?.status) ? e.status : 500;
      sendSafeError(res, e, "Internal server error", { status });
    }
  },
);

router.delete(
  "/admin/courses/:courseId/enrollments/:userId",
  requireRole(["ADMIN", "UNIT_ADMIN", "INSTRUCTOR"]),
  async (req, res) => {
    const authUser = req.user;
    const courseId = Number(req.params.courseId);
    const userId = typeof req.params.userId === "string" ? req.params.userId.trim() : "";

    if (!Number.isFinite(courseId)) {
      return res.status(400).json({ error: "Invalid course id" });
    }

    if (!userId) {
      return res.status(400).json({ error: "Invalid user id" });
    }

    try {
      const course = await prisma.courseOffering.findUnique({
        where: { id: courseId },
        include: { instructors: { select: { userId: true } } },
      });

      if (!course) {
        return res.status(404).json({ error: "Course not found" });
      }

      if (!(await isCourseAdmin(authUser, course))) {
        return res.status(403).json({ error: "Not authorized for this course" });
      }

      // Write through to Core first, so a later sync doesn't re-import the student (#812).
      if (course.coreOfferingId) {
        const coreEnrollments = await listEduAiCourseEnrollmentsServiceKey(course.coreOfferingId);
        const coreEnrollment = coreEnrollments.find((e) => e.studentId === userId);
        if (!coreEnrollment) {
          return res.status(404).json({ error: "Enrollment not found in Core" });
        }
        const cookie = getEduAiCookieForRequest(req);
        await deleteCoreEnrollment(course.coreOfferingId, coreEnrollment.id, cookie);
      }

      await prisma.courseEnrollment.deleteMany({
        where: {
          courseOfferingId: courseId,
          userId,
        },
      });

      res.json({ ok: true });
    } catch (e) {
      const status = Number.isInteger(e?.status) ? e.status : 500;
      sendSafeError(res, e, "Internal server error", { status });
    }
  },
);

/**
 * PATCH /admin/courses/:courseId/enrollments/:userId/role — assign or remove TA role.
 *
 * Auth: ADMIN, UNIT_ADMIN (department-scoped), or INSTRUCTOR (course-scoped).
 * Body: `{ role: 'STUDENT' | 'TA' }`.
 * Side effects: updates the enrollment role in place.
 *
 * Why: dedicated endpoint so TA assignment doesn't require a delete+re-enroll
 * cycle that would lose audit history on the enrollment row.
 */
router.patch(
  "/admin/courses/:courseId/enrollments/:userId/role",
  requireRole(["ADMIN", "UNIT_ADMIN", "INSTRUCTOR"]),
  async (req, res) => {
    const authUser = req.user;
    const courseId = Number(req.params.courseId);
    const userId = typeof req.params.userId === "string" ? req.params.userId.trim() : "";
    const rawRole = req.body?.role;

    if (!Number.isFinite(courseId)) {
      return res.status(400).json({ error: "Invalid course id" });
    }

    if (!userId) {
      return res.status(400).json({ error: "Invalid user id" });
    }

    if (rawRole !== "STUDENT" && rawRole !== "TA") {
      return res.status(400).json({ error: "role must be STUDENT or TA" });
    }

    try {
      const course = await prisma.courseOffering.findUnique({
        where: { id: courseId },
        include: { instructors: { select: { userId: true } } },
      });

      if (!course) {
        return res.status(404).json({ error: "Course not found" });
      }

      if (!(await isCourseAdmin(authUser, course))) {
        return res.status(403).json({ error: "Not authorized for this course" });
      }

      const enrollment = await prisma.courseEnrollment.findUnique({
        where: { courseOfferingId_userId: { courseOfferingId: courseId, userId } },
      });

      if (!enrollment) {
        return res.status(404).json({ error: "Enrollment not found" });
      }

      let coreRollback = null;
      if (course.coreOfferingId) {
        const coreEnrollments = await listEduAiCourseEnrollmentsServiceKey(course.coreOfferingId);
        const coreEnrollment = coreEnrollments.find((e) => e.studentId === userId);
        if (!coreEnrollment) {
          return res.status(404).json({ error: "Enrollment not found in Core" });
        }
        const cookie = getEduAiCookieForRequest(req);
        await patchCoreEnrollmentRole(course.coreOfferingId, coreEnrollment.id, rawRole, cookie);
        coreRollback = () =>
          patchCoreEnrollmentRole(
            course.coreOfferingId,
            coreEnrollment.id,
            enrollment.role,
            cookie,
          ).catch(() => {});
      }

      try {
        const updated = await prisma.courseEnrollment.update({
          where: { courseOfferingId_userId: { courseOfferingId: courseId, userId } },
          data: { role: rawRole },
        });
        res.json({ ok: true, role: updated.role });
      } catch (dbErr) {
        coreRollback?.();
        throw dbErr;
      }
    } catch (e) {
      const status = Number.isInteger(e?.status) ? e.status : 500;
      sendSafeError(res, e, "Internal server error", { status });
    }
  },
);

/**
 * GET /admin/dashboard — the ADMIN dashboard's AI Tutor rollup: content and
 * tutoring totals, "Needs your attention" counts, AI tutor health and weekly
 * tutoring sessions. Course and bug-report counts stay on /me/dashboard-stats.
 *
 * Auth: ADMIN.
 */
router.get("/admin/dashboard", requireRole("ADMIN"), async (_req, res) => {
  try {
    res.json(await loadAdminDashboard());
  } catch (e) {
    sendSafeError(res, e, "Internal server error");
  }
});

router.get("/admin/settings/eduai-api-key", requireRole("ADMIN"), async (req, res) => {
  try {
    const status = await getEduAiApiKeyStatus();
    res.json(status);
  } catch (e) {
    sendSafeError(res, e, "Internal server error");
  }
});

/**
 * PUT /admin/settings/eduai-api-key — store/replace the EduAI API key.
 *
 * Auth: ADMIN.
 * Side effects: writes the key into SystemSetting('EDUAI_API_KEY'); subsequent
 *   session-cookie EduAI calls will use the new key.
 *
 * Why: stored in DB rather than env so admins can rotate without redeploying.
 */
router.put("/admin/settings/eduai-api-key", requireRole("ADMIN"), async (req, res) => {
  const apiKey = req.body?.apiKey;
  if (typeof apiKey !== "string") {
    return res.status(400).json({ error: "apiKey must be a string" });
  }

  const trimmed = apiKey.trim();
  if (!trimmed) {
    return res.status(400).json({ error: "apiKey cannot be empty" });
  }

  try {
    await setSystemSetting(SYSTEM_SETTING_KEYS.EDUAI_API_KEY, trimmed);
    const status = await getEduAiApiKeyStatus();
    res.json(status);
  } catch (e) {
    if (e instanceof SecretEncryptionUnavailableError) {
      // Fail closed: the deployment refuses to persist the key in plaintext.
      logSafeError("eduai-api-key write refused (no ENCRYPTION_KEY)", e);
      return res.status(503).json({
        error: "Secret storage is not configured. Set ENCRYPTION_KEY to store the EduAI API key.",
      });
    }
    sendSafeError(res, e, "Internal server error");
  }
});

router.delete("/admin/settings/eduai-api-key", requireRole("ADMIN"), async (req, res) => {
  try {
    await clearSystemSetting(SYSTEM_SETTING_KEYS.EDUAI_API_KEY);
    const status = await getEduAiApiKeyStatus();
    res.json(status);
  } catch (e) {
    sendSafeError(res, e, "Internal server error");
  }
});

router.get("/admin/settings/ai-model-policy", requireRole("ADMIN"), async (_req, res) => {
  try {
    const state = await getAiModelPolicyState();
    res.json(state);
  } catch (e) {
    sendSafeError(res, e, "Internal server error");
  }
});

/**
 * PUT /admin/settings/ai-model-policy — replace the active AI model policy.
 *
 * Auth: ADMIN.
 * Side effects: persists policy in SystemSetting('AI_MODEL_POLICY'); affects
 *   which models students can pick and the supervisor/dual-loop behavior on
 *   subsequent AI chat requests.
 *
 * Why: validation errors thrown from the service include the words "must" or
 * "At least one" — those are mapped to 400 here so the admin form can surface
 * field-level errors instead of generic 500s.
 */
router.put("/admin/settings/ai-model-policy", requireRole("ADMIN"), async (req, res) => {
  try {
    const state = await setAiModelPolicy(req.body || {});
    res.json(state);
  } catch (e) {
    const status = Number.isInteger(e?.status)
      ? e.status
      : e?.message?.includes("must") || e?.message?.includes("At least one")
        ? 400
        : 500;
    logSafeError("[admin] AI model policy update failed", e);
    sendSafeError(res, e, status === 400 ? "Invalid AI model policy" : "Internal server error", {
      status,
    });
  }
});

/**
 * GET /admin/ai-traces — recent AiInteractionTrace rows for oversight.
 *
 * Auth: UNIT_ADMIN (scoped to `authorizedUnits` via the Core course's live
 *   `department`), ADMIN (unscoped).
 * Query params: `unit` (department filter — for UNIT_ADMIN it must be one of
 *   their authorized units), `courseId` (numeric CourseOffering id), `limit`
 *   (default 50, max 200).
 *
 * Why: `AiInteractionTrace.userId` has no local FK (User is owned by Core), so
 * display names are resolved the same way `/admin/courses/:courseId/enrollments`
 * already does — via `listCoreAdminUsers` and an id->name map — rather than a
 * Prisma include that can't exist. `department` and `courseTitle` are
 * Core-owned too (#1072 step 4, no local column): both are resolved by
 * joining one batched `GET /api/courses` fetch against the local anchor rows
 * by `coreOfferingId`, same pattern as `routes/courses.js`. Fail-soft: a
 * Core outage degrades UNIT_ADMIN's department scope to empty (never a hard
 * error or an unscoped leak).
 */
router.get("/admin/ai-traces", requireRole(["UNIT_ADMIN", "ADMIN"]), async (req, res) => {
  const authUser = req.user;
  const { unit } = req.query;

  let numericCourseId = null;
  if (req.query.courseId !== undefined) {
    numericCourseId = Number(req.query.courseId);
    if (!Number.isFinite(numericCourseId)) {
      return res.status(400).json({ error: "courseId must be a number" });
    }
  }

  const rawLimit = Number(req.query.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 50;

  try {
    // Unified contract (#1072): department/courseTitle are fields — one
    // service-key catalog fetch, no cookie-scoped call.
    const { courses: catalogCourses, coreUnavailable } = await resolveCoreCourseCatalog();
    const coreCoursesById = indexCoreCoursesById(catalogCourses);
    if (coreUnavailable) {
      res.set("X-Core-Status", "unavailable");
    }

    const courseOfferingWhere = {};

    if (authUser.role === "UNIT_ADMIN") {
      const units = Array.isArray(authUser.authorizedUnits) ? authUser.authorizedUnits : [];
      if (units.length === 0) {
        return res.json([]);
      }
      if (unit) {
        if (!units.includes(unit)) {
          return res.status(403).json({ error: "Not authorized for this unit" });
        }
        const deptCoreIds = catalogCourses.filter((c) => c?.department === unit).map((c) => c.id);
        courseOfferingWhere.coreOfferingId = { in: deptCoreIds };
      } else {
        const deptCoreIds = catalogCourses
          .filter((c) => c?.department && units.includes(c.department))
          .map((c) => c.id);
        courseOfferingWhere.coreOfferingId = { in: deptCoreIds };
      }
    } else if (unit) {
      // ADMIN scoping by unit is optional filtering, not an authorization boundary.
      const deptCoreIds = catalogCourses.filter((c) => c?.department === unit).map((c) => c.id);
      courseOfferingWhere.coreOfferingId = { in: deptCoreIds };
    }

    if (numericCourseId !== null) {
      courseOfferingWhere.id = numericCourseId;
    }

    const traces = await prisma.aiInteractionTrace.findMany({
      where: {
        isPreview: false,
        activity: {
          lesson: { module: { courseOffering: courseOfferingWhere } },
        },
      },
      include: {
        activity: {
          select: {
            id: true,
            title: true,
            lesson: {
              select: {
                module: {
                  select: {
                    courseOfferingId: true,
                    courseOffering: { select: { coreOfferingId: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    let userNameMap = new Map();
    try {
      const cookie = req.headers.cookie ?? "";
      // #1125: resolve only the users these traces reference. Fetching the whole
      // table to build this map would mean page-looping it under #1041.
      const traceUserIds = [...new Set(traces.map((t) => t.userId).filter(Boolean))];
      const envelope = await listCoreAdminUsers(cookie, { ids: traceUserIds });
      for (const u of envelope?.data ?? []) {
        userNameMap.set(u.id, u.name ?? "");
      }
    } catch (err) {
      logSafeError("[admin] Could not fetch Core users for ai-traces", err);
    }

    const result = traces.map((t) => ({
      id: t.id,
      mode: t.mode,
      knowledgeLevel: t.knowledgeLevel,
      tutorModelId: t.tutorModelId,
      supervisorModelId: t.supervisorModelId,
      iterationCount: t.iterationCount,
      finalOutcome: t.finalOutcome,
      createdAt: t.createdAt,
      user: { id: t.userId, name: userNameMap.get(t.userId) ?? null },
      activity: { id: t.activity.id, title: t.activity.title },
      courseId: t.activity.lesson.module.courseOfferingId,
      courseTitle:
        coreCoursesById.get(t.activity.lesson.module.courseOffering?.coreOfferingId)?.name ?? null,
    }));

    res.json(result);
  } catch (e) {
    sendSafeError(res, e, "Internal server error");
  }
});

/**
 * POST /admin/courses/:courseId/sync-enrollments — force-refresh enrollments from Core.
 *
 * Deprecated (#1065): `GET /admin/courses/:courseId/enrollments` now
 * auto-syncs on every read, and the admin enrollments tab that called this
 * has zero remaining callers. Kept unreachable-from-UI for API compatibility,
 * same treatment as `POST /courses/:courseId/topics/sync` (#1031).
 */
router.post("/admin/courses/:courseId/sync-enrollments", requireRole("ADMIN"), async (req, res) => {
  const courseId = Number(req.params.courseId);
  if (!Number.isFinite(courseId)) {
    return res.status(400).json({ error: "Invalid course id" });
  }

  try {
    const course = await prisma.courseOffering.findUnique({ where: { id: courseId } });
    if (!course) {
      return res.status(404).json({ error: "Course not found" });
    }

    if (!course.coreOfferingId) {
      return res.status(400).json({ error: "Course is not imported from EduAI" });
    }

    const result = await syncCourseEnrollments(courseId, { course });
    res.json(result);
  } catch (error) {
    logSafeError("[eduai] Manual enrollment sync failed", error);
    const status = Number.isInteger(error?.status) ? error.status : 500;
    sendSafeError(res, error, "Enrollment sync failed", { status });
  }
});

export default router;
