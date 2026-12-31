/** Project a consumer contract from a fixed operation catalog. References are
 * resolved into a new document on every request, so unreachable schemas cannot leak.
 */
import { stringify } from "yaml";
import prisma from "~/lib/prisma.server";
import { createExtensionAuthorization, authorizeExtensionDecision } from "./authorization.server";
import { resolveConsumerGrant } from "./consumer-auth.server";
import { validateGrantInTx } from "./login.server";
import { consumerDocsSource } from "./consumer-docs-catalog";
import { consumerOperationSet, projectConsumerDocs } from "./consumer-docs-projection";
export { consumerOperationSet, projectConsumerDocs } from "./consumer-docs-projection";

type Grant = NonNullable<Awaited<ReturnType<typeof resolveConsumerGrant>>>;

async function audit(
  tx: Parameters<typeof validateGrantInTx>[0],
  requestId: string,
  grant: Grant | null,
  outcome: "SUCCESS" | "DENIED" | "FAILURE",
  reason: string,
) {
  await tx.auditLog.create({
    data: {
      category: "SECURITY",
      outcome,
      actionCode: "extension.openapi.download",
      actorType: grant ? "EXTENSION_SUBJECT" : "UNKNOWN",
      entityType: "EXTENSION_REGISTRY",
      entityId: grant?.extensionId,
      requestId,
      details: grant ? { actorId: grant.actorId, keyId: grant.keyId, reason } : { reason },
    },
  });
}

function response(status: number, requestId: string, error: string, retryAfter?: number) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json",
    "X-Request-ID": requestId,
  });
  if (retryAfter !== undefined) headers.set("Retry-After", String(retryAfter));
  return new Response(JSON.stringify({ error, request_id: requestId }), { status, headers });
}

// A serialization conflict can occur when two downloads claim the last slot.
// Retry only the database transaction, before any response has been released.
async function downloadTransaction<T>(
  work: (tx: Parameters<typeof validateGrantInTx>[0]) => Promise<T>,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: "Serializable" });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 3 || (code !== "P2034" && code !== "P2002")) throw error;
    }
  }
}

/** Serve a fresh, authorized document. Bearers never enter the document or audit.
 * A separate fixed-window download bucket leaves completion quota untouched.
 */
export async function handleConsumerDocs(
  request: Request,
  format: "json" | "yaml",
  requestId: string,
  completionAvailable = false,
) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("Authorization") ?? "");
  const token = match?.[1] ?? "";
  try {
    const initial = await resolveConsumerGrant(token);
    return await downloadTransaction(async (tx) => {
      const grant = initial
        ? await validateGrantInTx(tx, token, initial.keyId, createExtensionAuthorization().grant)
        : null;
      if (!grant) {
        await audit(tx, requestId, null, "DENIED", "authentication_required");
        return response(401, requestId, "authentication_required");
      }
      const decision = await authorizeExtensionDecision(tx, grant, {
        scope: "openapi:read",
        resourceId: grant.resourceId,
      });
      if (!decision.allowed) {
        await audit(tx, requestId, grant, "DENIED", "insufficient_scope");
        return response(403, requestId, "insufficient_scope");
      }
      const now = Date.now();
      const windowStart = new Date(Math.floor(now / 60000) * 60000);
      await tx.extensionQuotaBucket.upsert({
        where: {
          extensionId_dimension_subject_windowStart: {
            extensionId: grant.extensionId,
            dimension: "openapi_actor",
            subject: grant.actorId,
            windowStart,
          },
        },
        create: {
          extensionId: grant.extensionId,
          dimension: "openapi_actor",
          subject: grant.actorId,
          windowStart,
          count: 0,
        },
        update: {},
      });
      const reserved = await tx.extensionQuotaBucket.updateMany({
        where: {
          extensionId: grant.extensionId,
          dimension: "openapi_actor",
          subject: grant.actorId,
          windowStart,
          count: { lt: 30 },
        },
        data: { count: { increment: 1 } },
      });
      if (!reserved.count) {
        await audit(tx, requestId, grant, "DENIED", "quota_exceeded");
        return response(
          429,
          requestId,
          "quota_exceeded",
          Math.ceil((windowStart.getTime() + 60000 - now) / 1000),
        );
      }
      // A grant cannot make an unconfigured provider available. The route supplies
      // the same availability decision used by the completion handler.
      const execute =
        completionAvailable &&
        (
          await authorizeExtensionDecision(tx, grant, {
            scope: "completion:execute",
            resourceId: grant.resourceId,
          })
        ).allowed;
      const document = projectConsumerDocs(consumerDocsSource, consumerOperationSet(execute));
      await audit(tx, requestId, grant, "SUCCESS", "download");
      const body = format === "json" ? JSON.stringify(document, null, 2) : stringify(document);
      return new Response(body, {
        headers: {
          "Content-Type": format === "json" ? "application/json" : "application/yaml",
          "Cache-Control": "private, no-store",
          "X-Request-ID": requestId,
          "Content-Disposition": 'attachment; filename="eduai-extension-openapi.' + format + '"',
        },
      });
    });
  } catch {
    // A broken contract or unavailable decision store must never expose the full source.
    try {
      await prisma.$transaction((tx) =>
        audit(tx, requestId, null, "FAILURE", "temporarily_unavailable"),
      );
    } catch {
      /* The audit store may be unavailable along with authorization. */
    }
    return response(503, requestId, "temporarily_unavailable");
  }
}
