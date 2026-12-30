// @vitest-environment node
// These tests connect the published contract to the actual route handlers.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/lib/auth/server", () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock("~/lib/auth/request-session.server", () => ({
  getRequestSession: vi.fn().mockResolvedValue(null),
}));
vi.mock("~/lib/auth/guards.server", () => ({
  enforceAdminIfApiKey: vi.fn().mockResolvedValue({ response: null, session: null }),
  hasValidServiceKey: vi.fn().mockReturnValue(false),
  requireServiceKey: vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 })),
}));
vi.mock("~/lib/prisma.server", () => ({ default: { user: { findUnique: vi.fn() } } }));

import { loader as health } from "~/routes/api/health";
import { loader as me, action as updateMe } from "~/routes/api/me";
import { action as validate } from "~/routes/api/sessions.validate";

const spec = JSON.parse(
  readFileSync(new URL("../../../openapi/openapi.yaml", import.meta.url), "utf8"),
);

function args(path: string, method = "GET") {
  return {
    request: new Request("http://localhost" + path, { method }),
    params: {},
    context: {},
  } as never;
}

describe("Core OpenAPI handler contracts", () => {
  it("keeps developer and administrator operations session-only and internal", () => {
    for (const [path, method] of [
      ["/api/developer/me", "get"],
      ["/api/developer/test-users", "post"],
      ["/api/admin/developer-access", "get"],
      ["/api/admin/developer-access", "patch"],
    ]) {
      const operation = spec.paths[path][method];
      expect(operation["x-audience"]).toBe("internal");
      expect(operation.security).toEqual([{ session: [] }]);
      expect(operation.responses["403"]).toBeDefined();
    }
    const create = spec.paths["/api/developer/test-users"].post;
    expect(create.responses["201"]).toBeDefined();
    expect(create.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Origin", in: "header", required: true }),
      ]),
    );
    expect(spec.components.schemas.DeveloperAccessChange.required).toEqual(["userId", "enabled"]);
    expect(
      spec.components.schemas.TemporaryTestUserCreate.properties.lifetimeMinutes,
    ).toMatchObject({
      minimum: 5,
      maximum: 120,
    });
  });

  it("documents the public health response returned by the handler", async () => {
    const response = await health();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ status: "ok" });
    expect(
      spec.paths["/api/health"].get.responses["200"].content["application/json"].schema.properties
        .status.const,
    ).toBe(body.status);
    expect(spec.paths["/api/health"].get.security).toEqual([]);
  });

  it("documents the anonymous profile denial", async () => {
    for (const [method, handler] of [
      ["get", me],
      ["patch", updateMe],
    ] as const) {
      const response = await handler(args("/api/me", method.toUpperCase()));
      expect(response.status).toBe(401);
      expect(spec.paths["/api/me"][method].responses["401"]).toBeDefined();
    }
  });

  it("requires the service key for session validation", async () => {
    const response = await validate(args("/api/sessions/validate", "POST"));
    expect(response.status).toBe(403);
    const operation = spec.paths["/api/sessions/validate"].post;
    expect(operation.security).toEqual([{ service: [], session: [] }]);
    expect(operation.responses["403"]).toBeDefined();
  });
});
