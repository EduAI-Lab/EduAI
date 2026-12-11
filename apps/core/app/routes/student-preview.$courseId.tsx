import { z } from "zod";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  IconApps,
  IconBooks,
  IconEye,
  IconChevronDown,
  IconSchool,
  IconHelp,
  IconLayoutDashboard,
  IconUserCircle,
} from "@tabler/icons-react";
import { Button, Card, CardContent, CardHeader, CardTitle, RoleBadge, Markdown } from "@eduai/ui";
import {
  data,
  Link,
  redirect,
  useLoaderData,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";

import { CourseDetailStudentView } from "~/components/courses/course-detail-student-view";
import type { CourseDetail } from "~/hooks/api/use-course-detail";
import { getRequestSession } from "~/lib/auth/request-session.server";
import {
  canStartStudentPreview,
  endStudentPreview,
  hasStudentPreview,
  loadStudentPreview,
  startStudentPreview,
} from "~/lib/courses/student-preview.server";
import { getAiTutorAppUrl } from "~/lib/extension-urls";
import { notFound } from "~/lib/not-found.server";
import { action as chatAction } from "~/routes/api/chat";
import {
  buildPreviewChatHistory,
  type PreviewChatLimits,
  type PreviewTurn,
} from "~/lib/chat/student-preview-history";
import { resolvePreviewChatLimits } from "~/lib/chat/student-preview-limits.server";
import { markStudentPreviewChatRequest } from "~/lib/chat/student-preview-request.server";

const previewChatResponse = z.object({
  content: z.string().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});

export const headers = () => ({ "Cache-Control": "private, no-store" });

export async function loader({ request, params }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) return redirect("/auth/login");
  if (!params.courseId) throw notFound(session.user);

  if (!(await hasStudentPreview(request, session.session.id))) {
    if (!(await canStartStudentPreview(session.user.id, params.courseId)))
      throw notFound(session.user);
    return data({ expired: true as const, courseId: params.courseId }, { headers: headers() });
  }
  const url = new URL(request.url);
  const result = await loadStudentPreview(session.user.id, params.courseId, url);
  if (!result) throw notFound(session.user);
  const tutorBase = getAiTutorAppUrl();
  const aiTutorUrl =
    tutorBase && result.view
      ? `${tutorBase.replace(/\/$/, "")}/student-preview/${encodeURIComponent(params.courseId)}`
      : null;
  return data(
    {
      expired: false as const,
      ...result,
      role: session.user.role,
      aiTutorUrl,
      chatOpen: url.searchParams.get("tool") === "chat",
      chatLimits: resolvePreviewChatLimits(),
    },
    { headers: headers() },
  );
}

export async function action(args: ActionFunctionArgs) {
  const { request, params } = args;
  const session = await getRequestSession(request);
  if (!session?.user) return redirect("/auth/login");
  const courseId = params.courseId;
  if (!courseId) throw notFound(session.user);

  if (request.headers.get("Content-Type")?.startsWith("application/json")) {
    markStudentPreviewChatRequest(request, courseId);
    const response = await chatAction(args);
    const result = previewChatResponse.safeParse(await response.json().catch(() => null)).data;
    if (!response.ok || result?.content === undefined) {
      return Response.json(
        {
          error:
            result?.code === "PREVIEW_QUESTION_TOO_LONG"
              ? (result.error ?? "Course Chat could not answer. Try again.")
              : response.status === 403
                ? "Preview ended or Course Chat is unavailable."
                : "Course Chat could not answer. Try again.",
        },
        { status: response.ok ? 502 : response.status, headers: headers() },
      );
    }
    return Response.json({ content: result.content }, { headers: headers() });
  }

  const intent = (await request.formData().catch(() => null))?.get("intent");
  const encoded = encodeURIComponent(courseId);
  if (intent === "exit") {
    return redirect(`/courses/${encoded}`, {
      headers: { ...headers(), "Set-Cookie": await endStudentPreview() },
    });
  }
  if (intent !== "start") throw new Response(null, { status: 400, headers: headers() });
  if (!(await canStartStudentPreview(session.user.id, courseId))) throw notFound(session.user);
  return redirect(`/student-preview/${encoded}`, {
    headers: { ...headers(), "Set-Cookie": await startStudentPreview(session.session.id) },
  });
}

