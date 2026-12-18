/**
 * Operator audit for Core. Only reviewed public IDs go to Hugging Face.
 * The inference key and synthetic test inputs stay on allowlisted fleet endpoints.
 */
import { discoverVllmModels } from "../app/lib/ai/discover-vllm-models.server";
import { getAllFleetServers } from "../app/lib/ai/routing/fleet/registry";
import { resolveAllowedVllmBaseUrl } from "../app/lib/ai/vllm-url.server";
import { readModelInfo, deploymentMode } from "../app/lib/ai/litellm-info.server";
import { checkModel } from "./lib/capability-check.mjs";

const fleet = getAllFleetServers();
const inventory = await discoverVllmModels();
if (!inventory.ok) throw new Error(inventory.error);
const key = process.env.VLLM_API_KEY?.trim();
if (!key) throw new Error("Set VLLM_API_KEY in Core's environment");
const report = [];
// Serialize requests to avoid competing with interactive traffic on the same GPU.
for (const server of inventory.servers) {
  const target = fleet.find((s) => s.id === server.serverId);
  if (server.error || !target) {
    report.push({
      server: server.serverId,
      error: server.error ?? "Missing fleet configuration",
    });
    process.exitCode = 1;
    continue;
  }
  const base = resolveAllowedVllmBaseUrl(target.baseUrl).replace(/\/$/, "").replace(/\/v1$/, "");
  const info = await readModelInfo(base, key);
  for (const id of server.models) {
    const result = await checkModel(base, key, id, undefined, deploymentMode(info.get(id) ?? []));
    report.push({ server: server.serverId, id, ...result });
    if (result.review) process.exitCode = 1;
  }
}
console.log(JSON.stringify(report, null, 2));
