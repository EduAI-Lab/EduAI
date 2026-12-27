import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { CourseDetailManagerView } from "~/components/courses/course-detail-manager-view";
import type { CourseDetailManagerCourse } from "~/components/courses/course-detail-manager-view";
import { CourseDetailTaView } from "~/components/courses/course-detail-ta-view";
import { CourseDetailStudentView } from "~/components/courses/course-detail-student-view";
import type { CourseMaterial } from "~/hooks/api/use-course-materials";
import type { CourseTopic } from "~/hooks/api/use-course-topics";
import { PolicyProvider, type PolicyValues } from "~/components/policy/policy-gate";

// TabsContent uses forceMount so all content is always in DOM.

vi.mock("~/hooks/use-api-keys", () => ({
  useApiKeys: () => ({ apiKeys: {} }),
}));

vi.mock("~/components/course-materials-upload", () => ({
  CourseMaterialsUpload: () => <div data-testid="upload-widget">Upload widget</div>,
}));

// No PolicyProvider is rendered, so usePolicyGate falls back to the empty
// context and every flag resolves to its code default — which is what these
// assertions expect (e.g. tas.canManageTopics defaults off → greyed).

const COURSE: CourseDetailManagerCourse = {
  id: "c1",
  code: "COSC 101",
  name: "Intro to CS",
  description: "A great course",
  term: "Fall",
  year: 2025,
  isActive: true,
  aiInstructions: "Be helpful",
  instructorId: "user-instructor",
  department: "COSC",
  startDate: "2025-09-01",
  endDate: "2025-12-15",
  isPublished: true,
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
  courseScopeGuardrailEnabled: false,
};

const MATERIAL: CourseMaterial = {
  id: "m1",
  courseId: "c1",
  title: "Lecture 1",
  mimeType: "application/pdf",
  fileSize: 1024,
  status: "READY",
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
  processedAt: null,
};

