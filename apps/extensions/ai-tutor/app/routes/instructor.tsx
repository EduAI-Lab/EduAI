/**
 * @file Instructor home — the entry point for everything teaching-side.
 *
 * Route: /instructor
 * Auth: INSTRUCTOR (the role string used for instructor accounts)
 * Loads: api.listCourses() — the backend already filters to courses this
 *        instructor has been assigned to, so no additional client filter.
 * Owns: the shared `CourseListView` (search + term grouping). The cards here
 *        are the same cards as the dashboard (section shortcuts, ⋯ publish
 *        menu); course *creation* lives only in EduAI Core.
 * Gotchas:
 *   - Courses are created and synced from EduAI Core (source of truth); there
 *     is no in-app import — they appear here automatically.
 * Related: routes/instructor.course.tsx (drilldown)
 */
import { redirect, useNavigation, useSearchParams } from "react-router";
import type { ReactNode } from "react";
import { IconSchool, IconSearch } from "@tabler/icons-react";
import {
  Alert,
  AlertDescription,
  Card,
  CardContent,
  CourseListView,
  PageHeading,
  buildStatusFilterGroup,
  buildTermFilterGroup,
} from "@eduai/ui";
import { courseCode, courseTerm, courseYear } from "../lib/course-display";
import { CourseGridCard, useStaffCourseLinks } from "~/components/dashboard/TeachingDashboard";
import { useCoursePublishToggle } from "~/components/courses/useCoursePublishToggle";
import { useAtPermissions } from "~/hooks/useAtPermissions";
import api, { COURSE_LIST_PAGE_SIZE } from "../lib/api";
import type { CourseListParams } from "../lib/api";
import { getEduAiAppUrl } from "../lib/extension-urls";
import type { Course } from "../lib/types";
import type { Route } from "./+types/instructor";
import { requireClientUser } from "~/lib/client-auth";
import { useShellBreadcrumbs } from "~/components/layout/ShellBreadcrumbContext";
import { PaginationControls } from "~/components/common/PaginationControls";
import {
  MAX_COURSE_SEARCH_LENGTH,
  readCourseListSelection,
  useCourseListFilters,
} from "~/lib/course-list-filters";
import { loadCourseFacets } from "~/lib/course-facets";
import { redirectToContextualCourse } from "~/lib/list-params";
import { RouteErrorState } from "~/components/common/RouteErrorState";
import { MissingCourseNotice } from "~/components/courses/MissingCourseNotice";

/**
 * Loads the instructor's course list. The backend scopes /courses to the
 * authenticated user's role, so this is the full set the instructor can act on.
 */
export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  await requireClientUser(["INSTRUCTOR", "UNIT_ADMIN", "TA", "ADMIN"]);
  // #1043: /courses is paginated. The page comes from the URL (?page=), so the
  // pager is bookmarkable and survives reload.
  // #1208: search and the term/status filters come from the URL too and are
  // applied SERVER-side. They used to be applied by CourseListView over
  // `loaderData.courses` — a single page — so a course matching on page 2
  // rendered "No courses match" while the pager below reported a non-zero
  // total. `total` is now the filtered total, so the pager stays honest.
  const url = new URL(request.url);
  const selection = readCourseListSelection(url);
  const missingCoreCourseId = await redirectToContextualCourse(
    request,
    "instructor",
    api.listCourses,
  );
  // Optional `?pageSize=` override (clamped to the same ceiling the API uses).
  // The default stays COURSE_LIST_PAGE_SIZE; e2e and bookmarkable narrow pages
  // can request a smaller window without seeding 200+ courses.
  const requestedPageSize = Number(url.searchParams.get("pageSize"));
  const pageSize =
    Number.isFinite(requestedPageSize) && requestedPageSize >= 1
      ? Math.min(Math.floor(requestedPageSize), COURSE_LIST_PAGE_SIZE)
      : undefined;

  // Facets span the caller's whole accessible set, so the dropdowns offer values
  // that only appear further down the list. `loadCourseFacets` caches them (the
  // response doesn't vary with search/filter/page, but the loader re-runs on
  // every one of those) and never rejects, so a facets outage costs the
  // dropdowns rather than the whole page.
  const courseListParams: CourseListParams = {
    page: selection.page,
    search: selection.search || undefined,
    term: selection.filters.term,
    status: selection.filters.status,
  };
  if (pageSize != null) courseListParams.pageSize = pageSize;

  const [page, facets] = await Promise.all([api.listCourses(courseListParams), loadCourseFacets()]);

  // #1162: guard the upper bound too, not just `page < 1`. A bookmarked or
  // hand-edited `?page=` past the end would otherwise render an empty list
  // while the pager reports a non-zero total. Redirect (rather than silently
  // clamp) so the URL and the rendered page can't disagree. Rebuilding from
  // `url.searchParams` preserves the search/filter params alongside `page`.
  const lastPage = Math.max(1, Math.ceil(page.total / page.pageSize));
  if (selection.page > lastPage) {
    url.searchParams.set("page", String(lastPage));
    throw redirect(`${url.pathname}${url.search}`);
  }

  return {
    courses: page.data,
    total: page.total,
    page: page.page,
    pageSize: page.pageSize,
    selection,
    facets,
    missingCoreCourseId,
  };
}

