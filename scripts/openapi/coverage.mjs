import { services, readSpec, operations, audiences } from "./contracts.mjs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { root } from "./contracts.mjs";

/** Compare the private contract with independently discovered management routes. */
export function extensionCoverage(privateDoc, inventory) {
  const errors = [];
  const actual = new Set(inventory);
  const documented = new Set();
  const ids = new Set();
  for (const { key, operation } of operations(privateDoc)) {
    const full = key.replace(/^(\w+) /, "$1 /api/extensions/v1");
    if (documented.has(full)) errors.push("extensions-v1: duplicate " + full);
    documented.add(full);
    if (!operation.operationId || ids.has(operation.operationId))
      errors.push("extensions-v1: missing or duplicate operationId " + full);
    ids.add(operation.operationId);
    if (operation["x-audience"] !== "internal")
      errors.push("extensions-v1: invalid audience " + full);
  }
  for (const key of actual)
    if (!documented.has(key)) errors.push("extensions-v1: undocumented " + key);
  for (const key of documented)
    if (!actual.has(key)) errors.push("extensions-v1: missing route " + key);
  return errors;
}

// Compare independently discovered routes with the checked-in contracts.
export async function checkCoverage() {
  const errors = [];
  for (const service of services) {
    const { inventory } = await import(
      pathToFileURL(resolve(root, service.dir, "inventory.mjs")).href
    );
    const actual = new Set(inventory());
    const documented = new Set();
    const ids = new Set();
    for (const { key, operation } of operations(readSpec(service))) {
      if (documented.has(key)) errors.push(service.id + ": duplicate " + key);
      documented.add(key);
      if (!audiences.has(operation["x-audience"]))
        errors.push(service.id + ": invalid audience " + key);
      if (!operation.operationId) errors.push(service.id + ": missing operationId " + key);
      else if (ids.has(operation.operationId))
        errors.push(service.id + ": duplicate operationId " + operation.operationId);
      ids.add(operation.operationId);
    }
    for (const key of actual)
      if (!documented.has(key)) errors.push(service.id + ": undocumented " + key);
    for (const key of documented)
      if (!actual.has(key)) errors.push(service.id + ": missing route " + key);
    console.log(service.title + ": " + actual.size + " routes, " + documented.size + " operations");
  }
  // The private contract has a separate server base and never enters portal services.
  const { extensionInventory } = await import("../../apps/core/openapi/inventory.mjs");
  const privateDoc = readSpec({ dir: "apps/core/openapi", file: "extensions-v1.yaml" });
  const actual = extensionInventory();
  errors.push(...extensionCoverage(privateDoc, actual));
  console.log(
    "Extension management: " +
      actual.length +
      " routes, " +
      operations(privateDoc).length +
      " operations",
  );
  if (errors.length) throw new Error(errors.join("\n"));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await checkCoverage();
