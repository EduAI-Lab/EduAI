import type { LoaderFunctionArgs } from "react-router";
import {
  canReadTopicMaterialContext,
  resolveCourseAccessGate,
} from "~/lib/auth/course-access.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { withErrorResponse } from "~/lib/errors.server";
import { getTopicMaterialContext, TopicContextError } from "~/lib/materials/topic-context.server";

type TopicContextResponse = Awaited<ReturnType<typeof getTopicMaterialContext>> | { error: string };

const json = (status: number, body: TopicContextResponse) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export async function loader({ request, params }: LoaderFunctionArgs) {
  return withErrorResponse(
    async () => {
      const session = await getRequestSession(request);
      if (!session?.user) return json(401, { error: "Unauthorized" });
      const { courseId } = params;
      if (!courseId) return json(400, { error: "COURSE_ID_REQUIRED" });
      const { course, access } = await resolveCourseAccessGate(session.user, courseId);
      if (!course) return json(404, { error: "COURSE_NOT_FOUND" });
      if (!canReadTopicMaterialContext(access)) return json(403, { error: "Forbidden" });
      const url = new URL(request.url);
      const topicIds = [...new Set(url.searchParams.getAll("topicId"))];
      if (
        !topicIds.length ||
        topicIds.length > 20 ||
        topicIds.some((id) => !id || id.length > 128)
      ) {
        return json(400, { error: "INVALID_SELECTED_TOPICS" });
      }
      try {
        return json(
          200,
          await getTopicMaterialContext(
            courseId,
            topicIds,
            (url.searchParams.get("query") ?? "").slice(0, 2000),
          ),
        );
      } catch (error) {
        if (error instanceof TopicContextError) return json(error.status, { error: error.code });
        throw error;
      }
    },
    { request },
  );
}
