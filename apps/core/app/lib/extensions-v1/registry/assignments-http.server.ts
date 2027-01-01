/** Registrar-only role assignments. Cookie authentication and origin checks are shared
 * with registry management. No consumer credential can administer assignments.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { registryActorFor } from "./http.server";
import { RegistryError, validatePolicy } from "./policy";
import { roleIdSchema } from "./roles";
import { grantExtensionAssignment, revokeExtensionAssignment } from "../authorization.server";
import { resolveCoreSubject, resolveExternalSubject } from "../subjects.server";

const common = {
  role_id: roleIdSchema,
  resource_id: z.string().min(1).max(200),
  expires_at: z.string().datetime({ offset: true }).optional(),
};
const inputSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("eduai"), user_id: z.string().min(1).max(200) }).strict(),
  z
    .object({ ...common, kind: z.literal("extension"), subject_ref: z.string().min(1).max(200) })
    .strict(),
]);

type AssignmentReply =
  | { error: string }
  | { revoked: boolean }
  | { assignment_id: string; role_id: string; resource_id: string }
  | {
      items: {
        id: string;
        actorId: string;
        roleId: string;
        resourceId: string;
        revision: number;
        expiresAt: Date | null;
        revokedAt: Date | null;
      }[];
    };

function reply(body: AssignmentReply, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

// Bound the stream before parsing so a registrar session cannot allocate an arbitrary body.
async function readInput(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new RegistryError("invalid_request", 422);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new RegistryError("invalid_request", 422);
    }
    chunks.push(value);
  }
  try {
    return inputSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    throw new RegistryError("invalid_request", 422);
  }
}

/** List, grant or revoke assignments for an active registration. Errors are
 * deliberately limited to registry error codes and never include identity data.
 */
export async function handleAssignments(request: Request, extensionId?: string, revokeId?: string) {
  try {
    const actor = await registryActorFor(request, "req_" + randomUUID());
    if (!actor.registrar) throw new RegistryError("access_denied", 403);
    if (!extensionId) throw new RegistryError("not_found", 404);
    if (request.method === "GET" && !revokeId) {
      const rows = await prisma.extensionAssignment.findMany({
        where: { extensionId },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: {
          id: true,
          actorId: true,
          roleId: true,
          resourceId: true,
          revision: true,
          expiresAt: true,
          revokedAt: true,
        },
      });
      return reply({ items: rows });
    }
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    if (revokeId) {
      await prisma.$transaction(
        (tx) => revokeExtensionAssignment(tx, extensionId, revokeId, actor),
        { isolationLevel: "Serializable" },
      );
      return reply({ revoked: true });
    }
    const input = await readInput(request);
    const result = await prisma.$transaction(
      async (tx) => {
        // Lock before resolving a subject, matching the authorization service's lock order.
        const rows = await tx.$queryRaw<
          { id: string }[]
        >`SELECT "id" FROM "extension_registry" WHERE "id" = ${extensionId} FOR UPDATE`;
        if (!rows.length) throw new RegistryError("not_found", 404);
        const app = await tx.extensionRegistry.findUnique({ where: { id: extensionId } });
        if (!app || app.status !== "ACTIVE" || app.approvedRevision === null)
          throw new RegistryError("access_denied", 403);
        const revision = await tx.extensionRegistryRevision.findUnique({
          where: { extensionId_revision: { extensionId, revision: app.approvedRevision } },
        });
        if (!revision || revision.status !== "APPROVED")
          throw new RegistryError("access_denied", 403);
        const policy = validatePolicy(revision.policy);
        if (input.kind === "eduai") {
          if (policy.login_mode === "EXTENSION") throw new RegistryError("access_denied", 403);
          const user = await tx.user.findUnique({
            where: { id: input.user_id },
            select: { isActive: true, isTestStudent: true, isTemporaryTestUser: true },
          });
          if (!user?.isActive || user.isTestStudent || user.isTemporaryTestUser)
            throw new RegistryError("access_denied", 403);
        } else if (policy.login_mode === "EDUAI" || !policy.issuer) {
          throw new RegistryError("access_denied", 403);
        }
        const subject =
          input.kind === "eduai"
            ? await resolveCoreSubject(tx, { extensionId, coreUserId: input.user_id })
            : await resolveExternalSubject(tx, {
                extensionId,
                issuer: policy.issuer!,
                externalRef: input.subject_ref,
              });
        return grantExtensionAssignment(
          tx,
          extensionId,
          {
            subject_ref: subject.id,
            role_id: input.role_id,
            resource_id: input.resource_id,
            expires_at: input.expires_at,
          },
          actor,
        );
      },
      { isolationLevel: "Serializable" },
    );
    return reply(result, 201);
  } catch (error) {
    if (error instanceof RegistryError) return reply({ error: error.code }, error.status);
    // Serializable conflicts are safe to retry after refreshing the list.
    if (
      (error as { code?: string }).code === "P2034" ||
      (error as { code?: string }).code === "P2002"
    )
      return reply({ error: "conflict" }, 409);
    return reply({ error: "temporarily_unavailable" }, 503);
  }
}
