import type { LoaderFunctionArgs } from "react-router";
import { getRequestSession } from "~/lib/auth/request-session.server";
import {
  getPublishedStudentPreviewCourse,
  hasStudentPreview,
} from "~/lib/courses/student-preview.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  const course =
    session?.user &&
    params.courseId &&
    (await hasStudentPreview(request, session.session.id)) &&
    (await getPublishedStudentPreviewCourse(session.user.id, params.courseId));
  return Response.json(course || null, {
    status: course ? 200 : 403,
    headers: { "Cache-Control": "private, no-store" },
  });
}
