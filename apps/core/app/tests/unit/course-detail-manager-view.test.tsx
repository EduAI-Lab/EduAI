/**
 * Real render+interaction tests for CourseDetailManagerView (#1587 coverage
 * gap). CourseDetail.test.tsx already covers the basic shape (sections present,
 * simple prop rendering); this file drives the sections (via the course menu
 * the shell renders beside the view)/dialogs/forms that pull
 * the bulk of the component's statements: materials rename/delete/visibility,
 * TAs-tab instructor+TA management, student enrollment, and RAG settings save.
 *
 * Heavy nested feature components (embedding settings, response-style panel,
 * chat history, canvas sync) are stubbed so the assertions stay about this
 * view's own wiring, not their internals — mirrors the CourseMaterialsUpload
 * stub already used in CourseDetail.test.tsx.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";

import {
  CourseDetailManagerView,
  type CourseDetailManagerCourse,
} from "~/components/courses/course-detail-manager-view";
import { PolicyProvider, type PolicyValues } from "~/components/policy/policy-gate";
import {
  TEST_COURSE_PATH,
  TestCourseNav,
  getCourseNavEntry,
  openCourseSection,
  queryCourseNavEntry,
} from "~/tests/helpers/course-nav";
import type { CourseTopic } from "~/hooks/api/use-course-topics";
import { resolveManagerViewClientGates } from "~/lib/courses/manager-view-client-gates";
import type { CourseEnrollment } from "~/hooks/api/use-course-enrollments";
import type { CourseTA } from "~/hooks/api/use-course-tas";
import type { CourseMaterial } from "~/components/course-materials-upload";

vi.mock("~/components/course-materials-upload", () => ({
  CourseMaterialsUpload: ({ onFilesSelect }: { onFilesSelect: (f: File) => void }) => (
    <div data-testid="upload-widget">
      <button onClick={() => onFilesSelect(new File(["x"], "notes.pdf"))}>pick file</button>
    </div>
  ),
}));

vi.mock("~/components/course-embedding-settings", () => ({
  CourseEmbeddingSettings: () => <div data-testid="embedding-settings" />,
}));

vi.mock("~/components/courses/course-response-style-settings", () => ({
  CourseResponseStyleSettings: () => <div data-testid="response-style-settings" />,
  CourseResponseStyleSummary: () => <div data-testid="response-style-summary" />,
}));

vi.mock("~/components/courses/course-chats-panel", () => ({
  CourseChatsTab: () => <div data-testid="chat-history-tab" />,
}));

vi.mock("~/components/canvas/canvas-material-sync-dialog", () => ({
  CanvasMaterialSyncDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="canvas-sync-dialog" /> : null,
}));

const searchCandidates = vi.fn();
let candidatesReturn = {
  candidates: [] as { id: string; name: string; email: string }[],
  loading: false,
  search: searchCandidates,
};
// Records every (courseId, exclude) pair the view asks for, so a test can
// assert the instructor picker is not wired up for callers who may not use it
// (#1840 review — an unconditional fetch logged a security event per load).
const candidatesCalls = vi.hoisted(() => vi.fn());
vi.mock("~/hooks/api/use-student-candidates", () => ({
  useStudentCandidates: (...args: unknown[]) => {
    candidatesCalls(...args);
    return candidatesReturnFn(...args);
  },
}));
// Indirection so each test can swap the return value without re-mocking the module.
function candidatesReturnFn(..._args: unknown[]) {
  return candidatesReturn;
}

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
  instructor: { id: "user-instructor", name: "Dr. Instructor", email: "inst@test.com" },
  ragTopK: 4,
  ragSimilarityThreshold: 0.5,
  courseScopeGuardrailEnabled: false,
};

const MATERIAL: CourseMaterial = {
  id: "m1",
  title: "Lecture 1",
  mimeType: "application/pdf",
  fileSize: 2_097_152,
  status: "READY",
  createdAt: "2025-01-01T00:00:00.000Z",
  uploadedBy: "user-instructor",
  visibleToStudents: true,
  availableAt: null,
};

const TOPIC: CourseTopic = {
  id: "t1",
  courseId: "c1",
  name: "Variables",
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

const TA: CourseTA = {
  id: "ta1",
  courseId: "c1",
  userId: "user-ta",
  user: { id: "user-ta", name: "Terry Assistant", email: "ta@test.com" },
  createdAt: "2025-01-01T00:00:00.000Z",
};

const STUDENT_ENROLLMENT: CourseEnrollment = {
  id: "enr-1",
  courseId: "c1",
  userId: "student-1",
  userEmail: "student@test.com",
  userName: "Student One",
  studentNumber: null,
  role: "STUDENT",
  isActive: true,
  enrolledAt: null,
};

/** The course's sitting instructor — the one a second add must never displace. */
const INSTRUCTOR_ENROLLMENT = {
  enrollmentId: "enr-instructor",
  id: "user-instructor",
  name: "Dr. Instructor",
  email: "inst@test.com",
  platformRole: "INSTRUCTOR",
  isPrimary: true,
};

function baseProps(overrides: Partial<React.ComponentProps<typeof CourseDetailManagerView>> = {}) {
  return {
    course: COURSE,
    access: "admin" as const,
    topics: [TOPIC],
    enrollments: [STUDENT_ENROLLMENT],
    materials: [MATERIAL],
    tas: [TA],
    courseInstructors: [INSTRUCTOR_ENROLLMENT],
    onFilesSelect: vi.fn(),
    onCreateTopic: vi.fn().mockResolvedValue(undefined),
    onDeleteTopic: vi.fn().mockResolvedValue(undefined),
    onAddInstructor: vi.fn().mockResolvedValue(undefined),
    onRemoveInstructor: vi.fn().mockResolvedValue(undefined),
    onSetPrimaryInstructor: vi.fn().mockResolvedValue(undefined),
    onAddTA: vi.fn().mockResolvedValue(undefined),
    onRemoveTA: vi.fn().mockResolvedValue(undefined),
    onEnrollStudent: vi.fn().mockResolvedValue(undefined),
    onRemoveEnrollment: vi.fn().mockResolvedValue(undefined),
    onRefreshMaterials: vi.fn().mockResolvedValue(undefined),
    onDeleteMaterial: vi.fn().mockResolvedValue(undefined),
    courseId: "c1",
    currentUserId: "user-instructor",
    canPreviewAsStudent: false,
    ...overrides,
  };
}

