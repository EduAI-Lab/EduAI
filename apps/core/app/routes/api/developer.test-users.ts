/** Developer-only creation of fresh, expiring student credentials. No target identities are accepted. */
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { getDeveloperUser } from "~/lib/auth/developer-access.server";
import {
  createTemporaryTestUser,
  MAX_TEMPORARY_TEST_USER_MINUTES,
  temporaryTestUsersEnabled,
} from "~/lib/auth/temporary-test-users.server";

const createSchema = z
  .object({
    courseId: z.string().trim().min(1).max(128).optional(),
    lifetimeMinutes: z.number().int().min(5).max(MAX_TEMPORARY_TEST_USER_MINUTES).optional(),
  })
  .strict();

/** POST returns credentials once. Course enrollment requires current teaching authority or admin. */
export async function action({ request }: ActionFunctionArgs) {
  const headers = { "Cache-Control": "no-store" };
  if (!temporaryTestUsersEnabled())
    return Response.json({ error: "Not found" }, { status: 404, headers });
  if (request.method !== "POST")
    return Response.json({ error: "Method not allowed" }, { status: 405, headers });
  const developer = await getDeveloperUser(request);
  if (!developer) return Response.json({ error: "Forbidden" }, { status: 403, headers });
  // Cookie-authenticated creation must originate at the configured application.
  if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL!).origin)
    return Response.json({ error: "Invalid origin" }, { status: 403, headers });
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400, headers });
  const { courseId, lifetimeMinutes } = parsed.data;
  if (courseId) {
    const course = await prisma.course.findFirst({
      where: { id: courseId, isPublished: true, deletedAt: null },
      select: { id: true },
    });
    const authority = await prisma.user.findFirst({
      where: {
        id: developer.id,
        isActive: true,
        hasDeveloperAccess: true,
        isTestStudent: false,
        OR: [
          { role: "ADMIN" },
          { enrollments: { some: { courseId, role: "INSTRUCTOR", isActive: true } } },
        ],
      },
      select: { id: true },
    });
    if (!course || !authority)
      return Response.json({ error: "Forbidden" }, { status: 403, headers });
  }
  const result = await createTemporaryTestUser(courseId, lifetimeMinutes);
  return Response.json(result, { status: 201, headers });
}
