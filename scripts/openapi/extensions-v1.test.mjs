import assert from "node:assert/strict";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { privateSpec } from "../../apps/core/openapi/extensions-v1.mjs";
import { extensionInventory, inventory } from "../../apps/core/openapi/inventory.mjs";
import { operations, projectSpec, readSpec, services } from "./contracts.mjs";
import { extensionCoverage } from "./coverage.mjs";

// Management examples and schemas stay outside all static portal services.
test("private management operations exactly cover the registered routes", () => {
  const doc = privateSpec();
  const routes = extensionInventory();
  assert.equal(routes.length, 16);
  assert.deepEqual(extensionCoverage(doc, routes), []);
  delete doc.paths["/registry"].post;
  assert.ok(extensionCoverage(doc, routes).some((e) => e.includes("undocumented POST")));
  assert.ok(inventory().every((route) => !route.includes("/api/extensions/v1")));
  assert.equal(inventory().length, 191);
});

test("management schemas and examples validate with JSON Schema 2020-12", () => {
  const doc = privateSpec();
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  // Local references are resolved against the same document as the operation.
  ajv.addSchema({ $id: "urn:eduai:management", components: doc.components });
  const validate = (schema, value) => {
    const check = ajv.compile({ $ref: "urn:eduai:management" + schema.$ref });
    return check(value);
  };
  for (const { operation } of operations(doc)) {
    assert.deepEqual(operation.security, [{ session: [] }]);
    for (const response of Object.values(operation.responses)) {
      const content = response.content?.["application/json"];
      if (content?.example)
        assert.ok(validate(content.schema, content.example), JSON.stringify(ajv.errors));
    }
    const content = operation.requestBody?.content["application/json"];
    if (content?.example)
      assert.ok(validate(content.schema, content.example), JSON.stringify(ajv.errors));
  }
  const policy = doc.paths["/registry"].post.requestBody.content["application/json"];
  assert.equal(validate(policy.schema, { ...policy.example, login_mode: "ANY" }), false);
  assert.equal(validate(policy.schema, { ...policy.example, scopes: ["unknown:scope"] }), false);
  assert.equal(validate(policy.schema, { ...policy.example, secret: "not-accepted" }), false);
  assert.equal(
    validate(policy.schema, {
      ...policy.example,
      callback_urls: ["https://demo.example.org/callback"],
    }),
    true,
  );
  assert.equal(
    validate(policy.schema, { ...policy.example, callback_urls: ["https://demo.example.org/*"] }),
    false,
  );
});

test("static views never publish registry routes or management components", () => {
  for (const service of services) {
    const source = readSpec(service);
    for (const view of ["public", "application", "internal"]) {
      const doc = projectSpec(source, service, view);
      assert.ok(operations(doc).every(({ path }) => !path.startsWith("/api/extensions/v1")));
      assert.ok(!JSON.stringify(doc).includes("RegistryPolicy"));
    }
  }
});

// Credential secrets are confined to one-time issuance and rotation responses.
test("phase two contracts constrain credentials and role drafts", () => {
  const doc = privateSpec();
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  ajv.addSchema({ $id: "urn:eduai:phase2", components: doc.components });
  const check = (name, value) =>
    ajv.compile({
      $ref: "urn:eduai:phase2#/components/schemas/" + name,
    })(value);
  const key = {
    key_id: "key_demo",
    extension_id: "ext_demo",
    revision: 4,
    status: "ACTIVE",
    scopes: ["completion:execute"],
    resource_ids: ["course_demo"],
    allowed_origins: ["https://demo.example.org"],
    callback_urls: [],
    logout_urls: [],
    expires_at: "2027-03-01T00:00:00Z",
    overlap_until: null,
    previous_key_id: null,
    display_prefix: "key_demo",
  };
  assert.equal(check("RegistryKeyView", key), true);
  assert.equal(check("RegistryKeyView", { ...key, secret: "shown_once" }), false);
  assert.equal(check("RegistryKeyList", { items: [{ ...key, secret: "shown_once" }] }), false);
  assert.equal(check("RegistryKeyIssued", { ...key, secret: "shown_once" }), true);
  assert.equal(check("RegistryKeyIssued", key), false);
  assert.equal(
    check("RegistryKeyRotated", { ...key, secret: "shown_once", overlap_seconds: 300 }),
    true,
  );
  assert.equal(check("RegistryKeyRotate", { revision: 4, overlap_seconds: 301 }), false);
  assert.equal(check("RegistryKeyRotate", { revision: 4 }), true);
  assert.equal(
    check("RegistryRoleDraft", {
      revision: 2,
      scopes: ["unknown:scope"],
      identity_policy: "OPTIONAL",
    }),
    false,
  );
  assert.equal(
    check("RegistryRoleDraft", {
      revision: 2,
      scopes: ["completion:execute"],
      identity_policy: "OPTIONAL",
    }),
    true,
  );
  const directional = {
    revision: 4,
    scopes: ["openapi:read"],
    identity_policy: "OPTIONAL",
    privileged: false,
    eduai_to_extension: "OPTIONAL",
    extension_to_eduai: "PSEUDONYMOUS_ONLY",
  };
  assert.equal(check("RegistryRoleDraft", directional), true);
  assert.equal(
    check("RegistryRoleDraft", { ...directional, extension_to_eduai: "UNKNOWN" }),
    false,
  );
  assert.equal(
    check("RegistryRoleDraft", { ...directional, profile: { display_name: "private" } }),
    false,
  );
  assert.equal(check("RegistryRoleDraft", { revision: 2, scopes: [] }), false);
  for (const path of [
    "/registry/{extensionId}/roles/{roleId}",
    "/registry/{extensionId}/keys",
    "/registry/{extensionId}/keys/{keyId}/rotate",
    "/registry/{extensionId}/keys/{keyId}/revoke",
  ]) {
    for (const operation of Object.values(doc.paths[path])) {
      assert.deepEqual(operation.security, [{ session: [] }]);
      assert.equal(operation["x-audience"], "internal");
      assert.ok(operation.responses[Object.keys(operation.responses)[0]].headers["Cache-Control"]);
    }
  }
});
