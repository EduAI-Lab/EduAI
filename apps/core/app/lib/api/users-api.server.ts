import type { JsonObject } from "~/lib/json-value";
import prisma from "~/lib/prisma.server";
import { REAL_PARTICIPANT_WHERE } from "~/lib/courses/real-participant";
import type { Prisma, UserRole } from "@prisma/client";
import { enforceAdminIfApiKey } from "~/lib/auth/guards.server";
import { createUserSchema, updateUserSchema } from "~/lib/auth/schemas";
import { assertValidUnits } from "~/lib/disciplines/guards.server";
import { convertInstructorEnrollmentsToTA, reconcileUserTACourses } from "~/lib/courses/tas.server";
import { apiError, validationErrorFromZod } from "~/lib/api-error.server";
import { withIdempotency } from "~/lib/idempotency.server";
import { applyStudentIdAndResolveEnrollments } from "~/lib/canvas/link-roster.server";
import { normalizeStudentId } from "~/lib/canvas/enrollment-link.server";
import {
  clearStudentIdStorage,
  prepareStudentIdStorage,
  readStoredStudentId,
  studentIdMatchFilter,
} from "~/lib/canvas/student-id.server";
import { fireAndForget, logAuditAction, logSecurityEvent } from "~/lib/logging.server";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { adminFloorViolation } from "~/lib/auth/admin-floor.server";
import {
  deleteUserAccount,
  userEntityLabel,
  type DeleteUserError,
} from "~/lib/auth/delete-user.server";
import {
  paginatedResponse,
  parseIdsParam,
  parsePaginationParams,
  parseSearchParam,
  unpagedResponse,
  type Pagination,
} from "~/lib/pagination.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { INSTRUCTOR_CANDIDATE_ROLES } from "~/lib/rbac/instructor-candidates";

const USER_ROLES: UserRole[] = ["ADMIN", "UNIT_ADMIN", "INSTRUCTOR", "STUDENT"];

/** Columns the admin users table may sort by. Whitelisted so `sortBy` cannot reach arbitrary fields. */
const USER_SORT_FIELDS = [
  "name",
  "email",
  "role",
  "isActive",
  "emailVerified",
  "createdAt",
  "updatedAt",
] as const;
type UserSortField = (typeof USER_SORT_FIELDS)[number];

const activeStudentEnrollmentWhere = {
  role: "STUDENT",
  isActive: true,
} satisfies Prisma.EnrollmentWhereInput;

type ReconcileError = Extract<
  Awaited<ReturnType<typeof reconcileUserTACourses>>,
  { error: string }
>["error"];

/** Thrown inside a transaction to undo its writes; the caller maps `code` to a response. */
class TransactionRollback extends Error {
  constructor(readonly code: ReconcileError) {
    super(code);
  }
}

