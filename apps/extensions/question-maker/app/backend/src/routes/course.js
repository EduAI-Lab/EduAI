/**
 * Router for course and topic CRUD. Read/update/delete are gated per-course via
 * requireCourseAccess (rbac-matrix §3/§5), which resolves the caller's access from
 * Core enrollment/unit data — so ADMIN, UNIT_ADMIN (in-unit) and enrolled instructor
 * peers reach a course, not just its original owner.
 */
import express from "express";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "../config/database.js";
import { authenticateToken } from "../middleware/auth.js";
import { requireCourseAccess, resolveCourseAccessWithCourse } from "../middleware/courseAccess.js";
import {
  pushTopicToCore,
  isCoreCourseInScopedList,
  getCourseEnrollmentsFromCore,
} from "../services/coreApiService.js";
import { listCoursesPageForUser, enrichCourseDetail } from "../services/courseListService.js";
import { syncTopicsFromCoreForCourse } from "../services/topicSyncService.js";
import { importTaughtCoursesFromCore } from "../services/importTaughtCoursesService.js";
import { ensureCourseAnchor } from "../services/ensureCourseAnchor.js";
import { logger } from "../utils/logger.js";
import { parsePaginationParams, paginated } from "../utils/pagination.js";
import {
  listBanks,
  createBank,
  updateBank,
  deleteBank,
  addQuestionToBank,
  removeQuestionFromBank,
  moveQuestionToBank,
  listBankIdsForQuestion,
  ensureDefaultBank,
} from "../services/questionBankService.js";
import {
  safeRequestLogFields,
  safeStatusCode,
  toStableUpstreamError,
} from "../utils/safeLogging.js";

const router = express.Router();

/** Resolves the QM course id from the URL param for per-course access gates. */
const courseIdFromParam = (req) => req.params.id;

/** Active Core enrollment roles that may materialize a QM course anchor (#1114). */
const TEACHING_ENROLLMENT_ROLES = new Set(["INSTRUCTOR", "TA"]);

const PUBLIC_CORE_ERROR_RE = /^CORE_[A-Z0-9_]{1,63}$/;

/** Converts a Core failure into stable response text and allowlisted log metadata. */
function stableCoreFailure(error, fallbackMessage) {
  const statusCode = safeStatusCode(error);
  const status = statusCode !== null && statusCode >= 400 ? statusCode : 502;
  const publicCode =
    error?.isPublic === true &&
    typeof error?.code === "string" &&
    PUBLIC_CORE_ERROR_RE.test(error.code)
      ? error.code
      : null;
  const stable = toStableUpstreamError(error, { serviceName: "Core API" });

  return {
    status,
    message: publicCode || stable.message || fallbackMessage,
    publicCode,
    logFields: safeRequestLogFields(error),
  };
}

// The Core course mirror (`importTaughtCoursesFromCore`) fetches Core's cookie-
// scoped course list and writes local anchors + topics. Throttle it per user;
// instructors keep the non-blocking path, while platform-STUDENT callers wait
// once so a live TA sees a newly materialized course on their first list.
const CORE_MIRROR_THROTTLE_MS = Number(process.env.CORE_MIRROR_THROTTLE_MS) || 60_000;
const lastMirrorAtByUser = new Map();
const inFlightMirrorByUser = new Map();

function runCoreImportMirror(userId, role, cookie, waitForCompletion = false) {
  const inFlight = inFlightMirrorByUser.get(userId);
  if (inFlight) return waitForCompletion ? inFlight : undefined;

  const now = Date.now();
  const last = lastMirrorAtByUser.get(userId) ?? 0;
  if (now - last < CORE_MIRROR_THROTTLE_MS) return;
  lastMirrorAtByUser.set(userId, now);

  const mirror = importTaughtCoursesFromCore(userId, role ?? "STUDENT", cookie ?? "")
    .catch((err) => {
      logger.warn({ err, userId }, "Core course mirror failed on list");
    })
    .finally(() => inFlightMirrorByUser.delete(userId));
  inFlightMirrorByUser.set(userId, mirror);
  if (waitForCompletion) return mirror;
  void mirror;
}