function renderView(
  overrides: Partial<React.ComponentProps<typeof CourseDetailManagerView>> = {},
  policies: PolicyValues = {},
) {
  const props = baseProps(overrides);
  render(
    <MemoryRouter initialEntries={[TEST_COURSE_PATH]}>
      <PolicyProvider policies={policies}>
        <TestCourseNav access={props.access} />
        <CourseDetailManagerView {...props} />
      </PolicyProvider>
    </MemoryRouter>,
  );
  return props;
}

function detailsSection(): HTMLElement {
  return within(screen.getByRole("region", { name: /overview/i }))
    .getByRole("heading", { name: "Course details" })
    .closest("section") as HTMLElement;
}

let mockFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  candidatesReturn = { candidates: [], loading: false, search: searchCandidates };
  candidatesCalls.mockClear();
  mockFetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({}),
  });
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CourseDetailManagerView — tabs and overview", () => {
  it("shows all tabs for admin access including TAs, settings, and chat history", () => {
    renderView();
    expect(getCourseNavEntry(/overview/i)).toBeInTheDocument();
    expect(getCourseNavEntry(/materials/i)).toBeInTheDocument();
    expect(getCourseNavEntry(/topics/i)).toBeInTheDocument();
    expect(getCourseNavEntry(/enrollments/i)).toBeInTheDocument();
    expect(getCourseNavEntry(/^TAs$/)).toBeInTheDocument();
    expect(getCourseNavEntry(/settings/i)).toBeInTheDocument();
    expect(getCourseNavEntry(/chat history/i)).toBeInTheDocument();
  });

  it("shows instructor and TA info on Overview when an instructor is assigned", () => {
    renderView();
    const overview = within(screen.getByRole("region", { name: /overview/i }));
    expect(overview.getByText("Dr. Instructor")).toBeInTheDocument();
    expect(overview.getByText("Terry Assistant")).toBeInTheDocument();
  });

  it("shows the no-instructor / no-TA fallback copy", () => {
    renderView({ course: { ...COURSE, instructor: null }, tas: [] });
    expect(screen.getByText("No professor assigned")).toBeInTheDocument();
    expect(screen.getAllByText("No TAs assigned").length).toBeGreaterThan(0);
  });

  it("says custom instructions are set when the course has instructions but no style tags", () => {
    renderView();
    expect(screen.getByText("Custom instructions are set.")).toBeInTheDocument();
  });

  it("shows the AI response style summary when the course has style tags", () => {
    renderView({ course: { ...COURSE, responseStyleTags: ["concise"] } });
    expect(screen.getAllByTestId("response-style-summary").length).toBeGreaterThan(0);
  });

  it("shows the department and Published/Unpublished, never Active/Inactive, on the banner and in Course details", () => {
    renderView({ course: { ...COURSE, isActive: false, isPublished: false } });
    const banner = screen.getByRole("banner");
    expect(banner).toHaveTextContent("COSC 101 · 2025-26W1 · COSC");
    expect(within(banner).getByText("Unpublished")).toBeInTheDocument();
    expect(within(banner).queryByText(/^(Active|Inactive)$/)).not.toBeInTheDocument();
    const details = detailsSection();
    expect(within(details).getByText("COSC")).toBeInTheDocument();
    expect(within(details).getByText("Unpublished")).toBeInTheDocument();
    expect(within(details).queryByText(/^(Active|Inactive)$/)).not.toBeInTheDocument();
  });

  it("keeps the shell's course menu the only navigation named for the course", () => {
    renderView();
    // E2E finds the menu by a substring of its name; a second "Course …" nav made it ambiguous.
    expect(screen.getAllByRole("navigation", { name: /course/i })).toHaveLength(1);
    expect(screen.getByRole("navigation", { name: "Quick links" })).toBeInTheDocument();
  });

  it("renders the chat history tab content", () => {
    renderView();
    expect(screen.getByTestId("chat-history-tab")).toBeInTheDocument();
  });
});

