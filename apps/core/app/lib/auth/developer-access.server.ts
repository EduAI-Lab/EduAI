import { getRequestSession } from "~/lib/auth/request-session.server";
import prisma from "~/lib/prisma.server";

/**
 * Resolve a real developer session for the API tester and temporary test accounts.
 * Read the permission from the database on every request so revocation is immediate.
 */
export async function getDeveloperUser(request: Request) {
  const session = await getRequestSession(request);
  if (!session?.user) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      isActive: true,
      emailVerified: true,
      isTestStudent: true,
      isTemporaryTestUser: true,
      hasDeveloperAccess: true,
    },
  });
  if (
    !user?.isActive ||
    !user.emailVerified ||
    user.isTestStudent ||
    user.isTemporaryTestUser ||
    !user.hasDeveloperAccess
  )
    return null;
  return { id: user.id, name: user.name };
}
