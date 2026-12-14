import { expect, it, vi } from "vitest";
import { loader } from "~/routes/api/student-preview-session";
import { getRequestSession } from "~/lib/auth/request-session.server";
import {
  getPublishedStudentPreviewCourse,
  hasStudentPreview,
} from "~/lib/courses/student-preview.server";

vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));
vi.mock("~/lib/courses/student-preview.server", () => ({
  hasStudentPreview: vi.fn(),
  getPublishedStudentPreviewCourse: vi.fn(),
}));

it("only validates a session with a live cookie and a published course the user teaches", async () => {
  vi.mocked(getRequestSession).mockResolvedValue({
    user: { id: "teacher" },
    session: { id: "session" },
  } as never);
  vi.mocked(hasStudentPreview).mockResolvedValue(true);
  vi.mocked(getPublishedStudentPreviewCourse).mockResolvedValue({
    id: "course",
    name: "Course",
    code: "DATA301",
    description: null,
    term: "W1",
    year: 2026,
  });
  const args = {
    request: new Request("https://example.test/api/student-preview/course/session"),
    params: { courseId: "course" },
    context: undefined,
  } as unknown as Parameters<typeof loader>[0];

  const authorized = await loader(args);
  expect(authorized.status).toBe(200);
  expect(await authorized.json()).toMatchObject({ id: "course", name: "Course" });
  expect(getPublishedStudentPreviewCourse).toHaveBeenCalledWith("teacher", "course");
  vi.mocked(getPublishedStudentPreviewCourse).mockResolvedValue(null);
  expect((await loader(args)).status).toBe(403);
  vi.mocked(hasStudentPreview).mockResolvedValue(false);
  vi.mocked(getPublishedStudentPreviewCourse).mockClear();
  expect((await loader(args)).status).toBe(403);
  expect(getPublishedStudentPreviewCourse).not.toHaveBeenCalled();
});
