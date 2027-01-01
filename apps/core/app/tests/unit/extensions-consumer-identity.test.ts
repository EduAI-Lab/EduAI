/* @vitest-environment node */
/** Protect the HTTP boundary for extension sign-in without exposing credentials. */
import { describe, expect, it, vi } from "vitest";

type GrantLookup = {
  extensionProof: { create: () => Promise<void> };
  extensionGrant: { findUnique: () => Promise<{ keyId: string }> };
};
const fixture = vi.hoisted(() => ({
  validate: vi.fn(),
  project: vi.fn(),
  verify: vi.fn(),
  exchange: vi.fn(),
}));
vi.mock("~/lib/extensions-v1/keys.server", () => ({ verifyKey: fixture.verify }));
vi.mock("~/lib/prisma.server", () => ({
  default: {
    $transaction: async (work: (tx: GrantLookup) => Promise<{ access_token: string }>) =>
      work({
        extensionProof: { create: vi.fn() },
        extensionGrant: { findUnique: async () => ({ keyId: "key" }) },
      }),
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

import {
  handleConsumerIdentity,
  linkConfirmationLabels,
} from "~/lib/extensions-v1/consumer-identity.server";
import { RegistryError } from "~/lib/extensions-v1/registry/policy";
import { switchExtensionRole } from "~/lib/extensions-v1/authorization.server";
import { startAuthorization } from "~/lib/extensions-v1/login.server";

describe("extension identity HTTP boundary", () => {
  it("returns a permission denial for an unassigned role", async () => {
    vi.mocked(switchExtensionRole).mockRejectedValueOnce(new RegistryError("role_denied", 403));
    const response = await handleConsumerIdentity(
      new Request("https://core.example.org/api/extensions/v1/roles/activate", {
        method: "POST",
        headers: { authorization: "Bearer " + "a".repeat(43), "content-type": "application/json" },
        body: JSON.stringify({
          role_id: "admin",
          resource_id: "external:demo",
          proof_token: "proof",
        }),
      }),
      "req",
      "roles/activate",
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "access_denied", request_id: "req" });
  });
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

describe("link confirmation labels", () => {
  it("identifies the approved app and locally verified accounts without raw references", () => {
    const labels = linkConfirmationLabels("Demo", "Alex", "extension", "private-actor-id");
    expect(labels.app).toBe("Demo");
    expect(labels.core).toBe("Alex");
    expect(labels.external).not.toContain("private-actor-id");
    expect(labels.external).toBe(
      linkConfirmationLabels("Demo", "Alex", "extension", "private-actor-id").external,
    );
    expect(labels.external).not.toBe(
      linkConfirmationLabels("Other", "Alex", "other", "private-actor-id").external,
    );
  });

  it("returns a matching comparison label only for a verified external session", async () => {
    fixture.verify.mockResolvedValue({ extension_id: "demo", key_id: "key" });
    const start = () =>
      handleConsumerIdentity(
        new Request("https://core.example.org/api/extensions/v1/oauth/link", {
          method: "POST",
          headers: {
            authorization: "Basic " + Buffer.from("key:test").toString("base64"),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ intent: "link", extension_id: "demo", token: "token" }),
        }),
        "req",
        "oauth/link",
      );
    fixture.validate.mockResolvedValueOnce({
      sourceSession: "source",
      extensionId: "demo",
      actorId: "private-actor",
    });
    const res = await start();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      link_request: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      account_label: linkConfirmationLabels("Demo", "Alex", "demo", "private-actor").external,
    });
    fixture.validate.mockResolvedValueOnce(null);
    const denied = await start();
    expect(denied.status).toBe(400);
    expect(await denied.text()).not.toContain("account_label");
  });
  it("does not show an external profile name when one is unavailable", () => {
    const labels = linkConfirmationLabels("Demo", "", "extension", "opaque-subject");
    expect(labels.core).toBe("Your EduAI account");
    expect(labels.external).toMatch(/^External account · [a-f0-9]{8}$/);
  });
});
