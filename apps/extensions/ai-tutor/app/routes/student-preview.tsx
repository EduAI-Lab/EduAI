import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CourseHeroCard,
  DetailPageScaffold,
  Markdown,
} from "@eduai/ui";
import { Link, useNavigate, useParams, useRouteError } from "react-router";
import { ModuleCard } from "~/components/courses/ModuleCard";
import { useShellBreadcrumbs } from "~/components/layout/ShellBreadcrumbContext";
import {
  accentForCourse,
  courseCode,
  courseName,
  courseTerm,
  courseYear,
} from "~/lib/course-display";
import { StudentPreviewBanner } from "~/components/rbac/StudentPreviewBanner";
import api, { ApiHttpError } from "~/lib/api";
import { QuestionFigure } from "~/components/QuestionFigure";
import { RouteErrorState } from "~/components/common/RouteErrorState";
import { requireClientUser } from "~/lib/client-auth";
import { getCoreUrl } from "~/lib/coreUrl";
import { previewRole } from "~/lib/rbac/permissions";
import type { Route } from "./+types/student-preview";

export async function clientLoader({ params, request }: Route.ClientLoaderArgs) {
  const user = await requireClientUser();
  const search = new URL(request.url).searchParams;
  const preview = await api.studentPreview(params.coreOfferingId, search);
  const coreUrl = getCoreUrl().replace(/\/$/, "");
  const corePreviewUrl = `${coreUrl}/student-preview/${encodeURIComponent(params.coreOfferingId)}`;
  return { ...preview, role: previewRole(user) ?? ("INSTRUCTOR" as const), corePreviewUrl };
}

export default function StudentPreview({ loaderData: preview }: Route.ComponentProps) {
  const { course, module, lesson, page, hasNextPage } = preview;
  const navigate = useNavigate();
  const name = courseName(course);
  const title = lesson?.title ?? module?.title ?? name;
  const accentColor = accentForCourse(course);
  useShellBreadcrumbs([
    { label: "Courses", href: preview.corePreviewUrl },
    { label: name, href: module ? "?" : undefined },
    ...(module
      ? [{ label: module.title, href: lesson ? `?moduleId=${module.id}` : undefined }]
      : []),
    ...(lesson ? [{ label: lesson.title }] : []),
  ]);
  const searchForPage = (target: number) => {
    const search = new URLSearchParams({ page: String(target) });
    if (module) search.set("moduleId", String(module.id));
    if (lesson) search.set("lessonId", String(lesson.id));
    return `?${search}`;
  };
  return (
    <DetailPageScaffold
      padding="app"
      beforeHero={<StudentPreviewBanner role={preview.role} exitHref={preview.corePreviewUrl} />}
      hero={
        <CourseHeroCard
          code={courseCode(course)}
          term={courseTerm(course)}
          year={courseYear(course)}
          name={title}
          description={module ? null : course.description}
          accentColor={accentColor}
          topics={module ? [] : preview.topics}
          topRightBadges={
            module
              ? []
              : [`${preview.modulesTotal} ${preview.modulesTotal === 1 ? "module" : "modules"}`]
          }
        />
      }
    >
      {lesson?.contentMd && <Markdown>{lesson.contentMd}</Markdown>}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {preview.rows.map((row, index) =>
          !module ? (
            <ModuleCard
              key={row.id}
              title={row.title ?? "Module"}
              description={row.description}
              index={(page - 1) * 30 + index}
              accentColor={accentColor}
              showProgress
              onClick={() => void navigate(`?moduleId=${row.id}`)}
            />
          ) : (
            <Card key={row.id}>
              <CardHeader>
                <CardTitle>
                  {lesson ? (
                    (row.title ?? "Activity")
                  ) : (
                    <Link
                      className="underline"
                      to={
                        module ? `?moduleId=${module.id}&lessonId=${row.id}` : `?moduleId=${row.id}`
                      }
                    >
                      {row.title}
                    </Link>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {row.description && <Markdown>{row.description}</Markdown>}
                {row.instructionsMd && <Markdown>{row.instructionsMd}</Markdown>}
                {row.question && row.question !== row.instructionsMd && (
                  <Markdown>{row.question}</Markdown>
                )}
                {row.figure && <QuestionFigure figure={row.figure} />}
                {row.hints && row.hints.length > 0 && (
                  <details>
                    <summary className="cursor-pointer font-medium">Show hints</summary>
                    <ul className="list-disc space-y-1 pl-5">
                      {row.hints.map((hint, index) => (
                        <li key={index}>{hint}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {row.options && (
                  <ul className="list-disc space-y-1 pl-5">
                    {row.options.choices.map((choice, choiceIndex) => (
                      <li key={choiceIndex}>{choice}</li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ),
        )}
      </div>
      {preview.rows.length === 0 && (
        <p className="text-muted-foreground">No published content on this page.</p>
      )}
      <nav aria-label="Preview pagination" className="flex gap-3">
        {page > 1 && <Link to={searchForPage(page - 1)}>Previous page</Link>}
        {hasNextPage && <Link to={searchForPage(page + 1)}>Next page</Link>}
      </nav>
    </DetailPageScaffold>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const { coreOfferingId } = useParams();
  if (!(error instanceof ApiHttpError) || error.status !== 410 || !coreOfferingId) {
    return <RouteErrorState />;
  }
  const href = `${getCoreUrl().replace(/\/$/, "")}/student-preview/${encodeURIComponent(coreOfferingId)}`;
  return (
    <div className="space-y-4 p-6">
      <h1 className="text-xl font-semibold">Student preview has ended</h1>
      <Button asChild>
        <a href={href}>Return to Core preview</a>
      </Button>
    </div>
  );
}
