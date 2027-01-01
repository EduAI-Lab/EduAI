/** Restricted management reports for the registrar screen. The route authenticates
 * the actor and obtains the registry view from the registry service first.
 */
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { consumerDocsSource } from "./consumer-docs-catalog";
import { consumerOperationSet, projectConsumerDocs } from "./consumer-docs-projection";
import { RegistryError } from "./registry/policy";
import type { RegistryActor, registryView } from "./registry/service";

type RecordView = ReturnType<typeof registryView>;
const restrictions = z.object({ scopes: z.array(z.string()), resource_ids: z.array(z.string()) });

/** Read only redacted metadata for an authorized registration. Unknown and foreign
 * registrations must have the same response. Query predicates always include its ID.
 */
export async function loadExtensionReports(record: RecordView, actor: RegistryActor, url: URL) {
  if (!actor.registrar && record.owner_id !== actor.id) throw new RegistryError("not_found", 404);
  const id = record.extension_id;
  // Fence stale views and ownership changes before querying any activity.
  const current = await prisma.extensionRegistry.findUnique({
    where: { id },
    select: { ownerId: true, version: true, credentialEpoch: true },
  });
  if (
    !current ||
    (!actor.registrar && current.ownerId !== actor.id) ||
    current.version !== record.version
  )
    throw new RegistryError("not_found", 404);
  const txn = url.searchParams.get("txn") ?? "";
  const validTxn = !txn || /^[A-Za-z0-9_-]{1,100}$/.test(txn);
  const start = new Date(Math.floor(Date.now() / 60000) * 60000);
  const [transactions, total, buckets, keys] = await Promise.all([
    validTxn
      ? prisma.extensionTransaction.findMany({
          where: txn ? { extensionId: id, id: txn } : { extensionId: id },
          select: { id: true, keyId: true, roleId: true, status: true },
          orderBy: { createdAt: "desc" },
          take: 100,
        })
      : Promise.resolve([]),
    prisma.extensionTransaction.count({ where: { extensionId: id } }),
    prisma.extensionQuotaBucket.groupBy({
      by: ["dimension"],
      where: { extensionId: id, windowStart: start },
      _sum: { count: true },
    }),
    prisma.extensionKey.findMany({
      where: { extensionId: id },
      select: {
        id: true,
        revision: true,
        credentialEpoch: true,
        restrictions: true,
        expiresAt: true,
        revokedAt: true,
        overlapUntil: true,
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const policy = record.approved_policy;
  const role = url.searchParams.get("role") ?? "";
  const key = url.searchParams.get("key") ?? "";
  const resource = url.searchParams.get("resource") ?? "";
  const selectedKey = keys.find((item) => item.id === key);
  const selectedRole = policy && Object.hasOwn(policy.roles, role) ? policy.roles[role] : undefined;
  const parsed = restrictions.safeParse(selectedKey?.restrictions);
  const now = new Date();
  // This is a policy intersection only. It never authenticates an actor or spends quota.
  const usable =
    record.status === "ACTIVE" &&
    !!policy &&
    (!policy.expires_at || Date.parse(policy.expires_at) > now.getTime()) &&
    !!selectedRole &&
    !!selectedKey &&
    selectedKey.revision === record.approved_revision &&
    selectedKey.credentialEpoch === current.credentialEpoch &&
    !selectedKey.revokedAt &&
    selectedKey.expiresAt > now &&
    (!selectedKey.overlapUntil || selectedKey.overlapUntil > now) &&
    parsed.success &&
    policy.resource_ids.includes(resource) &&
    selectedRole.resource_ids.includes(resource) &&
    parsed.data.resource_ids.includes(resource);
  const hasScope = (scope: string) =>
    !!(
      usable &&
      policy?.scopes.some((s) => s === scope) &&
      selectedRole?.scopes.some((s) => s === scope) &&
      parsed.success &&
      parsed.data.scopes.includes(scope)
    );
  const docs = hasScope("openapi:read");
  const canExecute = hasScope("completion:execute");
  const operations = docs ? consumerOperationSet(canExecute) : [];
  return {
    transactions: transactions.map((row) => ({
      transaction_id: row.id,
      key_id: row.keyId,
      role_id: row.roleId,
      status: row.status,
    })),
    total,
    quota: {
      reset_at: new Date(start.getTime() + 60000).toISOString(),
      limits: policy?.quota ?? null,
      counts: buckets
        .filter((b) => ["extension", "key", "actor"].includes(b.dimension))
        .map((b) => ({ dimension: b.dimension, count: b._sum.count ?? 0 })),
    },
    choices: {
      keys: keys.map((k) => k.id),
      roles: Object.keys(policy?.roles ?? {}),
      resources: policy?.resource_ids ?? [],
    },
    selection: { key, role, resource, txn },
    preview: {
      canExecute,
      docs,
      operations,
      document: docs ? projectConsumerDocs(consumerDocsSource, operations) : null,
    },
  };
}