const TOPIC: CourseTopic = {
  id: "t1",
  courseId: "c1",
  name: "Variables",
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

const NOOP = async () => {};
const onFilesSelect = vi.fn();
const STAFF_PROPS = {
  canPreviewAsStudent: false,
  tas: [],
  courseInstructors: [],
  onAddInstructor: NOOP,
  onRemoveInstructor: NOOP,
  onSetPrimaryInstructor: NOOP,
  onAddTA: NOOP,
  onRemoveTA: NOOP,
  onEnrollStudent: NOOP,
  onRemoveEnrollment: NOOP,
};

function wrap(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

function wrapWithPolicies(ui: React.ReactElement, policies: PolicyValues) {
  return render(
    <MemoryRouter>
      <PolicyProvider policies={policies}>{ui}</PolicyProvider>
    </MemoryRouter>,
  );
}

// Manager view (admin / unit / instructor)
describe("CourseDetailManagerView", () => {
  it("renders all four sections including Enrollments", () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="instructor"
        topics={[]}
        enrollments={[]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    expect(screen.getByRole("region", { name: /overview/i, hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /materials/i, hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /topics/i, hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: /enrollments/i, hidden: true })).toBeInTheDocument();
  });

  it('renders "Upload material" button in Materials content', () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="instructor"
        topics={[]}
        enrollments={[]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    expect(screen.getAllByRole("button", { name: /upload material/i }).length).toBeGreaterThan(0);
  });

  it('shows topic "Add" form in Topics content for instructor', () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="instructor"
        topics={[]}
        enrollments={[]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    expect(screen.getByPlaceholderText(/new topic name/i)).toBeInTheDocument();
    // Exact match: the staff tab also renders an "Add TAs" search-select button
    // (#1042), which would also match a loose /add/i query.
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it('does NOT show topic "Add" form for unit access (no canManageTopics false path needed — unit CAN manage)', () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="unit"
        topics={[TOPIC]}
        enrollments={[]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    // unit access can manage topics
    expect(screen.getByPlaceholderText(/new topic name/i)).toBeInTheDocument();
  });

  it("shows remove control for student enrollments when instructor can manage students", () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="instructor"
        topics={[]}
        enrollments={[
          {
            id: "enr-1",
            courseId: "c1",
            userId: "student-1",
            userEmail: "student@test.com",
            userName: "Student One",
            studentNumber: null,
            role: "STUDENT",
            isActive: true,
            enrolledAt: null,
          },
        ]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    expect(screen.getByRole("button", { name: /remove student/i })).toBeInTheDocument();
  });

  it("shows student number when enrollment includes one", () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="instructor"
        topics={[]}
        enrollments={[
          {
            id: "enr-1",
            courseId: "c1",
            userId: "student-1",
            userEmail: "student@test.com",
            userName: "Student One",
            studentNumber: "12345678",
            role: "STUDENT",
            isActive: true,
            enrolledAt: null,
          },
        ]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    expect(screen.getByText(/Student #12345678/)).toBeInTheDocument();
  });

  it("does not show instructor section on Enrollments tab", () => {
    wrap(
      <CourseDetailManagerView
        course={COURSE}
        access="instructor"
        topics={[]}
        enrollments={[
          {
            id: "enr-inst",
            courseId: "c1",
            userId: "user-instructor",
            userEmail: "inst@test.com",
            userName: "Dr. Instructor",
            studentNumber: null,
            role: "INSTRUCTOR",
            isActive: true,
            enrolledAt: null,
          },
        ]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        onCreateTopic={NOOP}
        onDeleteTopic={NOOP}
        {...STAFF_PROPS}
      />,
    );
    expect(screen.queryByText("No instructors enrolled.")).not.toBeInTheDocument();
    expect(screen.queryByText("Dr. Instructor")).not.toBeInTheDocument();
  });
});

// TA view
const TA_PROPS = {
  onCreateTopic: NOOP,
  onDeleteTopic: NOOP,
};

describe("CourseDetailTaView", () => {
  it("does NOT render an Enrollments section (§6)", () => {
    wrap(
      <CourseDetailTaView
        course={COURSE}
        topics={[]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        {...TA_PROPS}
      />,
    );
    expect(
      screen.queryByRole("region", { name: /enrollments/i, hidden: true }),
    ).not.toBeInTheDocument();
  });

  it('renders "Upload material" button in Materials content', () => {
    wrap(
      <CourseDetailTaView
        course={COURSE}
        topics={[]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        {...TA_PROPS}
      />,
    );
    expect(screen.getAllByRole("button", { name: /upload material/i }).length).toBeGreaterThan(0);
  });

  it("disables own-material actions and hides embedding settings when material management is off", () => {
    wrapWithPolicies(
      <CourseDetailTaView
        course={COURSE}
        topics={[]}
        materials={[{ ...MATERIAL, uploadedBy: "user-ta" }]}
        onFilesSelect={onFilesSelect}
        courseId="c1"
        currentUserId="user-ta"
        {...TA_PROPS}
      />,
      { "tas.canManageMaterials": false },
    );
    expect(screen.getByRole("button", { name: /rename material/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /delete material/i })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /embedding settings/i })).not.toBeInTheDocument();
  });

  it("shows the topic add form greyed-out (disabled, not hidden) when canManageTopics is off (#807)", () => {
    wrap(
      <CourseDetailTaView
        course={COURSE}
        topics={[TOPIC]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        {...TA_PROPS}
      />,
    );
    // §807: the form stays visible but inert so the TA sees the capability exists.
    const input = screen.getByPlaceholderText(/new topic name/i);
    expect(input).toBeInTheDocument();
    expect(input).toBeDisabled();
  });

  it("shows topic names read-only", () => {
    wrap(
      <CourseDetailTaView
        course={COURSE}
        topics={[TOPIC]}
        materials={[]}
        onFilesSelect={onFilesSelect}
        {...TA_PROPS}
      />,
    );
    // Topic name appears in both the hero quick-chips and the Topics tab
    expect(screen.getAllByText("Variables").length).toBeGreaterThan(0);
  });

  it("shows a TA every material's category read-only, own upload or not (#1910)", () => {
    wrap(
      <CourseDetailTaView
        course={COURSE}
        topics={[]}
        materials={[
          {
            ...MATERIAL,
            id: "m-own",
            uploadedBy: "user-ta",
            category: "SOLUTION",
            categoryConfirmed: true,
          },
          {
            ...MATERIAL,
            id: "m-other",
            uploadedBy: "someone-else",
            category: "QUIZ",
            categoryConfirmed: false,
          },
        ]}
        onFilesSelect={onFilesSelect}
        courseId="c1"
        currentUserId="user-ta"
        {...TA_PROPS}
      />,
    );
    expect(screen.getByText("Solution")).toBeInTheDocument();
    expect(screen.getByText("Quiz")).toBeInTheDocument();
    expect(screen.getByText("Suggested")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Material category" })).not.toBeInTheDocument();
  });

  it("names the file in the delete confirmation (#1937)", () => {
    wrapWithPolicies(
      <CourseDetailTaView
        course={COURSE}
        topics={[]}
        materials={[{ ...MATERIAL, uploadedBy: "user-ta" }]}
        onFilesSelect={onFilesSelect}
        onDeleteMaterial={NOOP}
        courseId="c1"
        currentUserId="user-ta"
        {...TA_PROPS}
      />,
      { "tas.canManageMaterials": true },
    );
    fireEvent.click(screen.getByRole("button", { name: /delete material/i }));
    expect(screen.getByText("Delete “Lecture 1”?")).toBeInTheDocument();
    // Deletes are soft: a re-upload restores the file, so "cannot be undone" was wrong.
    expect(screen.getByText(/re-uploading the same file restores it/i)).toBeInTheDocument();
    expect(screen.queryByText(/cannot be undone/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/topic suggestions that came only from this file/i),
    ).toBeInTheDocument();
  });
});

// Student view (#1962: course chat is the main action; files only where shared, #2002)
describe("CourseDetailStudentView", () => {
  it("does NOT render an Enrollments section", () => {
    wrap(<CourseDetailStudentView course={COURSE} topics={[]} />);
    expect(
      screen.queryByRole("region", { name: /enrollments/i, hidden: true }),
    ).not.toBeInTheDocument();
  });

  it("does NOT have a Topics management section", () => {
    wrap(<CourseDetailStudentView course={COURSE} topics={[TOPIC]} />);
    expect(
      screen.queryByRole("region", { name: /^topics$/i, hidden: true }),
    ).not.toBeInTheDocument();
    // Topic names shown as badges in the hero
    expect(screen.getByText("Variables")).toBeInTheDocument();
  });

  it("shows no upload controls, and tells students the course already has its materials", () => {
    wrap(<CourseDetailStudentView course={COURSE} topics={[TOPIC]} />);
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("upload-widget")).not.toBeInTheDocument();
    expect(
      screen.getByText(/this course already knows the materials your instructor shared/i),
    ).toBeInTheDocument();
  });

  it("makes course chat for this course the page's main action", () => {
    wrap(<CourseDetailStudentView course={COURSE} topics={[]} />);
    const chat = screen.getByRole("link", { name: /chat about this course/i });
    expect(chat).toHaveAttribute("href", "/chat?courseId=c1");
  });

  it("shows the department on the banner, without Active/Inactive", () => {
    wrap(<CourseDetailStudentView course={COURSE} topics={[]} />);
    const banner = screen.getByRole("banner");
    expect(banner).toHaveTextContent("COSC 101 · 2025-26W1 · COSC");
    expect(within(banner).queryByText(/^(Active|Inactive)$/)).not.toBeInTheDocument();
  });

  it("lists the course's files only where the course shares them (#2002)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ materials: [MATERIAL], nextCursor: null }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { unmount } = wrap(
        <CourseDetailStudentView course={{ ...COURSE, studentFilesVisible: false }} topics={[]} />,
      );
      expect(screen.queryByText("Course files")).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
      unmount();

      wrap(
        <CourseDetailStudentView course={{ ...COURSE, studentFilesVisible: true }} topics={[]} />,
      );
      expect(await screen.findByRole("button", { name: "Preview Lecture 1" })).toBeEnabled();
      expect(fetchMock).toHaveBeenCalledWith("/api/courses/c1/materials");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