export default function StudentPreviewPage() {
  const preview = useLoaderData<typeof loader>();
  if (preview.expired) {
    const id = encodeURIComponent(preview.courseId);
    return (
      <main className="mx-auto max-w-xl px-4 py-12">
        <h1 className="text-xl font-semibold">Student preview has ended</h1>
        <p className="my-4 text-sm text-muted-foreground">
          Start a new preview or return to your instructor view.
        </p>
        <div className="flex flex-wrap gap-3">
          <form method="post" action={`/student-preview/${id}`}>
            <Button type="submit" name="intent" value="start">
              Restart preview
            </Button>
          </form>
          <Button asChild variant="outline">
            <Link reloadDocument to={`/courses/${id}`}>
              Return to instructor view
            </Link>
          </Button>
        </div>
      </main>
    );
  }
  const { courses, current, view, aiTutorUrl, role, chatOpen, chatLimits } = preview;
  const base = `/student-preview/${encodeURIComponent(current.id)}`;
  return (
    <div className="min-h-svh bg-background md:grid md:grid-cols-[84px_minmax(0,1fr)]">
      <nav
        aria-label="Student preview navigation"
        className="flex items-center gap-1 overflow-x-auto bg-sidebar px-2 py-1 text-sidebar-foreground md:sticky md:top-0 md:h-svh md:flex-col md:overflow-y-auto md:py-2"
      >
        <span className="flex min-w-14 flex-col items-center gap-1 px-1 py-2 text-xs font-semibold">
          <span className="rounded-lg bg-primary p-2 text-primary-foreground">
            <IconSchool size={21} aria-hidden="true" />
          </span>
          EduAI
        </span>
        <span id="preview-menu-note" className="sr-only">
          Unavailable in preview
        </span>
        {[
          { label: "Switch app", Icon: IconApps },
          { label: "Account", Icon: IconUserCircle },
          { label: "Dashboard", Icon: IconLayoutDashboard },
          { label: "Courses", Icon: IconBooks },
          { label: "Help", Icon: IconHelp },
        ].map(({ label, Icon }) => {
          const tile =
            "flex min-h-14 min-w-14 flex-col items-center justify-center gap-1 rounded-md px-1 py-2 text-[11px] md:w-full";
          return label === "Courses" ? (
            <a
              key={label}
              href="#preview-courses"
              onClick={() => {
                const menu = document.querySelector<HTMLDetailsElement>("#preview-courses");
                if (menu) menu.open = true;
              }}
              aria-current="page"
              className={`${tile} bg-background font-semibold text-foreground`}
            >
              <Icon size={20} aria-hidden="true" />
              {label}
            </a>
          ) : (
            <button
              key={label}
              type="button"
              disabled
              aria-describedby="preview-menu-note"
              className={`${tile} opacity-65`}
            >
              <Icon size={20} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </nav>
      <div className="min-w-0">
        <header className="flex min-h-12 flex-wrap items-center gap-x-3 border-b px-4 text-sm lg:px-6">
          <span className="text-muted-foreground">EduAI</span>
          <span aria-hidden="true">›</span>
          <span className="text-muted-foreground">Courses</span>
          <span aria-hidden="true">›</span>
          <details id="preview-courses" className="relative z-20">
            <summary className="flex cursor-pointer list-none items-center gap-2 py-2 font-semibold">
              {current.name}
              <IconChevronDown size={15} aria-hidden="true" />
            </summary>
            <nav
              aria-label="Preview courses"
              className="absolute left-0 w-72 max-w-[75vw] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
            >
              <ul className="max-h-72 space-y-1 overflow-auto">
                {courses.map((course) => (
                  <li key={course.id}>
                    <Link
                      reloadDocument
                      to={`/student-preview/${encodeURIComponent(course.id)}`}
                      aria-current={course.id === current.id ? "page" : undefined}
                      className="block rounded-md px-3 py-2 hover:bg-accent aria-[current=page]:bg-accent aria-[current=page]:font-semibold"
                    >
                      {course.code} · {course.name}
                      {course.isPublished ? "" : " (Unpublished)"}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </details>
        </header>
        <main className="min-w-0 space-y-6 p-4 lg:p-6">
          <section
            aria-labelledby="preview-heading"
            className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3"
          >
            <div className="flex gap-3">
              <IconEye className="mt-0.5 size-5 shrink-0 text-primary-text" aria-hidden="true" />
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 id="preview-heading" className="text-sm font-medium">
                    Previewing as a student
                  </h1>
                  {role && <RoleBadge role={role} />}
                </div>
                <p className="text-sm text-muted-foreground">
                  This is a read-only preview of the learner experience. Account actions and live AI
                  tutoring are unavailable in preview.
                </p>
              </div>
            </div>
            <form method="post" action={base}>
              <Button type="submit" name="intent" value="exit" size="sm" variant="outline">
                Exit preview
              </Button>
            </form>
          </section>
          {!chatOpen && view?.course.studentFilesVisible && (
            <a href="#course-files" className="text-sm font-medium text-primary-text underline">
              Course files
            </a>
          )}
          {view && chatOpen ? (
            <>
              <Button asChild variant="outline" size="sm">
                <Link reloadDocument to={base}>
                  Back to course preview
                </Link>
              </Button>
              <PreviewChat key={base} endpoint={base} limits={chatLimits} />
            </>
          ) : view ? (
            <CourseDetailStudentView
              // SAFETY: The student DTO is the same course detail shape used by the enrolled student route.
              course={view.course as CourseDetail}
              topics={view.topics}
              tas={view.tas}
              aiTutorUrl={aiTutorUrl}
              preview={{
                chatHref: `${base}?tool=chat`,
                files: (
                  <Card id="course-files" className="scroll-mt-28">
                    <CardHeader>
                      <CardTitle>Course files</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {view.files.length ? (
                        <ul className="divide-y">
                          {view.files.map((file) => (
                            <li
                              key={file.id}
                              className="flex items-center justify-between gap-3 py-3"
                            >
                              <span className="break-words text-sm">{file.title}</span>
                              <Button size="sm" variant="outline" asChild>
                                <Link
                                  reloadDocument
                                  to={`${base}?page=${view.page}&file=${encodeURIComponent(file.id)}#preview-file`}
                                  aria-label={`Preview ${file.title}`}
                                >
                                  Preview
                                </Link>
                              </Button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          No files are shared on this page.
                        </p>
                      )}
                      <div className="flex gap-2">
                        {view.page > 1 && (
                          <Button asChild size="sm" variant="outline">
                            <Link reloadDocument to={`${base}?page=${view.page - 1}#course-files`}>
                              Previous page
                            </Link>
                          </Button>
                        )}
                        {view.hasMore && (
                          <Button asChild size="sm" variant="outline">
                            <Link reloadDocument to={`${base}?page=${view.page + 1}#course-files`}>
                              Next page
                            </Link>
                          </Button>
                        )}
                      </div>
                      {view.file && (
                        <section
                          id="preview-file"
                          className="scroll-mt-28 space-y-2 rounded-lg border p-4"
                        >
                          <h3 className="font-semibold">{view.file.title}</h3>
                          <p className="whitespace-pre-wrap break-words text-sm">
                            {view.file.excerpt || "No extracted text is available."}
                          </p>
                          {view.file.truncated && (
                            <p className="text-sm text-muted-foreground">Preview shortened.</p>
                          )}
                        </section>
                      )}
                      {view.fileUnavailable && (
                        <p role="status">This file is unavailable in student preview.</p>
                      )}
                    </CardContent>
                  </Card>
                ),
              }}
            />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>{current.name} is unpublished</CardTitle>
              </CardHeader>
              <CardContent>Students cannot open this course until it is published.</CardContent>
            </Card>
          )}
        </main>
      </div>
    </div>
  );
}

function PreviewChat({ endpoint, limits }: { endpoint: string; limits: PreviewChatLimits }) {
  const [messages, setMessages] = useState<PreviewTurn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || activeRequest.current) return;
    if (content.length > limits.messageChars) {
      setError(`Use ${limits.messageChars} characters or fewer for this question.`);
      return;
    }
    const controller = new AbortController();
    activeRequest.current = controller;
    const next = buildPreviewChatHistory(messages, content, limits);
    setPending(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next }),
        signal: controller.signal,
      });
      const body = previewChatResponse.safeParse(await response.json()).data;
      if (!response.ok || body?.content === undefined) {
        setError(body?.error ?? "Course Chat could not answer. Try again.");
        return;
      }
      if (controller.signal.aborted) return;
      setMessages([
        ...messages,
        { role: "user", content },
        { role: "assistant", content: body.content },
      ]);
      setInput("");
    } catch {
      if (!controller.signal.aborted) setError("Course Chat could not answer. Try again.");
    } finally {
      activeRequest.current = null;
      setPending(false);
    }
  }

  return (
    <Card id="preview-chat" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Course Chat preview</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          This conversation stays in this tab and is cleared when you leave or reload the page.
        </p>
        <div aria-live="polite" className="space-y-3">
          {messages.map((message, index) => (
            <div key={index} className="rounded-md border p-3">
              <p className="text-sm font-semibold">
                {message.role === "user" ? "You" : "Course Chat"}
              </p>
              {message.role === "assistant" ? (
                <Markdown>{message.content}</Markdown>
              ) : (
                <p className="whitespace-pre-wrap">{message.content}</p>
              )}
            </div>
          ))}
        </div>
        <form onSubmit={send} className="space-y-2">
          <label htmlFor="preview-chat-question" className="text-sm font-medium">
            Ask about this course
          </label>
          <textarea
            id="preview-chat-question"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            maxLength={limits.messageChars}
            disabled={pending}
            className="block w-full rounded-md border bg-background p-2"
          />
          <Button disabled={pending || !input.trim()}>
            {pending ? "Waiting for a reply…" : "Send"}
          </Button>
          {pending && (
            <Button type="button" variant="outline" onClick={() => activeRequest.current?.abort()}>
              Stop
            </Button>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
