import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { AI_TUTOR_TOOL } from "@eduai/ui";

import { DashboardStudentView } from "~/components/dashboard/DashboardStudentView";
import type { Course } from "~/lib/types";

// The dashboard route sits inside the AuthProvider; stub what the shared layout reads from it.
vi.mock("~/hooks/useLocalUser", () => ({
  useLocalUser: () => ({ user: { id: "s1", name: "Student", role: "STUDENT" } }),
}));
vi.mock("~/hooks/useAtPermissions", () => ({
  useAtPermissions: () => ({ canPublishContent: false, canPreviewAsStudent: false }),
}));
vi.mock("~/components/courses/useCoursePublishToggle", () => ({
  useCoursePublishToggle: () => ({ requestToggle: vi.fn(), dialog: null }),
}));

function renderView(courses: Course[]) {
  return render(
    <MemoryRouter>
      <DashboardStudentView courses={courses} submissions={[]} />
    </MemoryRouter>,
  );
}

const COURSES: Course[] = [
  {
    id: 1,
    code: "CS 101",
    title: "Course A",
    isPublished: true,
    progress: { completed: 3, total: 6, percentage: 50 },
  },
  {
    id: 2,
    code: "CS 102",
    title: "Course B",
    isPublished: true,
    progress: { completed: 2, total: 4, percentage: 50 },
  },
];

describe("DashboardStudentView at a glance", () => {
  // #2031: course.progress counts activities, so the panel must say activities, not lessons.
  it("labels the aggregated progress as activities (#2031)", () => {
    renderView(COURSES);
    const glance = within(screen.getByRole("region", { name: "At a glance" }));
    expect(glance.getByText("Activities completed")).toBeInTheDocument();
    expect(glance.getByText("5 of 10")).toBeInTheDocument();
    expect(screen.queryByText(/lessons? complete/i)).not.toBeInTheDocument();
  });

  it("says no activities yet when there is nothing to track", () => {
    renderView([]);
    const glance = within(screen.getByRole("region", { name: "At a glance" }));
    expect(glance.getByText("None yet")).toBeInTheDocument();
  });
});

describe("DashboardStudentView layout (#2209)", () => {
  it("puts the courses first, with the stats and resume panel on the side", () => {
    renderView(COURSES);
    const heading = screen.getByRole("heading", { name: "Your courses" });
    const side = screen.getByRole("complementary", { name: "Activity" });
    // The course grid comes before the side column in the page.
    expect(heading.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(side).getByRole("region", { name: "Continue learning" })).toBeInTheDocument();
    expect(within(side).getByRole("region", { name: "At a glance" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "CS 101 · Course A" })).toHaveAttribute(
      "href",
      "/student/courses/1",
    );
  });

  it("drops the chart row and quick actions", () => {
    renderView(COURSES);
    expect(screen.queryByText("Course status")).not.toBeInTheDocument();
    expect(screen.queryByText("Quick actions")).not.toBeInTheDocument();
  });

  it("says when the student has no courses yet", () => {
    renderView([]);
    expect(screen.getByText("No enrolled courses yet.")).toBeInTheDocument();
  });

  // #2206: a course card's way in is a labelled button in AI Tutor's colour.
  it("gives each course card a labelled Continue button in AI Tutor's colour", () => {
    renderView(COURSES);
    const nav = screen.getByRole("navigation", { name: "CS 101 sections" });
    const button = within(nav).getByRole("link", { name: "Continue" });
    expect(button).toHaveAttribute("href", "/student/courses/1");
    expect(button.getAttribute("style")).toContain(AI_TUTOR_TOOL.color);
  });
});

describe("DashboardStudentView quick actions", () => {
  // #2205: students use the campus models, so the dashboard doesn't send them to manage providers.
  it("offers no AI providers settings card", () => {
    renderView([]);
    expect(screen.getByText("View courses")).toBeInTheDocument();
    expect(screen.queryByText("Open settings")).not.toBeInTheDocument();
    expect(screen.queryByText(/AI providers/i)).not.toBeInTheDocument();
  });
});
