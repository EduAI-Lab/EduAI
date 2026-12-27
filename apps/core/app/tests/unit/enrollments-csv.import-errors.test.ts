// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
}));

vi.mock("~/lib/prisma.server", () => ({ default: prismaMock }));

vi.mock("~/lib/courses/enrollments.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/courses/enrollments.server")>();
  return { ...actual, addEnrollment: vi.fn() };
});

import { importEnrollmentRows } from "~/lib/courses/enrollments-csv.server";
import { addEnrollment } from "~/lib/courses/enrollments.server";

const addEnrollmentMock = vi.mocked(addEnrollment);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("importEnrollmentRows — a row that throws does not abort the import (#1849)", () => {
  it("reports the thrown row, keeps going, and returns every success so the route can audit it", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      line: i + 2,
      email: `s${i + 1}@test.edu`,
      role: "STUDENT" as const,
    }));
    prismaMock.user.findMany.mockResolvedValue(
      rows.map((row, i) => ({ id: `user-${i + 1}`, email: row.email })),
    );
    let call = 0;
    addEnrollmentMock.mockImplementation(async (_courseId, payload) => {
      call += 1;
      if (call === 5) throw new Error("connection reset: secret-db-detail");
      return {
        status: "201",
        enrollment: { id: `enr-${call}`, userId: String(payload.userId), role: payload.role },
      } as Awaited<ReturnType<typeof addEnrollment>>;
    });

    const summary = await importEnrollmentRows("course-1", rows, [], 2);

    expect(summary.imported).toBe(9);
    expect(summary.created).toHaveLength(9);
    expect(summary.created.map((c) => c.email)).not.toContain("s5@test.edu");
    expect(summary.errors).toEqual([
      {
        line: 6,
        email: "s5@test.edu",
        code: "IMPORT_FAILED",
        message: 'Could not enroll "s5@test.edu" (unexpected error).',
      },
    ]);
    expect(JSON.stringify(summary)).not.toContain("secret-db-detail");
    expect(addEnrollmentMock).toHaveBeenCalledTimes(10);
  });
});
