// @vitest-environment node
//
// #297 — PATCH /api/users/:id guards: self-role-change lockout and
// authorizedUnits assignment rules (§4).

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/auth/guards.server", () => ({
  enforceAdminIfApiKey: vi.fn().mockResolvedValue({ response: null, session: null }),
}));

vi.mock("~/lib/logging.server", () => ({
  fireAndForget: vi.fn(),
  logAuditAction: vi.fn().mockResolvedValue(undefined),
  logSecurityEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/prisma.server", () => ({
  default: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn().mockResolvedValue(undefined),
    user: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    aIInteraction: { updateMany: vi.fn() },
    course: { findMany: vi.fn() },
    enrollment: {
      count: vi.fn(),
      findMany: vi.fn(),
      groupBy: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

// §541: authorizedUnits codes are validated against the Discipline table.
vi.mock("~/lib/disciplines/server", () => {
  const KNOWN = ["COSC", "MATH", "STAT", "DATA", "PHYS"];
  return {
    areValidDisciplineCodes: vi.fn(async (codes: string[]) =>
      codes.every((c) => KNOWN.includes(c)),
    ),
    isValidDisciplineCode: vi.fn(async (code: string) => KNOWN.includes(code)),
  };
});

import { action, loader } from "~/routes/api/users.$";
import { auth } from "~/lib/auth/server";
import { logAuditAction } from "~/lib/logging.server";
import prisma from "~/lib/prisma.server";
import type { RouteRequestBody } from "../helpers/route-fixtures";

const ADMIN = { id: "admin-1", role: "ADMIN" };

function makePatch(userId: string, body: RouteRequestBody) {
  return {
    request: new Request(`http://localhost/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { "*": userId },
    context: {} as never,
  } as any;
}

function makePost(body: RouteRequestBody) {
  return {
    request: new Request("http://localhost/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { "*": undefined },
    context: {} as never,
  } as any;
}

function makeGet() {
  return {
    // #1041: `page`/`pageSize` are required on GET /api/users.
    request: new Request("http://localhost/api/users?page=1&pageSize=25", { method: "GET" }),
    params: { "*": undefined },
    context: {} as never,
  } as any;
}

function makeDelete(userId: string) {
  return {
    request: new Request(`http://localhost/api/users/${userId}`, { method: "DELETE" }),
    params: { "*": userId },
    context: {} as never,
  } as any;
}

function mockUser(user: { id: string; role: string } | null) {
  vi.mocked(auth.api.getSession).mockResolvedValue((user ? { user } : null) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser(ADMIN);
  vi.mocked(prisma.user.update).mockResolvedValue({
    id: "target",
    enrollments: [],
    _count: { enrollments: 0, taughtCourses: 0, aiInteractions: 0 },
  } as never);
  vi.mocked(prisma.user.create).mockResolvedValue({
    id: "created-user",
    name: "Created User",
    email: "created@example.com",
    role: "STUDENT",
    _count: { enrollments: 0, taughtCourses: 0, aiInteractions: 0 },
  } as never);
  vi.mocked(prisma.enrollment.count).mockResolvedValue(0);
  vi.mocked(prisma.user.count).mockResolvedValue(5);
  vi.mocked(prisma.enrollment.findMany).mockResolvedValue([]);
  vi.mocked(prisma.enrollment.groupBy).mockResolvedValue([] as never);
  vi.mocked(prisma.course.findMany).mockResolvedValue([]);
  // GET /api/users batches its count+findMany as an array transaction (#1041);
  // the mutation paths still pass an interactive callback.
  vi.mocked(prisma.$transaction).mockImplementation(async (arg: any) =>
    Array.isArray(arg) ? Promise.all(arg) : arg(prisma),
  );
  vi.mocked(prisma.user.count).mockResolvedValue(1 as never);
});

describe("GET /api/users — TA course assignments (#967)", () => {
  it("keeps active STUDENT and TA course counts role-exclusive", async () => {
    vi.mocked(prisma.user.findMany).mockResolvedValue([
      {
        id: "student-1",
        email: "student@example.com",
        name: "Student User",
        role: "STUDENT",
        authorizedUnits: [],
        _count: { enrollments: 0, taughtCourses: 0, aiInteractions: 2 },
      },
    ] as never);
    vi.mocked(prisma.enrollment.findMany).mockResolvedValue([
      { userId: "student-1", courseId: "course-1" },
    ] as never);

    const res = await loader(makeGet());
    const body = await res.json();
    const users = body.data;

    expect(res.status).toBe(200);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          _count: {
            select: expect.objectContaining({
              enrollments: {
                where: { role: "STUDENT", isActive: true },
              },
            }),
          },
        }),
      }),
    );
    expect(users[0]).toEqual(
      expect.objectContaining({
        taCourseIds: ["course-1"],
        _count: expect.objectContaining({
          enrolledCourses: 0,
          assistedCourses: 1,
        }),
      }),
    );
  });
});