export async function handleUsersApiRequest(request: Request) {
  const url = new URL(request.url);
  const requestContext = getRequestContext(request);

  const logAdminDenied = (
    actor: { id: string; role?: string | null; email?: string | null } | null,
  ) =>
    fireAndForget(
      logSecurityEvent({
        ...getActorContext(actor),
        ...requestContext,
        actionCode: "ADMIN_ACCESS_DENIED",
        outcome: "DENIED",
        entityType: "User",
        entityId: actor?.id ?? null,
        entityLabel: actor?.email ?? null,
        details: actor?.email ? { email: actor.email } : undefined,
      }),
    );

  const { response: apiKeyGuard, session: apiKeySession } = await enforceAdminIfApiKey(request);
  if (apiKeyGuard) return apiKeyGuard;

  switch (request.method) {
    case "GET": {
      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user) {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      // The enrollment picker reuses this paginated endpoint, but only within
      // a course the caller can manage. Ordinary user-list reads remain ADMIN
      // only; `courseId` enables a narrowly scoped candidate search.
      const courseId = url.searchParams.get("courseId")?.trim() || null;
      // #1840: the instructor picker is gated one rank higher than the
      // student/TA pickers, matching `requiredRankForEnrollmentRole`, which
      // returns 3 for INSTRUCTOR. A course INSTRUCTOR (rank 2) cannot add an
      // instructor, so they must not be able to enumerate candidates either.
      const requiredCandidateRank = url.searchParams.get("exclude") === "instructor" ? 3 : 2;
      let isCourseManager = false;
      if (courseId && session.user.role !== "ADMIN") {
        const { course, access } = await resolveCourseAccessGate(session.user, courseId);
        isCourseManager = Boolean(course && access && access.rank >= requiredCandidateRank);
      }
      if (session.user.role !== "ADMIN" && !isCourseManager) {
        logAdminDenied(session.user);
        return apiError(403, "Forbidden");
      }

      // #1041: `page`/`pageSize` are required; `?ids=` is the unpaged batch-lookup
      // escape hatch for callers resolving a known set of users (#1125).
      const idsResult = parseIdsParam(url.searchParams);
      if ("response" in idsResult) return idsResult.response;

      const search = parseSearchParam(url.searchParams);
      // `role` accepts a comma-separated list so the table's multi-select facet
      // maps to a single request.
      const roleFilter = (url.searchParams.get("role") ?? "")
        .split(",")
        .map((role) => role.trim())
        .filter(Boolean);
      const unknownRole = roleFilter.find((role) => !USER_ROLES.includes(role as UserRole));
      if (unknownRole) {
        return apiError(400, "VALIDATION_ERROR", { role: `Unknown role: ${unknownRole}` });
      }

      const isActiveParam = url.searchParams.get("isActive");

      const sortBy = url.searchParams.get("sortBy") ?? "createdAt";
      if (!USER_SORT_FIELDS.includes(sortBy as UserSortField)) {
        return apiError(400, "VALIDATION_ERROR", { sortBy: `Unknown sort field: ${sortBy}` });
      }
      const sortDir = url.searchParams.get("sortDir") === "asc" ? "asc" : "desc";
      const orderBy = { [sortBy]: sortDir } as Prisma.UserOrderByWithRelationInput;

      const where: Prisma.UserWhereInput = { ...REAL_PARTICIPANT_WHERE };
      if (idsResult.ids) {
        where.id = { in: idsResult.ids };
      }
      if (search) {
        where.OR = [
          { name: { contains: search, mode: "insensitive" } },
          { email: { contains: search, mode: "insensitive" } },
        ];
      }
      if (roleFilter.length > 0) {
        where.role = { in: roleFilter as UserRole[] };
      }
      if (isActiveParam !== null) {
        where.isActive = isActiveParam === "true";
      }

      if (courseId) {
        const exclude = url.searchParams.get("exclude");
        if (exclude !== "enrolled" && exclude !== "ta" && exclude !== "instructor") {
          return apiError(400, "COURSE_CANDIDATES_EXCLUDE_REQUIRED");
        }

        // Each mode is pinned to an exact role set so a course manager cannot
        // widen this into a platform-wide user directory. #1840 adds the
        // instructor picker, whose candidates are deliberately the STAFF set
        // rather than platform-role INSTRUCTOR alone: an ADMIN account must be
        // assignable as a course instructor (#1782), which is why Dr. Abdallah
        // ended up running two accounts.
        if (exclude === "instructor") {
          // Set comparison, not a sorted-array one: a repeated role
          // (["ADMIN","ADMIN","ADMIN"]) must not pass a length check while
          // leaving a role out.
          const asked = new Set(roleFilter);
          const allowed = new Set<string>(INSTRUCTOR_CANDIDATE_ROLES);
          const matchesStaffSet =
            asked.size === allowed.size && [...asked].every((role) => allowed.has(role));
          if (!matchesStaffSet || isActiveParam !== "true") {
            return apiError(400, "COURSE_CANDIDATES_REQUIRE_ACTIVE_STAFF");
          }
        } else if (
          roleFilter.length !== 1 ||
          roleFilter[0] !== "STUDENT" ||
          isActiveParam !== "true"
        ) {
          return apiError(400, "COURSE_CANDIDATES_REQUIRE_ACTIVE_STUDENTS");
        }

        where.enrollments = {
          none:
            exclude === "ta"
              ? { courseId, role: "TA", isActive: true }
              : exclude === "instructor"
                ? { courseId, role: "INSTRUCTOR", isActive: true }
                : { courseId, isActive: true },
        };
      }

      let pagination: Pagination | null = null;
      if (!idsResult.ids) {
        const paginationResult = parsePaginationParams(url.searchParams);
        if ("response" in paginationResult) return paginationResult.response;
        pagination = paginationResult.pagination;
      }

      // `courseId` requests are the enrollment-picker candidate search, not the
      // admin directory: they must never run the admin-shaped query (platform
      // counts, taCourseIds, authorizedUnits, relation counts) at all, even to
      // discard it afterward. Branch here, before any Prisma call is built.
      if (courseId) {
        const candidateSelect = {
          select: { id: true, name: true, email: true },
        } satisfies Prisma.UserFindManyArgs;

        const [total, users] = pagination
          ? await prisma.$transaction([
              prisma.user.count({ where }),
              prisma.user.findMany({
                ...candidateSelect,
                where,
                orderBy,
                skip: pagination.skip,
                take: pagination.take,
              }),
            ])
          : await (async () => {
              const rows = await prisma.user.findMany({ ...candidateSelect, where, orderBy });
              return [rows.length, rows] as const;
            })();

        return pagination ? paginatedResponse(users, total, pagination) : unpagedResponse(users);
      }

      const userSelect = {
        select: {
          id: true,
          email: true,
          name: true,
          image: true,
          role: true,
          isActive: true,
          emailVerified: true,
          authorizedUnits: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: {
              enrollments: { where: activeStudentEnrollmentWhere },
              taughtCourses: true,
              aiInteractions: true,
            },
          },
        },
      } satisfies Prisma.UserFindManyArgs;

      const [total, users, statsTotal, statsActive, ...roleCounts] = pagination
        ? await prisma.$transaction([
            prisma.user.count({ where }),
            prisma.user.findMany({
              ...userSelect,
              where,
              orderBy,
              skip: pagination.skip,
              take: pagination.take,
            }),
            // Unfiltered platform-wide counts for the admin header, which must
            // not shift as the admin searches or pages.
            prisma.user.count({ where: REAL_PARTICIPANT_WHERE }),
            prisma.user.count({ where: { ...REAL_PARTICIPANT_WHERE, isActive: true } }),
            // Role breakdown for dashboard charts. Callers used to derive this
            // by counting a full user list, which paging makes impossible.
            ...USER_ROLES.map((role) =>
              prisma.user.count({ where: { ...REAL_PARTICIPANT_WHERE, role } }),
            ),
          ])
        : await (async () => {
            const rows = await prisma.user.findMany({
              ...userSelect,
              where,
              orderBy,
            });
            return [rows.length, rows, 0, 0, ...USER_ROLES.map(() => 0)] as const;
          })();

      // Scoped to the current page's user ids so this second query stays bounded.
      const taEnrollments = await prisma.enrollment.findMany({
        where: { role: "TA", isActive: true, userId: { in: users.map((u) => u.id) } },
        select: { userId: true, courseId: true },
      });
      const taCourseIdsByUser = new Map<string, string[]>();
      for (const enrollment of taEnrollments) {
        const courseIds = taCourseIdsByUser.get(enrollment.userId) ?? [];
        courseIds.push(enrollment.courseId);
        taCourseIdsByUser.set(enrollment.userId, courseIds);
      }

      const mapped = users.map(({ _count, ...u }) => ({
        ...u,
        taCourseIds: taCourseIdsByUser.get(u.id) ?? [],
        _count: {
          enrolledCourses: _count.enrollments,
          assistedCourses: taCourseIdsByUser.get(u.id)?.length ?? 0,
          taughtCourses: _count.taughtCourses,
          aiInteractions: _count.aiInteractions,
        },
      }));

      return pagination
        ? paginatedResponse(mapped, total, pagination, {
            stats: {
              total: statsTotal,
              active: statsActive,
              byRole: Object.fromEntries(
                USER_ROLES.map((role, index) => [role, (roleCounts[index] as number) ?? 0]),
              ),
            },
          })
        : unpagedResponse(mapped);
    }

    case "POST": {
      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user || session.user.role !== "ADMIN") {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      return withIdempotency(
        { request, route: "POST /api/users", actorId: session.user.id },
        async (body) => createUserFromBody(body, session.user, requestContext),
      );
    }

    case "PATCH": {
      const idMatch = url.pathname.match(/\/api\/users\/([^/]+)/);
      const userId = idMatch?.[1];

      if (!userId) {
        return apiError(400, "USER_ID_REQUIRED");
      }

      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user || session.user.role !== "ADMIN") {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      const body = await request.json();

      if (userId === session.user.id) {
        if (body.isActive === false) {
          return apiError(400, "CANNOT_DEACTIVATE_SELF");
        }
        if (body.role !== undefined && body.role !== session.user.role) {
          return apiError(403, "CANNOT_CHANGE_OWN_ROLE");
        }
      }

      const result = updateUserSchema.safeParse(body);

      if (!result.success) {
        return validationErrorFromZod(result.error);
      }

      if (result.data.authorizedUnits !== undefined) {
        // §541: every code must exist in the Discipline table. Checked first,
        // since code validity is independent of the target user.
        const unitGuard = await assertValidUnits(result.data.authorizedUnits);
        if (unitGuard) return unitGuard;
      }

      let effectiveRole = result.data.role;
      let previousRole: typeof effectiveRole;
      let targetWasActiveAdmin = false;
      let previousIsActive: boolean | undefined;
      if (
        result.data.role !== undefined ||
        result.data.authorizedUnits !== undefined ||
        result.data.taCourseIds !== undefined ||
        result.data.isActive !== undefined
      ) {
        const target = await prisma.user.findUnique({
          where: { id: userId, ...REAL_PARTICIPANT_WHERE },
          select: { role: true, isActive: true },
        });
        if (!target) {
          return apiError(404, "USER_NOT_FOUND");
        }
        // An admin's role is fixed: no admin can demote another (and their
        // own is guarded above), so admin accounts only change by deletion.
        if (
          target.role === "ADMIN" &&
          result.data.role !== undefined &&
          result.data.role !== "ADMIN"
        ) {
          return apiError(403, "CANNOT_CHANGE_ADMIN_ROLE");
        }
        previousRole = target.role;
        previousIsActive = target.isActive;
        effectiveRole = result.data.role ?? target.role;
        targetWasActiveAdmin = target.role === "ADMIN" && target.isActive === true;
        if (effectiveRole !== "UNIT_ADMIN" && (result.data.authorizedUnits?.length ?? 0) > 0) {
          return apiError(422, "ROLE_MISMATCH");
        }
      }
      const platformRoleChanged = result.data.role !== undefined && previousRole !== effectiveRole;

      // AUTH-04: this update would take the target out of the active-ADMIN
      // pool. An admin's role can't change (above), so only a deactivation can.
      const removesAdminStatus = targetWasActiveAdmin && result.data.isActive === false;

      try {
        const { studentId: studentIdInput, taCourseIds, ...userUpdateFields } = result.data;
        const updateData: Prisma.UserUpdateInput = { ...userUpdateFields };

        if (result.data.role !== undefined && result.data.role !== "UNIT_ADMIN") {
          updateData.authorizedUnits = [];
        }

        if (studentIdInput !== undefined) {
          const normalizedStudentId = normalizeStudentId(studentIdInput);
          if (normalizedStudentId) {
            const takenByOther = await prisma.user.findFirst({
              where: {
                ...studentIdMatchFilter(normalizedStudentId),
                id: { not: userId },
              },
              select: { id: true },
            });
            if (takenByOther) {
              return apiError(409, "STUDENT_ID_ALREADY_LINKED");
            }
            Object.assign(updateData, prepareStudentIdStorage(normalizedStudentId));
          } else {
            Object.assign(updateData, clearStudentIdStorage());
          }
        }

        const updateUser = (client: Pick<Prisma.TransactionClient, "user">) =>
          client.user.update({
            where: { id: userId, ...REAL_PARTICIPANT_WHERE },
            data: updateData,
            select: {
              id: true,
              email: true,
              name: true,
              image: true,
              role: true,
              studentId: true,
              isActive: true,
              emailVerified: true,
              authorizedUnits: true,
              createdAt: true,
              updatedAt: true,
              _count: {
                select: {
                  enrollments: { where: activeStudentEnrollmentWhere },
                  taughtCourses: true,
                  aiInteractions: true,
                },
              },
            },
          });

        // #2112: a STUDENT-platform user may not keep INSTRUCTOR enrollments. Runs on
        // every role/TA save, not only on a role change, so it also repairs users
        // demoted before this fix.
        const convertsInstructorEnrollments =
          effectiveRole === "STUDENT" &&
          (result.data.role !== undefined || taCourseIds !== undefined);
        const shouldReconcileTACourses =
          taCourseIds !== undefined ||
          (result.data.role !== undefined && effectiveRole !== "STUDENT") ||
          convertsInstructorEnrollments;

        let previousTACourseIds: string[] = [];
        let activeTACourseIds: string[];
        let updatedWithCount;
        if (shouldReconcileTACourses) {
          const transactionResult = await prisma
            .$transaction(async (tx) => {
              if (removesAdminStatus) {
                const violation = await adminFloorViolation(tx, userId);
                if (violation) return violation;
              }
              const previousTAEnrollments = await tx.enrollment.findMany({
                where: { userId, role: "TA", isActive: true },
                select: { courseId: true, course: { select: { deletedAt: true } } },
              });
              let convertedCourseIds: readonly string[] = [];
              if (convertsInstructorEnrollments) {
                const conversion = await convertInstructorEnrollmentsToTA(tx, userId);
                if (conversion.error) {
                  return {
                    error: conversion.error,
                    blockedCourseIds: conversion.blockedCourseIds,
                  } as const;
                }
                convertedCourseIds = conversion.convertedCourseIds;
              }
              // Without taCourseIds a STUDENT keeps their current TA courses; any other role clears them.
              const desiredTACourseIds = [
                ...(taCourseIds ??
                  (convertsInstructorEnrollments
                    ? // a soft-deleted course would fail the live-course lookup in reconcile
                      previousTAEnrollments
                        .filter((enrollment) => enrollment.course.deletedAt === null)
                        .map((enrollment) => enrollment.courseId)
                    : [])),
                ...convertedCourseIds,
              ];
              const reconciliation = await reconcileUserTACourses(
                tx,
                userId,
                effectiveRole!,
                desiredTACourseIds,
              );
              if (reconciliation.error) {
                // Throw, not return: a returned value commits, which would keep the
                // INSTRUCTOR -> TA conversion above while the role save never ran.
                throw new TransactionRollback(reconciliation.error);
              }
              return {
                updated: await updateUser(tx),
                activeTACourseIds: reconciliation.activeTACourseIds,
                previousTACourseIds: previousTAEnrollments.map((enrollment) => enrollment.courseId),
              } as const;
            })
            .catch((error) => {
              if (error instanceof TransactionRollback) return { error: error.code } as const;
              throw error;
            });

          if (transactionResult.error) {
            if ("blockedCourseIds" in transactionResult) {
              // Name the courses so the admin knows where to add another instructor.
              const blocked = await prisma.course.findMany({
                where: { id: { in: transactionResult.blockedCourseIds } },
                select: { code: true },
                orderBy: { code: "asc" },
              });
              return apiError(409, transactionResult.error, {
                courses: blocked.map((course) => course.code).join(", "),
              });
            }
            const status =
              transactionResult.error === "TA_INSTRUCTOR_ENROLLMENT_CONFLICT"
                ? 409
                : transactionResult.error === "TA_COURSE_NOT_FOUND"
                  ? 404
                  : transactionResult.error === "ADMIN_FLOOR_VIOLATION"
                    ? 409
                    : 422;
            return apiError(status, transactionResult.error);
          }
          updatedWithCount = transactionResult.updated!;
          activeTACourseIds = transactionResult.activeTACourseIds!;
          previousTACourseIds = transactionResult.previousTACourseIds!;
        } else if (removesAdminStatus) {
          const transactionResult = await prisma.$transaction(async (tx) => {
            const violation = await adminFloorViolation(tx, userId);
            if (violation) return violation;
            return { updated: await updateUser(tx) } as const;
          });
          if ("error" in transactionResult) {
            return apiError(409, transactionResult.error);
          }
          updatedWithCount = transactionResult.updated;
          const activeTAEnrollments = await prisma.enrollment.findMany({
            where: { userId, role: "TA", isActive: true },
            select: { courseId: true },
          });
          activeTACourseIds = activeTAEnrollments.map((enrollment) => enrollment.courseId);
        } else {
          updatedWithCount = await updateUser(prisma);
          const activeTAEnrollments = await prisma.enrollment.findMany({
            where: { userId, role: "TA", isActive: true },
            select: { courseId: true },
          });
          activeTACourseIds = activeTAEnrollments.map((enrollment) => enrollment.courseId);
        }

        const { _count, ...updated } = updatedWithCount;

        if (studentIdInput !== undefined) {
          await applyStudentIdAndResolveEnrollments(userId, studentIdInput);
        }

        const previousTACourseIdSet = new Set(previousTACourseIds);
        const activeTACourseIdSet = new Set(activeTACourseIds);
        const taCourseIdsAdded = activeTACourseIds.filter(
          (courseId) => !previousTACourseIdSet.has(courseId),
        );
        const taCourseIdsRemoved = previousTACourseIds.filter(
          (courseId) => !activeTACourseIdSet.has(courseId),
        );

        const user = {
          ...updated,
          studentId: readStoredStudentId(updated.studentId),
          taCourseIds: activeTACourseIds,
          _count: {
            enrolledCourses: _count.enrollments,
            assistedCourses: activeTACourseIds.length,
            taughtCourses: _count.taughtCourses,
            aiInteractions: _count.aiInteractions,
          },
        };

        const changedFields = Object.keys(result.data);
        let actionCode = "USER_UPDATED";
        if (platformRoleChanged) {
          actionCode = "USER_ROLE_CHANGED";
        } else if (
          shouldReconcileTACourses &&
          (taCourseIdsAdded.length > 0 || taCourseIdsRemoved.length > 0)
        ) {
          // Previous TA courses are only loaded when reconciling; only a real change counts.
          actionCode = "USER_TA_COURSES_CHANGED";
        } else if (result.data.isActive === false && previousIsActive === true) {
          actionCode = "USER_DEACTIVATED";
        } else if (result.data.isActive === true && previousIsActive === false) {
          // The edit form always sends isActive: true, so only a real
          // false -> true transition is a reactivation; a rename stays USER_UPDATED.
          actionCode = "USER_REACTIVATED";
        }
        fireAndForget(
          logAuditAction({
            ...getActorContext(session.user),
            ...requestContext,
            actionCode,
            category: "USER",
            entityType: "User",
            entityId: updated.id,
            entityLabel: userEntityLabel(updated.name, updated.email),
            // The role pair and the TA-course pair are each recorded only when
            // that half of the edit ran; `undefined` keeps them out of the
            // stored JSON so the trail shows exactly what changed.
            details: {
              email: updated.email,
              changedFields,
              previousRole: platformRoleChanged ? previousRole : undefined,
              newRole: platformRoleChanged ? effectiveRole : undefined,
              taCourseIdsAdded: shouldReconcileTACourses ? taCourseIdsAdded : undefined,
              taCourseIdsRemoved: shouldReconcileTACourses ? taCourseIdsRemoved : undefined,
            },
          }),
        );

        return new Response(JSON.stringify(user), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      } catch (error: any) {
        if (error.code === "P2025") {
          return apiError(404, "USER_NOT_FOUND");
        }
        if (error.code === "P2002") {
          const field = error.meta?.target;
          const message =
            Array.isArray(field) &&
            (field.includes("studentId") || field.includes("studentIdLookup"))
              ? "STUDENT_ID_ALREADY_LINKED"
              : "EMAIL_ALREADY_EXISTS";
          return apiError(409, message);
        }
        throw error;
      }
    }

    case "DELETE": {
      const idMatch = url.pathname.match(/\/api\/users\/([^/]+)/);
      const userId = idMatch?.[1];

      if (!userId) {
        return apiError(400, "USER_ID_REQUIRED");
      }

      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user || session.user.role !== "ADMIN") {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      const result = await deleteUserAccount(session.user, userId, requestContext);
      if ("ok" in result) {
        return new Response(null, { status: 204 });
      }
      const status = {
        CANNOT_DELETE_SELF: 400,
        USER_NOT_FOUND: 404,
        ADMIN_FLOOR_VIOLATION: 409,
        CANNOT_DELETE_USER_WITH_DATA: 400,
      } satisfies Record<DeleteUserError, number>;
      return apiError(status[result.error], result.error);
    }

    default:
      return apiError(405, "METHOD_NOT_ALLOWED");
  }
}

