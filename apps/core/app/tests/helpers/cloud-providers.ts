/**
 * Stand-in for `~/lib/ai/cloud-providers.server` so suites built on cloud model
 * fixtures can pick the admin switch (#2275) without a policy table. Use with
 * `vi.mock("~/lib/ai/cloud-providers.server", async () => (await import("../helpers/cloud-providers")).cloudProvidersModule())`.
 */
import type * as CloudProviders from "~/lib/ai/cloud-providers.server";
import { isCloudModelIdentifier, isCloudProvider } from "~/lib/ai/provider-types";
import { classifyCloudStatus } from "~/lib/ai/service-status.server";

/** Defaults to on so pre-#2275 suites keep exercising their cloud fixtures. */
export const cloudProvidersState = { enabled: true };

export function cloudProvidersModule(): typeof CloudProviders {
  const areCloudProvidersEnabled = async () => cloudProvidersState.enabled;
  return {
    CLOUD_PROVIDERS_POLICY_KEY: "ai.cloudProvidersEnabled",
    CLOUD_PROVIDERS_DISABLED_CODE: "CLOUD_PROVIDERS_DISABLED",
    CLOUD_PROVIDERS_DISABLED_MESSAGE:
      "Cloud AI providers are turned off by your administrator. Choose a UBC-hosted model.",
    areCloudProvidersEnabled,
    isModelBlockedByCloudPolicy: async (id) =>
      isCloudModelIdentifier(id) && !cloudProvidersState.enabled,
    filterCloudModels: async (items, providerOf) =>
      cloudProvidersState.enabled
        ? items
        : items.filter((item) => !isCloudProvider(providerOf(item))),
    getCloudServiceStatus: async () =>
      cloudProvidersState.enabled
        ? {
            enabled: true,
            status: classifyCloudStatus({
              openai: process.env.OPENAI_API_KEY,
              google: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
              openrouter: process.env.OPENROUTER_API_KEY,
            }),
          }
        : {
            enabled: false,
            status: { state: "outage", detail: "Turned off by an administrator." },
          },
  };
}
