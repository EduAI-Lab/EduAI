import { services, readSpec, operations, audiences } from "./contracts.mjs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { root } from "./contracts.mjs";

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
  if (errors.length) throw new Error(errors.join("\n"));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await checkCoverage();