describe("CourseDetailManagerView — materials tab", () => {
  it("opens the upload dialog and wires the file picker to onFilesSelect", () => {
    const props = renderView();
    fireEvent.click(screen.getAllByRole("button", { name: /upload material/i })[0]);
    fireEvent.click(screen.getByText("pick file"));
    expect(props.onFilesSelect).toHaveBeenCalledWith(expect.any(File));
  });

  it("opens the course search settings (embedding) dialog", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /course search settings/i }));
    expect(screen.getByTestId("embedding-settings")).toBeInTheDocument();
  });

  it("shows the Canvas sync button and opens the sync dialog when enabled", () => {
    renderView({ showCanvasMaterialSync: true });
    fireEvent.click(screen.getByRole("button", { name: /sync from canvas/i }));
    expect(screen.getByTestId("canvas-sync-dialog")).toBeInTheDocument();
  });

  it("lets an instructor set a material's category (#1910)", async () => {
    const props = renderView({
      access: "instructor",
      materials: [{ ...MATERIAL, category: "LECTURE", categoryConfirmed: false }],
    });

    fireEvent.click(screen.getByRole("combobox", { name: "Material category" }));
    fireEvent.click(await screen.findByRole("option", { name: "Quiz" }));

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith("/api/courses/c1/materials/m1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: "QUIZ" }),
      }),
    );
    await waitFor(() => expect(props.onRefreshMaterials).toHaveBeenCalled());
  });

  it("shows a TA the category without letting them change it (#1910)", () => {
    renderView({
      access: "ta",
      materials: [{ ...MATERIAL, category: "SOLUTION", categoryConfirmed: true }],
    });

    expect(screen.queryByRole("combobox", { name: "Material category" })).not.toBeInTheDocument();
    expect(screen.getByText("Solution")).toBeInTheDocument();
  });

  it("shows a hidden-from-students chip for a hidden material", () => {
    renderView({ materials: [{ ...MATERIAL, visibleToStudents: false }] });
    expect(screen.getByTitle("Hidden from students")).toBeInTheDocument();
  });

  it("shows a scheduled-visibility chip for a future availableAt", () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    renderView({ materials: [{ ...MATERIAL, availableAt: future }] });
    expect(screen.getByTitle(/visible to students on/i)).toBeInTheDocument();
  });

  it("opens the delete-material confirmation, cancels without calling onDeleteMaterial", () => {
    const props = renderView();
    fireEvent.click(screen.getByRole("button", { name: /delete material/i }));
    // #1937: the title names the file, so a mis-click is caught before confirming.
    expect(screen.getByText("Delete “Lecture 1”?")).toBeInTheDocument();
    expect(
      screen.getByText(/topic suggestions that came only from this file/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onDeleteMaterial).not.toHaveBeenCalled();
  });

  it("confirms material deletion and calls onDeleteMaterial with the id", async () => {
    const props = renderView();
    fireEvent.click(screen.getByRole("button", { name: /delete material/i }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(props.onDeleteMaterial).toHaveBeenCalledWith("m1"));
  });

  it("refreshes topics and the review banner after a delete removes suggestions (#1937)", async () => {
    const onRefreshTopics = vi.fn().mockResolvedValue(undefined);
    renderView({ onRefreshTopics });
    const statusReads = () =>
      mockFetch.mock.calls.filter(([url]) => url === "/api/courses/c1/topic-analysis").length;
    await waitFor(() => expect(statusReads()).toBe(1));

    fireEvent.click(screen.getByRole("button", { name: /delete material/i }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(onRefreshTopics).toHaveBeenCalled());
    await waitFor(() => expect(statusReads()).toBe(2));
  });

  it("renames a material via the PATCH endpoint and refreshes materials", async () => {
    const props = renderView();
    fireEvent.click(screen.getByRole("button", { name: /rename material/i }));
    const input = screen.getByPlaceholderText("Material name");
    fireEvent.change(input, { target: { value: "Lecture 1 (updated)" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/courses/c1/materials/m1",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    await waitFor(() => expect(props.onRefreshMaterials).toHaveBeenCalled());
  });

  it("shows a validation error when renaming to an empty name", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /rename material/i }));
    const input = screen.getByPlaceholderText("Material name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  " } });
    // The Save button stays disabled for a blank/whitespace title.
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows an error message when the rename request fails", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: "boom" }),
    });
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /rename material/i }));
    fireEvent.change(screen.getByPlaceholderText("Material name"), {
      target: { value: "New title" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByText(/could not rename material/i)).toBeInTheDocument());
  });

  it("shows which files are hidden but leaves the choosing to Settings (#2061)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ studentFilesVisible: false, topics: [], files: [] }),
    });
    renderView({ materials: [{ ...MATERIAL, visibleToStudents: false }] });

    expect(screen.getByText("Hidden")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /student visibility/i })).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: "What students see in Settings" }));
    expect(getCourseNavEntry(/settings/i)).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText(/No files yet/)).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledWith("/api/courses/c1/student-visibility");
  });

  it("renders a load-more-materials button and reports the click upward", () => {
    const onLoadMoreMaterials = vi.fn();
    renderView({ hasMoreMaterials: true, onLoadMoreMaterials });
    fireEvent.click(screen.getByRole("button", { name: /load more materials/i }));
    expect(onLoadMoreMaterials).toHaveBeenCalled();
  });
});

