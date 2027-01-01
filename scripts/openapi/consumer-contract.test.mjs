/** Private consumer contract checks. These documents are never published. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { lintFromString, loadConfig } from "@redocly/openapi-core";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { extensionInventory } from "../../apps/core/openapi/inventory.mjs";
import { breakingChanges } from "./breaking.mjs";
import { operations } from "./contracts.mjs";

const require = createRequire(import.meta.url);
const { require: load } = require("tsx/cjs/api");
const catalog = load(
  "../../apps/core/app/lib/extensions-v1/consumer-docs-catalog.ts",
  import.meta.filename,
);
const projection = load(
  "../../apps/core/app/lib/extensions-v1/consumer-docs-projection.ts",
  import.meta.filename,
);
const views = [false, true].map((enabled) =>
  projection.projectConsumerDocs(
    catalog.consumerDocsSource,
    projection.consumerOperationSet(enabled),
  ),
);
const baseline = (i) => new URL("./consumer-projection-" + i + ".json", import.meta.url);
if (process.argv.includes("--write-baselines")) {
  for (const [i, view] of views.entries())
    writeFileSync(baseline(i), JSON.stringify(view, null, 2) + "\n");
}

test("Redocly validates both freshly generated private runtime projections", async () => {
  // Validate in memory so a permission-specific contract never lands in a public build.
  const config = await loadConfig({
    configPath: fileURLToPath(new URL("../../redocly.yaml", import.meta.url)),
  });
  for (const [index, view] of views.entries()) {
    const problems = await lintFromString({
      source: JSON.stringify(view),
      config,
      absoluteRef: fileURLToPath(baseline(index)),
    });
    assert.deepEqual(
      problems.filter((p) => p.severity === "error").map((p) => p.message),
      [],
      "Invalid projection " + index,
    );
  }
});

test("consumer projections have valid references, examples and compatible schemas", () => {
  for (const [i, view] of views.entries()) {
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const id = "urn:eduai:consumer:" + i;
    ajv.addSchema({ $id: id, components: view.components });
    for (const { operation } of operations(view)) {
      assert.deepEqual(operation.security, [{ bearer: [] }]);
      for (const content of [
        ...Object.values(operation.requestBody?.content ?? {}),
        ...Object.values(operation.responses).flatMap((response) =>
          Object.values(response.content ?? {}),
        ),
      ]) {
        if (content.schema?.$ref) {
          const check = ajv.compile({ $ref: id + content.schema.$ref });
          if ("example" in content) assert.ok(check(content.example), JSON.stringify(check.errors));
        }
      }
    }
    const previous = JSON.parse(readFileSync(baseline(i), "utf8"));
    assert.deepEqual(breakingChanges(previous, view), []);
    assert.deepEqual(
      view,
      previous,
      "Review and update the synthetic baseline for contract changes",
    );
  }
  assert.ok(!JSON.stringify(views[0]).includes("CompletionRequest"));
});

test("account and consumer route inventory has explicit classification", () => {
  const expected = [
    "GET oauth/authorize",
    "GET oauth/link",
    "POST oauth/consent",
    "POST oauth/external",
    "POST oauth/link",
    "POST oauth/revoke",
    "POST oauth/token",
    "POST roles/activate",
    "POST completion",
    "GET transactions/{transactionId}",
    "GET openapi.json",
    "GET openapi.yaml",
  ]
    .map((entry) => entry.replace(" ", " /api/extensions/v1/"))
    .toSorted();
  assert.deepEqual(extensionInventory("consumer"), expected);
  const docsRoutes = new Set(
    extensionInventory("consumer").map((route) =>
      route.replace("/api/extensions/v1", "").replace("{transactionId}", "{transaction_id}"),
    ),
  );
  for (const { key } of operations(views[1])) assert.ok(docsRoutes.has(key), key);
});