/** Test-only: clears the per-user mirror throttle so each test starts fresh. */
export function resetCoreImportThrottleForTests() {
  lastMirrorAtByUser.clear();
  inFlightMirrorByUser.clear();
}

/**
 * POST /api/course – creates a local QM course anchor owned by the authenticated
 * user, always linked to Core at creation time (#1072 §4 step 7). Local-only
 * "sandbox" creation has been retired: Core is the source of truth for course
 * data (name/code included, #1072 §4 step 10), so every row is just a
 * caller-scoped `coreCourseId` anchor.
 *
 * #1114: ADMIN / UNIT_ADMIN may create scoped anchors. INSTRUCTOR and the
 * platform-STUDENT representation of a course TA must also hold an active
 * teaching enrollment on that exact Core course. Scoped-list membership alone
 * is not enough. Creation is serialized per coreCourseId via advisory lock so
 * concurrent ensures return the same persisted owner.
 */
router.post("/", authenticateToken, async (req, res, next) => {
  try {
    const { coreCourseId } = req.body;

    if (!coreCourseId || typeof coreCourseId !== "string") {
      return res.status(400).json({ success: false, error: "coreCourseId is required" });
    }

    if (!["ADMIN", "UNIT_ADMIN", "INSTRUCTOR", "STUDENT"].includes(req.user.role)) {
      return res.status(403).json({ success: false, error: "CORE_COURSE_NOT_AUTHORIZED" });
    }

    const cookie = req.headers.cookie;
    let linkable = false;
    try {
      linkable = await isCoreCourseInScopedList(coreCourseId, cookie);
    } catch (err) {
      const failure = stableCoreFailure(err, "Failed to verify Core course access");
      logger.warn(failure.logFields, "Core course access check failed");
      return res.status(failure.status).json({
        success: false,
        error: failure.message,
      });
    }

    if (!linkable) {
      return res.status(403).json({ success: false, error: "CORE_COURSE_NOT_AUTHORIZED" });
    }

    // Platform ADMIN/UNIT_ADMIN may materialize any scoped course. Both an
    // INSTRUCTOR and Core's platform-STUDENT representation of a TA must prove
    // an active teaching enrollment on this exact course (#1114).
    if (req.user.role === "INSTRUCTOR" || req.user.role === "STUDENT") {
      let enrollments = [];
      try {
        const data = await getCourseEnrollmentsFromCore(coreCourseId, {
          cookie,
        });
        enrollments = data?.enrollments ?? [];
      } catch (err) {
        const status = Number.isInteger(err?.status) ? err.status : 502;
        return res.status(status).json({
          success: false,
          error: err.message || "Failed to verify Core teaching enrollment",
        });
      }
      const teaches = enrollments.some(
        (e) => e.studentId === req.user.id && e.isActive && TEACHING_ENROLLMENT_ROLES.has(e.role),
      );
      if (!teaches) {
        return res.status(403).json({ success: false, error: "CORE_COURSE_NOT_AUTHORIZED" });
      }
    }

    // Shared locked ensure — same path as auto-import + ADMIN materialization
    // so races with those writers recover cleanly (#1114 / #1270).
    const { course: courseData, created } = await ensureCourseAnchor(req.user.id, coreCourseId);

    res.status(created ? 201 : 200).json({
      success: true,
      message: created ? "Course created successfully" : "Course already linked",
      data: await enrichCourseDetail(courseData, { cookie }),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/course – lists the courses the caller may access, role-scoped per the
 * RBAC matrix (§5): ADMIN sees all, UNIT_ADMIN sees their units, INSTRUCTOR sees
 * courses they are enrolled in. Optionally includes per-course question/topic stats.
 *
 * Paginated (#1044, required `page`/`pageSize`). Role visibility is mirrored
 * locally and applied in the Prisma predicate, so SQL `limit`/`offset` and
 * `COUNT` operate on the same visible set.
 * The local access mirror replaces the previous in-memory visibility slice.
 *
 * Core enrollment roles are refreshed once per caller per TTL; subsequent
 * pages use the local SQL predicate and do not refetch the catalog.
 */
router.get("/", authenticateToken, async (req, res, next) => {
  try {
    const pagination = parsePaginationParams(req, { required: true });

    // A platform STUDENT may be a live course TA. Wait for their first mirror
    // so a TA's initial dashboard and contextual app switch see the new anchor
    // instead of requiring a manual refresh; ordinary student enrollments
    // materialize nothing. Other roles retain the non-blocking mirror.
    await runCoreImportMirror(
      req.user.id,
      req.user.role,
      req.headers.cookie,
      req.user.role === "STUDENT",
    );

    const { includeStats = false } = req.query;

    const { courses, total } = await listCoursesPageForUser(req.user, {
      cookie: req.headers.cookie,
      pagination,
    });

    if (includeStats !== "true") {
      return res.json(paginated(courses, total, pagination));
    }

    // Stats are scoped to the courses on the current page only.
    const visibleIds = courses.map((course) => course.id);
    const statRows = visibleIds.length
      ? await prisma.course.findMany({
          where: { id: { in: visibleIds } },
          include: {
            questionMetadata: {
              select: { id: true, type: true, description: true },
            },
            topics: { select: { id: true, name: true } },
          },
        })
      : [];

    const statsById = new Map(
      statRows.map((course) => [
        course.id,
        {
          totalQuestions: course.questionMetadata?.length || 0,
          totalTopics: course.topics?.length || 0,
          questionTypes:
            course.questionMetadata?.reduce((acc, q) => {
              acc[q.type] = (acc[q.type] || 0) + 1;
              return acc;
            }, {}) || {},
        },
      ]),
    );

    const coursesWithStats = courses.map((course) => ({
      ...course,
      stats: statsById.get(course.id) ?? {
        totalQuestions: 0,
        totalTopics: 0,
        questionTypes: {},
      },
    }));

    res.json(paginated(coursesWithStats, total, pagination));
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/course/:id/access – resolves the caller's access level for UI gating
 * (shared contract §3). Returns `{ level, rank }` or null `data` when the caller
 * has no access; 404 only when the course does not exist.
 */
router.get("/:id/access", authenticateToken, async (req, res, next) => {
  try {
    const { course, access } = await resolveCourseAccessWithCourse(req.user, req.params.id, {
      cookie: req.headers.cookie,
    });

    if (!course) {
      return res.status(404).json({ success: false, error: "Course not found" });
    }

    res.json({ success: true, data: access });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/course/:id – fetches a single course, optionally with details. Visible
 * to any caller with at least TA access to the course (§5 view course details).
 */
router.get(
  "/:id",
  authenticateToken,
  requireCourseAccess({ min: "ta", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      const { includeDetails = false } = req.query;
      const cookie = req.headers.cookie;

      if (includeDetails !== "true") {
        return res.json({
          success: true,
          data: await enrichCourseDetail(req.qmCourse, { cookie }),
        });
      }

      const courseData = await prisma.course.findUnique({
        where: { id: req.qmCourse.id },
        include: {
          questionMetadata: {
            select: {
              id: true,
              type: true,
              description: true,
              questionOrder: true,
              primaryTopic: { select: { id: true, name: true } },
            },
          },
          topics: { select: { id: true, name: true } },
        },
      });

      res.json({
        success: true,
        data: await enrichCourseDetail(courseData, { cookie }),
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * PUT /api/course/:id – access-gated no-op (§5 edit: instructor access or above).
 * `name`/`code` are Core-owned and no longer stored locally (#1072 §4 step 10) —
 * there is nothing left on the local anchor row to update from the request body.
 * Kept as a route so the per-course edit-access gate stays available to callers
 * (e.g. RBAC checks), and returns the current Core-projected detail.
 */
router.put(
  "/:id",
  authenticateToken,
  requireCourseAccess({ min: "instructor", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      const courseData = req.qmCourse;

      res.json({
        success: true,
        message: "Course updated successfully",
        data: await enrichCourseDetail(courseData, {
          cookie: req.headers.cookie,
        }),
      });
    } catch (error) {
      next(error);
    }
  },
);

/** DELETE /api/course/:id – removes a course and its associations (§5 delete: instructor+). */
router.delete(
  "/:id",
  authenticateToken,
  requireCourseAccess({ min: "instructor", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      await prisma.course.delete({ where: { id: req.qmCourse.id } });

      res.json({
        success: true,
        message: "Course deleted successfully",
      });
    } catch (error) {
      next(error);
    }
  },
);

/** GET /api/course/:id/topics – returns the topic list (§8 view topics: TA access or above). */
router.get(
  "/:id/topics",
  authenticateToken,
  requireCourseAccess({ min: "ta", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      // Structure-bounded list (#1044): always a bounded page. Flat query, so the
      // window is a true DB-level limit/offset. Params are optional — a caller
      // that sends none gets the first page at `defaultPageSize` instead of a 400
      // — but the response is never unbounded; `getCourseTopics` walks pages.
      const pagination = parsePaginationParams(req, {
        required: false,
        defaultPageSize: 200,
      });

      const course = req.qmCourse;

      const cookie = req.headers.cookie ?? "";
      if (course.coreCourseId) {
        await syncTopicsFromCoreForCourse(course, cookie);
      }

      const where = { courseId: course.id };
      const [count, rows] = await prisma.$transaction([
        prisma.topics.count({ where }),
        prisma.topics.findMany({
          where,
          // `id` breaks ties — `createdAt` is not unique (topic sync inserts a
          // whole Core set in one statement), and without a tiebreak LIMIT/OFFSET
          // pages can repeat and drop rows across requests.
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: pagination.limit,
          skip: pagination.offset,
        }),
      ]);

      res.json(paginated(rows, count, pagination));
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /api/course/:id/enrollments – lists users enrolled in the course by
 * proxying Core's enrollment data (§5 view roster: TA access or above). Returns
 * only active enrollments, mapped to the QM-facing shape.
 */
router.get(
  "/:id/enrollments",
  authenticateToken,
  requireCourseAccess({ min: "ta", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      const course = req.qmCourse;

      if (!course.coreCourseId) {
        // Not linked to Core: no enrollment roster exists yet.
        return res.json({ success: true, data: [] });
      }

      const data = await getCourseEnrollmentsFromCore(course.coreCourseId, {
        cookie: req.headers.cookie,
      });
      const enrollments = (data?.enrollments ?? [])
        .filter((e) => e.isActive)
        .map((e) => ({
          userId: e.studentId,
          name: e.studentName,
          email: e.studentEmail,
          role: e.role,
        }));

      res.json({ success: true, data: enrollments });
    } catch (error) {
      next(error);
    }
  },
);

/** POST /api/course/:id/topics – adds a topic (§8 create topic: instructor access or above). */
router.post(
  "/:id/topics",
  authenticateToken,
  requireCourseAccess({ min: "instructor", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      const { name } = req.body;

      if (!name || !name.trim()) {
        return res.status(400).json({
          success: false,
          error: "Topic name is required",
        });
      }

      const course = req.qmCourse;

      let coreTopicId = null;
      if (course.coreCourseId) {
        try {
          const coreResult = await pushTopicToCore(course.coreCourseId, name.trim());
          coreTopicId = coreResult?.id ?? null;
        } catch (coreErr) {
          const failure = stableCoreFailure(coreErr, "Failed to synchronize topic with Core");
          logger.warn(failure.logFields, "Core topic push failed; topic was not created locally");
          return res.status(failure.status).json({
            success: false,
            error: failure.message,
            code: failure.publicCode || undefined,
          });
        }
      }

      // Core is the source of truth for linked courses. Create the local mirror
      // only after Core accepts the mutation, so a failed sync cannot be
      // reported as a successful local-only topic.
      const topic = await prisma.topics.create({
        data: {
          id: createId(),
          courseId: course.id,
          name: name.trim(),
          coreTopicId,
        },
      });

      res.status(201).json({
        success: true,
        message: "Topic created successfully",
        data: topic,
      });
    } catch (error) {
      next(error);
    }
  },
);

/** PATCH /api/course/:id/link-core – stores a Core course CUID (§18 link: instructor access or above). */
router.patch(
  "/:id/link-core",
  authenticateToken,
  requireCourseAccess({ min: "instructor", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      const { coreCourseId } = req.body;

      if (!coreCourseId || typeof coreCourseId !== "string") {
        return res.status(400).json({ success: false, error: "coreCourseId is required" });
      }

      const course = req.qmCourse;

      // A linked QM course is a local anchor for the Core course that owns all
      // of its topics/questions/assessments. Relinking it would leave that
      // content under the old Core identity while reads and future writes use a
      // different one. Keep the anchor immutable once set; importantly, reject
      // before looking up the requested target so an unauthorized target cannot
      // be probed through this endpoint. Re-sending the existing id remains the
      // idempotent path below.
      if (course.coreCourseId && course.coreCourseId !== coreCourseId) {
        return res.status(409).json({
          success: false,
          error: "Core course link is immutable",
          code: "CORE_COURSE_LINK_IMMUTABLE",
        });
      }

      const cookie = req.headers.cookie ?? "";
      let linkable = false;
      try {
        linkable = await isCoreCourseInScopedList(coreCourseId, cookie);
      } catch (err) {
        const failure = stableCoreFailure(err, "Failed to verify Core course access");
        logger.warn(failure.logFields, "Core course access check failed");
        return res.status(failure.status).json({
          success: false,
          error: failure.message,
        });
      }

      if (!linkable) {
        return res.status(403).json({ success: false, error: "CORE_COURSE_NOT_AUTHORIZED" });
      }

      const updatedCourse = await prisma.course.update({
        where: { id: course.id },
        data: { coreCourseId },
      });

      res.json({
        success: true,
        data: await enrichCourseDetail(updatedCourse, { cookie }),
      });
    } catch (error) {
      next(error);
    }
  },
);

/** POST /api/course/:id/sync-topics – pulls topics from Core (§18 sync: instructor access or above). */
router.post(
  "/:id/sync-topics",
  authenticateToken,
  requireCourseAccess({ min: "instructor", getCourseId: courseIdFromParam }),
  async (req, res, next) => {
    try {
      const course = req.qmCourse;

      const cookie = req.headers.cookie ?? "";
      if (!course.coreCourseId) {
        return res.status(400).json({ success: false, error: "Course is not linked to Core" });
      }

      let synced;
      try {
        synced = await syncTopicsFromCoreForCourse(course, cookie, {
          failOnCoreError: true,
        });
      } catch (err) {
        const failure = stableCoreFailure(err, "Core request failed");
        logger.warn(failure.logFields, "Core topic sync failed");
        return res.status(failure.status).json({
          success: false,
          error: failure.message,
        });
      }

      res.json({ success: true, data: { synced } });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * Question banks are owned by EduAI Core; these routes proxy via questionBankService
 * using the local course's `coreCourseId`.
 */
const bankReadAccess = requireCourseAccess({
  min: "ta",
  getCourseId: courseIdFromParam,
});
const bankWriteAccess = requireCourseAccess({
  min: "instructor",
  getCourseId: courseIdFromParam,
});

/** GET /api/course/:id/banks */
router.get("/:id/banks", authenticateToken, bankReadAccess, async (req, res, next) => {
  try {
    if (req.courseAccess.rank >= 2) {
      await ensureDefaultBank(req.qmCourse.id, req.user.id).catch(() => null);
    }
    const banks = await listBanks(req.qmCourse.id, req.user.id);
    res.json({ success: true, data: banks });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/course/:id/banks/questions/:questionMetadataId
 * The bank ids already holding one question, so the move/add picker can rule them out.
 */
router.get(
  "/:id/banks/questions/:questionMetadataId",
  authenticateToken,
  bankReadAccess,
  async (req, res, next) => {
    try {
      const questionMetadataId = Number(req.params.questionMetadataId);
      if (!Number.isInteger(questionMetadataId)) {
        return res.status(400).json({ success: false, error: "Invalid question id" });
      }
      const bankIds = await listBankIdsForQuestion(
        req.qmCourse.id,
        req.user.id,
        questionMetadataId,
      );
      res.json({ success: true, data: { bankIds } });
    } catch (error) {
      next(error);
    }
  },
);

/** POST /api/course/:id/banks */
router.post("/:id/banks", authenticateToken, bankWriteAccess, async (req, res, next) => {
  try {
    const bank = await createBank(req.qmCourse.id, req.user.id, {
      name: req.body?.name,
      description: req.body?.description ?? null,
      topicIds: req.body?.topicIds,
    });
    res.status(201).json({ success: true, data: bank });
  } catch (error) {
    next(error);
  }
});

/** PUT /api/course/:id/banks/:bankId */
router.put("/:id/banks/:bankId", authenticateToken, bankWriteAccess, async (req, res, next) => {
  try {
    const bank = await updateBank(req.qmCourse.id, req.user.id, req.params.bankId, {
      name: req.body?.name,
      description: req.body?.description,
      topicIds: req.body?.topicIds,
    });
    res.json({ success: true, data: bank });
  } catch (error) {
    next(error);
  }
});

/** DELETE /api/course/:id/banks/:bankId */
router.delete("/:id/banks/:bankId", authenticateToken, bankWriteAccess, async (req, res, next) => {
  try {
    const result = await deleteBank(req.qmCourse.id, req.user.id, req.params.bankId, {
      moveMembershipsToBankId: req.body?.moveMembershipsToBankId
        ? String(req.body.moveMembershipsToBankId)
        : undefined,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

/** POST /api/course/:id/banks/:bankId/questions */
router.post(
  "/:id/banks/:bankId/questions",
  authenticateToken,
  bankWriteAccess,
  async (req, res, next) => {
    try {
      const questionMetadataId = Number(req.body?.questionMetadataId);
      if (!Number.isInteger(questionMetadataId)) {
        return res.status(400).json({ success: false, error: "questionMetadataId is required" });
      }
      const result = await addQuestionToBank(
        req.qmCourse.id,
        req.user.id,
        req.params.bankId,
        questionMetadataId,
        req.body?.topicIds,
      );
      res.status(201).json({
        success: true,
        data: result.membership,
        message: "Question added to bank",
      });
    } catch (error) {
      next(error);
    }
  },
);

/** DELETE /api/course/:id/banks/:bankId/questions/:questionMetadataId */
router.delete(
  "/:id/banks/:bankId/questions/:questionMetadataId",
  authenticateToken,
  bankWriteAccess,
  async (req, res, next) => {
    try {
      const result = await removeQuestionFromBank(
        req.qmCourse.id,
        req.user.id,
        req.params.bankId,
        req.params.questionMetadataId,
      );
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  },
);

/** POST /api/course/:id/banks/:bankId/questions/:questionMetadataId/move */
router.post(
  "/:id/banks/:bankId/questions/:questionMetadataId/move",
  authenticateToken,
  bankWriteAccess,
  async (req, res, next) => {
    try {
      const questionMetadataId = Number(req.params.questionMetadataId);
      if (!Number.isInteger(questionMetadataId)) {
        return res.status(400).json({ success: false, error: "Invalid question id" });
      }
      const targetBankId =
        typeof req.body?.targetBankId === "string" ? req.body.targetBankId.trim() : "";
      if (!targetBankId) {
        return res.status(400).json({ success: false, error: "targetBankId is required" });
      }
      const membership = await moveQuestionToBank(
        req.qmCourse.id,
        req.user.id,
        req.params.bankId,
        targetBankId,
        questionMetadataId,
      );
      res.json({ success: true, data: membership, message: "Question moved" });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