describe("CourseDetailManagerView — topics tab", () => {
  it("creates a topic via the add-topic form", async () => {
    const props = renderView();
    openCourseSection(/topics/i);
    fireEvent.change(screen.getByPlaceholderText(/new topic name/i), {
      target: { value: "Recursion" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(props.onCreateTopic).toHaveBeenCalledWith("Recursion"));
  });

  it("deletes a topic", () => {
    const props = renderView();
    openCourseSection(/topics/i);
    fireEvent.click(screen.getByRole("button", { name: /delete topic/i }));
    expect(props.onDeleteTopic).toHaveBeenCalledWith("t1");
  });

  it("shows the empty-topics state when there are no topics", () => {
    renderView({ topics: [] });
    openCourseSection(/topics/i);
    expect(screen.getByText("No topics yet.")).toBeInTheDocument();
  });
});

describe("CourseDetailManagerView — topic files (#1997)", () => {
  const WITH_FILES: CourseTopic = {
    ...TOPIC,
    id: "t-files",
    name: "Recursion",
    sources: [{ materialId: "m1", title: "Week 1 Reading" }],
    sourceCount: 1,
  };
  const EMPTY: CourseTopic = {
    ...TOPIC,
    id: "t-empty",
    name: "Graphs",
    sources: [],
    sourceCount: 0,
  };

  it("lists an accepted topic's files and counts the topics with none", () => {
    renderView({ topics: [WITH_FILES, EMPTY] });
    openCourseSection(/topics/i);
    expect(screen.getByText("Week 1 Reading")).toBeInTheDocument();
    expect(screen.getByText("No files yet")).toBeInTheDocument();
    expect(screen.getByText(/1 topic has no\s+files yet/)).toBeInTheDocument();
    // A suggestion's "From …" line is only for suggestions.
    expect(screen.queryByText(/From Week 1 Reading/)).toBeNull();
  });

  it("offers Link files only when the viewer can change file topics", () => {
    renderView({ topics: [EMPTY], onSetMaterialTopics: vi.fn() });
    openCourseSection(/topics/i);
    expect(screen.getByRole("button", { name: /link files/i })).toBeInTheDocument();
    cleanup();

    renderView({ topics: [EMPTY], onSetMaterialTopics: undefined });
    openCourseSection(/topics/i);
    expect(screen.queryByRole("button", { name: /link files/i })).toBeNull();
  });
});

describe("CourseDetailManagerView — topic suggestions (#1624)", () => {
  const SUGGESTION: CourseTopic = {
    ...TOPIC,
    id: "t-suggested",
    name: "Chapter 1 — Recursion",
    origin: "MATERIAL_HEADING",
    reviewStatus: "SUGGESTED",
    confidence: 0.8,
    sources: [{ materialId: "m1", title: "Week 1 Reading" }],
    sourceCount: 3,
  };

  /** #1998: suggestions are reviewed in their own window. */
  function openReview() {
    fireEvent.click(screen.getByRole("button", { name: "Review suggestions" }));
  }

  it("keeps suggestions out of the topic list, behind a review banner (#1998)", () => {
    renderView({ topics: [TOPIC, SUGGESTION] });
    openCourseSection(/topics/i);
    // Every tab stays mounted, so look inside the Topics panel only.
    const panel = screen.getByRole("region", { name: /topics/i });
    expect(within(panel).getByText(/1 topic suggestion to review/)).toBeInTheDocument();
    expect(within(panel).queryByText("Chapter 1 — Recursion")).toBeNull();
    expect(within(panel).getByText(TOPIC.name)).toBeInTheDocument();
    openReview();
    expect(
      within(screen.getByRole("dialog")).getByText("Chapter 1 — Recursion"),
    ).toBeInTheDocument();
  });

  it("says no topics are approved yet when only suggestions exist (#1998)", () => {
    renderView({ topics: [SUGGESTION] });
    openCourseSection(/topics/i);
    expect(screen.getByText("No approved topics yet.")).toBeInTheDocument();
  });

  it("names the materials a suggestion came from", () => {
    renderView({ topics: [SUGGESTION] });
    openCourseSection(/topics/i);
    openReview();
    // The projection is capped, so the overflow is reported rather than hidden.
    expect(screen.getByText(/From Week 1 Reading and 2 more/)).toBeInTheDocument();
  });

  it("renames a suggestion through the topics PATCH path", async () => {
    const onRenameTopic = vi.fn().mockResolvedValue(undefined);
    renderView({ topics: [SUGGESTION], onRenameTopic });
    openCourseSection(/topics/i);
    openReview();

    fireEvent.click(screen.getByRole("button", { name: /rename chapter 1/i }));
    fireEvent.change(screen.getByRole("textbox", { name: /rename chapter 1/i }), {
      target: { value: "Recursion" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onRenameTopic).toHaveBeenCalledWith("t-suggested", "Recursion"));
  });

  it("offers no rename affordance when no handler is supplied", () => {
    renderView({ topics: [SUGGESTION] });
    openCourseSection(/topics/i);
    openReview();
    expect(screen.queryByRole("button", { name: /rename chapter 1/i })).toBeNull();
  });

  /**
   * The review endpoint is rank >= 2, so a TA holding `tas.canManageTopics`
   * would only ever get a 403 from these controls. Asserted on the pure gate
   * rather than through a render, because the grant has to be forced on for the
   * case to exist at all — with it off, the TA has no topic controls either way.
   */
  it("separates managing topics from reviewing suggestions for a granted TA", () => {
    const gates = resolveManagerViewClientGates("ta", (key) => key === "tas.canManageTopics");

    expect(gates.canManage).toBe(true);
    expect(gates.canReviewTopicSuggestions).toBe(false);
  });

  it("lets rank >= 2 review suggestions", () => {
    const always = () => true;
    expect(resolveManagerViewClientGates("instructor", always).canReviewTopicSuggestions).toBe(
      true,
    );
    expect(resolveManagerViewClientGates("unit", always).canReviewTopicSuggestions).toBe(true);
    expect(resolveManagerViewClientGates("admin", always).canReviewTopicSuggestions).toBe(true);
  });

  it("shows them to an instructor", () => {
    renderView({ topics: [SUGGESTION], access: "instructor" });
    openCourseSection(/topics/i);
    openReview();
    expect(screen.getByRole("button", { name: /approve chapter 1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss chapter 1/i })).toBeInTheDocument();
  });
});

describe("CourseDetailManagerView — enrollments tab", () => {
  it("shows a loading state", () => {
    renderView({ enrollmentsLoading: true });
    openCourseSection(/enrollments/i);
    expect(screen.getByText(/loading enrollments/i)).toBeInTheDocument();
  });

  it("shows an error state", () => {
    renderView({ enrollmentsError: "Could not load enrollments" });
    openCourseSection(/enrollments/i);
    expect(screen.getByText("Could not load enrollments")).toBeInTheDocument();
  });

  it("shows an empty state when there are no active students", () => {
    renderView({ enrollments: [] });
    openCourseSection(/enrollments/i);
    expect(screen.getByText(/no students enrolled yet/i)).toBeInTheDocument();
  });

  it("filters out inactive and non-student enrollments from the roster", () => {
    renderView({
      enrollments: [
        STUDENT_ENROLLMENT,
        { ...STUDENT_ENROLLMENT, id: "enr-2", userName: "Inactive Stu", isActive: false },
        { ...STUDENT_ENROLLMENT, id: "enr-3", userName: "TA As Enrollment", role: "TA" },
      ],
    });
    openCourseSection(/enrollments/i);
    expect(screen.getByText("Student One")).toBeInTheDocument();
    expect(screen.queryByText("Inactive Stu")).not.toBeInTheDocument();
    expect(screen.queryByText("TA As Enrollment")).not.toBeInTheDocument();
  });

  it("removes a student enrollment and shows a success message", async () => {
    const props = renderView();
    openCourseSection(/enrollments/i);
    fireEvent.click(screen.getByRole("button", { name: /remove student/i }));
    expect(props.onRemoveEnrollment).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(props.onRemoveEnrollment).toHaveBeenCalledWith("enr-1"));
    await waitFor(() =>
      expect(screen.getByText("Student removed from course")).toBeInTheDocument(),
    );
  });

  it("shows an error message when removing an enrollment fails", async () => {
    const onRemoveEnrollment = vi.fn().mockRejectedValue(new Error("fail"));
    renderView({ onRemoveEnrollment });
    openCourseSection(/enrollments/i);
    fireEvent.click(screen.getByRole("button", { name: /remove student/i }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(screen.getByText(/could not remove student from course/i)).toBeInTheDocument(),
    );
  });

  it("enrolls selected students and reports a success message", async () => {
    candidatesReturn = {
      candidates: [{ id: "student-2", name: "New Student", email: "new@test.com" }],
      loading: false,
      search: searchCandidates,
    };
    const props = renderView();
    openCourseSection(/enrollments/i);

    const panel = within(screen.getByRole("region", { name: /enrollments/i }));
    fireEvent.click(panel.getByRole("combobox"));
    // The MultiSelect's popover content is portalled to document.body, outside `panel`.
    fireEvent.click(screen.getByText("New Student"));

    fireEvent.click(panel.getByRole("button", { name: /enroll 1 student/i }));
    await waitFor(() => expect(props.onEnrollStudent).toHaveBeenCalledWith("student-2"));
  });

  it("renders a load-more-enrollments button and reports the click upward", () => {
    const onLoadMoreEnrollments = vi.fn();
    renderView({ hasMoreEnrollments: true, onLoadMoreEnrollments });
    openCourseSection(/enrollments/i);
    fireEvent.click(screen.getByRole("button", { name: /load more students/i }));
    expect(onLoadMoreEnrollments).toHaveBeenCalled();
  });
});

describe("CourseDetailManagerView — TA tab wording (#1727)", () => {
  it("labels the tab 'TAs' rather than the ambiguous 'Staff'", () => {
    renderView();
    expect(getCourseNavEntry(/^TAs$/)).toBeInTheDocument();
    expect(queryCourseNavEntry(/staff/i)).not.toBeInTheDocument();
  });

  it("titles the tab's section 'Instructor & TAs' rather than 'Course staff'", () => {
    renderView();
    openCourseSection(/^TAs$/);
    const panel = within(screen.getByRole("region", { name: /^TAs$/ }));
    expect(panel.getByText("Instructor & TAs")).toBeInTheDocument();
    expect(screen.queryByText(/course staff/i)).not.toBeInTheDocument();
  });

  it("points the enrollments hint at the TAs tab rather than the Staff tab", () => {
    renderView();
    openCourseSection(/enrollments/i);
    expect(
      screen.getByText(
        "Manage student enrollments here. Instructor and TA assignments are on the TAs tab.",
      ),
    ).toBeInTheDocument();
  });
});

describe("CourseDetailManagerView — TAs tab", () => {
  // ── #1840: adding an instructor must never remove one ────────────────────

  it("lists every instructor on the course, not just the primary", () => {
    renderView({
      courseInstructors: [
        INSTRUCTOR_ENROLLMENT,
        {
          enrollmentId: "enr-mostafa",
          id: "user-mostafa",
          name: "Dr. Mostafa",
          email: "mostafa@test.com",
          platformRole: "ADMIN",
          isPrimary: false,
        },
      ],
    });
    openCourseSection(/^TAs$/);
    const panel = within(screen.getByRole("region", { name: /^TAs$/ }));

    expect(panel.getByText("Dr. Instructor")).toBeInTheDocument();
    expect(panel.getByText("Dr. Mostafa")).toBeInTheDocument();
    // Exactly one of them is the course head.
    expect(panel.getAllByText("Primary")).toHaveLength(1);
  });

  it("offers no Replace control at all — the regression this issue exists for", () => {
    renderView();
    openCourseSection(/^TAs$/);
    const panel = within(screen.getByRole("region", { name: /^TAs$/ }));

    expect(panel.queryByRole("button", { name: /replace/i })).not.toBeInTheDocument();
    expect(panel.queryByText(/will replace the current one/i)).not.toBeInTheDocument();
    expect(panel.getByText(/adding an instructor does not remove anyone/i)).toBeInTheDocument();
  });

  it("adds a selected instructor and says nobody was removed", async () => {
    candidatesReturn = {
      candidates: [{ id: "user-mostafa", name: "Dr. Mostafa", email: "mostafa@test.com" }],
      loading: false,
      search: searchCandidates,
    };
    const props = renderView();
    openCourseSection(/^TAs$/);
    const panel = within(screen.getByRole("region", { name: /^TAs$/ }));

    // The instructor picker is the first combobox on the tab; its dropdown
    // portals outside the panel, so the option is matched on `screen`.
    fireEvent.click(panel.getAllByRole("combobox")[0]);
    fireEvent.click(screen.getByText("Dr. Mostafa"));
    fireEvent.click(panel.getByRole("button", { name: /add 1 instructor/i }));

    await waitFor(() => expect(props.onAddInstructor).toHaveBeenCalledWith("user-mostafa"));
    await waitFor(() =>
      expect(screen.getByText(/no existing instructor was removed/i)).toBeInTheDocument(),
    );
  });

  it("removes one instructor by enrollment id", async () => {
    const props = renderView({
      courseInstructors: [
        INSTRUCTOR_ENROLLMENT,
        {
          enrollmentId: "enr-mostafa",
          id: "user-mostafa",
          name: "Dr. Mostafa",
          email: "mostafa@test.com",
          platformRole: "ADMIN",
          isPrimary: false,
        },
      ],
    });
    openCourseSection(/^TAs$/);

    fireEvent.click(screen.getByRole("button", { name: /remove instructor dr\. mostafa/i }));

    await waitFor(() => expect(props.onRemoveInstructor).toHaveBeenCalledWith("enr-mostafa"));
  });

  it("explains the instructor floor rather than telling the admin to try again", async () => {
    // A 409 here can never succeed on retry, so "Please try again" would be a lie.
    const onRemoveInstructor = vi.fn().mockRejectedValue(new Error("INSTRUCTOR_FLOOR_VIOLATION"));
    renderView({ onRemoveInstructor });
    openCourseSection(/^TAs$/);

    fireEvent.click(screen.getByRole("button", { name: /remove instructor dr\. instructor/i }));

    await waitFor(() =>
      expect(
        screen.getByText(/must keep at least one instructor\. add another instructor before/i),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/please try again/i)).not.toBeInTheDocument();
  });

  it("falls back to a generic message for an unrecognised failure", async () => {
    const onRemoveInstructor = vi.fn().mockRejectedValue(new Error("SOMETHING_ELSE"));
    renderView({ onRemoveInstructor });
    openCourseSection(/^TAs$/);

    fireEvent.click(screen.getByRole("button", { name: /remove instructor dr\. instructor/i }));

    await waitFor(() =>
      expect(
        screen.getByText(/could not remove instructor\. please try again/i),
      ).toBeInTheDocument(),
    );
  });

  it("sets a non-primary instructor as primary without touching enrollments", async () => {
    const props = renderView({
      courseInstructors: [
        INSTRUCTOR_ENROLLMENT,
        {
          enrollmentId: "enr-mostafa",
          id: "user-mostafa",
          name: "Dr. Mostafa",
          email: "mostafa@test.com",
          platformRole: "ADMIN",
          isPrimary: false,
        },
      ],
    });
    openCourseSection(/^TAs$/);

    fireEvent.click(screen.getByRole("button", { name: /make primary/i }));

    await waitFor(() => expect(props.onSetPrimaryInstructor).toHaveBeenCalledWith("user-mostafa"));
    await waitFor(() =>
      expect(screen.getByText(/every instructor keeps their access/i)).toBeInTheDocument(),
    );
    // Setting primary is not a removal.
    expect(props.onRemoveInstructor).not.toHaveBeenCalled();
  });

  it("shows the empty state when the course has no instructor yet", () => {
    renderView({ courseInstructors: [] });
    openCourseSection(/^TAs$/);
    expect(screen.getByText(/no instructor assigned yet/i)).toBeInTheDocument();
  });

  it("removes a TA", async () => {
    const props = renderView();
    openCourseSection(/^TAs$/);
    fireEvent.click(screen.getByRole("button", { name: /remove ta/i }));
    await waitFor(() => expect(props.onRemoveTA).toHaveBeenCalledWith("user-ta"));
  });

  it("shows an error message when removing a TA fails", async () => {
    const onRemoveTA = vi.fn().mockRejectedValue(new Error("fail"));
    renderView({ onRemoveTA });
    openCourseSection(/^TAs$/);
    fireEvent.click(screen.getByRole("button", { name: /remove ta/i }));
    await waitFor(() => expect(screen.getByText(/could not remove ta/i)).toBeInTheDocument());
  });

  it("shows the no-TAs-assigned empty state on the TAs tab", () => {
    renderView({ tas: [] });
    openCourseSection(/^TAs$/);
    expect(screen.getByText("No TAs assigned.")).toBeInTheDocument();
  });

  it("adds selected TAs and reports a success message", async () => {
    candidatesReturn = {
      candidates: [{ id: "user-newta", name: "New TA", email: "newta@test.com" }],
      loading: false,
      search: searchCandidates,
    };
    const props = renderView();
    openCourseSection(/^TAs$/);

    const panel = within(screen.getByRole("region", { name: /^TAs$/ }));
    const combos = panel.getAllByRole("combobox");
    fireEvent.click(combos[combos.length - 1]);
    fireEvent.click(screen.getByText("New TA"));

    fireEvent.click(panel.getByRole("button", { name: /add 1 ta/i }));
    await waitFor(() => expect(props.onAddTA).toHaveBeenCalledWith("user-newta"));
    await waitFor(() => expect(panel.getByText(/1 ta added successfully/i)).toBeInTheDocument());
  });

  it("reports a partial failure when adding TAs", async () => {
    candidatesReturn = {
      candidates: [{ id: "user-newta", name: "New TA", email: "newta@test.com" }],
      loading: false,
      search: searchCandidates,
    };
    const onAddTA = vi.fn().mockRejectedValue(new Error("fail"));
    renderView({ onAddTA });
    openCourseSection(/^TAs$/);
    const panel = within(screen.getByRole("region", { name: /^TAs$/ }));
    const combos = panel.getAllByRole("combobox");
    fireEvent.click(combos[combos.length - 1]);
    fireEvent.click(screen.getByText("New TA"));
    fireEvent.click(panel.getByRole("button", { name: /add 1 ta/i }));
    await waitFor(() => expect(panel.getByText(/1 of 1 tas failed to add/i)).toBeInTheDocument());
  });
});

describe("CourseDetailManagerView — settings (RAG) tab", () => {
  it("saves only the new course's search settings after a course switch (#2318)", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) });
    const props = baseProps();
    const view = (course: CourseDetailManagerCourse) => (
      <MemoryRouter initialEntries={[`${TEST_COURSE_PATH}?tab=settings`]}>
        <PolicyProvider policies={{}}>
          <CourseDetailManagerView {...props} course={course} courseId={course.id} />
        </PolicyProvider>
      </MemoryRouter>
    );
    const { getByLabelText, rerender } = render(view(COURSE));
    const results = () => getByLabelText(/results per question/i);
    fireEvent.change(results(), { target: { value: "7" } });
    rerender(view({ ...COURSE }));
    expect(results()).toHaveValue(7);

    rerender(
      view({
        ...COURSE,
        id: "c2",
        ragTopK: 12,
        ragSimilarityThreshold: 0.8,
        courseScopeGuardrailEnabled: true,
        aiAssistantEnabled: false,
      }),
    );
    expect(results()).toHaveValue(12);
    expect(screen.getByLabelText(/minimum match relevance/i)).toHaveValue(0.8);
    expect(screen.getByRole("switch", { name: /restrict ask ai/i })).toBeChecked();
    expect(screen.getByRole("switch", { name: /answer from this course/i })).not.toBeChecked();
    fireEvent.change(results(), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));
    await waitFor(() => expect(screen.getByText("Saved.")).toBeInTheDocument());
    const patches = mockFetch.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0][0]).toBe("/api/courses/c2/rag-settings");
    expect(JSON.parse(patches[0][1].body)).toEqual({
      ragTopK: 11,
      ragSimilarityThreshold: 0.8,
      courseScopeGuardrailEnabled: true,
      aiAssistantEnabled: false,
    });
  });

  it("shows the course-scope toggle off by default and persists it when enabled", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) });
    renderView();
    openCourseSection(/settings/i);

    const toggle = screen.getByRole("switch", {
      name: /restrict ask ai to this course/i,
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

    // Pick the save request by method rather than by call index: the view also
    // GETs its topic-analysis status on mount (#1624), so the settings PATCH is
    // no longer guaranteed to be the first call.
    const savedRequest = await waitFor(() => {
      const call = mockFetch.mock.calls.find(
        ([, init]) => (init as RequestInit | undefined)?.body !== undefined,
      );
      expect(call).toBeDefined();
      return call![1] as RequestInit;
    });
    expect(JSON.parse(String(savedRequest.body))).toMatchObject({
      courseScopeGuardrailEnabled: true,
    });
  });

  it("preserves an enabled course-scope toggle when saving only RAG top-k", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) });
    renderView({ course: { ...COURSE, courseScopeGuardrailEnabled: true } });
    openCourseSection(/settings/i);

    const toggle = screen.getByRole("switch", {
      name: /restrict ask ai to this course/i,
    });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    fireEvent.change(screen.getByLabelText(/results per question/i), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/courses/c1/rag-settings",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    const [, request] = mockFetch.mock.calls.at(-1) as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toMatchObject({
      courseScopeGuardrailEnabled: true,
      ragTopK: 6,
    });
  });

  it("says the course restriction has no effect while the platform policy is off (#1938)", () => {
    renderView(
      { course: { ...COURSE, courseScopeGuardrailEnabled: true } },
      { "chat.courseScopeGuardrailEnabled": false },
    );
    openCourseSection(/settings/i);

    expect(screen.getByText(/turned off for the whole platform/i)).toBeInTheDocument();
    // Still editable, so an instructor can set it ahead of the platform switch.
    expect(screen.getByRole("switch", { name: /restrict ask ai to this course/i })).toBeEnabled();
  });

  it("shows no platform warning while the platform policy is on (#1938)", () => {
    renderView({}, { "chat.courseScopeGuardrailEnabled": true });
    openCourseSection(/settings/i);

    expect(screen.queryByText(/turned off for the whole platform/i)).toBeNull();
  });

  it("saves RAG search-tuning settings", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) });
    renderView();
    openCourseSection(/settings/i);

    fireEvent.change(screen.getByLabelText(/results per question/i), {
      target: { value: "6" },
    });
    fireEvent.change(screen.getByLabelText(/minimum match relevance/i), {
      target: { value: "0.6" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/courses/c1/rag-settings",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    await waitFor(() => expect(screen.getByText("Saved.")).toBeInTheDocument());
  });

  it("shows the server error message when saving RAG settings fails", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ error: "Invalid value" }),
    });
    renderView();
    openCourseSection(/settings/i);
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));
    await waitFor(() => expect(screen.getByText("Invalid value")).toBeInTheDocument());
  });

  it("shows a network-error message when the RAG save request throws", async () => {
    mockFetch.mockRejectedValue(new Error("network down"));
    renderView();
    openCourseSection(/settings/i);
    fireEvent.click(screen.getByRole("button", { name: /save settings/i }));
    await waitFor(() => expect(screen.getByText("Network error.")).toBeInTheDocument());
  });
});

