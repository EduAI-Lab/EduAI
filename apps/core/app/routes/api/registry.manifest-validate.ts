/** Validate untrusted pasted or uploaded metadata without persisting it. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ActionFunctionArgs } from "react-router";
import { registryActorFor } from "~/lib/extensions-v1/registry/http.server";
import { RegistryError } from "~/lib/extensions-v1/registry/policy";
import {
  manifestIssues,
  manifestSchema,
  validateManifest,
} from "~/lib/extensions-v1/registry/manifest";
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";

const envelopeSchema = z.object({ manifest: manifestSchema }).strict();
type ManifestReply =
  | { error: string; issues?: ReturnType<typeof manifestIssues> }
  | { manifest: { version: 1; policy: RegistryPolicy } };

function reply(body: ManifestReply, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function action({ request }: ActionFunctionArgs) {
  try {
    const actor = await registryActorFor(request, "req_" + randomUUID());
    if (!actor.registrar) throw new RegistryError("access_denied", 403);
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    const reader = request.body?.getReader();
    if (!reader) throw new RegistryError("invalid_request", 422);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) {
        await reader.cancel();
        throw new RegistryError("invalid_request", 422);
      }
      chunks.push(value);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new RegistryError("invalid_request", 422);
    }
    const parsed = envelopeSchema.safeParse(body);
    if (!parsed.success)
      return reply({ error: "invalid_manifest", issues: manifestIssues(parsed.error) }, 422);
    const result = validateManifest(manifestSchema.safeParse(parsed.data.manifest));
    return result.ok
      ? reply({ manifest: result.manifest })
      : reply({ error: "invalid_manifest", issues: result.issues }, 422);
  } catch (error) {
    if (error instanceof RegistryError) return reply({ error: error.code }, error.status);
    return reply({ error: "temporarily_unavailable" }, 503);
  }
}
