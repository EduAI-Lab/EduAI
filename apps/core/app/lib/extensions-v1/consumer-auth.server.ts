/** Resolve a bearer issued to an authenticated extension backend for consumer routes.
 * The token's stored key is only a lookup hint. Validate the grant and live policy
 * before returning any identity or authorizing a scope.
 */
import prisma from "~/lib/prisma.server";
import { createExtensionAuthorization } from "./authorization.server";
import { grantDigest, validateGrantInTx } from "./login.server";

export async function resolveConsumerGrant(token: string, scope?: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return prisma.$transaction(async (tx) => {
    const hint = await tx.extensionGrant.findUnique({
      where: { digest: grantDigest(token) },
      select: { keyId: true },
    });
    if (!hint) return null;
    const grant = await validateGrantInTx(
      tx,
      token,
      hint.keyId,
      createExtensionAuthorization().grant,
    );
    return grant && (!scope || grant.scopes.includes(scope)) ? grant : null;
  });
}
