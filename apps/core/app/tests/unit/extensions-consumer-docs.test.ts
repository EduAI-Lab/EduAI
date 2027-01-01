/** Protect consumer projection and live download authorization from cross-scope
 * disclosure. The database boundary is mocked here, including revocation between reads.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import type { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  validate: vi.fn(),
  decide: vi.fn(),
  audit: vi.fn(),
  upsert: vi.fn(),
  reserve: vi.fn(),
}));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    $transaction: async (fn: (tx: Prisma.TransactionClient) => Promise<Response>) =>
      fn({
        auditLog: { create: mocks.audit },
        extensionRegistryRevision: {
          findUnique: async () => ({
            status: "APPROVED",
            policy: {
              quota: {
                requests_per_minute: 60,
                requests_per_key_per_minute: 30,
                requests_per_actor_per_minute: 5,
              },
            },
          }),
        },
        extensionQuotaBucket: { upsert: mocks.upsert },
      } as never),
  },
}));
vi.mock("~/lib/extensions-v1/consumer-auth.server", () => ({
  resolveConsumerGrant: mocks.resolve,
}));
vi.mock("~/lib/extensions-v1/login.server", () => ({ validateGrantInTx: mocks.validate }));
vi.mock("~/lib/extensions-v1/authorization.server", () => ({
  createExtensionAuthorization: () => ({ grant: vi.fn() }),
  authorizeExtensionDecision: mocks.decide,
}));
import { consumerDocsSource } from "~/lib/extensions-v1/consumer-docs-catalog";
import {
  consumerOperationSet,
  handleConsumerDocs,
  projectConsumerDocs,
} from "~/lib/extensions-v1/consumer-docs.server";

const grant = {
  extensionId: "ext_demo",
  keyId: "key_demo",
  revision: 1,
  actorId: "actor_demo",
  resourceId: "course_demo",
};
const request = () =>
  new Request("https://example.org/api/extensions/v1/openapi.json?scope=completion:execute", {
    headers: { Authorization: "Bearer " + "a".repeat(43) },
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolve.mockResolvedValue(grant);
  mocks.validate.mockResolvedValue(grant);
  mocks.decide.mockImplementation(async (_tx, _grant, action) => ({
    allowed: action.scope === "openapi:read",
  }));
  mocks.upsert.mockResolvedValue({ count: 1 });
  mocks.reserve.mockResolvedValue({ count: 1 });
});

describe("consumer documentation", () => {
  it("projects only selected operations and reachable schemas", () => {
    const docs = projectConsumerDocs(consumerDocsSource, consumerOperationSet(false));
    expect(Object.keys(docs.paths as object)).toEqual(["/openapi.json", "/openapi.yaml"]);
    expect(JSON.stringify(docs)).not.toContain("CompletionRequest");
    expect(JSON.stringify(docs)).not.toContain("course_demo");
    expect(JSON.stringify(docs)).not.toContain("Registry");
    expect(JSON.stringify(docs)).not.toContain("x-required-scope");
    const full = projectConsumerDocs(consumerDocsSource, consumerOperationSet(true));
    expect(JSON.stringify(full)).toContain("CompletionRequest");
    expect(JSON.stringify(full)).toContain("getOwnTransaction");
  });

  it("rejects external, missing and unknown references, including discriminator mappings", () => {
    for (const ref of ["https://example.org/schema", "#/components/schemas/Missing"]) {
      const source = structuredClone(consumerDocsSource);
      source.components.schemas.Error.properties.error = { $ref: ref } as never;
      expect(() => projectConsumerDocs(source, consumerOperationSet(false))).toThrow();
    }
    const source = structuredClone(consumerDocsSource);
    Object.assign(source.components.schemas.Error, {
      discriminator: { mapping: { a: "https://example.org/schema" } },
    });
    expect(() => projectConsumerDocs(source, consumerOperationSet(false))).toThrow();
    expect(() => projectConsumerDocs(consumerDocsSource, ["GET /registry"])).toThrow();
  });

  it("returns equivalent private JSON and YAML without trusting query overrides", async () => {
    const json = await handleConsumerDocs(request(), "json", "req_01");
    const yaml = await handleConsumerDocs(request(), "yaml", "req_02");
    expect(json.status).toBe(200);
    expect(yaml.status).toBe(200);
    expect(json.headers.get("Cache-Control")).toBe("private, no-store");
    expect(yaml.headers.get("Content-Disposition")).toContain("eduai-extension-openapi.yaml");
    expect(parse(await yaml.text())).toEqual(await json.json());
    expect(mocks.audit).toHaveBeenCalledTimes(2);
  });

  it("requires both a live execution decision and an available provider to expose execution", async () => {
    mocks.decide.mockResolvedValue({ allowed: true });
    const disabled = await handleConsumerDocs(request(), "json", "req_01");
    expect(Object.keys((await disabled.json()).paths)).not.toContain("/completion");
    const enabled = await handleConsumerDocs(request(), "json", "req_02", true);
    expect(Object.keys((await enabled.json()).paths)).toContain("/completion");
    mocks.decide.mockImplementation(async (_tx, _grant, action) => ({
      allowed: action.scope === "openapi:read",
    }));
    const denied = await handleConsumerDocs(request(), "json", "req_03", true);
    expect(Object.keys((await denied.json()).paths)).not.toContain("/completion");
  });

  it("includes nested components only when reachable through selected operations", () => {
    const source = structuredClone(consumerDocsSource);
    Object.assign(source.components.schemas, { Nested: { type: "string" } });
    Object.assign(source["x-component-scopes"], { "schemas/Nested": [] });
    Object.assign(source.components.schemas.Error, {
      discriminator: { propertyName: "kind", mapping: { demo: "#/components/schemas/Nested" } },
    });
    const docs = projectConsumerDocs(source, consumerOperationSet(false));
    expect(JSON.stringify(docs)).toContain('"Nested"');
    expect(JSON.stringify(docs)).not.toContain('"CompletionRequest"');
    Object.assign(source.components.schemas.Error, {
      discriminator: { propertyName: "kind", mapping: { demo: "#/components/schemas/Completion" } },
    });
    expect(() => projectConsumerDocs(source, consumerOperationSet(false))).toThrow(
      "ambiguous_visibility",
    );
  });

  it("denies missing scopes, invalid credentials and revocation on the next request", async () => {
    mocks.decide.mockResolvedValueOnce({ allowed: false });
    expect((await handleConsumerDocs(request(), "json", "req_01")).status).toBe(403);
    expect((await handleConsumerDocs(request(), "json", "req_02")).status).toBe(200);
    mocks.validate.mockResolvedValueOnce(null);
    expect((await handleConsumerDocs(request(), "json", "req_03")).status).toBe(401);
    mocks.resolve.mockResolvedValueOnce(null);
    expect((await handleConsumerDocs(request(), "json", "req_04")).status).toBe(401);
    expect(mocks.audit).toHaveBeenCalledTimes(4);
  });

  it("throttles downloads independently and fails closed on store errors", async () => {
    mocks.upsert.mockResolvedValueOnce({ count: 61 });
    const limited = await handleConsumerDocs(request(), "json", "req_01");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect(mocks.upsert.mock.calls[0][0].create.dimension).toBe("openapi_extension");
    mocks.resolve.mockRejectedValueOnce(new Error("unavailable"));
    expect((await handleConsumerDocs(request(), "json", "req_02")).status).toBe(503);
  });
});
