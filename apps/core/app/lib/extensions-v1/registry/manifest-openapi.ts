/** Public OpenAPI description of the read-only extension manifest template.
 * Registry mutations and account search are deliberately outside this document.
 */
import { publicManifest, publicManifestSchema } from "./manifest";

/** Publish metadata discovery without exposing the private management contract. */
export const manifestOpenApi = {
  openapi: "3.1.0",
  info: {
    title: "EduAI extension manifest",
    version: "1.0.0",
    description:
      "Read the registration template and examples. Imported metadata requires registrar review.",
  },
  servers: [{ url: "/api/extensions/v1" }],
  paths: {
    "/manifest": {
      get: {
        operationId: "getExtensionManifestTemplate",
        summary: "Get the public registration schema and examples",
        security: [],
        responses: {
          "200": {
            description: "Versioned JSON Schema, example manifest and named presets.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ManifestTemplate" },
                example: publicManifest,
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      ExtensionManifest: publicManifestSchema,
      ManifestTemplate: {
        type: "object",
        additionalProperties: false,
        required: ["schema", "example", "presets"],
        properties: {
          schema: { type: "object", description: "JSON Schema for an extension manifest." },
          example: { $ref: "#/components/schemas/ExtensionManifest" },
          presets: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "label", "manifest"],
              properties: {
                id: { type: "string" },
                label: { type: "string" },
                manifest: { $ref: "#/components/schemas/ExtensionManifest" },
              },
            },
          },
        },
      },
    },
  },
} as const;
