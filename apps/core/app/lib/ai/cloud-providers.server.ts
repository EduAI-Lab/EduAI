/**
 * @file Platform switch for cloud model providers (#2275).
 *
 * Off by default for privacy (PIA): with it off, only local inference (vLLM /
 * Ollama) may receive prompts. Enforced server-side at every model entry point.
 */
import { getPolicy } from "~/lib/policy.server";
import { classifyCloudStatus, type ServiceStatus } from "~/lib/ai/service-status.server";
import { isCloudModelIdentifier, isCloudProvider } from "~/lib/ai/provider-types";

export const CLOUD_PROVIDERS_POLICY_KEY = "ai.cloudProvidersEnabled";
export const CLOUD_PROVIDERS_DISABLED_CODE = "CLOUD_PROVIDERS_DISABLED";
export const CLOUD_PROVIDERS_DISABLED_MESSAGE =
  "Cloud AI providers are turned off by your administrator. Choose a UBC-hosted model.";

export function areCloudProvidersEnabled(): Promise<boolean> {
  return getPolicy(CLOUD_PROVIDERS_POLICY_KEY);
}

/** True when this `provider:model` id may not run because cloud providers are off. */
export async function isModelBlockedByCloudPolicy(modelIdentifier: string): Promise<boolean> {
  if (!isCloudModelIdentifier(modelIdentifier)) return false;
  return !(await areCloudProvidersEnabled());
}

/** Keeps only the items whose provider is allowed under the current policy. */
export async function filterCloudModels<T>(
  items: T[],
  providerOf: (item: T) => string,
): Promise<T[]> {
  if (await areCloudProvidersEnabled()) return items;
  return items.filter((item) => !isCloudProvider(providerOf(item)));
}

const CLOUD_DISABLED_STATUS: ServiceStatus = {
  state: "outage",
  detail: "Turned off by an administrator.",
};

/** The managed-cloud status chip, or `enabled: false` when an admin turned cloud off. */
export async function getCloudServiceStatus(): Promise<{
  enabled: boolean;
  status: ServiceStatus;
}> {
  if (!(await areCloudProvidersEnabled())) {
    return { enabled: false, status: CLOUD_DISABLED_STATUS };
  }
  return {
    enabled: true,
    status: classifyCloudStatus({
      openai: process.env.OPENAI_API_KEY,
      google: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      openrouter: process.env.OPENROUTER_API_KEY,
    }),
  };
}
