import type { LoaderFunctionArgs } from "react-router";

import { jsonResponse } from "~/lib/api/json-response.server";
import { getDeveloperUser } from "~/lib/auth/developer-access.server";

/** Return minimal identity for a live developer session, for the API tester. */
export async function loader({ request }: LoaderFunctionArgs) {
  const user = await getDeveloperUser(request);
  if (!user) return jsonResponse({ error: "Developer access required" }, 403);
  return jsonResponse(user, 200, { "Cache-Control": "no-store" });
}
