/** Transport boundary for private extension resource routes. Never trust proxy
 * headers or caller IDs as evidence of TLS, identity or transaction ownership.
 */
import { consumerProvider } from "./consumer-provider.server";
import prisma from "~/lib/prisma.server";
import { randomUUID } from "node:crypto";
import { checkRateLimit } from "~/lib/auth/rate-limit.server";
import { handleConsumerDocs } from "./consumer-docs.server";
import { handleConsumerIdentity } from "./consumer-identity.server";
import { handleExtensionCompletion, handleExtensionTransaction } from "./consumer-execution.server";

const methods = {
  "oauth/authorize": ["GET"],
  "oauth/consent": ["POST"],
  "oauth/token": ["POST"],
  "oauth/revoke": ["POST"],
  "oauth/external": ["POST"],
  "oauth/link": ["GET", "POST"],
  "roles/activate": ["POST"],
  completion: ["POST"],
  transactions: ["GET"],
  "openapi.json": ["GET"],
  "openapi.yaml": ["GET"],
} as const;

/** Mount only on the configured HTTPS origin. Dormant deployments expose no
 * consumer grants. Each adapter rechecks its own proofs and authorization.
 */
export async function handleConsumer(
  request: Request,
  operation: keyof typeof methods,
  transactionId?: string,
) {
  const id = randomUUID();
  let auditRejection = false;
  const protect = async (response: Response, downloadAudited = false) => {
    // Record a rejected attempt without trusting an asserted identity or
    // persisting input. The ledger separately attributes verified transactions.
    if (auditRejection && response.status >= 400 && !downloadAudited) {
      try {
        await prisma.auditLog.create({
          data: {
            category: "SECURITY",
            outcome: response.status >= 500 ? "FAILURE" : "DENIED",
            actionCode: "extension.consumer.rejected",
            actorType: "UNKNOWN",
            entityType: "EXTENSION_REGISTRY",
            requestId: id,
            details: { operation, status: response.status },
          },
        });
      } catch {
        response = Response.json(
          { error: "temporarily_unavailable", request_id: id },
          { status: 503 },
        );
      }
    }
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Request-ID", id);
    // Consent form navigation requires a non-null Origin for the CSRF check.
    // All other responses retain the stricter policy, including redirects.
    headers.set(
      "Referrer-Policy",
      operation === "oauth/authorize" &&
        response.status === 200 &&
        headers.get("Content-Type")?.startsWith("text/html")
        ? "strict-origin"
        : "no-referrer",
    );
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(response.body, { status: response.status, headers });
  };
  const deny = (status: number, error: string, headers?: HeadersInit) =>
    protect(Response.json({ error, request_id: id }, { status, headers }));
  try {
    const url = new URL(request.url);
    if (
      process.env.EXTENSION_CONSUMER_ENABLED !== "1" ||
      url.protocol !== "https:" ||
      !process.env.BETTER_AUTH_URL ||
      url.origin !== new URL(process.env.BETTER_AUTH_URL).origin
    )
      return deny(404, "not_found");
    // Admission must precede *every* database write, including malformed
    // requests. Fixed route names prevent a caller from creating new buckets.
    const limit = await checkRateLimit("extension-v1:" + operation, 300, 60000);
    if (limit.limited) {
      // Keep one correlated example per operation per minute during overload.
      // Further transport rejections still receive distinct request IDs but
      // cannot turn the rate limiter into an unbounded stream of audit writes.
      const sample = await checkRateLimit("extension-v1:throttle:" + operation, 1, 60000);
      auditRejection = !sample.limited;
      return deny(429, "quota_exceeded", {
        "Retry-After": String(limit.retryAfter),
      });
    }
    auditRejection = true;
    const allowed: readonly string[] = methods[operation];
    if (!allowed.includes(request.method))
      return deny(405, "method_not_allowed", { Allow: allowed.join(", ") });
    if (operation === "transactions" && !/^[A-Za-z0-9_-]{1,200}$/.test(transactionId ?? ""))
      return deny(404, "not_found");
    if (
      url.search &&
      operation !== "oauth/authorize" &&
      !(operation === "oauth/link" && request.method === "GET")
    )
      return deny(400, "invalid_request");
    if (request.body) {
      const reader = request.body.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.byteLength;
        if (size > 150000) {
          await reader.cancel();
          return deny(413, "invalid_request");
        }
        chunks.push(item.value);
      }
      request = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: Buffer.concat(chunks),
      });
    }
    const provider = consumerProvider();
    switch (operation) {
      case "openapi.json":
      case "openapi.yaml":
        return protect(
          await handleConsumerDocs(
            request,
            operation === "openapi.json" ? "json" : "yaml",
            id,
            Boolean(provider),
          ),
          true,
        );
      case "completion":
        return protect(
          await handleExtensionCompletion(request, id, provider?.execute, provider?.dailyLimit),
        );
      case "transactions":
        return protect(await handleExtensionTransaction(request, id, transactionId!));
      default:
        return protect(await handleConsumerIdentity(request, id, operation));
    }
  } catch {
    // Upstream failures may include a token or request content. Never echo them.
    return deny(503, "temporarily_unavailable");
  }
}
