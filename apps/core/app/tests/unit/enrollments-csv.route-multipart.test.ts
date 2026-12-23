// @vitest-environment node

import type { ActionFunctionArgs } from "react-router";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));
vi.mock("~/lib/auth/course-access.server", () => ({ resolveCourseAccessGate: vi.fn() }));
vi.mock("~/lib/courses/enrollments-csv.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/courses/enrollments-csv.server")>();
  return { ...actual, importEnrollmentRows: vi.fn() };
});
vi.mock("~/lib/logging.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/logging.server")>();
  return { ...actual, logAuditAction: vi.fn(async () => {}) };
});
vi.mock("~/lib/policy.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/policy.server")>();
  return {
    ...actual,
    getPolicy: vi.fn(
      async (key: keyof typeof actual.POLICY_FLAGS) => actual.POLICY_FLAGS[key].default,
    ),
    logPolicyDenial: vi.fn(),
  };
});

import { action } from "~/routes/api/courses.enrollments.csv";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { importEnrollmentRows } from "~/lib/courses/enrollments-csv.server";

function post(body: string, contentType: string): ActionFunctionArgs {
  const request = new Request("http://localhost/api/courses/course-1/enrollments/csv", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
  });
  return {
    request,
    params: { id: "course-1" },
    url: new URL(request.url),
    pattern: "/api/courses/:id/enrollments/csv",
    // SAFETY: the route never reads the router context.
    context: {} as ActionFunctionArgs["context"],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRequestSession).mockResolvedValue({
    user: { id: "instructor-1", role: "INSTRUCTOR" },
  } as never);
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({
    course: { id: "course-1", isPublished: true, deletedAt: null } as never,
    access: { level: "instructor", rank: 2 } as never,
  });
});

describe("POST /api/courses/:id/enrollments/csv — malformed multipart (#1852)", () => {
  it("422s a multipart Content-Type with no boundary", async () => {
    const res = await action(post("email\na@test.edu\n", "multipart/form-data"));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("INVALID_MULTIPART");
    expect(importEnrollmentRows).not.toHaveBeenCalled();
  });

  it("422s a body whose framing does not match the declared boundary", async () => {
    const res = await action(
      post("not a multipart body at all", "multipart/form-data; boundary=xyz"),
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("INVALID_MULTIPART");
  });
});