describe("POST /api/users — authorizedUnits assignment (#967)", () => {
  it("persists validated units for a UNIT_ADMIN", async () => {
    const res = await action(
      makePost({
        name: "Unit Admin",
        email: "unit-admin@example.com",
        role: "UNIT_ADMIN",
        authorizedUnits: ["COSC", "MATH"],
      }),
    );

    expect(res.status).toBe(201);
    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: "UNIT_ADMIN",
          authorizedUnits: ["COSC", "MATH"],
        }),
      }),
    );
  });

  it("rejects a non-unit role with a non-empty unit assignment", async () => {
    const res = await action(
      makePost({
        name: "Student User",
        email: "student@example.com",
        role: "STUDENT",
        authorizedUnits: ["COSC"],
      }),
    );

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "ROLE_MISMATCH" });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("preserves the duplicate-email guard", async () => {
    vi.mocked(prisma.user.create).mockRejectedValueOnce({ code: "P2002" });

    const res = await action(
      makePost({
        name: "Duplicate User",
        email: "duplicate@example.com",
        role: "STUDENT",
      }),
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "EMAIL_ALREADY_EXISTS" });
  });
});

describe("PATCH /api/users/:id — self guards (#297)", () => {
  it("rejects a non-admin caller with 403", async () => {
    mockUser({ id: "u1", role: "INSTRUCTOR" });
    const res = await action(makePatch("u2", { role: "TA" }));
    expect(res.status).toBe(403);
  });

  it("rejects self-role-change with 403", async () => {
    const res = await action(makePatch("admin-1", { role: "STUDENT" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CANNOT_CHANGE_OWN_ROLE" });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("allows a self-PATCH that does not change the role", async () => {
    const res = await action(makePatch("admin-1", { name: "Renamed Admin" }));
    expect(res.status).toBe(200);
  });

  it("still rejects self-deactivation with 400 (existing guard)", async () => {
    const res = await action(makePatch("admin-1", { isActive: false }));
    expect(res.status).toBe(400);
  });

  it("allows an admin role-change on ANOTHER user", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);
    const res = await action(makePatch("other-user", { role: "INSTRUCTOR" }));
    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "other-user", isTestStudent: false },
        data: { role: "INSTRUCTOR", authorizedUnits: [] },
      }),
    );
  });
});

describe("PATCH /api/users/:id — an admin's role is fixed", () => {
  it.each([
    ["the last other active ADMIN", true, 0],
    ["an ADMIN while another active ADMIN remains", true, 1],
    ["an inactive ADMIN", false, 1],
  ])("rejects changing the role of %s with 403", async (_label, isActive, otherAdmins) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "ADMIN", isActive } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(otherAdmins);

    const res = await action(makePatch("admin-2", { role: "INSTRUCTOR" }));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CANNOT_CHANGE_ADMIN_ROLE" });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("allows saving another ADMIN with the role unchanged", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "ADMIN",
      isActive: true,
    } as never);

    const res = await action(makePatch("admin-2", { role: "ADMIN", name: "Renamed" }));

    expect(res.status).toBe(200);
  });

  it("still allows promoting a non-admin to ADMIN", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "INSTRUCTOR",
      isActive: true,
    } as never);

    const res = await action(makePatch("inst-1", { role: "ADMIN" }));

    expect(res.status).toBe(200);
  });
});

