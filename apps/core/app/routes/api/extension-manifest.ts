/** Public, read-only extension metadata schema and examples. */
import type { LoaderFunctionArgs } from "react-router";
import { publicManifest } from "~/lib/extensions-v1/registry/manifest";

export const loader = (_args: LoaderFunctionArgs) =>
  Response.json(publicManifest, {
    headers: { "Cache-Control": "public, max-age=300" },
  });
