import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

// Shared contract loading and audience projection for validation and publication.
export const services = [
  { id: "core", title: "EduAI Core", dir: "apps/core/openapi", base: "/" },
  { id: "tutor", title: "AI Tutor", dir: "apps/extensions/ai-tutor/openapi", base: "/aitutor" },
  {
    id: "question-maker",
    title: "Question Maker",
    dir: "apps/extensions/question-maker/openapi",
    base: "/qm",
  },
];
export const root = fileURLToPath(new URL("../../", import.meta.url));
export const methods = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
]);
export const audiences = new Set(["public", "student", "application", "internal", "test"]);

// Publication is deliberately limited to reviewed routes, even if an audience changes.
const publicRoutes = {
  core: new Set(["GET /api/health", "POST /api/completion"]),
  tutor: new Set(["GET /api/health"]),
  "question-maker": new Set(),
};

/** Read a service contract without resolving external references. */
export function readSpec(service) {
  return parse(
    readFileSync(
      new URL("../../" + service.dir + "/" + (service.file ?? "openapi.yaml"), import.meta.url),
      "utf8",
    ),
  );
}

/** Enumerate HTTP operations without treating path-level metadata as handlers. */
export function operations(doc) {
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => methods.has(method))
      .map(([method, operation]) => ({
        path,
        method,
        operation,
        key: method.toUpperCase() + " " + path,
      })),
  );
}

/** Produce an isolated audience view, retaining only referenced component definitions. */
export function projectSpec(doc, service, view) {
  if (!["public", "application", "internal"].includes(view))
    throw new Error("Unknown view: " + view);
  const paths = {};
  for (const { path, method, operation, key } of operations(doc)) {
    const audience = operation["x-audience"];
    const include =
      view === "public"
        ? publicRoutes[service.id].has(key) && ["public", "student"].includes(audience)
        : view === "application"
          ? ["public", "student", "application"].includes(audience)
          : audience === "internal";
    if (!include) continue;
    // Application contracts are for extension consumers. Management routes
    // remain available only in the separately maintained internal inventory.
    if (
      view !== "internal" &&
      (/(?:^|\/)admin(?:\/|$)/i.test(path) ||
        /^\/api\/extensions\/v1\/registry(?:\/|$)/i.test(path) ||
        /^\/api\/(?:developer|admin)(?:\/|$)/i.test(path) ||
        operation["x-audience"] === "internal")
    )
      continue;
    const op = structuredClone(operation);
    if (view === "public") {
      // Server credentials must never appear in a browser-facing contract.
      delete op.servers;
      if (op.security) {
        op.security = op.security.filter((requirement) =>
          Object.keys(requirement).every((name) => name === "apiKey"),
        );
      }
      if (key === "POST /api/completion" && !op.security?.some((r) => "apiKey" in r))
        throw new Error("Public completion must retain user API key authentication");
    }
    (paths[path] ??= {})[method] = op;
  }
  const info =
    view === "public"
      ? { title: service.title + " API", version: doc.info.version }
      : structuredClone(doc.info);
  const result = { openapi: doc.openapi, info, paths };
  // Relative server URLs keep the published UI on its own origin.
  result.servers = [{ url: service.base }];
  const needed = new Set();
  function visit(value) {
    if (!value || typeof value !== "object") return;
    if (typeof value.$ref === "string") {
      const match = /^#\/components\/([^/]+)\/([^/]+)$/.exec(value.$ref);
      if (!match) throw new Error("Only component references are supported: " + value.$ref);
      add(match[1], match[2]);
    }
    for (const child of Object.values(value)) visit(child);
  }
  function add(type, name) {
    const key = type + "/" + name;
    if (needed.has(key)) return;
    const value = doc.components?.[type]?.[name];
    if (!value) throw new Error("Missing component " + key);
    needed.add(key);
    ((result.components ??= {})[type] ??= {})[name] = structuredClone(value);
    visit(value);
  }
  visit(paths);
  for (const { operation } of operations(result)) {
    for (const requirement of operation.security ?? [])
      for (const name of Object.keys(requirement)) add("securitySchemes", name);
  }
  if (
    view === "public" &&
    Object.keys(result.components?.securitySchemes ?? {}).some((name) =>
      /service|internal/i.test(name),
    )
  )
    throw new Error("Private security scheme in public projection");
  if (view === "public" && result.components?.securitySchemes?.apiKey)
    result.components.securitySchemes.apiKey.description =
      "An EduAI user API key with the required grant.";
  return result;
}
