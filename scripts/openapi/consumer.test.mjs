/** Changes in private routing require an explicit audience and exposure review. */
import test from "node:test";
import assert from "node:assert/strict";
import { extensionInventory, inventory } from "../../apps/core/openapi/inventory.mjs";
test("consumer and account flows never enter public or management catalogs", () => {
  const consumer = extensionInventory("consumer");
  assert.deepEqual(consumer, [
    "GET /api/extensions/v1/oauth/authorize",
    "GET /api/extensions/v1/oauth/link",
    "GET /api/extensions/v1/openapi.json",
    "GET /api/extensions/v1/openapi.yaml",
    "GET /api/extensions/v1/transactions/{transactionId}",
    "POST /api/extensions/v1/completion",
    "POST /api/extensions/v1/oauth/consent",
    "POST /api/extensions/v1/oauth/external",
    "POST /api/extensions/v1/oauth/link",
    "POST /api/extensions/v1/oauth/revoke",
    "POST /api/extensions/v1/oauth/token",
    "POST /api/extensions/v1/roles/activate",
  ]);
  const other = new Set([...inventory(), ...extensionInventory()]);
  for (const route of consumer) assert.ok(!other.has(route));
});
