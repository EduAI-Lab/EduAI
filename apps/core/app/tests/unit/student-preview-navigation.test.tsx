// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";

const { useLoaderData } = vi.hoisted(() => ({ useLoaderData: vi.fn() }));
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router")>()),
  useLoaderData,
}));
vi.mock("~/components/courses/course-detail-student-view", () => ({
  CourseDetailStudentView: ({
    preview,
  }: {
    preview: { files: React.ReactNode; chatHref: string };
  }) => (
    <>
      <a href={preview.chatHref}>Preview Course Chat</a>
      {preview.files}
    </>
  ),
}));
vi.mock("~/lib/auth/request-session.server", () => ({}));
vi.mock("~/lib/courses/student-preview.server", () => ({}));
vi.mock("~/lib/not-found.server", () => ({}));
vi.mock("~/routes/api/chat", () => ({}));

import StudentPreviewPage from "~/routes/student-preview.$courseId";

it.each([true, false])(
  "keeps navigation in preview when student files visibility is %s",
  (visible) => {
    const current = { id: "one", name: "Introduction", code: "DATA 301", isPublished: true };
    useLoaderData.mockReturnValue({
      current,
      courses: [current, { id: "two", name: "Practice", code: "DATA 302", isPublished: false }],
      view: {
        course: { studentFilesVisible: visible },
        topics: [],
        tas: [],
        files: [],
        page: 2,
        hasMore: true,
      },
    });
    const { unmount } = render(
      <MemoryRouter>
        <StudentPreviewPage />
      </MemoryRouter>,
    );
    for (const name of ["Switch app", "Account", "Dashboard", "Help"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByRole("navigation", { name: "Student preview navigation" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Previewing as a student" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Preview Course Chat" }).getAttribute("href")).toBe(
      "/student-preview/one?tool=chat",
    );
    fireEvent.click(screen.getByRole("link", { name: /^Courses$/ }));
    expect(screen.getByText("Introduction", { exact: true }).closest("details")?.open).toBe(true);
    expect(screen.getByRole("link", { name: /DATA 302.*Unpublished/ }).getAttribute("href")).toBe(
      "/student-preview/two",
    );
    expect(screen.queryByRole("link", { name: "Course files" })?.getAttribute("href")).toBe(
      visible ? "#course-files" : undefined,
    );
    if (visible) {
      expect(screen.getByRole("link", { name: "Previous page" }).getAttribute("href")).toBe(
        "/student-preview/one?page=1#course-files",
      );
      expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe(
        "/student-preview/one?page=3#course-files",
      );
    }
    unmount();
  },
);

it("offers an explicit restart or return after preview ends", () => {
  useLoaderData.mockReturnValue({ expired: true, courseId: "one" });
  const { unmount } = render(
    <MemoryRouter>
      <StudentPreviewPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: "Student preview has ended" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Restart preview" }).closest("form")?.getAttribute("action"),
  ).toBe("/student-preview/one");
  expect(screen.getByRole("link", { name: "Return to instructor view" }).getAttribute("href")).toBe(
    "/courses/one",
  );
  unmount();
});

it("opens Course Chat above the fold and provides a route back", () => {
  const current = { id: "one", name: "Introduction", code: "DATA 301", isPublished: true };
  useLoaderData.mockReturnValue({
    current,
    courses: [current],
    view: { course: {} },
    chatOpen: true,
    chatLimits: { messageChars: 8000, totalChars: 64_000, messageCount: 25 },
  });
  const { unmount } = render(
    <MemoryRouter>
      <StudentPreviewPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole("textbox", { name: "Ask about this course" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Back to course preview" }).getAttribute("href")).toBe(
    "/student-preview/one",
  );
  expect(screen.queryByRole("link", { name: "Preview Course Chat" })).toBeNull();
  unmount();
});

it("cancels a pending preview reply on Stop", () => {
  const current = { id: "one", name: "Intro", code: "DATA 301", isPublished: true };
  useLoaderData.mockReturnValue({
    current,
    courses: [current],
    view: { course: {} },
    chatOpen: true,
    chatLimits: { messageChars: 8000, totalChars: 64_000, messageCount: 25 },
  });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const { unmount } = render(
    <MemoryRouter>
      <StudentPreviewPage />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Ask about this course" }), {
    target: { value: "Question" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const signal = fetchMock.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(signal?.aborted).toBe(true);
  unmount();
  fetchMock.mockRestore();
});
