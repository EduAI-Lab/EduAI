/** The shared boundary blocks insecure deployments and uncaught private data. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleConsumer } from "~/lib/extensions-v1/consumer-http.server";
vi.mock("~/lib/extensions-v1/consumer-provider.server", () => ({
  consumerProvider: () => undefined,
}));
const audit = vi.hoisted(() => vi.fn());
vi.mock("~/lib/prisma.server", () => ({ default: { auditLog: { create: audit } } }));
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
  audit.mockReset().mockResolvedValue({});
  limit.mockReset().mockResolvedValue({ limited: false });
  dispatch.mockReset().mockImplementation(() => Response.json({ ok: true }));
});
afterEach(() => vi.unstubAllEnvs());
it("preserves a form-compatible policy only for consent HTML", async () => {
  dispatch.mockImplementation(
    () => new Response("<form></form>", { headers: { "Content-Type": "text/html" } }),
  );
  const consent = await handleConsumer(new Request(origin), "oauth/authorize");
  expect(consent.headers.get("Referrer-Policy")).toBe("strict-origin");
  dispatch.mockImplementation(() => Response.redirect("https://client.example/callback"));
  const redirect = await handleConsumer(new Request(origin), "oauth/authorize");
  expect(redirect.headers.get("Referrer-Policy")).toBe("no-referrer");
});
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
it("bounds early denial writes and records one correlated throttle sample during a burst", async () => {
  const counts = new Map<string, number>();
  limit.mockImplementation(async (key: string, maximum: number, windowMs: number) => {
    expect(windowMs).toBe(60000);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return { limited: count > maximum, retryAfter: 10 };
  });
  const responses = await Promise.all(
    Array.from({ length: 350 }, (_, n) =>
      handleConsumer(new Request(origin + "?unexpected=" + n), "transactions", "fixture"),
    ),
  );
  expect(responses.filter((r) => r.status === 400)).toHaveLength(300);
  const throttled = responses.filter((r) => r.status === 429);
  expect(throttled).toHaveLength(50);
  expect(throttled.every((r) => r.headers.get("Retry-After") === "10")).toBe(true);
  expect(new Set(responses.map((r) => r.headers.get("X-Request-ID"))).size).toBe(350);
  expect(audit).toHaveBeenCalledTimes(301);
  const samples = audit.mock.calls.filter(([entry]) => entry.data.details.status === 429);
  expect(samples).toHaveLength(1);
  expect(samples[0][0].data.requestId).toBe(throttled[0].headers.get("X-Request-ID"));
  expect(dispatch).not.toHaveBeenCalled();
});
it("fails closed without writing when admission is unavailable", async () => {
  limit.mockRejectedValueOnce(Error("internal"));
  const result = await handleConsumer(new Request(origin), "openapi.json");
  expect(result.status).toBe(503);
  expect(audit).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});
it.each(["oauth/token", "completion", "transactions"] as const)(
  "correlates rejected %s attempts without storing credentials or inventing a user",
  async (operation) => {
    const req = new Request(origin, {
      method: operation === "transactions" ? "GET" : "POST",
      headers: { Authorization: "Bearer private-token", "X-Request-ID": "injected" },
    });
    dispatch.mockResolvedValueOnce(Response.json({ error: "denied" }, { status: 401 }));
    const res = await handleConsumer(req, operation, "txn");
    expect(res.status).toBe(401);
    expect(audit).toHaveBeenCalledExactlyOnceWith({
      data: {
        category: "SECURITY",
        outcome: "DENIED",
        actionCode: "extension.consumer.rejected",
        actorType: "UNKNOWN",
        entityType: "EXTENSION_REGISTRY",
        requestId: res.headers.get("X-Request-ID"),
        details: { operation, status: 401 },
      },
    });
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/private-token|injected/);
  },
);
it("keeps a disabled pilot independent of audit storage and fails closed during outages", async () => {
  audit.mockRejectedValue(Error("audit credentials"));
  vi.stubEnv("EXTENSION_CONSUMER_ENABLED", "0");
  expect((await handleConsumer(new Request(origin), "completion")).status).toBe(404);
  expect(audit).not.toHaveBeenCalled();
  vi.stubEnv("EXTENSION_CONSUMER_ENABLED", "1");
  const res = await handleConsumer(new Request(origin), "completion");
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain("credentials");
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
