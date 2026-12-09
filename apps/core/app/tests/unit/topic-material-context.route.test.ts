// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));
vi.mock("~/lib/auth/course-access.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/auth/course-access.server")>()),
  resolveCourseAccessGate: vi.fn(),
}));
vi.mock("~/lib/errors.server", () => ({
  withErrorResponse: (fn: () => Promise<Response>) => fn(),
}));
vi.mock("~/lib/materials/topic-context.server", () => ({
  getTopicMaterialContext: vi.fn(),
  TopicContextError: class extends Error {},
}));
import { getRequestSession } from "~/lib/auth/request-session.server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { getTopicMaterialContext } from "~/lib/materials/topic-context.server";
import { action } from "~/routes/api/courses.topic-material-context";

const run = () =>
  action({
    request: new Request("http://localhost/api/courses/c/topic-material-context", {
      method: "POST",
      body: JSON.stringify({ topicIds: ["t"], query: "for loops" }),
    }),
    params: { courseId: "c" },
    context: {},
  } as never);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRequestSession).mockResolvedValue({ user: { id: "u" } } as never);
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({
    course: { id: "c" },
    access: { level: "ta", rank: 1 },
  } as never);
  vi.mocked(getTopicMaterialContext).mockResolvedValue({ sources: [] });
});
it("requires a signed-in user", async () => {
  vi.mocked(getRequestSession).mockResolvedValue(null);
  expect((await run()).status).toBe(401);
  expect(getTopicMaterialContext).not.toHaveBeenCalled();
});
it("denies students even if they can access the course", async () => {
  vi.mocked(resolveCourseAccessGate).mockResolvedValue({
    course: { id: "c" },
    access: { level: "student", rank: 0 },
  } as never);
  expect((await run()).status).toBe(403);
  expect(getTopicMaterialContext).not.toHaveBeenCalled();
});
it("allows a live TA and disables response caching", async () => {
  const response = await run();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(getTopicMaterialContext).toHaveBeenCalledWith("c", ["t"], "for loops");
});
