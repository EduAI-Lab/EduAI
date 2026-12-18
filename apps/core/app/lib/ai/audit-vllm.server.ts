/** Admin sync checks each serving endpoint before the browser calls the audited model APIs. */
import { checkModel } from "../../../scripts/lib/capability-check.mjs";
import { resolveAllowedVllmBaseUrl } from "./vllm-url.server";
import { getAllFleetServers } from "./routing/fleet/registry";
import { readModelInfo, commonCapabilities, deploymentMode } from "./litellm-info.server";
import type { LiteLlmCapabilities, VerifiedCapabilities } from "./local-model-sync";
import type { discoverVllmModels } from "./discover-vllm-models.server";

type Inventory = Extract<Awaited<ReturnType<typeof discoverVllmModels>>, { ok: true }>;

/** Only publish flags supported by every replica. Never infer absence from a timeout. */
export async function auditInventory(inventory: Inventory, signal?: AbortSignal) {
  // Keep each probe's own limit while sharing a single budget across all replicas.
  const probeFetch: typeof fetch = async (url, init) => {
    signal?.throwIfAborted();
    if (!signal) return fetch(url, init);
    return fetch(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });
  };
  const fleet = getAllFleetServers();
  // A failed server may host any alias. Discovery remains readable, but no
  // subset of replicas can authorize a create or patch, including metadata.
  if (
    inventory.servers.some((server) => server.error) ||
    fleet.some(({ id }) => !inventory.servers.some((server) => server.serverId === id))
  )
    return inventory.models;
  const key = process.env.VLLM_API_KEY?.trim();
  // A media denial is conclusive even when a separate probe times out.
  const imageDenied = new Set<string>();
  const conflicts = new Set<string>();
  const metadata = new Map<string, LiteLlmCapabilities[]>();
  const results = new Map<string, VerifiedCapabilities[]>();
  // Serialize within a host. The small independent fleet can check different hosts concurrently.
  await Promise.all(
    inventory.servers.map(async (server) => {
      if (!key || server.error) return;
      const raw =
        fleet.find((s) => s.id === server.serverId)?.baseUrl ??
        (fleet.length ? null : inventory.baseUrl);
      if (!raw) return;
      const base = resolveAllowedVllmBaseUrl(raw).replace(/\/$/, "").replace(/\/v1$/, "");
      const info = await readModelInfo(base, key, probeFetch);
      for (const id of new Set(server.models)) {
        if (signal?.aborted) return;
        // Keep an empty row for hosts that omit metadata. One replica cannot speak for all.
        const group = metadata.get(id) ?? [];
        group.push(commonCapabilities(info.get(id) ?? []));
        metadata.set(id, group);
        const mode = deploymentMode(info.get(id) ?? []);
        if (mode === "conflict") {
          conflicts.add(id);
          continue;
        }
        const probe = await checkModel(base, key, id, signal ? probeFetch : undefined, mode);
        if (probe.reason === "Deployment mode conflicts with reviewed card") conflicts.add(id);
        if (probe.type === "CHAT" && probe.image === false) imageDenied.add(id);
        if (probe.review || !probe.type || probe.streaming == null) continue;
        const rows = results.get(id) ?? [];
        rows.push({
          type: probe.type,
          supportsStreaming: probe.streaming,
          supportsImages: probe.image === true,
          supportsVideoInput: probe.video === true,
        });
        results.set(id, rows);
      }
    }),
  );
  return inventory.models.map((model) => {
    if (conflicts.has(model.id)) return model;
    const rows = results.get(model.id);
    const hosts = inventory.servers.filter((server) => server.models.includes(model.id));
    const fields = commonCapabilities(metadata.get(model.id) ?? []);
    // Do not apply chat metadata over a conflicting or partially verified type.
    if (rows?.length && rows.some((r) => r.type !== rows[0].type)) return model;
    if (imageDenied.has(model.id)) fields.supportsImages = false;
    if (rows?.length && rows.length !== hosts.length) {
      return fields.supportsImages === false
        ? { ...model, metadata: { supportsImages: false } }
        : model;
    }
    // Without a confirmed type, return only the proxy fields. Reconciliation
    // may use them for an existing CHAT entry but cannot create or retype one.
    if (!rows?.length) {
      // Proxy metadata alone cannot establish vision. Preserve an unknown
      // result instead of enabling routing after a timeout or malformed reply.
      if (fields.supportsImages === true) delete fields.supportsImages;
      return Object.keys(fields).length ? { ...model, metadata: fields } : model;
    }
    const chatFields = rows[0].type === "CHAT" ? fields : undefined;
    return {
      ...model,
      capabilities: {
        ...chatFields,
        type: rows[0].type,
        // An explicit proxy denial or failed live image test overrides advertised vision.
        supportsImages: fields.supportsImages !== false && rows.every((r) => r.supportsImages),
        supportsStreaming: rows.every((r) => r.supportsStreaming),
        supportsVideoInput: rows.every((r) => r.supportsVideoInput),
      },
    };
  });
}