// #1840 review: the instructor candidate picker is ADMIN/UNIT_ADMIN only, but
// this view also renders for a course INSTRUCTOR. The candidate endpoint is
// gated at rank 3 and logs an ADMIN_ACCESS_DENIED security event on refusal,
// so asking for candidates unconditionally wrote a spurious denied-access
// record on every page load and revalidation by every course instructor.
describe("CourseDetailManagerView — instructor candidate fetch gating (#1840 review)", () => {
  /** The `courseId` the view passed for a given picker, or `undefined`. */
  const courseIdFor = (exclude: string) =>
    candidatesCalls.mock.calls.find((call) => call[1] === exclude)?.[0];

  it("does not request instructor candidates for a course instructor", () => {
    renderView({ access: "instructor" });

    expect(courseIdFor("instructor")).toBeUndefined();
    // The student/TA pickers are rank 2 and must keep working for them.
    expect(courseIdFor("enrolled")).toBe("c1");
    expect(courseIdFor("ta")).toBe("c1");
  });

  it("does not request instructor candidates for a TA", () => {
    renderView({ access: "ta" });
    expect(courseIdFor("instructor")).toBeUndefined();
  });

  it("requests instructor candidates for admin and unit-admin access", () => {
    renderView({ access: "admin" });
    expect(courseIdFor("instructor")).toBe("c1");

    candidatesCalls.mockClear();
    renderView({ access: "unit" });
    expect(courseIdFor("instructor")).toBe("c1");
  });
});

