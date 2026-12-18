/**
 * Read-only operator check comparing the primary proxy and cmps03. Run from Core with
 * node --env-file=.env scripts/diagnose-cmps03.mjs [expected-model-id ...]
 * Only use Core's trusted environment. Never accept a target URL from arguments.
 */
import { pathToFileURL } from "node:url";

const edge = "http://cmps03.ok.ubc.ca:8001/v1/models";

async function probe(url, key, request) {
  try {
    const response = await request(url, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const hint = [401, 403].includes(response.status)
        ? "check LiteLLM key and permissions"
        : "check proxy route and upstream health";
      return { error: `HTTP ${response.status} — ${hint}` };
    }
    const body = await response.json();
    if (
      !Array.isArray(body?.data) ||
      body.data.some((row) => typeof row?.id !== "string" || !row.id.trim())
    ) {
      return { error: "Expected OpenAI data array with model IDs" };
    }
    return { models: [...new Set(body.data.map((row) => row.id))].sort() };
  } catch (error) {
    // Raw exceptions and upstream bodies can include sensitive deployment details.
    if (error instanceof SyntaxError) return { error: "Invalid JSON from proxy" };
    if (error.name === "TimeoutError") return { error: "Timed out after 10 seconds" };
    const code = error.cause?.code;
    return {
      error: ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ETIMEDOUT"].includes(code)
        ? code
        : "Connection failed — check network and TLS",
    };
  }
}

/** Compare exact registration IDs. An unavailable list cannot establish absence. */
export async function diagnose(env, expected, request = fetch) {
  const key = env.VLLM_API_KEY?.trim();
  if (!key) return { ok: false, error: "Set VLLM_API_KEY in the Core environment" };
  // Mirror routes/api/vllm-models.ts, including the localhost fallback.
  const base = (env.VLLM_BASE_URL || `http://localhost:${env.VLLM_PORT || "8001"}`).replace(
    /\/$/,
    "",
  );
  let url;
  try {
    url = new URL(base + (base.endsWith("/v1") ? "/models" : "/v1/models"));
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error();
  } catch {
    return {
      ok: false,
      error: "Invalid VLLM_BASE_URL — check Core configuration",
    };
  }
  const cmps03 = await probe(edge, key, request);
  const primary = url.href === edge ? cmps03 : await probe(url.href, key, request);
  const report = { primaryHost: url.host, primary, cmps03 };
  const missing = cmps03.models && expected.filter((id) => !cmps03.models.includes(id));
  const only =
    cmps03.models && primary.models && cmps03.models.filter((id) => !primary.models.includes(id));
  const findings = [];
  if (cmps03.models?.length === 0 || missing?.length)
    findings.push("Check served model IDs, LiteLLM aliases and key visibility on cmps03.");
  const ok = Boolean(only && !findings.length);
  // A dedicated server can legitimately advertise IDs absent from the primary.
  if (only?.length)
    findings.push(
      "These IDs are absent from the primary proxy. Check cmps03 in the fleet and sync vLLM models.",
    );
  if (ok && !only?.length)
    findings.push(
      "Primary proxy advertises all cmps03 IDs. Check provider registration and active status.",
    );
  return {
    ok,
    ...report,
    missingOnCmps03: missing,
    onlyOnCmps03: only,
    findings,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await diagnose(process.env, process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
