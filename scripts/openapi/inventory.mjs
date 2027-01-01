import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { root, services } from "./contracts.mjs";

// Print route inventory without starting any application or connecting to a database.
for (const service of services) {
  const { inventory } = await import(
    pathToFileURL(resolve(root, service.dir, "inventory.mjs")).href
  );
  console.log("# " + service.title);
  console.log(inventory().toSorted().join("\n"));
}
