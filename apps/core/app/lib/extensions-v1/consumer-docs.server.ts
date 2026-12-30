/** Project a consumer contract from a fixed operation catalog. References are
 * resolved into a new document on every request, so unreachable schemas cannot leak.
 */
import { stringify } from "yaml";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { createExtensionAuthorization, authorizeExtensionDecision } from "./authorization.server";
import { resolveConsumerGrant } from "./consumer-auth.server";
import { validateGrantInTx } from "./login.server";
import {
  consumerDocsSource,
  type ConsumerDocsSource,
  type DocsObject,
  type DocsValue,
} from "./consumer-docs-catalog";

const docsValueSchema: z.ZodType<DocsValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(docsValueSchema),
    z.record(docsValueSchema),
  ]),
);
const objectSchema = z.record(z.string(), docsValueSchema);
const record = (value: DocsValue): value is DocsObject => objectSchema.safeParse(value).success;
const textSchema = z.string();
function text(value: DocsValue) {
  const parsed = textSchema.safeParse(value);
  if (!parsed.success) throw new Error("invalid_string");
  return parsed.data;
}
const methods = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const componentKinds = new Set([
  "schemas",
  "parameters",
  "headers",
  "examples",
  "responses",
  "requestBodies",
  "securitySchemes",
]);

/** Fail closed on unknown operations, missing references or external references.
 * Only explicitly selected operations and their reachable components are returned.
 */
export function projectConsumerDocs(source: ConsumerDocsSource, allowed: readonly string[]) {
  if (source.openapi !== "3.1.0" || !Array.isArray(source.servers))
    throw new Error("invalid_contract");
  const paths: Record<string, DocsObject> = {};
  const components: Record<string, DocsObject> = {};
  const seen = new Set<string>();
  const selected = new Set(allowed);
  const refs = new Set<string>();
  const scopes = new Set<string>();
  const visibility = source["x-component-scopes"];
  for (const [path, item] of Object.entries(source.paths)) {
    if (!record(item)) throw new Error("invalid_path");
    for (const [method, operation] of Object.entries(item)) {
      if (!selected.has(method.toUpperCase() + " " + path)) continue;
      scopes.add(text(operation["x-required-scope"]));
    }
  }
  function clone(value: DocsValue): DocsValue {
    if (Array.isArray(value)) return value.map(clone);
    if (!record(value)) return value;
    const result: DocsObject = {};
    for (const [key, child] of Object.entries(value)) {
      // These can refer to operations or reveal private annotations outside the selected graph.
      if (key.startsWith("x-") || ["links", "callbacks", "externalDocs"].includes(key)) continue;
      if (key === "$ref") {
        include(text(child));
      }
      if (key === "mapping") {
        if (!record(child)) throw new Error("invalid_discriminator");
        for (const target of Object.values(child)) {
          include(text(target));
        }
      }
      result[key] = clone(child);
    }
    return result;
  }
  function include(ref: string) {
    const match =
      /^#\/components\/(schemas|parameters|headers|examples|responses|requestBodies|securitySchemes)\/([A-Za-z0-9._-]+)$/.exec(
        ref,
      );
    if (!match || !componentKinds.has(match[1])) throw new Error("invalid_reference");
    if (refs.has(ref)) return;
    const [, kind, name] = match;
    const group = source.components;
    if (!group[kind] || !Object.hasOwn(group[kind], name)) throw new Error("unresolved_reference");
    const required = visibility[kind + "/" + name];
    if (!Array.isArray(required) || required.some((scope) => !scopes.has(scope)))
      throw new Error("ambiguous_visibility");
    refs.add(ref);
    const component = clone(group[kind][name]);
    if (!record(component)) throw new Error("invalid_component");
    (components[kind] ??= {})[name] = component;
  }
  for (const [path, item] of Object.entries(source.paths)) {
    if (!record(item) || !path.startsWith("/") || path.startsWith("//"))
      throw new Error("invalid_path");
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.has(method)) throw new Error("invalid_path_item");
      const key = method.toUpperCase() + " " + path;
      if (!selected.has(key)) continue;
      const operationId = text(operation.operationId);
      if (seen.has(operationId)) throw new Error("invalid_operation");
      if (
        !Array.isArray(operation.security) ||
        operation.security.length !== 1 ||
        !record(operation.security[0]) ||
        !Object.hasOwn(operation.security[0], "bearer")
      )
        throw new Error("invalid_security");
      seen.add(operationId);
      const projected = clone(operation);
      if (!record(projected)) throw new Error("invalid_operation");
      (paths[path] ??= {})[method] = projected;
      include("#/components/securitySchemes/bearer");
      selected.delete(key);
    }
  }
  if (selected.size) throw new Error("unknown_operation");
  return {
    openapi: source.openapi,
    info: clone(source.info),
    servers: clone(source.servers),
    paths,
    components,
  };
}

type Grant = NonNullable<Awaited<ReturnType<typeof resolveConsumerGrant>>>;
const docsOperations = ["GET /openapi.json", "GET /openapi.yaml"];

/** The grant has already been checked against the current assignment, key and
 * resource. The execution decision is checked separately before exposing work.
 */
export function consumerOperationSet(executionAllowed: boolean) {
  return executionAllowed
    ? ["POST /completion", "GET /transactions/{transaction_id}", ...docsOperations]
    : [...docsOperations];
}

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