/** Shared centered empty/no-results card used by the course list. */
function EmptyCourseCard({
  icon,
  title,
  body,
}: {
  icon: ReactNode;
  title: string;
  body: ReactNode;
}) {
  return (
    <Card className="mx-auto max-w-lg">
      <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          {icon}
        </div>
        <div className="space-y-1.5">
          <h3 className="text-lg font-semibold text-foreground">{title}</h3>
          <p className="text-sm text-muted-foreground">{body}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function InstructorHome({ loaderData }: Route.ComponentProps) {
  // Read straight from loaderData (not local state) so navigating pages via the
  // URL re-renders with the new page rather than freezing the first one.
  const courses = loaderData.courses ?? [];
  const { total, page, pageSize, selection, facets, missingCoreCourseId } = loaderData;
  const navigation = useNavigation();
  // Question Maker's "Send to AI Tutor" lands here only when the loader found
  // no AI Tutor course for its Core course (see redirectToContextualCourse).
  const [searchParams] = useSearchParams();
  const sentFromQuestionMaker = searchParams.has("bankQuestionId");
  const { searchDraft, setSearchDraft, setFilter, clearAll, goToPage } =
    useCourseListFilters(selection);

  useShellBreadcrumbs([{ label: "Courses" }]);
  const perms = useAtPermissions();
  const linksFor = useStaffCourseLinks();
  const { requestToggle, dialog: publishDialog } = useCoursePublishToggle();

  return (
    <div className="flex flex-col gap-6 px-4 pt-6 pb-8 lg:px-6">
      <PageHeading heading="Courses" subheading="Browse your courses and manage their content." />

      {sentFromQuestionMaker ? (
        <Alert>
          <AlertDescription>
            We couldn't find this course among your AI Tutor courses, so the question can't be added
            yet. Either AI Tutor isn't turned on for the course in EduAI Core, or you aren't one of
            its instructors here. Once the course shows up in this list, send the question again.
          </AlertDescription>
        </Alert>
      ) : (
        missingCoreCourseId && (
          <MissingCourseNotice coreCourseId={missingCoreCourseId} audience="staff" />
        )
      )}

      {/* `data-tour` anchor for the staff tours (see lib/tours/tour-definitions) —
          the list, its search box and its filters in one highlightable region. */}
      <div data-tour="staff-course-list">
        <CourseListView<Course>
          courses={courses}
          getKey={(course) => course.id}
          getTermInfo={(course) => ({
            term: courseTerm(course),
            year: courseYear(course),
            startDate: course.startDate ?? null,
          })}
          getSearchText={(course) => `${course.title ?? ""} ${courseCode(course)}`}
          // Controlled: the server already applied search + filters, so the view
          // renders what it is given rather than narrowing the page again.
          searchValue={searchDraft}
          onSearchChange={setSearchDraft}
          searchMaxLength={MAX_COURSE_SEARCH_LENGTH}
          selectedFilters={selection.filters}
          onFilterChange={setFilter}
          onClearAll={clearAll}
          totalCount={total}
          availableValues={{ term: facets.terms, status: facets.statuses }}
          filterGroups={[
            buildStatusFilterGroup<Course>((c) => c.isPublished),
            buildTermFilterGroup<Course>((c) => ({
              term: courseTerm(c),
              year: courseYear(c),
              startDate: c.startDate ?? null,
            })),
          ]}
          emptyState={
            <EmptyCourseCard
              icon={<IconSchool size={22} aria-hidden="true" />}
              title="No courses yet"
              body={
                <>
                  Courses are created in{" "}
                  <a
                    href={`${getEduAiAppUrl()}/courses`}
                    className="font-medium text-primary-text underline underline-offset-2"
                  >
                    EduAI Core
                  </a>
                  . They sync here automatically once enabled.
                </>
              }
            />
          }
          noResultsState={
            // Core owns title/code/term/status, so with Core down every one of
            // those filters fail-closes to zero rows. Saying "no courses match"
            // there would read as "your course is gone" instead of "search is
            // temporarily degraded".
            facets.coreUnavailable ? (
              <EmptyCourseCard
                icon={<IconSearch size={22} aria-hidden="true" />}
                title="Search is unavailable"
                body="EduAI Core can't be reached right now, so courses can't be searched or filtered. Clear your filters to see your full list."
              />
            ) : (
              <EmptyCourseCard
                icon={<IconSearch size={22} aria-hidden="true" />}
                title="No courses match"
                body="Try a different search term or clear your filters."
              />
            )
          }
          renderCard={(c) => (
            <CourseGridCard
              course={c}
              kind="teaching"
              links={linksFor(c, "teaching")}
              canPublish={perms.canPublishContent}
              onTogglePublish={requestToggle}
            />
          )}
        />
      </div>

      <PaginationControls
        page={page}
        pageSize={pageSize}
        total={total}
        onPageChange={goToPage}
        disabled={navigation.state === "loading"}
      />
      {publishDialog}
    </div>
  );
}

/**
 * A missing record, a malformed id, or a route this role may not open all land
 * on the generic 404 inside the shell — see `RouteErrorState`.
 */
export { RouteErrorState as ErrorBoundary };
