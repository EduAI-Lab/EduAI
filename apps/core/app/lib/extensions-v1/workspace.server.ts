/** Server-only data for the extension workspace. Reuse the registry's cookie and
 * ownership checks for direct URLs, navigation and report loading alike.
 */
import { randomUUID } from "node:crypto";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { redirect } from "react-router";
import { registryActorFor, registryService } from "./registry/http.server";
import { RegistryError } from "./registry/policy";
import { loadExtensionReports } from "./reports.server";

/** A delegated owner sees only their own registrations. Admin credentials are
 * always loaded separately and never serialized into the page payload.
 */
export async function extensionWorkspace(request: Request) {
  const session = await getRequestSession(request);
  if (!session?.user) throw redirect("/auth/login");
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const tab = url.searchParams.get("tab") ?? "registration";
  const missing = () => new Response("Not found", { status: 404 });
  try {
    const actor = await registryActorFor(request, "req_" + randomUUID());
    if (["credentials", "assignments", "new", "rehearsal"].includes(tab) && !actor.registrar)
      throw missing();
    if (
      !["registration", "credentials", "assignments", "reports", "new", "rehearsal"].includes(
        tab,
      ) ||
      (["new", "rehearsal"].includes(tab) && id !== null) ||
      (!id && ["credentials", "assignments", "reports"].includes(tab))
    )
      throw missing();
    const record = id ? await registryService.get(id, actor) : null;
    const reports =
      record && tab === "reports" ? await loadExtensionReports(record, actor, url) : null;
    const entries = (await registryService.list(actor)).map((item) => ({
      id: item.extension_id,
      name: (item.policy ?? item.approved_policy)?.name ?? item.extension_id,
      owner: item.owner_id,
      status: item.status,
      revision: item.revision,
      candidate: item.candidate_status,
    }));
    if (!actor.registrar && !entries.length) throw missing();
    return { user: session.user, registrar: actor.registrar, record, reports, entries, tab };
  } catch (e) {
    if (e instanceof Response) throw e;
    if (e instanceof RegistryError) {
      if (e.status === 401) throw redirect("/auth/login");
      if (e.status === 403 || e.status === 404) throw missing();
    }
    throw new Response("Extension data is unavailable.", { status: 503 });
  }
}
