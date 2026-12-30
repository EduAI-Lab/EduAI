/* @vitest-environment node */
/** Protect the HTTP boundary for extension sign-in without exposing credentials. */
import { describe, expect, it, vi } from "vitest";

type GrantLookup = { extensionGrant: { findUnique: () => Promise<{ keyId: string }> } };
const fixture = vi.hoisted(() => ({ validate: vi.fn(), project: vi.fn(), exchange: vi.fn() }));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    $transaction: async (work: (tx: GrantLookup) => Promise<{ access_token: string }>) =>
      work({ extensionGrant: { findUnique: async () => ({ keyId: "key" }) } }),
  },
}));
vi.mock("~/lib/extensions-v1/profile.server", () => ({ projectCoreProfile: fixture.project }));
vi.mock("~/lib/auth/server", () => ({
  authBaseURL: "https://core.example.org",
  auth: { api: { getSession: vi.fn() } },
}));
vi.mock("~/lib/extensions-v1/authorization.server", () => ({
  createExtensionAuthorization: () => ({ consent: vi.fn(), grant: vi.fn(), external: vi.fn() }),
  authorizeExtensionLogin: vi.fn(),
  switchExtensionRole: vi.fn(),
}));
vi.mock("~/lib/extensions-v1/login.server", async () => {
  class LoginError extends Error {
    constructor(public code: string) {
      super(code);
    }
  }
  return {
    LoginError,
    startAuthorization: vi.fn(),
    exchangeAuthorization: fixture.exchange,
    grantDigest: () => "lookup",
    validateGrantInTx: fixture.validate,
  };
});
vi.mock("~/lib/extensions-v1/subjects.server", () => ({ SubjectError: class extends Error {} }));
vi.mock("~/lib/extensions-v1/consent.server", () => ({ ConsentError: class extends Error {} }));
vi.mock("~/lib/extensions-v1/external.server", () => ({
  ExternalLoginError: class extends Error {},
}));

import { handleConsumerIdentity } from "~/lib/extensions-v1/consumer-identity.server";
import { startAuthorization } from "~/lib/extensions-v1/login.server";

describe("extension identity HTTP boundary", () => {
  it("delivers only consented display fields and rejects a revoked grant before delivery", async () => {
    const token = "a".repeat(43);
    const request = () =>
      new Request("https://core.example.org/api/extensions/v1/oauth/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: "Basic " + Buffer.from("key:test").toString("base64"),
        },
        body: "grant_type=authorization_code&code=one&redirect_uri=https%3A%2F%2Fclient.example&code_verifier=test",
      });
    fixture.exchange.mockResolvedValue({ token });
    fixture.validate.mockResolvedValue({
      keyId: "key",
      sessionId: "session",
      actorId: "private",
      scopes: ["openapi:read"],
      roleId: "developer",
      resourceId: "course",
      expiresAt: new Date(Date.now() + 300000),
    });
    fixture.project.mockResolvedValue({ sub: "pairwise" });
    const success = await handleConsumerIdentity(request(), "req", "oauth/token");
    expect(success.status).toBe(200);
    const body = await success.json();
    expect(body.sub).toBe("pairwise");
    expect(body).not.toHaveProperty("display_name");
    expect(JSON.stringify(body)).not.toContain("private");
    fixture.validate.mockResolvedValueOnce(null);
    const revoked = await handleConsumerIdentity(request(), "req2", "oauth/token");
    expect(revoked.status).toBe(400);
    expect(await revoked.text()).not.toContain(token);
  });
  it("rejects duplicate authorization parameters before touching storage", async () => {
    const response = await handleConsumerIdentity(
      new Request(
        "https://core.example.org/api/extensions/v1/oauth/authorize?client_id=a&client_id=b",
      ),
      "req_test",
      "oauth/authorize",
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(startAuthorization).not.toHaveBeenCalled();
  });

  it("requires backend authentication before parsing token exchange", async () => {
    const response = await handleConsumerIdentity(
      new Request("https://core.example.org/api/extensions/v1/oauth/token", {
        method: "POST",
        body: "grant_type=authorization_code",
        headers: { "content-type": "application/x-www-form-urlencoded" },
      }),
      "req_test",
      "oauth/token",
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "invalid_client" });
  });

  it("rejects a cross-origin link confirmation before session lookup", async () => {
    const response = await handleConsumerIdentity(
      new Request("https://core.example.org/api/extensions/v1/oauth/link", {
        method: "POST",
        headers: { origin: "https://attacker.example.org" },
      }),
      "req_test",
      "oauth/link",
    );
    expect(response.status).toBe(403);
  });

  it("requires a fresh role proof for activation", async () => {
    const response = await handleConsumerIdentity(
      new Request("https://core.example.org/api/extensions/v1/roles/activate", {
        method: "POST",
        headers: { authorization: "Bearer " + "a".repeat(43) },
        body: JSON.stringify({ role_id: "admin", resource_id: "course" }),
      }),
      "req_test",
      "roles/activate",
    );
    expect(response.status).toBe(400);
  });
});