describe("PATCH /api/users/:id — admin-floor invariant (AUTH-04)", () => {
  it("blocks a peer ADMIN from deactivating the last other active ADMIN", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "ADMIN",
      isActive: true,
    } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(0);

    const res = await action(makePatch("admin-2", { isActive: false }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "ADMIN_FLOOR_VIOLATION" });
    expect(prisma.user.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { role: "ADMIN", isActive: true, id: { not: "admin-2" } },
      }),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("allows deactivating an ADMIN when another active ADMIN remains", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "ADMIN",
      isActive: true,
    } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(1);

    const res = await action(makePatch("admin-2", { isActive: false }));

    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "admin-2", isTestStudent: false },
        data: expect.objectContaining({ isActive: false }),
      }),
    );
  });

  it("does not run the floor check for a non-ADMIN target's deactivation", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "STUDENT",
      isActive: true,
    } as never);

    const res = await action(makePatch("student-1", { isActive: false }));

    expect(res.status).toBe(200);
    expect(prisma.user.count).not.toHaveBeenCalled();
  });

  it("takes an advisory lock before counting remaining admins (AUTH-04 concurrency)", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "ADMIN",
      isActive: true,
    } as never);
    const order: string[] = [];
    vi.mocked(prisma.$executeRaw).mockImplementation((async () => {
      order.push("lock");
      return undefined;
    }) as never);
    vi.mocked(prisma.user.count).mockImplementation((async () => {
      order.push("count");
      return 0;
    }) as never);

    await action(makePatch("admin-2", { isActive: false }));

    expect(order).toEqual(["lock", "count"]);
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });
});

describe("DELETE /api/users/:id — your own account", () => {
  it("refuses to let an admin delete their own account", async () => {
    const res = await action(makeDelete("admin-1"));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "CANNOT_DELETE_SELF" });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/users/:id — admin-floor invariant (AUTH-04)", () => {
  it("blocks deleting the last other active ADMIN", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "admin-2",
      name: "Peer Admin",
      email: "peer@test.local",
      role: "ADMIN",
      isActive: true,
    } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(0);

    const res = await action(makeDelete("admin-2"));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "ADMIN_FLOOR_VIOLATION" });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it("allows deleting an ADMIN when another active ADMIN remains", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "admin-2",
      name: "Peer Admin",
      email: "peer@test.local",
      role: "ADMIN",
      isActive: true,
    } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(1);
    vi.mocked(prisma.user.delete).mockResolvedValue({
      id: "admin-2",
      name: "Peer Admin",
      email: "peer@test.local",
    } as never);

    const res = await action(makeDelete("admin-2"));

    expect(res.status).toBe(204);
    expect(prisma.user.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "admin-2" } }),
    );
  });

  it("does not run the floor check when deleting a non-ADMIN", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "student-1",
      name: "Student",
      email: "student@test.local",
      role: "STUDENT",
      isActive: true,
    } as never);
    vi.mocked(prisma.user.delete).mockResolvedValue({
      id: "student-1",
      name: "Student",
      email: "student@test.local",
    } as never);

    const res = await action(makeDelete("student-1"));

    expect(res.status).toBe(204);
    expect(prisma.user.count).not.toHaveBeenCalled();
    expect(prisma.aIInteraction.updateMany).toHaveBeenCalledWith({
      where: { userId: "student-1" },
      data: { query: "", response: "" },
    });
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "USER_DELETED", entityId: "student-1" }),
    );
  });
});