async function createUserFromBody(
  body: JsonObject | null,
  actor: { id: string; name?: string | null; email?: string | null },
  requestContext: ReturnType<typeof getRequestContext>,
): Promise<Response> {
  const result = createUserSchema.safeParse(body);

  if (!result.success) {
    return validationErrorFromZod(result.error);
  }

  // §541: authorizedUnits codes must exist in the Discipline table (array
  // field — no FK backstop, so the check is the only guard).
  if (result.data.authorizedUnits) {
    const unitGuard = await assertValidUnits(result.data.authorizedUnits);
    if (unitGuard) return unitGuard;
  }

  if (result.data.role !== "UNIT_ADMIN" && (result.data.authorizedUnits?.length ?? 0) > 0) {
    return apiError(422, "ROLE_MISMATCH");
  }

  try {
    const createData = {
      ...result.data,
      authorizedUnits: result.data.role === "UNIT_ADMIN" ? (result.data.authorizedUnits ?? []) : [],
    };
    const { _count, ...created } = await prisma.user.create({
      data: {
        ...createData,
        emailVerified: false,
      },
      select: {
        id: true,
        email: true,
        name: true,
        image: true,
        role: true,
        isActive: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            enrollments: true,
            taughtCourses: true,
            aiInteractions: true,
          },
        },
      },
    });

    const user = {
      ...created,
      taCourseIds: [],
      _count: {
        enrolledCourses: _count.enrollments,
        assistedCourses: 0,
        taughtCourses: _count.taughtCourses,
        aiInteractions: _count.aiInteractions,
      },
    };

    fireAndForget(
      logAuditAction({
        ...getActorContext(actor),
        ...requestContext,
        actionCode: "USER_CREATED",
        category: "USER",
        entityType: "User",
        entityId: created.id,
        entityLabel: userEntityLabel(created.name, created.email),
        details: { role: created.role, email: created.email },
      }),
    );

    return new Response(JSON.stringify(user), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: unknown) {
    if (
      error instanceof Object &&
      "code" in error &&
      (error as { code: string }).code === "P2002"
    ) {
      return apiError(409, "EMAIL_ALREADY_EXISTS");
    }
    throw error;
  }
}
