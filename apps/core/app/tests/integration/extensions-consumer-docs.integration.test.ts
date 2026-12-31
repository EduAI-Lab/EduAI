/** Real PostgreSQL verifies that a non-admin consumer sees only current permitted
 * operations and loses access immediately after assignment withdrawal.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import prisma from "~/lib/prisma.server";
import { createExtensionAuthorization } from "~/lib/extensions-v1/authorization.server";
import { handleConsumerDocs } from "~/lib/extensions-v1/consumer-docs.server";
import { createGrant } from "~/lib/extensions-v1/login.server";

const extensionId = "ext_" + randomUUID();
const actorId = "actor_" + randomUUID();
const keyId = "key_" + randomUUID();
const userId = "user_" + randomUUID();
const assignmentId = "assignment_" + randomUUID();
const requestId = "req_" + randomUUID();
const resourceId = "external:demo";
const scopes = ["openapi:read", "completion:execute"];
const guard = createExtensionAuthorization().grant;
let docsToken: string;
let executionToken: string;
let fullToken: string;

beforeAll(async () => {
  const policy = {
    name: "Docs fixture",
    app_url: "https://demo.example.org",
    allowed_origins: ["https://demo.example.org"],
    callback_urls: [],
    logout_urls: [],
    login_mode: "EXTENSION",
    issuer: "https://demo.example.org/issuer",
    audience: "fixture",
    verifier: "fixture",
    identity_policy: "OPTIONAL",
    scopes,
    resource_ids: [resourceId],
    roles: { developer: { scopes, resource_ids: [resourceId], identity_policy: "OPTIONAL" } },
    disclosure: { core_to_extension: [], extension_to_core: [] },
    quota: {
      requests_per_minute: 60,
      requests_per_actor_per_minute: 5,
      requests_per_key_per_minute: 30,
    },
  };
  await prisma.user.create({
    data: { id: userId, name: "Fixture student", email: userId + "@example.org", role: "STUDENT" },
  });
  await prisma.extensionRegistry.create({
    data: { id: extensionId, ownerId: "fixture", status: "ACTIVE", approvedRevision: 1 },
  });
  await prisma.extensionRegistryRevision.create({
    data: { extensionId, revision: 1, status: "APPROVED", policy },
  });
  await prisma.extensionSubject.create({
    data: {
      id: actorId,
      extensionId,
      coreUserId: userId,
      issuer: policy.issuer,
      externalRef: "fixture",
    },
  });
  await prisma.extensionKey.create({
    data: {
      id: keyId,
      extensionId,
      revision: 1,
      credentialEpoch: 0,
      verifier: "fixture",
      displayPrefix: "fixture",
      expiresAt: new Date(Date.now() + 600000),
      restrictions: {
        scopes,
        resource_ids: [resourceId],
        allowed_origins: [],
        callback_urls: [],
        logout_urls: [],
      },
    },
  });
  await prisma.extensionAssignment.create({
    data: {
      id: assignmentId,
      extensionId,
      actorId,
      roleId: "developer",
      resourceId,
      revision: 1,
      grantedBy: "fixture",
      type: "REGISTRAR",
    },
  });
  const issue = (grantScopes: string[]) =>
    prisma.$transaction((tx) =>
      createGrant(
        tx,
        {
          extensionId,
          actorId,
          keyId,
          revision: 1,
          credentialEpoch: 0,
          consentVersion: 0,
          roleId: "developer",
          resourceId,
          scopes: grantScopes,
          sourceSession: "fixture",
        },
        guard,
      ),
    );
  docsToken = (await issue(["openapi:read"])).token;
  executionToken = (await issue(["completion:execute"])).token;
  fullToken = (await issue(scopes)).token;
}, 30000);

afterAll(async () => {
  await prisma.auditLog.deleteMany({
    where: { requestId, actionCode: "extension.openapi.download" },
  });
  await prisma.extensionQuotaBucket.deleteMany({ where: { extensionId } });
  await prisma.extensionGrant.deleteMany({ where: { extensionId } });
  await prisma.extensionAssignment.deleteMany({ where: { extensionId } });
  await prisma.extensionKey.deleteMany({ where: { extensionId } });
  await prisma.extensionSubject.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistryRevision.deleteMany({ where: { extensionId } });
  await prisma.extensionRegistry.deleteMany({ where: { id: extensionId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

function download(token: string, format: "json" | "yaml") {
  const request = new Request(
    "https://example.org/api/extensions/v1/openapi." + format + "?scope=completion:execute",
    {
      headers: token ? { Authorization: "Bearer " + token } : {},
    },
  );
  return handleConsumerDocs(request, format, requestId, true);
}

describe("consumer documents with live PostgreSQL authorization", () => {
  it("filters by current grants, serializes identically and rejects withdrawn access", async () => {
    expect((await download("", "json")).status).toBe(401);
    // A working execution grant is insufficient for either reference format.
    for (const format of ["json", "yaml"] as const) {
      const blocked = await download(executionToken, format);
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toEqual({ error: "insufficient_scope", request_id: requestId });
    }
    const limited = await download(docsToken, "json");
    expect(limited.status).toBe(200);
    const limitedDoc = await limited.json();
    expect(Object.keys(limitedDoc.paths)).toEqual(["/openapi.json", "/openapi.yaml"]);
    expect(JSON.stringify(limitedDoc)).not.toContain("CompletionRequest");
    const json = await download(fullToken, "json");
    const yaml = await download(fullToken, "yaml");
    expect(json.status).toBe(200);
    expect(yaml.status).toBe(200);
    expect(json.headers.get("Cache-Control")).toBe("private, no-store");
    const fullDoc = await json.json();
    expect(Object.keys(fullDoc.paths)).toContain("/completion");
    expect(parse(await yaml.text())).toEqual(fullDoc);
    expect(
      await prisma.extensionQuotaBucket.count({ where: { extensionId, dimension: "actor" } }),
    ).toBe(0);
    await prisma.extensionAssignment.update({
      where: { id: assignmentId },
      data: { revokedAt: new Date(), version: { increment: 1 } },
    });
    expect((await download(fullToken, "json")).status).toBe(401);
    expect((await download(docsToken, "yaml")).status).toBe(401);
    const events = await prisma.auditLog.findMany({
      where: { entityId: extensionId, actionCode: "extension.openapi.download" },
    });
    expect(events.filter((event) => event.outcome === "DENIED")).toHaveLength(2);
    expect(events.filter((event) => event.outcome === "SUCCESS")).toHaveLength(3);
    expect(events.every((event) => !JSON.stringify(event).includes(fullToken))).toBe(true);
  }, 30000);
});
