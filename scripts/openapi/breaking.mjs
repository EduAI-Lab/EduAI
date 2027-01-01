import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { parse } from "yaml";
import { root, services, readSpec, operations, projectSpec } from "./contracts.mjs";

function securityRequirements(operation) {
  return (operation.security ?? []).map((entry) => JSON.stringify(Object.keys(entry).toSorted()));
}

function allowsAnonymous(operation) {
  return (
    !operation.security?.length || operation.security.some((entry) => !Object.keys(entry).length)
  );
}

// Compare a reviewed base revision when supplied by CI. Local runs without a base
// still validate the current contracts and report that comparison was skipped.
function dereference(schema, doc) {
  const seen = new Set();
  while (schema?.$ref && !seen.has(schema.$ref)) {
    seen.add(schema.$ref);
    const parts = schema.$ref.split("/").slice(1);
    schema = parts.reduce(
      (value, part) => value?.[part.replace(/~1/g, "/").replace(/~0/g, "~")],
      doc,
    );
  }
  return schema;
}

/** Report conservative changes that can break existing contract consumers. */
export function breakingChanges(before, after) {
  const errors = [];
  const next = new Map(operations(after).map(({ key, operation }) => [key, operation]));
  function compareSchema(a, b, direction, label, visited = new Set()) {
    a = dereference(a, before);
    b = dereference(b, after);
    if (a && !b) {
      errors.push(label + ": removed schema");
      return;
    }
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return;
    const pair = JSON.stringify([a, b, direction]);
    if (visited.has(pair)) return;
    visited.add(pair);
    if (a.type && b.type && JSON.stringify(a.type) !== JSON.stringify(b.type))
      errors.push(label + ": type changed");
    if (direction === "request") {
      for (const key of b.required ?? [])
        if (!(a.required ?? []).includes(key)) errors.push(label + ": new required " + key);
      if (b.enum && (!a.enum || a.enum.some((v) => !b.enum.includes(v))))
        errors.push(label + ": enum narrowed");
    } else {
      for (const key of Object.keys(a.properties ?? {}))
        if (!b.properties?.[key]) errors.push(label + ": removed response property " + key);
      for (const key of a.required ?? [])
        if (!(b.required ?? []).includes(key))
          errors.push(label + ": response no longer requires " + key);
    }
    for (const key of Object.keys(a.properties ?? {}))
      if (b.properties?.[key])
        compareSchema(a.properties[key], b.properties[key], direction, label + "." + key, visited);
    if (a.items && b.items) compareSchema(a.items, b.items, direction, label + "[]", visited);
  }
  for (const { key, operation: a } of operations(before)) {
    const b = next.get(key);
    if (!b) {
      errors.push(key + ": removed operation");
      continue;
    }
    if (allowsAnonymous(a) && !allowsAnonymous(b))
      errors.push(key + ": authentication now required");
    if (securityRequirements(a).some((s) => !securityRequirements(b).includes(s)))
      errors.push(key + ": security requirement removed");
    for (const p of b.parameters ?? []) {
      const old = (a.parameters ?? []).find((q) => q.name === p.name && q.in === p.in);
      if (p.required && !old?.required) errors.push(key + ": new required parameter " + p.name);
      if (old) compareSchema(old.schema, p.schema, "request", key + " parameter " + p.name);
    }
    if (b.requestBody?.required && !a.requestBody?.required)
      errors.push(key + ": body became required");
    for (const [type, content] of Object.entries(a.requestBody?.content ?? {})) {
      const target = b.requestBody?.content?.[type];
      if (!target) errors.push(key + ": removed request media " + type);
      else compareSchema(content.schema, target.schema, "request", key + " request");
    }
    for (const [code, response] of Object.entries(a.responses ?? {})) {
      const target = b.responses?.[code];
      if (!target) {
        errors.push(key + ": removed response " + code);
        continue;
      }
      for (const [type, content] of Object.entries(response.content ?? {})) {
        if (!target.content?.[type]) errors.push(key + ": removed response media " + type);
        else
          compareSchema(
            content.schema,
            target.content[type].schema,
            "response",
            key + " response " + code,
          );
      }
    }
  }
  return errors;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const base = process.argv[2] ?? process.env.OPENAPI_BASE;
  if (!base) console.log("No OPENAPI_BASE supplied; breaking-change comparison skipped.");
  else {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(base)) throw new Error("Invalid base revision");
    execFileSync("git", ["rev-parse", "--verify", base + "^{commit}"], {
      cwd: root,
      stdio: "pipe",
    });
    const errors = [];
    for (const service of [
      ...services,
      { id: "extensions-v1", dir: "apps/core/openapi", file: "extensions-v1.yaml" },
    ]) {
      const path = service.dir + "/" + (service.file ?? "openapi.yaml");
      // New services have no previous contract to break.
      const tracked = execFileSync("git", ["ls-tree", "-r", "--name-only", base, "--", path], {
        cwd: root,
        encoding: "utf8",
      }).trim();
      if (!tracked) {
        console.log(service.id + ": no contract at base revision");
        continue;
      }
      const raw = execFileSync("git", ["show", base + ":" + path], { cwd: root, encoding: "utf8" });
      const before = parse(raw);
      const after = readSpec(service);
      errors.push(...breakingChanges(before, after).map((e) => service.id + ": " + e));
      if (!service.file)
        errors.push(
          ...breakingChanges(
            projectSpec(before, service, "public"),
            projectSpec(after, service, "public"),
          ).map((e) => service.id + " public: " + e),
        );
    }
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("No breaking changes against " + base);
  }
}
