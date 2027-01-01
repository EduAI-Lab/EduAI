/** HTTP adapter for completion execution and owner-scoped transaction polling.
 * Routes enforce HTTPS, request IDs, abuse throttles and private no-store headers.
 * Only a budget-enforcing trusted provider may be supplied by server code.
 */
import { z } from "zod";
import { createExtensionAuthorization } from "./authorization.server";
import { resolveConsumerGrant } from "./consumer-auth.server";
import {
  admitCompletion,
  finishCompletion,
  readCompletion,
  startCompletion,
} from "./transactions.server";

const schema = z
  .object({
    resource_id: z.string().min(1).max(200),
    prompt: z.string().trim().min(1).max(32000),
  })
  .strict();

export type ConsumerProvider = (
  input: Readonly<z.infer<typeof schema>>,
  reference: string,
) => Promise<
  { status: "SUCCEEDED"; text: string; usage: number } | { status: "FAILED"; usage: number }
>;

const resultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("SUCCEEDED"),
    text: z.string().max(1_000_000),
    usage: z.number().int().nonnegative().safe(),
  }),
  z.object({ status: z.literal("FAILED"), usage: z.number().int().nonnegative().safe() }),
]);

type ResponseBody = {
  error?: string;
  request_id?: string;
  transaction_id?: string;
  status?: string;
  text?: string;
};

function response(body: ResponseBody, status: number, requestId: string, extra?: HeadersInit) {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Type", "application/json");
  headers.set("X-Request-ID", requestId);
  return new Response(JSON.stringify(body), { status, headers });
}

function failure(error: string, status: number, requestId: string, extra?: HeadersInit) {
  return response({ error, request_id: requestId }, status, requestId, extra);
}

function bearer(request: Request) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("Authorization") ?? "");
  return match?.[1] ?? null;
}

async function body(request: Request) {
  if (
    request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  )
    return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 150_000) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    const parsed = schema.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function project(
  result:
    | Awaited<ReturnType<typeof readCompletion>>
    | Awaited<ReturnType<typeof admitCompletion>>
    | Awaited<ReturnType<typeof finishCompletion>>,
  requestId: string,
) {
  switch (result.kind) {
    case "denied":
      return failure("access_denied", 403, requestId);
    case "conflict":
      return failure("idempotency_conflict", 409, requestId);
    case "quota":
      return failure("quota_exceeded", 429, requestId, {
        "Retry-After": String(result.retryAfter),
      });
    case "unavailable":
      return failure("result_unavailable", 409, requestId);
    case "failed":
      return failure("provider_failed", 502, requestId);
    case "succeeded":
      if ("text" in result)
        return response(
          { transaction_id: result.transactionId, text: result.text },
          200,
          requestId,
        );
      return failure("result_unavailable", 409, requestId);
    case "status":
    case "replayed": {
      const status = result.status;
      if (status === "FAILED") return failure("provider_failed", 502, requestId);
      if (status === "CANCELLED") return failure("access_denied", 403, requestId);
      return response({ transaction_id: result.transactionId, status }, 202, requestId, {
        Location: "/api/extensions/v1/transactions/" + encodeURIComponent(result.transactionId),
      });
    }
    case "unknown":
      return response({ transaction_id: result.transactionId, status: "UNKNOWN" }, 202, requestId, {
        Location: "/api/extensions/v1/transactions/" + encodeURIComponent(result.transactionId),
      });
    default:
      return failure("temporarily_unavailable", 503, requestId);
  }
}

/** Execute only with an explicitly configured, budget-enforcing provider.
 * Missing or invalid budget configuration permits replay without a new debit.
 */
export async function handleExtensionCompletion(
  request: Request,
  requestId: string,
  execute?: ConsumerProvider,
  dailyLimit?: number,
) {
  try {
    const token = bearer(request);
    const grant = token && (await resolveConsumerGrant(token));
    if (!token || !grant) return failure("authentication_required", 401, requestId);
    if (!grant.scopes.includes("completion:execute"))
      return failure("access_denied", 403, requestId);
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
    const input = await body(request);
    if (!input || !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey))
      return failure("invalid_request", 400, requestId);
    const context = { token, keyId: grant.keyId, guard: createExtensionAuthorization().grant };
    const configured = Boolean(execute && Number.isSafeInteger(dailyLimit) && dailyLimit! > 0);
    const admission = await admitCompletion({
      ...context,
      idempotencyKey,
      request: input,
      allowCreate: configured,
      dailyLimit: configured ? dailyLimit : undefined,
    });
    if (admission.kind === "replayed" && admission.status !== "ACCEPTED") {
      const result = await readCompletion(
        { ...context, transactionId: admission.transactionId },
        true,
      );
      if (result.kind === "status") {
        return response(
          { transaction_id: result.transactionId, status: result.status },
          202,
          requestId,
          {
            Location: "/api/extensions/v1/transactions/" + encodeURIComponent(result.transactionId),
          },
        );
      }
      return project(result, requestId);
    }
    if (admission.kind !== "accepted" && admission.kind !== "replayed")
      return project(admission, requestId);
    if (!execute || !configured) return failure("temporarily_unavailable", 503, requestId);
    // An interrupted admission may still be ACCEPTED. Claiming it is atomic,
    // so concurrent callers cannot dispatch it twice.
    const transactionId = admission.transactionId;
    const start = await startCompletion({ ...context, transactionId });
    if (start.kind === "replayed") {
      const result = await readCompletion({ ...context, transactionId }, true);
      return project(result, requestId);
    }
    if (start.kind !== "running") return project(start, requestId);
    const attempt = { ...context, transactionId, attemptId: start.attemptId };
    let result: z.infer<typeof resultSchema>;
    try {
      result = resultSchema.parse(await execute(Object.freeze(input), transactionId));
    } catch {
      return project(
        await finishCompletion({ ...attempt, outcome: { status: "UNKNOWN" } }),
        requestId,
      );
    }
    const settlement: Parameters<typeof finishCompletion>[0] = {
      ...attempt,
      outcome: { status: result.status, usage: result.usage },
    };
    if (result.status === "SUCCEEDED") settlement.text = result.text;
    const decision = await finishCompletion(settlement);
    if (decision.kind === "succeeded" && result.status === "SUCCEEDED")
      return project({ ...decision, text: result.text }, requestId);
    return project(decision, requestId);
  } catch {
    // Storage failures can occur after dispatch. Leave the reservation intact for recovery.
    return failure("temporarily_unavailable", 503, requestId);
  }
}

/** Polling reveals only status to the currently authorized original owner. */
export async function handleExtensionTransaction(
  request: Request,
  requestId: string,
  transactionId: string,
) {
  try {
    const token = bearer(request);
    const grant = token && (await resolveConsumerGrant(token));
    if (!token || !grant) return failure("authentication_required", 401, requestId);
    if (!grant.scopes.includes("completion:execute"))
      return failure("access_denied", 403, requestId);
    if (request.body !== null) return failure("invalid_request", 400, requestId);
    const result = await readCompletion({
      token,
      keyId: grant.keyId,
      guard: createExtensionAuthorization().grant,
      transactionId,
    });
    if (result.kind !== "status") return failure("not_found", 404, requestId);
    return response(
      { transaction_id: result.transactionId, status: result.status },
      200,
      requestId,
    );
  } catch {
    return failure("temporarily_unavailable", 503, requestId);
  }
}
