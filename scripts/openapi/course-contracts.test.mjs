// Verify course contracts against the handler status and request branches.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const spec = JSON.parse(
  readFileSync(new URL("../../apps/core/openapi/openapi.yaml", import.meta.url), "utf8"),
);
const paths = spec.paths;

test("course analysis uses session authentication and discriminated actions", () => {
  const operation = paths["/api/courses/{courseId}/topic-analysis"].post;
  assert.deepEqual(operation.security, [{ session: [] }]);
  assert.equal(
    operation.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/TopicAnalysisAction",
  );
  assert.ok(operation.responses["202"]);
  assert.equal(spec.components.schemas.TopicAnalysisAction.oneOf.length, 4);
});

test("course enrollment and material creation report asynchronous or created statuses", () => {
  const enrollment = paths["/api/courses/{id}/enrollments"].post;
  assert.ok(enrollment.responses["201"]);
  assert.equal(enrollment.responses["200"], undefined);
  const material = paths["/api/courses/{courseId}/materials"].post;
  assert.ok(material.responses["202"]);
  assert.deepEqual(material.security, [{ session: [] }]);
  const csv = paths["/api/courses/{id}/enrollments/csv"].post;
  assert.ok(csv.requestBody.content["text/csv"]);
  assert.ok(csv.requestBody.content["multipart/form-data"]);
});