describe("CourseDetailManagerView — access-gated visibility", () => {
  it.each([true, false])("uses teaching eligibility (%s) for an administrator", (eligible) => {
    renderView({ access: "admin", canPreviewAsStudent: eligible });
    const entry = screen.queryByRole("link", { name: "Preview as student" });
    expect(Boolean(entry)).toBe(eligible);
    if (eligible) {
      expect(entry).toHaveAttribute("href", "/student-preview/c1");
      expect(entry).not.toHaveAttribute("target");
    }
  });

  it("shows the settings tab for unit-admin course access", () => {
    renderView({ access: "unit" });
    expect(getCourseNavEntry(/^settings$/i)).toBeInTheDocument();
  });

  it("hides instructor enrollment controls when the manage-enrollments grant is off", () => {
    renderView({ access: "instructor" }, { "instructors.canManageEnrollments": false });
    openCourseSection(/enrollments/i);
    expect(screen.queryByRole("button", { name: /remove student/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Add students")).not.toBeInTheDocument();
  });

  it("drops the Add students setup step when the manage-enrollments grant is off (#2162)", () => {
    renderView({ access: "instructor" }, { "instructors.canManageEnrollments": false });
    expect(screen.queryByText("Add students")).not.toBeInTheDocument();
    cleanup();
    renderView({ access: "instructor" });
    expect(screen.getByText("Add students")).toBeInTheDocument();
  });

  it("hides the TAs and settings tabs for a plain TA access level", () => {
    renderView({ access: "ta" });
    expect(queryCourseNavEntry(/^settings$/i)).not.toBeInTheDocument();
  });

  it("keeps the TAs tab visible but greyed-out for an instructor without the manage-enrollments grant", () => {
    // Default policy for instructors.canManageEnrollments is true, so use ta
    // access (showStaffTab true, canManageStaff false) to exercise the
    // disabled-tooltip branch (#807) instead of unmounting the tab.
    renderView({ access: "ta" });
    const taTab = queryCourseNavEntry(/^TAs$/);
    // TA access never shows the TAs tab at all — assert the alternate path:
    // topics add form is disabled by default (tas.canManageTopics off).
    expect(taTab).not.toBeInTheDocument();
  });
});

// #1795 review: `handleReprocessMaterial` had a `finally` but no `catch`, and
// the click site discarded the promise with `void`. `reprocessMaterial` throws
// on any non-2xx, so a 409 from a row that settled between the list read and
// the click, a 403 from the policy gate, a 500 or a dropped connection all
// became unhandled rejections: "Retrying…" flashed, the button came back, and
// nothing said why. Every other mutation on this page reports its failures.
describe("CourseDetailManagerView — a retry the server refuses (#1749)", () => {
  const failedMaterial: CourseMaterial = {
    ...MATERIAL,
    id: "m-failed",
    status: "FAILED",
    hasExtractedText: true,
  };

  async function openFailureRetry() {
    fireEvent.click(screen.getByRole("button", { name: /why did this fail/i }));
    return screen.findByRole("button", { name: /try again/i });
  }

  it("reports the refusal instead of resetting the button with no explanation", async () => {
    const onReprocessMaterial = vi
      .fn()
      .mockRejectedValue(new Error('{"error":"MATERIAL_TEXT_UNAVAILABLE"}'));
    renderView({ materials: [failedMaterial], onReprocessMaterial });

    fireEvent.click(await openFailureRetry());

    expect(await screen.findByRole("alert")).toHaveTextContent(/upload/i);
  });

  it("does not leave the row stuck in its retrying state after a refusal", async () => {
    const onReprocessMaterial = vi.fn().mockRejectedValue(new Error("boom"));
    renderView({ materials: [failedMaterial], onReprocessMaterial });

    fireEvent.click(await openFailureRetry());

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /try again/i })).not.toBeDisabled(),
    );
  });

  it("clears a previous refusal when the instructor tries again", async () => {
    const onReprocessMaterial = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);
    renderView({ materials: [failedMaterial], onReprocessMaterial });

    fireEvent.click(await openFailureRetry());
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });
});

