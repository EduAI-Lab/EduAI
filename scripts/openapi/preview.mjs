import { createServer } from "node:http";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, extname, sep } from "node:path";
import { root } from "./contracts.mjs";

// A read-only preview for generated files. Bind only to loopback.
const view = process.argv[2] ?? "public";
if (!["public", "application", "internal"].includes(view))
  throw new Error("Expected public, application or internal");
const dir = resolve(
  root,
  "artifacts/openapi",
  view === "public" ? "public/api-docs" : "local/api-docs/" + view,
);
const base = realpathSync(dir);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".yaml": "application/yaml",
};
const port = Number(process.env.OPENAPI_PORT ?? 4173);
createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "HEAD"].includes(req.method)) {
    res.writeHead(405).end();
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    if (pathname === "/" || pathname === "/api-docs") {
      res.writeHead(302, { Location: "/api-docs/" }).end();
      return;
    }
    if (!pathname.startsWith("/api-docs/")) {
      res.writeHead(404).end();
      return;
    }
    const relative = pathname.slice("/api-docs/".length) || "index.html";
    const file = realpathSync(resolve(base, relative));
    const type = types[extname(file)];
    if (!file.startsWith(base + sep) || !type || !statSync(file).isFile())
      throw new Error("Invalid file");
    res.writeHead(200, { "Content-Type": type });
    res.end(req.method === "HEAD" ? undefined : readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log("Preview: http://127.0.0.1:" + port + "/api-docs/"));
