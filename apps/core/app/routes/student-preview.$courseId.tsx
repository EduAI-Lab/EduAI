/** Confirm switching sessions on Core's origin; the learner experience itself uses ordinary student routes. */
import {
  data,
  redirect,
  useActionData,
  useLoaderData,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import { Button } from "@eduai/ui";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { buildAuthSubRequest } from "~/lib/auth/auth-handler-request";
import { appendAuthSetCookies } from "~/lib/auth/forward-session-cookies";
import { auth } from "~/lib/auth/server";
import { interactivePreviewEnabled } from "~/lib/auth/student-preview-plugin.server";
import { livePreviewLease } from "~/lib/auth/student-preview-lease.server";
import prisma from "~/lib/prisma.server";

/** Session-specific responses must not be reused after switching identities. */
export const headers = () => ({ "Cache-Control": "private, no-store" });

/** Entering via a link, including from Tutor, must never change the browser's identity. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) return redirect("/auth/login", { headers: headers() });
  if (session.user.isTestStudent) {
    const lease = await livePreviewLease(session.session.id, session.user.id);
    if (!lease || lease.courseId !== params.courseId) throw new Response(null, { status: 404 });
    return { courseName: lease.courseName, courseId: lease.courseId, mode: "exit" as const };
  }
  if (!interactivePreviewEnabled() || !params.courseId) throw new Response(null, { status: 404 });
  const course = await prisma.course.findFirst({
    where: {
      id: params.courseId,
      deletedAt: null,
      enrollments: { some: { userId: session.user.id, role: "INSTRUCTOR", isActive: true } },
    },
    select: { id: true, name: true, isPublished: true },
  });
  if (!course) throw new Response(null, { status: 404 });
  return {
    courseName: course.name,
    courseId: course.id,
    mode: course.isPublished ? ("start" as const) : ("unpublished" as const),
  };
}

/** Forward Better Auth's cookie headers unchanged, then perform a document navigation as the new user. */
export async function action({ request, params }: ActionFunctionArgs) {
  if (request.method !== "POST")
    throw new Response(null, { status: 405, headers: { Allow: "POST" } });
  const intent = (await request.formData()).get("intent");
  if (!params.courseId || (intent !== "start" && intent !== "exit"))
    throw new Response(null, { status: 400 });
  // A stale confirmation from another tab must not stop a different course's lease.
  if (intent === "exit") {
    const session = await getRequestSession(request);
    const lease =
      session?.user?.isTestStudent && (await livePreviewLease(session.session.id, session.user.id));
    if (!lease || lease.courseId !== params.courseId) throw new Response(null, { status: 404 });
  }
  const response = await auth.handler(
    buildAuthSubRequest(
      `/api/auth/student-view/${intent === "exit" ? "stop" : "start"}`,
      request,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ courseId: params.courseId }),
      },
      { forwardCookies: true },
    ),
  );
  const nextHeaders = new Headers(headers());
  appendAuthSetCookies(response, nextHeaders);
  if (!response.ok) {
    const error =
      response.status === 409
        ? "This course’s test student is in use or awaiting cleanup."
        : "The session could not be switched. Check your sign-in and course access.";
    return data({ error }, { status: response.status, headers: nextHeaders });
  }
  return redirect(`/courses/${encodeURIComponent(params.courseId)}`, {
    status: 303,
    headers: nextHeaders,
  });
}

/** Warn explicitly about the browser-wide effect before submitting the one-shot switch. */
export default function StudentPreviewPage() {
  const { courseName, courseId, mode } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-12">
      <h1 className="text-xl font-semibold">
        {mode === "exit" ? "Exit student view" : "Preview as student"} · {courseName}
      </h1>
      <p>
        {mode === "unpublished"
          ? "Students cannot open this course until it is published."
          : mode === "exit"
            ? "Return to your instructor session in all EduAI tabs and clear this test student’s activity."
            : "All EduAI tabs in this browser will use this course’s test student. You can answer questions and use AI as a student. This activity is temporary. Preview ends when you exit, your instructor session ends, or two hours pass."}
      </p>
      {result?.error && <p role="alert">{result.error}</p>}
      {mode !== "unpublished" && (
        <form method="post">
          <Button name="intent" value={mode} type="submit">
            {mode === "exit" ? "Exit preview" : "Start student view"}
          </Button>
        </form>
      )}
      <a className="underline" href={`/courses/${encodeURIComponent(courseId)}`}>
        Back to course
      </a>
    </main>
  );
}
