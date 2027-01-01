/** The public discovery document must describe only the metadata endpoint. */
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { manifestOpenApi } from "~/lib/extensions-v1/registry/manifest-openapi";
import {
  publicManifest,
  manifestSchema,
  validateManifest,
} from "~/lib/extensions-v1/registry/manifest";

describe("public extension manifest OpenAPI", () => {
  it("exposes only public metadata and validates its examples", () => {
    expect(manifestOpenApi.openapi).toBe("3.1.0");
    expect(Object.keys(manifestOpenApi.paths)).toEqual(["/manifest"]);
    expect(manifestOpenApi.paths["/manifest"].get.security).toEqual([]);
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const check = ajv.compile(manifestOpenApi.components.schemas.ExtensionManifest);
    for (const manifest of [
      publicManifest.example,
      ...publicManifest.presets.map((p) => p.manifest),
    ]) {
      expect(check(manifest), JSON.stringify(check.errors)).toBe(true);
      expect(validateManifest(manifestSchema.safeParse(manifest)).ok).toBe(true);
    }
    expect(check({ ...publicManifest.example, secret: "forbidden" })).toBe(false);
  });
});
