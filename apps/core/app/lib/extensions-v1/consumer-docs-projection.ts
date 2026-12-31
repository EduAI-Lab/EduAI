/** Pure consumer projection shared by live downloads and contract validation. */
import { z } from "zod";
import type { ConsumerDocsSource, DocsObject, DocsValue } from "./consumer-docs-catalog";

const docsValueSchema: z.ZodType<DocsValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(docsValueSchema),
    z.record(docsValueSchema),
  ]),
);
const objectSchema = z.record(z.string(), docsValueSchema);
const record = (value: DocsValue): value is DocsObject => objectSchema.safeParse(value).success;
const textSchema = z.string();
function text(value: DocsValue) {
  const parsed = textSchema.safeParse(value);
  if (!parsed.success) throw new Error("invalid_string");
  return parsed.data;
}
const methods = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const componentKinds = new Set([
  "schemas",
  "parameters",
  "headers",
  "examples",
  "responses",
  "requestBodies",
  "securitySchemes",
]);

/** Fail closed on unknown operations, missing references or external references.
 * Only explicitly selected operations and their reachable components are returned.
 */
export function projectConsumerDocs(source: ConsumerDocsSource, allowed: readonly string[]) {
  if (source.openapi !== "3.1.0" || !Array.isArray(source.servers))
    throw new Error("invalid_contract");
  const paths: Record<string, DocsObject> = {};
  const components: Record<string, DocsObject> = {};
  const seen = new Set<string>();
  const selected = new Set(allowed);
  const refs = new Set<string>();
  const scopes = new Set<string>();
  const visibility = source["x-component-scopes"];
  for (const [path, item] of Object.entries(source.paths)) {
    if (!record(item)) throw new Error("invalid_path");
    for (const [method, operation] of Object.entries(item)) {
      if (!selected.has(method.toUpperCase() + " " + path)) continue;
      scopes.add(text(operation["x-required-scope"]));
    }
  }
  function clone(value: DocsValue): DocsValue {
    if (Array.isArray(value)) return value.map(clone);
    if (!record(value)) return value;
    const result: DocsObject = {};
    for (const [key, child] of Object.entries(value)) {
      // These can refer to operations or reveal private annotations outside the selected graph.
      if (key.startsWith("x-") || ["links", "callbacks", "externalDocs"].includes(key)) continue;
      if (key === "$ref") {
        include(text(child));
      }
      if (key === "mapping") {
        if (!record(child)) throw new Error("invalid_discriminator");
        for (const target of Object.values(child)) {
          include(text(target));
        }
      }
      result[key] = clone(child);
    }
    return result;
  }
  function include(ref: string) {
    const match =
      /^#\/components\/(schemas|parameters|headers|examples|responses|requestBodies|securitySchemes)\/([A-Za-z0-9._-]+)$/.exec(
        ref,
      );
    if (!match || !componentKinds.has(match[1])) throw new Error("invalid_reference");
    if (refs.has(ref)) return;
    const [, kind, name] = match;
    const group = source.components;
    if (!group[kind] || !Object.hasOwn(group[kind], name)) throw new Error("unresolved_reference");
    const required = visibility[kind + "/" + name];
    if (!Array.isArray(required) || required.some((scope) => !scopes.has(scope)))
      throw new Error("ambiguous_visibility");
    refs.add(ref);
    const component = clone(group[kind][name]);
    if (!record(component)) throw new Error("invalid_component");
    (components[kind] ??= {})[name] = component;
  }
  for (const [path, item] of Object.entries(source.paths)) {
    if (!record(item) || !path.startsWith("/") || path.startsWith("//"))
      throw new Error("invalid_path");
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.has(method)) throw new Error("invalid_path_item");
      const key = method.toUpperCase() + " " + path;
      if (!selected.has(key)) continue;
      const operationId = text(operation.operationId);
      if (seen.has(operationId)) throw new Error("invalid_operation");
      if (
        !Array.isArray(operation.security) ||
        operation.security.length !== 1 ||
        !record(operation.security[0]) ||
        !Object.hasOwn(operation.security[0], "bearer")
      )
        throw new Error("invalid_security");
      seen.add(operationId);
      const projected = clone(operation);
      if (!record(projected)) throw new Error("invalid_operation");
      (paths[path] ??= {})[method] = projected;
      include("#/components/securitySchemes/bearer");
      selected.delete(key);
    }
  }
  if (selected.size) throw new Error("unknown_operation");
  return {
    openapi: source.openapi,
    info: clone(source.info),
    servers: clone(source.servers),
    paths,
    components,
  };
}

const docsOperations = ["GET /openapi.json", "GET /openapi.yaml"];

/** The grant has already been checked against the current assignment, key and
 * resource. The execution decision is checked separately before exposing work.
 */
export function consumerOperationSet(executionAllowed: boolean) {
  return executionAllowed
    ? ["POST /completion", "GET /transactions/{transaction_id}", ...docsOperations]
    : [...docsOperations];
}
