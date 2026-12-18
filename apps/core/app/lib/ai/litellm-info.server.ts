/** Read deployment metadata for explicit admin sync. Never expose LiteLLM connection details. */
import { z } from "zod";
import { resolveAllowedVllmBaseUrl } from "./vllm-url.server";
import type { LiteLlmCapabilities } from "./local-model-sync";

const flags = {
  supportsTools: "supports_function_calling",
  supportsParallelTools: "supports_parallel_function_calling",
  supportsImages: "supports_vision",
  supportsStructuredOutput: "supports_response_schema",
  supportsReasoning: "supports_reasoning",
  supportsAudioInput: "supports_audio_input",
} as const;

/** Collapse replicas conservatively. An explicit denial wins, a missing value cannot enable a feature. */
export function commonCapabilities(rows: LiteLlmCapabilities[]): LiteLlmCapabilities {
  const result: LiteLlmCapabilities = {};
  if (!rows.length) return result;
  for (const field of Object.keys(flags) as (keyof typeof flags)[]) {
    if (rows.some((r) => r[field] === false)) result[field] = false;
    else if (rows.every((r) => r[field] === true)) result[field] = true;
  }
  if (result.supportsTools === false) result.supportsParallelTools = false;
  else if (!result.supportsTools && result.supportsParallelTools)
    delete result.supportsParallelTools;
  if (rows.every((r) => r.contextWindowTokens !== undefined))
    result.contextWindowTokens = Math.min(...rows.map((r) => r.contextWindowTokens!));
  return result;
}

// Mode directs a local probe only. Never spread proxy metadata into a registry write.
type Deployment = LiteLlmCapabilities & { mode?: string };

/** Only unanimous chat or embedding declarations can authorize a new alias probe. */
export function deploymentMode(rows: Deployment[]): "chat" | "embedding" | "conflict" | undefined {
  const mode = rows[0]?.mode;
  if (!rows.every((row) => row.mode === mode)) return "conflict";
  if (mode === "chat" || mode === "embedding" || mode === undefined) return mode;
  return "conflict";
}

// Validate rows independently so a malformed alias cannot suppress other models.
const modelInfoEnvelope = z.object({ data: z.array(z.unknown()) });
const deploymentRow = z.object({
  model_name: z.string(),
  model_info: z.record(z.string(), z.unknown()).optional().catch(undefined),
});

/** Match public aliases only. A proxy can return multiple deployments under the same model_name. */
export function parseModelInfo(body: z.input<typeof modelInfoEnvelope>) {
  const grouped = new Map<string, Deployment[]>();
  const parsed = modelInfoEnvelope.safeParse(body);
  if (!parsed.success) return grouped;
  for (const item of parsed.data.data) {
    const result = deploymentRow.safeParse(item);
    if (!result.success) continue;
    const row = result.data;
    const info = row.model_info;
    const caps: Deployment = {};
    const mode = z.string().safeParse(info?.mode);
    if (mode.success) caps.mode = mode.data;
    for (const field of Object.keys(flags) as (keyof typeof flags)[]) {
      const value = info?.[flags[field]];
      if (value === true || value === false) caps[field] = value;
    }
    // max_tokens can be an output cap. Keep the input window separate from Core's Max Tokens.
    const tokens = z.number().int().positive().max(2147483647).safeParse(info?.max_input_tokens);
    if (tokens.success) caps.contextWindowTokens = tokens.data;
    const group = grouped.get(row.model_name) ?? [];
    group.push(caps);
    grouped.set(row.model_name, group);
  }
  return grouped;
}

/** Read once per trusted host. Missing or restricted metadata must not block the existing live checks. */
export async function readModelInfo(raw: string, key: string, request = fetch) {
  const base = resolveAllowedVllmBaseUrl(raw).replace(/\/$/, "").replace(/\/v1$/, "");
  try {
    for (const path of ["/model/info", "/v1/model/info"]) {
      const response = await request(base + path, {
        headers: { Authorization: "Bearer " + key },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 404) continue;
      if (response.ok) return parseModelInfo(await response.json());
      break;
    }
  } catch {
    // Do not log error bodies or raw exceptions. The proxy can include credentials.
  }
  return new Map<string, Deployment[]>();
}
