// Static route discovery for the extensions' literal Express registrations.
// Reading source avoids booting applications or requiring their databases.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const methods = /\b(?:router|app)\.(get|post|put|patch|delete|head|options)\(\s*(['"])([^'"]+)\2/g;

// Limit each fragment to its registration, including nested handler calls.
function registrationEnd(text, start) {
  let depth = 0;
  let quote = "";
  for (let i = text.indexOf("(", start); i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i + 2);
      if (end < 0) return text.length;
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return text.length;
      i = end + 1;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return text.length;
}

/** Discover mounted literal routes from an Express app entry file. */
export function discoverExpress(entry) {
  const source = readFileSync(entry, "utf8");
  const imports = new Map(
    [...source.matchAll(/import\s+(\w+)\s+from\s+(['"])(\.\/routes\/[^'"]+)\2/g)].map((m) => [
      m[1],
      resolve(dirname(entry), m[3]),
    ]),
  );
  const mounts = [...source.matchAll(/app\.use\(\s*(['"])([^'"]+)\1\s*,\s*(\w+)\s*\)/g)].filter(
    (m) => imports.has(m[3]),
  );
  const result = [];
  function collect(text, prefix, file) {
    for (const m of text.matchAll(methods)) {
      const path = (prefix + (m[3] === "/" ? "" : m[3])).replace(/:([A-Za-z0-9_]+)/g, "{$1}");
      const fragment = text.slice(m.index, registrationEnd(text, m.index));
      result.push({ method: m[1].toUpperCase(), path: path || "/", file, fragment });
    }
  }
  collect(source, "", entry);
  for (const m of mounts) {
    const file = imports.get(m[3]);
    const text = readFileSync(file, "utf8");
    collect(text, m[2], file);
    // Progressive generation attaches an additional router registration.
    if (text.includes("attachProgressiveGeneration(router")) {
      const helper = resolve(dirname(file), "progressiveGenerationRoute.js");
      collect(readFileSync(helper, "utf8"), m[2], helper);
    }
  }
  return result;
}
