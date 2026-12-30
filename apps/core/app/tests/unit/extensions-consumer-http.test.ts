/** The shared boundary blocks insecure deployments and uncaught private data. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleConsumer } from "~/lib/extensions-v1/consumer-http.server";
vi.mock("~/lib/extensions-v1/consumer-provider.server", () => ({
  consumerProvider: () => undefined,
}));
const { limit, dispatch } = vi.hoisted(() => ({
  limit: vi.fn(),
  dispatch: vi.fn(),
}));
vi.mock("~/lib/auth/rate-limit.server", () => ({ checkRateLimit: limit }));
vi.mock("~/lib/extensions-v1/consumer-docs.server", () => ({
  handleConsumerDocs: dispatch,
}));
vi.mock("~/lib/extensions-v1/consumer-identity.server", () => ({
  handleConsumerIdentity: dispatch,
}));
vi.mock("~/lib/extensions-v1/consumer-execution.server", () => ({
  handleExtensionCompletion: dispatch,
  handleExtensionTransaction: dispatch,
}));
const origin = "https://core.example";
beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("EXTENSION_CONSUMER_ENABLED", "1");
  limit.mockReset().mockResolvedValue({ limited: false });
  dispatch.mockReset().mockImplementation(() => Response.json({ ok: true }));
});
afterEach(() => vi.unstubAllEnvs());
it("denies inactive or mismatched origins even with forwarded headers", async () => {
  for (const url of ["http://core.example", "https://other.example"]) {
    expect(
      (
        await handleConsumer(
          new Request(url, { headers: { "X-Forwarded-Proto": "https" } }),
          "openapi.json",
        )
      ).status,
    ).toBe(404);
  }
  vi.stubEnv("EXTENSION_CONSUMER_ENABLED", "0");
  expect((await handleConsumer(new Request(origin), "openapi.json")).status).toBe(404);
  expect(dispatch).not.toHaveBeenCalled();
});
it("rejects query credentials, invalid verbs, unbounded bodies and over-limit calls", async () => {
  expect((await handleConsumer(new Request(origin + "?token=hidden"), "openapi.yaml")).status).toBe(
    400,
  );
  expect((await handleConsumer(new Request(origin), "completion")).status).toBe(405);
  expect(
    (
      await handleConsumer(
        new Request(origin, { method: "POST", body: "a".repeat(150001) }),
        "completion",
      )
    ).status,
  ).toBe(413);
  limit.mockResolvedValue({ limited: true, retryAfter: 9 });
  const response = await handleConsumer(new Request(origin), "openapi.json");
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("9");
  expect(dispatch).not.toHaveBeenCalled();
});
it("uses fresh IDs, private responses and opaque failure messages", async () => {
  const req = new Request(origin, { headers: { "X-Request-ID": "chosen" } });
  const first = await handleConsumer(req, "openapi.yaml");
  expect(first.headers.get("Cache-Control")).toBe("private, no-store");
  expect(first.headers.get("X-Request-ID")).not.toBe("chosen");
  expect(dispatch).toHaveBeenCalledWith(req, "yaml", first.headers.get("X-Request-ID"), false);
  dispatch.mockRejectedValueOnce(Error("secret"));
  const second = await handleConsumer(req, "openapi.yaml");
  expect(second.status).toBe(503);
  expect(await second.text()).not.toContain("secret");
  expect(second.headers.get("X-Request-ID")).not.toBe(first.headers.get("X-Request-ID"));
});
