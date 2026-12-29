// @vitest-environment node
//
// #2387: POST /api/courses/:courseId/material-passages — the AI Tutor server's
// once-per-turn passage fetch. It must prove both the service key (so solutions
// may leave Core) and the user's session (so student visibility applies).
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("~/lib/auth/guards.server", () => ({ requireServiceKey: vi.fn() }));
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));
vi.mock("~/lib/auth/course-access.server", () => ({ resolveCourseAccessGate: vi.fn() }));
vi.mock("~/lib/errors.server", () => ({
  withErrorResponse: (fn: () => Promise<Response>) => fn(),
}));
vi.mock("~/lib/materials/tutor-passages.server", () => ({ findTutorPassages: vi.fn() }));
import { requireServiceKey } from "~/lib/auth/guards.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { findTutorPassages } from "~/lib/materials/tutor-passages.server";
import { action } from "~/routes/api/courses.material-passages";

type PassageBody = { query?: string; limit?: number };

const url = "http://localhost/api/courses/c/material-passages";
const call = (request: Request) =>
  action({ request, params: { courseId: "c" }, context: {} } as never);
const run = (body: PassageBody = { query: "for loops" }) =>
  call(new Request(url, { method: "POST", body: JSON.stringify(body) }));

const asAccess = (level: string, rank: number) =>
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({
    course: { id: "c" },
    access: { level, rank },
  } as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireServiceKey).mockResolvedValue(null);
  vi.mocked(getRequestSession).mockResolvedValue({ user: { id: "u" } } as never);
  asAccess("student", 0);
  vi.mocked(findTutorPassages).mockResolvedValue({ tutorPassages: [], supervisorPassages: [] });
});

it("rejects a request without the service key", async () => {
  vi.mocked(requireServiceKey).mockResolvedValue(new Response(null, { status: 401 }));
  expect((await run()).status).toBe(401);
  expect(findTutorPassages).not.toHaveBeenCalled();
});

it("rejects a missing session", async () => {
  vi.mocked(getRequestSession).mockResolvedValue(null);
  expect((await run()).status).toBe(401);
  expect(findTutorPassages).not.toHaveBeenCalled();
});

it("404s an unknown course and 403s a user without access", async () => {
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({ course: null, access: null } as never);
  expect((await run()).status).toBe(404);
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({
    course: { id: "c" },
    access: null,
  } as never);
  expect((await run()).status).toBe(403);
  expect(findTutorPassages).not.toHaveBeenCalled();
});

it("rejects an empty or oversized query", async () => {
  expect((await run({ query: "   " })).status).toBe(400);
  expect((await run({ query: "x".repeat(2001) })).status).toBe(400);
  expect(findTutorPassages).not.toHaveBeenCalled();
});

it("searches with student visibility for a student and without it for staff", async () => {
  await run();
  expect(findTutorPassages).toHaveBeenLastCalledWith("c", "for loops", true, 6);
  asAccess("instructor", 2);
  await run();
  expect(findTutorPassages).toHaveBeenLastCalledWith("c", "for loops", false, 6);
});

it("rejects an out-of-range limit and disables caching", async () => {
  expect((await run({ query: "q", limit: 50 })).status).toBe(400);
  const response = await run({ query: "q", limit: 3 });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(findTutorPassages).toHaveBeenLastCalledWith("c", "q", true, 3);
});

it("rejects other methods", async () => {
  expect((await call(new Request(url, { method: "GET" }))).status).toBe(405);
});
