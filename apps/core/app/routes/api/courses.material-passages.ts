import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { requireServiceKey } from "~/lib/auth/guards.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { withErrorResponse } from "~/lib/errors.server";
import { findTutorPassages } from "~/lib/materials/tutor-passages.server";

const passageRequest = z.object({
  query: z.string().trim().min(1).max(2000),
  limit: z.number().int().min(1).max(10).optional(),
});

/** Passages per search when the caller gives no limit. */
const DEFAULT_PASSAGE_LIMIT = 6;

type PassageResponse = Awaited<ReturnType<typeof findTutorPassages>> | { error: string };

const json = (status: number, body: PassageResponse) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

/**
 * POST /api/courses/:courseId/material-passages — course passages for one AI
 * Tutor turn (#2387).
 *
 * Needs BOTH the service key and the user's forwarded session cookie:
 * - the service key proves the caller is the AI Tutor server, which is the
 *   only caller allowed to receive solution passages (a student's browser
 *   holding just a cookie gets 401 here);
 * - the session decides whose visibility rules the tutor passages follow.
 *
 * Response: `{ tutorPassages, supervisorPassages }` (see `findTutorPassages`).
 */
export async function action({ request, params }: ActionFunctionArgs) {
  return withErrorResponse(
    async () => {
      if (request.method !== "POST") return json(405, { error: "METHOD_NOT_ALLOWED" });
      const serviceKeyError = await requireServiceKey(request);
      if (serviceKeyError) return serviceKeyError;
      const session = await getRequestSession(request);
      if (!session?.user) return json(401, { error: "Unauthorized" });
      const { courseId } = params;
      if (!courseId) return json(400, { error: "COURSE_ID_REQUIRED" });
      const { course, access } = await resolveCourseAccessGate(session.user, courseId);
      if (!course) return json(404, { error: "COURSE_NOT_FOUND" });
      if (!access) return json(403, { error: "Forbidden" });
      const parsed = passageRequest.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json(400, { error: "INVALID_PASSAGE_REQUEST" });
      return json(
        200,
        await findTutorPassages(
          courseId,
          parsed.data.query,
          access.level === "student",
          parsed.data.limit ?? DEFAULT_PASSAGE_LIMIT,
        ),
      );
    },
    { request },
  );
}
