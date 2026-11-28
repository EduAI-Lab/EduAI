import type { DashboardStats } from "~/lib/api";
import type { Course, SubmissionRow } from "~/lib/types";
import { TeachingDashboard } from "./TeachingDashboard";
import { ContinueLearningPanel } from "./ContinueLearningPanel";
import {
  aggregateProgress,
  completedCourses,
  correctAnswerPercentage,
  inProgressCourses,
} from "./dashboard-helpers";

type DashboardStudentViewProps = {
  courses: Course[];
  /** Full course count (#1208); `courses` is a bounded page, so the panel discloses the gap. */
  courseTotal?: number;
  submissions: SubmissionRow[];
  /** Cross-course rollup from `api.dashboardStats()` — optional/nullable; falls back to client-derived counts below when absent. */
  dashboardStats?: DashboardStats | null;
};

/**
 * A student's landing page, courses first with the stats in a small side
 * panel, as on Core's dashboard (#2209).
 */
export function DashboardStudentView({
  courses,
  courseTotal,
  submissions,
  dashboardStats,
}: DashboardStudentViewProps) {
  const inProgress = inProgressCourses(courses);
  const completed = completedCourses(courses);

  // #2213: per activity, so a failed-then-passed attempt counts once, as correct.
  const correctPct = correctAnswerPercentage(submissions);

  // #2031: course.progress counts activities, not lessons.
  const { completed: sumCompleted, total: sumTotal } = aggregateProgress(courses);

  const stats = [
    { label: "Courses enrolled", value: dashboardStats?.enrolledCourses ?? courses.length },
    { label: "In progress", value: dashboardStats?.coursesInProgress ?? inProgress.length },
    { label: "Completed", value: dashboardStats?.coursesCompleted ?? completed.length },
    { label: "Correct answers", value: correctPct !== null ? `${correctPct}%` : "—" },
    {
      label: "Activities completed",
      value: sumTotal === 0 ? "None yet" : `${sumCompleted} of ${sumTotal}`,
    },
  ];

  return (
    <TeachingDashboard
      sections={[{ kind: "taking", courses }]}
      courseTotal={courseTotal}
      stats={stats}
      showDrafts={false}
      heading="Your courses"
      allCoursesHref="/student"
      emptyState={
        <div className="rounded-lg border border-dashed border-border px-5 py-10 text-center">
          <p className="text-sm text-muted-foreground">No enrolled courses yet.</p>
        </div>
      }
      sidePanels={[
        {
          title: "Continue learning",
          content: (
            // The course grid already discloses a bounded page, so the panel doesn't repeat it.
            <ContinueLearningPanel courses={courses} coursesBaseHref="/student" />
          ),
        },
      ]}
    />
  );
}
