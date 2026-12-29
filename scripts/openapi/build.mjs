import { mkdirSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { stringify } from "yaml";
import { root, services, readSpec, projectSpec } from "./contracts.mjs";

// Build self-contained static sites. Public output never receives local contracts.
const require = createRequire(import.meta.url);
const swagger = dirname(require.resolve("swagger-ui-dist/package.json"));
const portal = resolve(root, "scripts/openapi/portal");
const output = resolve(root, "artifacts/openapi");
for (const view of ["public", "application", "internal"]) {
  const dir =
    view === "public"
      ? resolve(output, "public/api-docs")
      : resolve(output, "local/api-docs", view);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(resolve(dir, "specs"), { recursive: true });
  mkdirSync(resolve(dir, "assets"), { recursive: true });
  for (const name of ["swagger-ui-bundle.js", "swagger-ui.css"])
    copyFileSync(resolve(swagger, name), resolve(dir, "assets", name));
  for (const name of ["index.html", "portal.js", "portal.css"])
    copyFileSync(resolve(portal, name), resolve(dir, name));
  const manifest = [];
  for (const service of services) {
    const doc = projectSpec(readSpec(service), service, view);
    if (Object.keys(doc.paths).length === 0)
      doc.info.description = "No operations are available in this view.";
    writeFileSync(resolve(dir, "specs", service.id + ".json"), JSON.stringify(doc, null, 2) + "\n");
    writeFileSync(resolve(dir, "specs", service.id + ".yaml"), stringify(doc));
    manifest.push({
      id: service.id,
      title: service.title,
      count: Object.values(doc.paths).reduce((n, p) => n + Object.keys(p).length, 0),
    });
  }
  writeFileSync(resolve(dir, "services.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(view + ": " + dir);
}
