/** Live model inventory for the admin API and Admin Chatbot. Callers enforce ADMIN access. */
import { z } from "zod";
import { getAllFleetServers } from "~/lib/ai/routing/fleet/registry";
import { resolveAllowedVllmBaseUrl } from "~/lib/ai/vllm-url.server";
import { resolveVllmApiKey } from "~/lib/ai/vllm-api-key.server";
function resolveVllmBaseUrl(raw: string): string {
  let base = raw.replace(/\/$/, "");
  if (!base.endsWith("/v1")) {
    base = `${base}/v1`;
  }
  return base;
}

function formatVllmFetchError(err: { name?: string; code?: string; message?: string }): string {
  if (err.name === "AbortError" || err.name === "TimeoutError") {
    return "Request timeout — vLLM proxy did not respond within 10s";
  }
  if (err.code === "ECONNREFUSED") {
    return "Connection refused — check VLLM_BASE_URL and LiteLLM";
  }
  if (
    err.code === "ERR_SSL_WRONG_VERSION_NUMBER" ||
    err.message?.includes("wrong version number")
  ) {
    return "Use http:// not https:// for VLLM_BASE_URL (vLLM speaks plain HTTP)";
  }
  // Never surface a raw `err.message` — an upstream/transport error would
  // stringify its internals (host, driver detail) into the response (#1560).
  return "Failed to connect to vLLM proxy";
}

type Model = { id: string; owned_by?: string; created?: number };

/** Only trusted deployment endpoints may receive the shared inference credential. */
async function inventory(serverId: string, raw: string, key: string) {
  try {
    const url = resolveVllmBaseUrl(resolveAllowedVllmBaseUrl(raw));
    const response = await fetch(url + "/models", {
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      return {
        serverId,
        status: response.status >= 400 ? response.status : 502,
        error: "HTTP " + response.status,
      };
    const data = (await response.json())?.data;
    const inventoryRows = z.array(
      z.object({
        id: z.string().refine((id) => id.trim().length > 0),
        owned_by: z.string().optional().catch(undefined),
        created: z.number().optional().catch(undefined),
      }),
    );
    const parsed = inventoryRows.safeParse(data);
    if (!parsed.success) {
      return { serverId, status: 502, error: "Invalid model inventory" };
    }
    const models = parsed.data.map(({ id, owned_by, created }: Model) => ({
      id,
      owned_by,
      created,
    }));
    return { serverId, models };
  } catch (error) {
    return {
      serverId,
      status: 500,
      error: formatVllmFetchError(error as Error),
    };
  }
}

/** Keep successful hosts during outages. Return sanitized errors when no inventory is available. */
export async function discoverVllmModels() {
  const vllmPort = process.env.VLLM_PORT || "8001";
  const rawBase = process.env.VLLM_BASE_URL || `http://localhost:${vllmPort}`;
  const baseUrl = resolveVllmBaseUrl(rawBase);
  const apiKey = resolveVllmApiKey();
  if (!apiKey) {
    return {
      ok: false as const,
      status: 503,
      error: "VLLM_API_KEY is not configured (required in production)",
      servers: [],
    };
  }
  const fleet = getAllFleetServers();
  const targets = fleet.length ? fleet : [{ id: new URL(baseUrl).hostname, baseUrl }];
  const results = await Promise.all(
    targets.map((server) => inventory(server.id, server.baseUrl, apiKey)),
  );
  const models = new Map<string, Model>();
  const servers = results.map((result) => {
    for (const model of result.models ?? []) {
      if (!models.has(model.id)) models.set(model.id, model);
    }
    return {
      serverId: result.serverId,
      models: result.models?.map((model) => model.id) ?? [],
      error: result.error,
    };
  });
  const failed = results.filter((result) => result.error);
  if (failed.length === results.length) {
    return {
      ok: false as const,
      status: failed[0].status ?? 502,
      error:
        failed.length === 1
          ? failed[0].error!
          : failed.map((r) => r.serverId + ": " + r.error).join(", "),
      servers,
    };
  }
  return { ok: true as const, models: [...models.values()], servers, baseUrl };
}