describe("PATCH /api/users/:id — authorizedUnits assignment (#297)", () => {
  it.each(["STUDENT", "INSTRUCTOR", "ADMIN"] as const)(
    "allows an ordinary %s edit with an empty authorizedUnits array (#967)",
    async (role) => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ role } as never);

      const res = await action(
        makePatch(`${role.toLowerCase()}-1`, {
          name: `Updated ${role}`,
          authorizedUnits: [],
        }),
      );

      expect(res.status).toBe(200);
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            name: `Updated ${role}`,
            authorizedUnits: [],
          },
        }),
      );
    },
  );

  it("accepts valid units on a UNIT_ADMIN target", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "UNIT_ADMIN" } as never);
    const res = await action(makePatch("ua-1", { authorizedUnits: ["COSC", "MATH"] }));
    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { authorizedUnits: ["COSC", "MATH"] },
      }),
    );
  });

  it("rejects an invalid subject code with 400 (§541 Discipline check)", async () => {
    const res = await action(makePatch("ua-1", { authorizedUnits: ["cosc"] }));
    expect(res.status).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-UNIT_ADMIN target with 422 ROLE_MISMATCH", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "INSTRUCTOR" } as never);
    const res = await action(makePatch("instr-1", { authorizedUnits: ["COSC"] }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "ROLE_MISMATCH" });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("accepts units when the same request promotes the target to UNIT_ADMIN", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);
    const res = await action(
      makePatch("u-promote", { role: "UNIT_ADMIN", authorizedUnits: ["COSC"] }),
    );
    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { role: "UNIT_ADMIN", authorizedUnits: ["COSC"] },
      }),
    );
  });

  it.each(["STUDENT", "INSTRUCTOR", "ADMIN"] as const)(
    "clears stale units when demoting a UNIT_ADMIN to %s (#967)",
    async (role) => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "UNIT_ADMIN" } as never);

      const res = await action(makePatch("ua-demote", { role }));

      expect(res.status).toBe(200);
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { role, authorizedUnits: [] },
        }),
      );
    },
  );

  it("updates the authorized units of an existing UNIT_ADMIN (#967)", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "UNIT_ADMIN" } as never);

    const res = await action(makePatch("ua-1", { authorizedUnits: ["STAT", "DATA"] }));

    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { authorizedUnits: ["STAT", "DATA"] },
      }),
    );
  });

  it("returns 404 when the target user does not exist", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const res = await action(makePatch("ghost", { authorizedUnits: ["COSC"] }));
    expect(res.status).toBe(404);
  });
});

