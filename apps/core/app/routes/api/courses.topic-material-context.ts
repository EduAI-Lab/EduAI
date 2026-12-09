import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import {
  canReadTopicMaterialContext,
  resolveCourseAccessGate,
} from "~/lib/auth/course-access.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { withErrorResponse } from "~/lib/errors.server";
import { getTopicMaterialContext, TopicContextError } from "~/lib/materials/topic-context.server";

type TopicContextResponse = Awaited<ReturnType<typeof getTopicMaterialContext>> | { error: string };

const topicContextRequest = z.object({
  topicIds: z.array(z.string().min(1).max(128)).min(1).max(20),
  query: z.string().optional(),
});

const json = (status: number, body: TopicContextResponse) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export async function action({ request, params }: ActionFunctionArgs) {
  return withErrorResponse(
    async () => {
      const session = await getRequestSession(request);
      if (!session?.user) return json(401, { error: "Unauthorized" });
      const { courseId } = params;
      if (!courseId) return json(400, { error: "COURSE_ID_REQUIRED" });
      const { course, access } = await resolveCourseAccessGate(session.user, courseId);
      if (!course) return json(404, { error: "COURSE_NOT_FOUND" });
      if (!canReadTopicMaterialContext(access)) return json(403, { error: "Forbidden" });
      if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
      const parsed = topicContextRequest.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json(400, { error: "INVALID_SELECTED_TOPICS" });
      const topicIds = [...new Set(parsed.data.topicIds)];
      try {
        return json(
          200,
          await getTopicMaterialContext(
            courseId,
            topicIds,
            (parsed.data.query ?? "").slice(0, 2000),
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
