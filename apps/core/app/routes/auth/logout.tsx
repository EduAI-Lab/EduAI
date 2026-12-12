import { redirect } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

import { buildAuthSubRequest } from "~/lib/auth/auth-handler-request";
import { appendAuthSetCookies } from "~/lib/auth/forward-session-cookies";
import { auth } from "~/lib/auth/server";
import { clearUserPreference } from "~/lib/user-preferences.server";
import { fireAndForget, logSecurityEvent } from "~/lib/logging.server";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";
import { getRequestSession } from "~/lib/auth/request-session.server";

/** GET /auth/logout → login page */
export async function loader(_args: LoaderFunctionArgs) {
  return redirect("/auth/login");
}

/** POST /auth/logout — invalidate session and clear cookies via Better Auth */
export async function action({ request }: ActionFunctionArgs) {
  const requestContext = getRequestContext(request);
  // Clear per-user chat prefs before the session is invalidated (#420).
  const session = await getRequestSession(request);
  // Preview sign-out clears preferences under the lease lock; an old request must not clear its successor's rows.
  if (session?.user && !session.user.isTestStudent) {
    try {
      await clearUserPreference(session.user.id);
    } catch (error) {
      console.error("Failed to clear user preferences on logout:", error);
    }
  }

  const authRequest = buildAuthSubRequest(
    "/api/auth/sign-out",
    request,
    { method: "POST" },
    { forwardCookies: true },
  );

  const response = await auth.handler(authRequest);
  const headers = new Headers();
  appendAuthSetCookies(response, headers);

  const actorEmail = session?.user?.email ?? null;
  fireAndForget(
    logSecurityEvent({
      ...getActorContext(session?.user ?? null),
      ...requestContext,
      actionCode: "LOGOUT",
      outcome: "SUCCESS",
      entityType: "Auth",
      entityId: session?.user?.id ?? null,
      entityLabel: actorEmail,
      details: actorEmail ? { email: actorEmail } : undefined,
    }),
  );

  return redirect("/auth/login", { headers });
}

export default function LogoutRoute() {
  return null;
}
