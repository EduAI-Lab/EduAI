/** Enforce approved request ceilings within the caller's serializable transaction.
 * Documentation downloads have separate buckets from completion execution.
 */
import type { Prisma } from "@prisma/client";
import { quotaSchema } from "./registry/policy";

export class ExtensionQuotaExceeded extends Error {
  constructor(public readonly retryAfter: number) {
    super("quota_exceeded");
  }
}

type Binding = { extensionId: string; keyId: string; actorId: string; revision: number };

/** Roll back all bucket increments if any approved ceiling has been reached. */
export async function reserveExtensionQuota(
  tx: Prisma.TransactionClient,
  grant: Binding,
  now: Date,
  family: "completion" | "openapi",
) {
  const revision = await tx.extensionRegistryRevision.findUnique({
    where: { extensionId_revision: { extensionId: grant.extensionId, revision: grant.revision } },
    select: { status: true, policy: true },
  });
  if (revision?.status !== "APPROVED") throw new Error("quota_policy_unavailable");
  const policy = revision.policy as { quota?: unknown };
  const quota = quotaSchema.parse(policy.quota);
  const windowStart = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const retryAfter = Math.ceil((windowStart.getTime() + 60000 - now.getTime()) / 1000);
  const prefix = family === "openapi" ? "openapi_" : "";
  // Stable ordering prevents deadlocks when different actors share an application.
  for (const [dimension, subject, limit] of [
    ["extension", grant.extensionId, quota.requests_per_minute],
    ["key", grant.keyId, quota.requests_per_key_per_minute],
    ["actor", grant.actorId, quota.requests_per_actor_per_minute],
  ] as const) {
    const key = {
      extensionId: grant.extensionId,
      dimension: prefix + dimension,
      subject,
      windowStart,
    };
    const bucket = await tx.extensionQuotaBucket.upsert({
      where: { extensionId_dimension_subject_windowStart: key },
      create: { ...key, count: 1 },
      update: { count: { increment: 1 } },
    });
    if (bucket.count > limit) throw new ExtensionQuotaExceeded(retryAfter);
  }
}
