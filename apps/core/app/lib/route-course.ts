/**
 * @file The current course for the sidebar's course-scoped links (#2351):
 * `AppLauncher`/rail links to AI Tutor and Question Maker should carry the
 * course the viewer is actually looking at, so those apps can deep-link
 * straight into it instead of showing their own course picker again.
 *
 * Mirrors AI Tutor's `~/lib/route-course.ts` (`getRouteCourseId`), reading the
 * matched route's own loader data rather than guessing from the pathname —
 * `/courses/:courseId` exposes `course.id`, `/chat/:chatId` (and its
 * `/instructor/chat` counterpart) expose `transcript.chat.courseId`.
 */
import { z } from "zod";

const courseRouteSchema = z.object({ course: z.object({ id: z.string().min(1) }) });
const chatRouteSchema = z.object({
  transcript: z.object({ chat: z.object({ courseId: z.string().min(1) }) }),
});

export function getRouteCourseId(matches: readonly { data: unknown }[]): string | null {
  for (const match of matches) {
    const course = courseRouteSchema.safeParse(match.data);
    if (course.success) return course.data.course.id;

    const chat = chatRouteSchema.safeParse(match.data);
    if (chat.success) return chat.data.transcript.chat.courseId;
  }
  return null;
}
