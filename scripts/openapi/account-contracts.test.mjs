import test from "node:test";
import assert from "node:assert/strict";
import { services, readSpec } from "./contracts.mjs";

// These contracts protect the distinct account and service authorization paths.
test("model discovery supports delegated credentials and rate-limit retries", () => {
  const doc = readSpec(services.find((service) => service.id === "core"));
  const op = doc.paths["/api/models"].get;
  assert.deepEqual(op.security, [{ session: [] }, { apiKey: [] }, { service: [] }]);
  const model = op.responses["200"].content["application/json"].schema.properties.models.items;
  assert.deepEqual(model.required, [
    "id",
    "provider",
    "name",
    "supportsTools",
    "supportsImages",
    "maxTokens",
    "requiresApiKey",
  ]);
  assert.equal(
    op.responses["429"].content["application/json"].schema.properties.error.const,
    "RATE_LIMITED",
  );
  assert.equal(op.responses["429"].headers["Retry-After"].schema.type, "integer");
});

test("platform profiles and bug report operations preserve account boundaries", () => {
  const doc = readSpec(services.find((service) => service.id === "core"));
  assert.ok(!doc.components.schemas.Profile.properties.role.enum.includes("TA"));
  const reports = doc.paths["/api/bug-reports"];
  assert.deepEqual(reports.get.security, [{ session: [] }]);
  assert.ok(
    reports.get.parameters.some(
      (p) => p.name === "mine" && p.required && p.schema.const === "true",
    ),
  );
  assert.deepEqual(reports.post.security, [{ session: [] }, { service: [] }]);
  assert.equal(
    reports.post.responses["201"].content["application/json"].schema.properties.id.type,
    "string",
  );
});
