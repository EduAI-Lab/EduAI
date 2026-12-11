import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  AI_TUTOR_TOOL,
  Avatar,
  Button,
  COURSE_CHAT_TOOL,
  courseThemeVars,
  type StudyTool,
} from "@eduai/ui";
import {
  CourseInstructorsPanel,
  resolveDisplayInstructors,
} from "~/components/courses/course-instructors-panel";
import { courseHasAiConfig } from "~/lib/ai/response-style-tags";
import { CourseResponseStyleSummary } from "~/components/courses/course-response-style-settings";
import type { CourseDetail } from "~/hooks/api/use-course-detail";
import type { CourseTopic } from "~/hooks/api/use-course-topics";
import type { CourseTA } from "~/hooks/api/use-course-tas";
import { CourseCardCustomizePopover } from "~/components/courses/course-card-customize-popover";
import { BannerBadge, CourseHeader } from "~/components/courses/course-header";
import { StudentCourseMaterials } from "~/components/courses/student-course-materials";
import { useCourseCardPreferences } from "~/hooks/use-course-card-preferences";
import {
  getCourseDisplayName,
  resolveCourseAccentColor,
} from "~/lib/courses/course-card-preferences";

interface Props {
  course: CourseDetail;
  topics: Pick<CourseTopic, "name">[];
  tas?: { id: CourseTA["id"]; user: Pick<CourseTA["user"], "name"> }[];
  /** This course in AI Tutor, or null where AI Tutor isn't available to the viewer. */
  aiTutorUrl?: string | null;
  preview?: { files: ReactNode; chatHref?: string };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="border-b border-border pb-1.5 text-sm font-semibold text-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A study tool, in the name, icon and colour it has everywhere (#2206). */
function StudyCard({
  tool,
  description,
  action,
}: {
  tool: StudyTool;
  description: string;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-[var(--course-border)] bg-card p-4 shadow-xs">
      <div className="flex items-center gap-2.5">
        <span
          className="flex size-9 items-center justify-center rounded-md bg-[color-mix(in_oklch,currentColor_14%,transparent)]"
          style={{ color: tool.color }}
        >
          <tool.icon className="size-5" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-semibold text-foreground">{tool.name}</h2>
      </div>
      <p className="flex-1 text-sm text-muted-foreground">{description}</p>
      <div>{action}</div>
    </div>
  );
}

/**
 * A student's course home (#1962, Canvas-style since #2105): what the course is,
 * the two ways to study it (course chat, then AI Tutor), its topics, and who
 * teaches it. Files are listed only where the course shares them (#2002).
 */
export function CourseDetailStudentView({ course, topics, tas = [], aiTutorUrl, preview }: Props) {
  // #1841: every instructor of record, falling back to the single legacy field.
  const displayInstructors = resolveDisplayInstructors(course);

  const { getCoursePreference, setCoursePreference } = useCourseCardPreferences();
  const cardPreference = preview ? undefined : getCoursePreference(course.id);
  const accentColor = resolveCourseAccentColor(course.id, cardPreference);
  const displayName = getCourseDisplayName(course.name, cardPreference);

  const hasAi =
    course.hasAiConfig ?? courseHasAiConfig(course.responseStyleTags ?? [], course.aiInstructions);

  return (
    <div className="flex flex-col gap-6" style={courseThemeVars(accentColor)}>
      <CourseHeader
        code={course.code}
        term={course.term}
        year={course.year}
        name={displayName}
        department={course.department}
        accentColor={accentColor}
        badges={<BannerBadge>Enrolled</BannerBadge>}
        topics={topics.map((t) => t.name)}
        menu={
          preview ? undefined : (
            <CourseCardCustomizePopover
              courseName={course.name}
              courseCode={course.code}
              preference={cardPreference}
              onApply={(update) => setCoursePreference(course.id, update)}
              currentColor={accentColor}
            />
          )
        }
      />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <StudyCard
              tool={COURSE_CHAT_TOOL}
              description="Ask questions and get answers based on what your instructor has shared."
              action={
                preview ? (
                  preview.chatHref ? (
                    <Button asChild size="sm">
                      <a href={preview.chatHref}>Preview Course Chat</a>
                    </Button>
                  ) : (
                    <Button size="sm" disabled>
                      Chat unavailable in preview
                    </Button>
                  )
                ) : (
                  <Button asChild size="sm">
                    <Link to={`/chat?courseId=${encodeURIComponent(course.id)}`}>
                      Chat about this course
                    </Link>
                  </Button>
                )
              }
            />
            {aiTutorUrl && (
              <StudyCard
                tool={AI_TUTOR_TOOL}
                description="Work through guided lessons and practice on this course's topics."
                action={
                  <Button asChild size="sm" variant="outline">
                    <a href={aiTutorUrl}>{preview ? "Preview AI Tutor" : "Open AI Tutor"}</a>
                  </Button>
                }
              />
            )}
          </div>

          <Section title="About this course">
            <p className="text-sm leading-relaxed text-foreground">
              {course.description || (
                <span className="text-muted-foreground">
                  Your instructor hasn't added a description yet.
                </span>
              )}
            </p>
            <p className="text-sm leading-relaxed text-muted-foreground">
              This course already knows the materials your instructor shared. You don't have to
              upload anything.
            </p>
          </Section>

          {course.studentFilesVisible &&
            (preview ? (
              preview.files
            ) : (
              <StudentCourseMaterials key={course.id} courseId={course.id} />
            ))}
        </div>

        <aside className="flex flex-col gap-6">
          <Section title="Teaching team">
            {displayInstructors.length > 0 ? (
              <CourseInstructorsPanel instructors={displayInstructors} />
            ) : (
              <p className="text-xs text-muted-foreground">No professor assigned</p>
            )}
            <div className="mt-2">
              <p className="mb-2 text-xs font-semibold text-foreground">Teaching assistants</p>
              {tas.length > 0 ? (
                <ul className="flex flex-col gap-1.5">
                  {tas.map((ta) => (
                    <li key={ta.id} className="flex items-center gap-1.5">
                      <Avatar name={ta.user.name} size={22} radius={5} />
                      <span className="text-xs text-foreground">{ta.user.name}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">No TAs assigned</p>
              )}
            </div>
          </Section>

          {hasAi && (course.responseStyleTags ?? []).length > 0 && (
            <Section title="How the AI answers">
              <CourseResponseStyleSummary tagIds={course.responseStyleTags ?? []} />
            </Section>
          )}
        </aside>
      </div>
    </div>
  );
}
