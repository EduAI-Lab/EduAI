/**
 * Question Maker's "Send to AI Tutor" lands on the course page with
 * `?bankQuestionId=`. The card at the top asks which lesson gets the question:
 * module → lesson with "Add here" links to the lesson's Add activity dialog,
 * "Create a lesson first" when there are none, and the server's own reason
 * in place of the card when the question can't be used.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import type { Route } from "../../routes/+types/instructor.course";

const searchState = { params: new URLSearchParams("bankQuestionId=cuid-q1") };
const setSearchParams = vi.fn();

vi.mock("~/components/courses/useCoursePublishToggle", () => ({
  useCoursePublishToggle: () => ({ requestToggle: vi.fn(), dialog: null }),
}));
vi.mock("~/lib/api", async () => {
  const actual = await vi.importActual<typeof import("~/lib/api")>("~/lib/api");
  return {
    ...actual,
    default: {
      courseById: vi.fn(),
      modulesForCourse: vi.fn(),
      getBankQuestion: vi.fn(),
      lessonsForModule: vi.fn(),
    },
  };
});
vi.mock("~/hooks/useLocalUser", () => ({
  useLocalUser: () => ({
    user: { id: "u1", name: "Instructor", role: "INSTRUCTOR", authorizedUnits: [] },
  }),
}));
vi.mock("~/hooks/useAtPermissions", () => ({
  useAtPermissions: () => ({ canManageContent: true, canPublishContent: true }),
}));
vi.mock("react-router", async (importActual) => {
  const actual = await importActual<typeof import("react-router")>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useNavigation: () => ({ state: "idle" }),
    useSearchParams: () => [searchState.params, setSearchParams],
    useParams: () => ({ courseId: "42" }),
  };
});
vi.mock("~/lib/rbac/nav", () => ({
  getCourseDetailTabs: () => [{ id: "content", label: "Content" }],
}));
vi.mock("~/components/layout/ShellBreadcrumbContext", () => ({
  useShellBreadcrumbs: () => {},
  ShellBreadcrumbContext: {},
}));
vi.mock("~/components/layout/CourseSwitcher", () => ({ CourseSwitcher: () => null }));
vi.mock("~/hooks/useCourseTopics", () => ({
  useCourseTopics: () => ({ topics: [], total: 0, loading: false, refresh: vi.fn() }),
}));
vi.mock("~/components/courses/CourseTopicsHeroAction", () => ({
  CourseTopicsHeroAction: () => null,
}));
vi.mock("~/components/courses/CourseAnalyticsPanel", () => ({ CourseAnalyticsPanel: () => null }));
vi.mock("~/components/courses/CourseSubmissionsPanel", () => ({
  CourseSubmissionsPanel: () => null,
}));

import api, { ApiHttpError } from "~/lib/api";
import InstructorCourseModules from "~/routes/instructor.course";

const course = { id: 42, title: "Test Course", code: "COSC 101", isPublished: false };
const week1 = { id: 10, title: "Week 1", description: "", position: 0, isPublished: false };
const week2 = { id: 11, title: "Week 2", description: "", position: 1, isPublished: false };
const lesson = (id: number, title: string) => ({ id, title, position: 0, isPublished: false });
const lessonsPage = (data: ReturnType<typeof lesson>[]) => ({
  data,
  total: data.length,
  page: 1,
  pageSize: 200,
});

function renderCourse(modules = [week1, week2]) {
  const props = {
    loaderData: {
      course,
      modules,
      modulesTotal: modules.length,
      moduleCounts: { all: modules.length, publishedOffPage: 0 },
      page: 1,
      pageSize: 25,
      search: "",
    },
  } as Route.ComponentProps;
  return render(
    <MemoryRouter>
      <InstructorCourseModules {...props} />
    </MemoryRouter>,
  );
}

const card = () => screen.findByRole("region", { name: "Choose a lesson for this question" });

describe("instructor.course — Send to AI Tutor lesson picker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchState.params = new URLSearchParams("bankQuestionId=cuid-q1");
    vi.mocked(api.getBankQuestion).mockResolvedValue({
      id: "cuid-q1",
      content: "What does Big-O measure?",
      type: "MCQ",
      choices: [{ letter: "A", text: "Growth rate" }],
      answer: "A",
      topicId: null,
      topicName: null,
    });
    vi.mocked(api.lessonsForModule).mockImplementation(async (moduleId: number) =>
      moduleId === 10 ? lessonsPage([lesson(100, "Intro"), lesson(101, "Big-O")]) : lessonsPage([]),
    );
  });

  it("asks which lesson, listing module → lesson with Add here links", async () => {
    renderCourse();

    const picker = await card();
    expect(await within(picker).findByText('"What does Big-O measure?"')).toBeTruthy();
    expect(api.getBankQuestion).toHaveBeenCalledWith(42, "cuid-q1");
    const addHere = await within(picker).findByRole("link", { name: "Add here: Big-O" });
    expect(addHere.getAttribute("href")).toBe("/instructor/lesson/101?bankQuestionId=cuid-q1");
    expect(within(picker).getByText("Week 1")).toBeTruthy();
    // A module with no lessons has nowhere to add, so it isn't listed.
    expect(within(picker).queryByText("Week 2")).toBeNull();
  });

  it("Cancel drops the param", async () => {
    renderCourse();

    fireEvent.click(within(await card()).getByRole("button", { name: "Cancel" }));
    const update = setSearchParams.mock.calls[0][0] as (prev: URLSearchParams) => URLSearchParams;
    expect(update(new URLSearchParams("bankQuestionId=cuid-q1&tab=content")).toString()).toBe(
      "tab=content",
    );
  });

  it("says to create a lesson first when the course has none", async () => {
    vi.mocked(api.lessonsForModule).mockResolvedValue(lessonsPage([]));
    renderCourse([week1]);

    const picker = await card();
    expect(await within(picker).findByText(/Create a lesson first/)).toBeTruthy();
    expect(within(picker).getByRole("link", { name: "Open Week 1" }).getAttribute("href")).toBe(
      "/instructor/module/10",
    );
  });

  it("shows the server's reason in place of the card", async () => {
    vi.mocked(api.getBankQuestion).mockRejectedValue(new ApiHttpError(404, "Question not found"));
    renderCourse();

    expect(await screen.findByText("Question not found")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Choose a lesson for this question" })).toBeNull();
  });

  it("shows no card without the param", () => {
    searchState.params = new URLSearchParams();
    renderCourse();

    expect(screen.queryByRole("region", { name: "Choose a lesson for this question" })).toBeNull();
    expect(api.getBankQuestion).not.toHaveBeenCalled();
  });
});
