import test from "node:test";
import assert from "node:assert/strict";
import { services, readSpec, operations, projectSpec } from "./contracts.mjs";
import { breakingChanges } from "./breaking.mjs";

// These checks protect the public allowlist and the separation of local views.
test("public views contain only reviewed operations and user credentials", () => {
  const expected = {
    core: ["GET /api/health", "POST /api/completion"],
    tutor: ["GET /api/health"],
    "question-maker": [],
  };
  for (const service of services) {
    const doc = projectSpec(readSpec(service), service, "public");
    assert.deepEqual(
      operations(doc)
        .map((op) => op.key)
        .toSorted(),
      expected[service.id].toSorted(),
    );
    assert.equal(doc.servers[0].url, service.base);
    assert.ok(
      !Object.keys(doc.components?.securitySchemes ?? {}).some((key) =>
        /service|internal|session/i.test(key),
      ),
    );
    for (const { operation } of operations(doc))
      assert.ok(["public", "student"].includes(operation["x-audience"]));
  }
  const core = projectSpec(readSpec(services[0]), services[0], "public");
  assert.deepEqual(core.paths["/api/completion"].post.security, [{ apiKey: [] }]);
  assert.equal(core.components.securitySchemes.apiKey.name, "x-api-key");
  assert.ok(core.paths["/api/completion"].post.requestBody.content["application/json"].example);
});

test("local views exclude test routes and keep audiences separate", () => {
  for (const service of services) {
    const source = readSpec(service);
    for (const view of ["application", "internal"]) {
      const allowed = view === "application" ? ["public", "student", "application"] : ["internal"];
      for (const { operation } of operations(projectSpec(source, service, view)))
        assert.ok(allowed.includes(operation["x-audience"]));
    }
  }
});

test("consumer views exclude management operations across all services", () => {
  for (const service of services) {
    for (const view of ["public", "application"]) {
      for (const { path } of operations(projectSpec(readSpec(service), service, view))) {
        assert.doesNotMatch(
          path,
          /(?:^|\/)admin(?:\/|$)|^\/api\/(?:developer|extensions\/v1\/registry)(?:\/|$)/i,
        );
      }
    }
  }
});

test("public projection rejects missing user authentication and external references", () => {
  const service = services[0];
  const doc = structuredClone(readSpec(service));
  doc.paths["/api/completion"].post.security = [{ service: [] }];
  assert.throws(() => projectSpec(doc, service, "public"), /retain user API key/);
  const external = structuredClone(readSpec(service));
  external.paths["/api/health"].get.responses["200"].content["application/json"].schema = {
    $ref: "https://example.invalid/schema",
  };
  assert.throws(() => projectSpec(external, service, "public"), /Only component references/);
});

test("breaking comparison catches removals and new request requirements", () => {
  const before = {
    paths: {
      "/a": {
        post: {
          responses: { 200: { description: "OK" } },
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { name: { type: "string" } } },
              },
            },
          },
        },
      },
    },
  };
  const after = structuredClone(before);
  after.paths["/a"].post.requestBody.content["application/json"].schema.required = ["name"];
  assert.ok(breakingChanges(before, after).some((e) => e.includes("new required name")));
  delete after.paths["/a"];
  assert.ok(breakingChanges(before, after).some((e) => e.includes("removed operation")));
  assert.deepEqual(breakingChanges(before, before), []);
});

test("breaking comparison detects anonymous access and response schema removal", () => {
  const before = {
    paths: {
      "/a": {
        get: {
          security: [],
          responses: {
            200: {
              description: "OK",
              content: { "application/json": { schema: { type: "string" } } },
            },
          },
        },
      },
    },
  };
  const after = structuredClone(before);
  after.paths["/a"].get.security = [{ apiKey: [] }];
  delete after.paths["/a"].get.responses["200"].content["application/json"].schema;
  const errors = breakingChanges(before, after);
  assert.ok(errors.some((error) => error.includes("authentication now required")));
  assert.ok(errors.some((error) => error.includes("removed schema")));
});

test("public projection detects an audience change that removes a published operation", () => {
  const service = services[0];
  const before = readSpec(service);
  const after = structuredClone(before);
  after.paths["/api/health"].get["x-audience"] = "internal";
  const errors = breakingChanges(
    projectSpec(before, service, "public"),
    projectSpec(after, service, "public"),
  );
  assert.ok(errors.some((error) => error.includes("GET /api/health: removed operation")));
});

test("ambiguous route templates retain their distinct methods and parameter roles", () => {
  const cases = {
    core: [
      ["/api/courses/{courseId}/banks/questions/{questionId}", ["get"], ["courseId", "questionId"]],
      ["/api/courses/{courseId}/banks/{bankId}/questions", ["get", "post"], ["courseId", "bankId"]],
    ],
    "question-maker": [
      [
        "/api/course/{id}/banks/questions/{questionMetadataId}",
        ["get"],
        ["id", "questionMetadataId"],
      ],
      ["/api/course/{id}/banks/{bankId}/questions", ["post"], ["id", "bankId"]],
      ["/api/questions/{id}/topic-check", ["post"], ["id"]],
      ["/api/questions/variants/{variantId}", ["put", "delete"], ["variantId"]],
    ],
  };
  for (const [serviceId, entries] of Object.entries(cases)) {
    const doc = readSpec(services.find((service) => service.id === serviceId));
    for (const [path, methods, names] of entries) {
      const item = doc.paths[path];
      assert.ok(item, path);
      assert.deepEqual(Object.keys(item).toSorted(), methods.toSorted(), path);
      for (const operation of Object.values(item)) {
        const params = operation.parameters.filter((p) => p.in === "path");
        assert.deepEqual(
          params.map((p) => p.name),
          names,
          path,
        );
        assert.ok(
          params.every((p) => p.required && p.schema.type === "string"),
          path,
        );
      }
    }
  }
});
