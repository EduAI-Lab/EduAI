import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router";
import StudentHome from "~/routes/student";
import type { Route } from "../../routes/+types/student";
import { AuthProvider } from "~/hooks/useLocalUser";
import { ShellBreadcrumbProvider } from "~/components/layout/ShellBreadcrumbContext";
import type { Course, Role } from "~/lib/types";

/**
 * #1208: the route now reads `useNavigation`/`useSearchParams` to drive
 * server-side search + filters, so it needs a real data router rather than the
 * plain `MemoryRouter` this used before.
 */
export function renderStudentHome(
  role: Role,
  courses: Course[],
  overrides: Partial<Route.ComponentProps["loaderData"]> = {},
  initialEntry = "/student",
) {
  const props = {
    loaderData: {
      courses,
      total: courses.length,
      page: 1,
      pageSize: 200,
      selection: { page: 1, search: "", filters: { term: [], status: [], progress: [] } },
      facets: { terms: [], statuses: [], progress: [] },
      ...overrides,
    },
  } as Route.ComponentProps;

  const router = createMemoryRouter(
    [
      {
        path: "/student",
        element: (
          <ShellBreadcrumbProvider>
            <StudentHome {...props} />
          </ShellBreadcrumbProvider>
        ),
      },
    ],
    { initialEntries: [initialEntry] },
  );

  return render(
    <AuthProvider initialUser={{ id: "u1", name: "User", role }}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
}

describe("StudentHome (#746 review: TA preview must stay student-shaped)", () => {
  const courses = [{ id: 1, title: "Course 1", isPublished: true }];

  it("renders the student course grid for a STUDENT", () => {
    renderStudentHome("STUDENT", courses as Course[]);
    expect(screen.getByRole("heading", { name: /· Course 1$/ })).toBeInTheDocument();
  });

  it("renders the same student course grid for a TA previewing /student", () => {
    renderStudentHome("TA", courses as Course[]);
    expect(screen.getByRole("heading", { name: /· Course 1$/ })).toBeInTheDocument();
  });
});

describe("StudentHome — StudentPreviewBanner exit link (#1660 follow-up)", () => {
  const courses = [{ id: 1, title: "Course 1", isPublished: true }];

  it("links an ADMIN previewer back to the instructor dashboard", () => {
    renderStudentHome("ADMIN", courses as Course[]);
    expect(screen.getByTestId("student-preview-exit")).toHaveAttribute("href", "/instructor");
  });
});

describe("StudentHome — empty course list tour anchor (#1746)", () => {
  it("tags the zero-courses empty state with the student-journey tour's emptyTarget", () => {
    renderStudentHome("STUDENT", []);
    expect(
      screen.getByText("No courses yet").closest('[data-tour="student-courses-empty"]'),
    ).not.toBeNull();
  });
});

describe("StudentHome — missing course notice (#2158)", () => {
  it("tells the student the course isn't published yet, with a link back to EduAI", () => {
    renderStudentHome("STUDENT", [], { missingCoreCourseId: "core-404" });

    expect(screen.getByText("This course isn't open in AI Tutor yet.")).toBeInTheDocument();
    expect(screen.getByText("Your instructor hasn't published it.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the course in EduAI" })).toHaveAttribute(
      "href",
      expect.stringMatching(/\/courses\/core-404$/),
    );
  });

  it("shows no notice on a plain visit", () => {
    renderStudentHome("STUDENT", []);

    expect(screen.queryByTestId("missing-course-notice")).not.toBeInTheDocument();
  });
});
