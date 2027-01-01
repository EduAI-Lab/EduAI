/** Assignment lookup shared by login, authorization and the execution ledger.
 * An assignment is bound to the current approved revision and validity window.
 */
import type { Prisma } from "@prisma/client";

/** Resolve the exact live registrar assignment. Callers hold the registry lock
 * through authorization and execution admission to serialize policy changes.
 */
export async function resolveExtensionAssignment(
  tx: Prisma.TransactionClient,
  extensionId: string,
  actorId: string,
  roleId: string,
  resourceId: string,
) {
  const app = await tx.extensionRegistry.findUnique({ where: { id: extensionId } });
  if (!app || app.status !== "ACTIVE" || app.approvedRevision === null) return null;
  const now = new Date();
  return tx.extensionAssignment.findFirst({
    where: {
      extensionId,
      actorId,
      roleId,
      resourceId,
      revision: app.approvedRevision,
      type: "REGISTRAR",
      revokedAt: null,
      startsAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
  });
}
