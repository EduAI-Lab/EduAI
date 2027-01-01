/** Registrar-only account lookup for extension ownership and assignment.
 * Cookie authentication is shared with registry management. Search results are
 * advisory and the write and authorization paths independently check eligibility.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { checkRateLimit } from "~/lib/auth/rate-limit.server";
import { accountEligibility } from "../authorization.server";
import { registryActorFor } from "./http.server";
import { RegistryError, validatePolicy } from "./policy";
import { roleIdSchema } from "./roles";

const searchSchema = z
  .object({
    q: z.string().trim().min(2).max(100),
    page: z.coerce.number().int().min(1).max(50).default(1),
    purpose: z.enum(["owner", "assignment"]),
    extensionId: z.string().min(1).max(200).optional(),
    roleId: roleIdSchema.optional(),
    resourceId: z.string().min(1).max(200).optional(),
  })
  .strict()
  .refine((v) =>
    v.purpose === "owner"
      ? !v.extensionId && !v.roleId && !v.resourceId
      : !!v.extensionId && !!v.roleId && !!v.resourceId,
  );

const select = {
  id: true,
  name: true,
  email: true,
  isActive: true,
  isTestStudent: true,
  isTemporaryTestUser: true,
  emailVerified: true,
  hasDeveloperAccess: true,
  role: true,
} as const;

type AccountSearchReply =
  | { error: string }
  | {
      items: {
        id: string;
        name: string;
        email: string;
        eligible: boolean;
        reason: string | null;
      }[];
      page: number;
      hasMore: boolean;
    };

function reply(body: AccountSearchReply, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Return at most twenty minimal directory entries to a verified registrar. */
export async function handleAccountSearch(request: Request) {
  try {
    const actor = await registryActorFor(request, "req_" + randomUUID());
    if (!actor.registrar) throw new RegistryError("access_denied", 403);
    if (request.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
    const limit = await checkRateLimit("extension-registry:accounts:" + actor.id, 60, 60000);
    if (limit.limited)
      return Response.json(
        { error: "rate_limited" },
        {
          status: 429,
          headers: {
            "Cache-Control": "private, no-store",
            "Retry-After": String(limit.retryAfter),
          },
        },
      );
    const params = new URL(request.url).searchParams;
    const input = searchSchema.safeParse(Object.fromEntries(params));
    if (!input.success || new Set(params.keys()).size !== [...params.keys()].length)
      throw new RegistryError("invalid_request", 422);
    const { q, page, purpose, extensionId, roleId, resourceId } = input.data;
    let role: ReturnType<typeof validatePolicy>["roles"][string] | undefined;
    if (purpose === "assignment") {
      const app = await prisma.extensionRegistry.findUnique({ where: { id: extensionId! } });
      if (!app || app.status !== "ACTIVE" || app.approvedRevision === null)
        throw new RegistryError("access_denied", 403);
      const revision = await prisma.extensionRegistryRevision.findUnique({
        where: {
          extensionId_revision: { extensionId: extensionId!, revision: app.approvedRevision },
        },
      });
      if (!revision || revision.status !== "APPROVED")
        throw new RegistryError("access_denied", 403);
      const policy = validatePolicy(revision.policy);
      if (
        policy.login_mode === "EXTENSION" ||
        !Object.hasOwn(policy.roles, roleId!) ||
        !policy.roles[roleId!].resource_ids.includes(resourceId!) ||
        (policy.expires_at && Date.parse(policy.expires_at) <= Date.now())
      )
        throw new RegistryError("access_denied", 403);
      role = policy.roles[roleId!];
    }
    // PostgreSQL LIKE treats %, _ and backslash specially, including in Prisma
    // contains filters. Escape them so directory searches match literal text.
    const literal = q.replace(/[\\%_]/g, "\\$&");
    const rows = await prisma.user.findMany({
      where: {
        isTestStudent: false,
        isTemporaryTestUser: false,
        OR: [
          { name: { contains: literal, mode: "insensitive" } },
          { email: { contains: literal, mode: "insensitive" } },
        ],
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      skip: (page - 1) * 20,
      take: 21,
      select,
    });
    const items = await Promise.all(
      rows.slice(0, 20).map(async (user) => {
        const reason = await accountEligibility(prisma, user, role, resourceId);
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          eligible: reason === null,
          reason,
        };
      }),
    );
    return reply({ items, page, hasMore: rows.length > 20 && page < 50 });
  } catch (error) {
    if (error instanceof RegistryError) return reply({ error: error.code }, error.status);
    return reply({ error: "temporarily_unavailable" }, 503);
  }
}
