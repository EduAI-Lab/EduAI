/** The SDK must never retry an extension dispatch or replace its reference. */
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  streamText: sdk.stream,
}));
vi.mock("~/lib/ai/cloud-providers.server", async () => ({
  ...(await import("../helpers/cloud-providers")).cloudProvidersModule(),
  isModelBlockedByCloudPolicy: async () => false,
}));
vi.mock("~/lib/ai/providers", async (original) => ({
  ...(await original<typeof import("~/lib/ai/providers")>()),
  createAIProviderRegistry: () => ({ languageModel: () => ({}) }),
}));
vi.mock("~/lib/ai/providers.server", () => ({ resolveActiveChatModel: vi.fn() }));
vi.mock("~/lib/user-provider-settings.server", () => ({ getUserProviderSettings: vi.fn() }));
vi.mock("~/lib/assistant/user-ai-keys.server", () => ({
  completionPlatformKey: () => "fixture-key",
}));
import { runCompletion } from "~/lib/ai/completion.server";
import { resolveActiveChatModel } from "~/lib/ai/providers.server";

beforeEach(() => {
  vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "fixture-key");
  vi.stubEnv("COMPLETION_PLATFORM_KEY_FALLBACK", "true");
  vi.mocked(resolveActiveChatModel).mockResolvedValue({
    name: "Gemini",
    supportsTools: false,
    supportsImages: false,
    maxTokens: 8192,
  });
  sdk.stream.mockImplementation(() => {
    throw new Error("fixture stop");
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("sets the immutable reference and disables retries only for extension dispatch", async () => {
  const request = {
    model: "google:gemini-2.5-flash",
    apiKeys: {},
    systemPrompt: "Test assistant",
    messages: [{ role: "user" as const, content: "fixture" }],
  };
  const id = "123e4567-e89b-42d3-a456-426614174000";
  await runCompletion({ ...request, extensionRequestId: id });
  expect(sdk.stream).toHaveBeenCalledTimes(1);
  expect(sdk.stream).toHaveBeenLastCalledWith(
    expect.objectContaining({
      maxRetries: 0,
      headers: { "x-request-id": id },
    }),
  );
  await runCompletion(request);
  expect(sdk.stream).toHaveBeenCalledTimes(2);
  const legacy = sdk.stream.mock.calls.at(-1)?.[0];
  expect(legacy).not.toHaveProperty("maxRetries");
  expect(legacy).not.toHaveProperty("headers");
});
it("rejects malformed references before SDK dispatch", async () => {
  await expect(
    runCompletion({ model: "google:gemini-2.5-flash", extensionRequestId: "invalid" }),
  ).rejects.toThrow("invalid_extension_request_id");
  expect(sdk.stream).not.toHaveBeenCalled();
});
