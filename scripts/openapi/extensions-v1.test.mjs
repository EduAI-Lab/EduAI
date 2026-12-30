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
  assert.equal(routes.length, 11);
  assert.deepEqual(extensionCoverage(doc, routes), []);
  delete doc.paths["/registry"].post;
  assert.ok(extensionCoverage(doc, routes).some((e) => e.includes("undocumented POST")));
  assert.ok(inventory().every((route) => !route.includes("/api/extensions/v1")));
  assert.equal(inventory().length, 187);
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