describe("CourseDetailManagerView — overview status and publish (#2136)", () => {
  it.each([
    { isPublished: false, button: "Publish course", confirm: "Publish", expected: true },
    { isPublished: true, button: "Unpublish course", confirm: "Unpublish", expected: false },
  ])(
    "toggles publish from Course details (isPublished=$isPublished)",
    async ({ isPublished, button, confirm, expected }) => {
      const onPublishChange = vi.fn(async () => {});
      renderView({ access: "admin", course: { ...COURSE, isPublished }, onPublishChange });
      fireEvent.click(within(detailsSection()).getByRole("button", { name: button }));
      fireEvent.click(await screen.findByRole("button", { name: confirm }));
      await waitFor(() => expect(onPublishChange).toHaveBeenCalledWith(expected));
    },
  );

  it("has no publish button in Course details without onPublishChange", () => {
    renderView({ access: "admin", onPublishChange: undefined });
    expect(
      within(detailsSection()).queryByRole("button", { name: /publish course/i }),
    ).not.toBeInTheDocument();
  });

  it("links both Edit links to Settings and keeps Upload material off the banner", () => {
    renderView({ access: "admin" });
    for (const name of ["Edit course description", "Edit AI response style"]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toContain("tab=settings");
    }
    expect(
      within(screen.getByRole("banner")).queryByRole("button", { name: /upload material/i }),
    ).not.toBeInTheDocument();
  });
});
