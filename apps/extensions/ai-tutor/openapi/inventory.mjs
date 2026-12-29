import { fileURLToPath } from "node:url";
import { discoverExpress } from "../../../../scripts/openapi/express.mjs";

// Contract tests use the live route registrations without starting the server.
/** Return unique mounted method and path pairs for AI Tutor. */
export function inventory() {
  const entry = fileURLToPath(new URL("../server/src/app.js", import.meta.url));
  return [...new Set(discoverExpress(entry).map(({ method, path }) => method + " " + path))];
}
