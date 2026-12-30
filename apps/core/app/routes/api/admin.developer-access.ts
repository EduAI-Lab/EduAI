import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";

import { jsonResponse } from "~/lib/api/json-response.server";
import { requireAdmin } from "~/lib/auth/guards.server";
import prisma from "~/lib/prisma.server";
import { fireAndForget, logAuditAction } from "~/lib/logging.server";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";

const ChangeSchema = z.object({ userId: z.string().min(1), enabled: z.boolean() }).strict();

/** List accounts holding the additive developer permission. Requires an active admin session. */
export async function loader({ request }: LoaderFunctionArgs) {
  const { response } = await requireAdmin(request);
  if (response) return response;
  const users = await prisma.user.findMany({
    where: { hasDeveloperAccess: true },
    select: { id: true, name: true, email: true },
    orderBy: { name: "asc" },
  });
  return jsonResponse({ users }, 200, { "Cache-Control": "no-store" });
}

/** Grant or revoke developer access without changing the user's platform role. */
export async function action({ request }: ActionFunctionArgs) {
  const { response, session } = await requireAdmin(request);
  if (response) return response;
  if (request.method !== "PATCH") return jsonResponse({ error: "Method not allowed" }, 405);
  const parsed = ChangeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonResponse({ error: "Invalid input" }, 400);

  const { userId, enabled } = parsed.data;
  // The eligibility predicate belongs in the write so a concurrent account change cannot grant access.
  const result = await prisma.user.updateMany({
    where: enabled
      ? {
          id: userId,
          isActive: true,
          emailVerified: true,
          isTestStudent: false,
          isTemporaryTestUser: false,
        }
      : { id: userId },
    data: { hasDeveloperAccess: enabled },
  });
  if (!result.count) {
    return jsonResponse({ error: "Account not found or not eligible for developer access" }, 404);
  }
  fireAndForget(
    logAuditAction({
      ...getActorContext(session.user),
      ...getRequestContext(request),
      actionCode: enabled ? "DEVELOPER_ACCESS_GRANTED" : "DEVELOPER_ACCESS_REVOKED",
      category: "SECURITY",
      entityType: "User",
      entityId: userId,
      details: { enabled },
    }),
  );
  return jsonResponse({ userId, enabled });
}
