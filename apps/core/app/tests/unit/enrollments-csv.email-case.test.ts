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
});

describe("importEnrollmentRows email case (#1850)", () => {
  it("imports a CSV row for a user stored with a mixed-case email", async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: "user-1", email: "Alice@ubc.ca" }]);
    addEnrollmentMock.mockResolvedValue({
      status: "201",
      enrollment: { id: "enr-1", userId: "user-1", role: "STUDENT" },
    } as Awaited<ReturnType<typeof addEnrollment>>);

    const summary = await importEnrollmentRows(
      "course-1",
      [{ line: 2, email: "alice@ubc.ca", role: "STUDENT" }],
      [],
      2,
    );

    expect(summary.imported).toBe(1);
    expect(summary.errors).toEqual([]);
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isTestStudent: false,
          OR: [{ email: { equals: "alice@ubc.ca", mode: "insensitive" } }],
        },
      }),
    );
  });
});
