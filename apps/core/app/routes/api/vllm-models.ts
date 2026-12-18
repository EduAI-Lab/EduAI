import { discoverVllmModels } from "~/lib/ai/discover-vllm-models.server";
/** Admin AI Models discovery reads live inventories without changing routing or registration. */
import { auditInventory } from "~/lib/ai/audit-vllm.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { withErrorResponse } from "~/lib/errors.server";

/** ADMIN only. Keep healthy hosts usable and report any incomplete discovery. */
export async function loader({ request }: LoaderFunctionArgs) {
  return inventoryResponse(request, false);
}

/** Only explicit admin sync may issue inference requests. Never accept caller-supplied endpoints. */
export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST" || request.headers.get("X-EduAI-Sync") !== "vllm") {
    return Response.json({ error: "Expected an explicit vLLM sync" }, { status: 400 });
  }
  return inventoryResponse(request, true);
}

function inventoryResponse(request: Request, audit: boolean) {
  // Charge discovery against the same budget and leave headroom for 60s proxies.
  const deadline = audit
    ? AbortSignal.any([request.signal, AbortSignal.timeout(50_000)])
    : undefined;
  return withErrorResponse(
    async () => {
      const session = await getRequestSession(request);
      if (!session?.user || session.user.role !== "ADMIN") {
        return new Response("Forbidden: Admins only", { status: 403 });
      }

      const result = await discoverVllmModels();
      if (!result.ok)
        return Response.json(
          { error: result.error, servers: result.servers },
          { status: result.status },
        );
      const { servers, baseUrl } = result;
      const models = audit ? await auditInventory(result, deadline) : result.models;
      // Only a successful response authorizes the browser to reconcile the registry.
      if (deadline?.aborted) {
        return Response.json(
          {
            servers,
            error: "Model sync timed out. No changes saved. Check server load and retry.",
          },
          { status: 504, headers: { "Cache-Control": "no-store" } },
        );
      }
      return Response.json(
        { models, servers, baseUrl },
        { headers: { "Cache-Control": "no-store" } },
      );
    },
    { request },
  );
}