describe("PATCH /api/users/:id — TA course reconciliation (#967)", () => {
  it("assigns selected courses to an effective STUDENT in the user update transaction", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);
    vi.mocked(prisma.course.findMany).mockResolvedValue([{ id: "course-1" }] as never);
    // previous TA rows, INSTRUCTOR rows to convert (#2112), existing enrollments
    vi.mocked(prisma.enrollment.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const res = await action(makePatch("student-1", { taCourseIds: ["course-1"] }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.enrollment.create).toHaveBeenCalledWith({
      data: { courseId: "course-1", userId: "student-1", role: "TA", isActive: true },
    });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "student-1", isTestStudent: false },
        select: expect.objectContaining({
          _count: {
            select: expect.objectContaining({
              enrollments: {
                where: { role: "STUDENT", isActive: true },
              },
            }),
          },
        }),
      }),
    );
    expect(body._count).toEqual(
      expect.objectContaining({ enrolledCourses: 0, assistedCourses: 1 }),
    );
    expect(body.taCourseIds).toEqual(["course-1"]);
    expect(prisma.enrollment.findMany).toHaveBeenCalledTimes(3);
  });

  it("rejects non-empty TA courses when the effective platform role is not STUDENT", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "INSTRUCTOR" } as never);

    const res = await action(makePatch("instructor-1", { taCourseIds: ["course-1"] }));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "TA_ROLE_MISMATCH" });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("clears active TA assignments when changing away from STUDENT", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);

    const res = await action(makePatch("student-1", { role: "INSTRUCTOR" }));

    expect(res.status).toBe(200);
    expect(prisma.enrollment.updateMany).toHaveBeenCalledWith({
      where: { userId: "student-1", role: "TA", isActive: true },
      data: { isActive: false },
    });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ role: "INSTRUCTOR" }),
      }),
    );
  });

  it("rejects assigning a course with an existing INSTRUCTOR enrollment", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);
    vi.mocked(prisma.course.findMany).mockResolvedValue([{ id: "course-1" }] as never);
    vi.mocked(prisma.enrollment.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "enrollment-1", courseId: "course-1", role: "INSTRUCTOR", isActive: true },
      ] as never);

    const res = await action(makePatch("student-1", { taCourseIds: ["course-1"] }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "TA_INSTRUCTOR_ENROLLMENT_CONFLICT" });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("audit-logs TA course assignments and removals with affected course IDs", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);
    vi.mocked(prisma.course.findMany).mockResolvedValue([{ id: "course-new" }] as never);
    vi.mocked(prisma.enrollment.findMany)
      .mockResolvedValueOnce([{ courseId: "course-old" }] as never)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const res = await action(
      makePatch("student-1", { role: "STUDENT", taCourseIds: ["course-new"] }),
    );

    expect(res.status).toBe(200);
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: "USER_TA_COURSES_CHANGED",
        entityId: "target",
        details: expect.objectContaining({
          taCourseIdsAdded: ["course-new"],
          taCourseIdsRemoved: ["course-old"],
        }),
      }),
    );
    expect(prisma.enrollment.updateMany).toHaveBeenCalledWith({
      where: {
        userId: "student-1",
        role: "TA",
        isActive: true,
        courseId: { notIn: ["course-new"] },
      },
      data: { role: "STUDENT", isActive: true },
    });
    expect(prisma.enrollment.findMany).toHaveBeenCalledTimes(3);
  });

  it("logs USER_UPDATED, not a TA change or reactivation, when the edit form saves a rename", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "UNIT_ADMIN",
      isActive: true,
    } as never);
    vi.mocked(prisma.enrollment.findMany).mockResolvedValue([]);

    // The real dialog always sends isActive: true alongside the TA course list.
    const res = await action(
      makePatch("unit-admin-1", { name: "Renamed", isActive: true, taCourseIds: [] }),
    );

    expect(res.status).toBe(200);
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "USER_UPDATED" }),
    );
  });

  it("logs USER_REACTIVATED only when an inactive user is set active", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "UNIT_ADMIN",
      isActive: false,
    } as never);
    vi.mocked(prisma.enrollment.findMany).mockResolvedValue([]);

    const res = await action(makePatch("unit-admin-1", { isActive: true, taCourseIds: [] }));

    expect(res.status).toBe(200);
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "USER_REACTIVATED" }),
    );
  });

  it("logs USER_DEACTIVATED, not a TA change, when only isActive is sent for a TA", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "STUDENT",
      isActive: true,
    } as never);
    vi.mocked(prisma.enrollment.findMany).mockResolvedValue([{ courseId: "course-1" }] as never);

    const res = await action(makePatch("student-1", { isActive: false }));

    expect(res.status).toBe(200);
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: "USER_DEACTIVATED",
        details: expect.objectContaining({
          taCourseIdsAdded: undefined,
          taCourseIdsRemoved: undefined,
        }),
      }),
    );
  });

  it("logs USER_UPDATED for a name-only update of a TA without taCourseIds", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "STUDENT",
      isActive: true,
    } as never);
    vi.mocked(prisma.enrollment.findMany).mockResolvedValue([{ courseId: "course-1" }] as never);

    const res = await action(makePatch("student-1", { name: "Renamed" }));

    expect(res.status).toBe(200);
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "USER_UPDATED" }),
    );
  });

  it("audit-logs the previous and new platform roles plus TA courses cleared by demotion", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "STUDENT" } as never);
    vi.mocked(prisma.enrollment.findMany).mockResolvedValueOnce([
      { courseId: "course-1" },
    ] as never);

    const res = await action(makePatch("student-1", { role: "INSTRUCTOR" }));

    expect(res.status).toBe(200);
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionCode: "USER_ROLE_CHANGED",
        details: expect.objectContaining({
          previousRole: "STUDENT",
          newRole: "INSTRUCTOR",
          taCourseIdsAdded: [],
          taCourseIdsRemoved: ["course-1"],
        }),
      }),
    );
    expect(prisma.enrollment.findMany).toHaveBeenCalledTimes(1);
  });
});
