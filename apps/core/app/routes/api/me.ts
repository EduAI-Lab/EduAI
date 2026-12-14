/**
 * /api/me (#297, §4) — own-profile read and edit for any authenticated user.
 *
 * PATCH accepts a dedicated whitelist (name, image) — deliberately NOT
 * updateUserSchema, which allows role/isActive and is admin-only territory.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

import { enforceAdminIfApiKey } from "~/lib/auth/guards.server";
import prisma from "~/lib/prisma.server";
import { updateMeSchema } from "~/lib/auth/schemas";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { previewAccountDenied } from "~/lib/auth/student-preview-restrictions.server";
import { withNoStore } from "~/lib/api/cache-control.server";
import type { JsonResponseBody } from "~/lib/api/json-response.server";
import { withErrorResponse } from "~/lib/errors.server";

/**
 * #1453: every response here is scoped to `session.user.id`, so none of it may
 * be stored. The browser cache key is method + URL with no session component,
 * so a stored body would be served to the next account on the same profile.
 */
function json(status: number, body: JsonResponseBody) {
  return withNoStore(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

const PROFILE_SELECT = {
  id: true,
  email: true,
  name: true,
  image: true,
  role: true,
  isActive: true,
  emailVerified: true,
  authorizedUnits: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function loader({ request }: LoaderFunctionArgs) {
  return withErrorResponse(
    async () => {
      const apiKeyGate = await enforceAdminIfApiKey(request);
      if (apiKeyGate.response) return apiKeyGate.response;

      const session = apiKeyGate.session ?? (await getRequestSession(request));
      if (!session?.user) {
        return json(401, { error: "Unauthorized" });
      }

      const user = await prisma.user.findUnique({
        where: { id: session.user.id },
        select: PROFILE_SELECT,
      });

      if (!user) {
        return json(404, { error: "USER_NOT_FOUND" });
      }

      return json(200, user);
    },
    { request },
  );
}

export async function action({ request }: ActionFunctionArgs) {
  return withErrorResponse(
    async () => {
      if (request.method !== "PATCH") {
        return json(405, { error: "Method not allowed" });
      }

      const apiKeyGate = await enforceAdminIfApiKey(request);
      if (apiKeyGate.response) return apiKeyGate.response;

      const session = apiKeyGate.session ?? (await getRequestSession(request));
      if (!session?.user) {
        return json(401, { error: "Unauthorized" });
      }

      if (session.user.isTestStudent) return previewAccountDenied();
      const body = await request.json();
      const result = updateMeSchema.safeParse(body);

      if (!result.success) {
        return json(400, {
          error: "Invalid input",
          details: result.error.flatten(),
        });
      }

      const user = await prisma.user.update({
        where: { id: session.user.id },
        data: result.data,
        select: PROFILE_SELECT,
      });

      return json(200, user);
    },
    { request },
  );
}
