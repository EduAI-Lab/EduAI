/** Public OpenAPI discovery for the read-only registration manifest. */
import { manifestOpenApi } from "~/lib/extensions-v1/registry/manifest-openapi";

/** This document contains metadata only and requires no session or credential. */
export const loader = () =>
  Response.json(manifestOpenApi, {
    headers: { "Cache-Control": "public, max-age=300" },
  });
