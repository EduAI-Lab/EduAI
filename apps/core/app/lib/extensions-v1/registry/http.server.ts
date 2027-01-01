/** Core cookie-session boundary for registry management routes. */
import { issueKey, listKeys, rotateKey, revokeKey } from "../keys.server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { isActiveAdminUser } from "~/lib/api-keys/access.server";
import prisma from "~/lib/prisma.server";
import { extensionScopes, identityPolicies, loginModes, previewRegistration } from "../catalog";
import {
  createPrismaRegistryRepository,
  RegistryStorageError,
} from "../storage/registry-repository";
import { RegistryError, validatePolicy } from "./policy";
import {
  createRegistryService,
  registryView,
  type RegistryAction,
  type RegistryActor,
} from "./service";

const service = createRegistryService(
  createPrismaRegistryRepository(prisma),
  () => `ext_${randomUUID()}`,
);
const revision = z.number().int().positive().safe();
const reason = z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/);
const transitionSchema = z
  .object({
    revision,
    version: revision,
    reason: reason.optional(),
  })
  .strict();
// A decision on an origin must attest to exactly one occurrence of each reviewed value.
const approvalSchema = z
  .object({
    revision,
    version: revision,
    verified_origins: z
      .array(z.string().min(1).max(2048))
      .min(1)
      .max(100)
      .refine((values) => values.length === new Set(values).size),
  })
  .strict();
const mappingSchema = z
  .object({
    kind: z.literal("mapping"),
    mapping: z
      .object({
        loginMode: z.enum(loginModes),
        identityPolicy: z.enum(identityPolicies),
        privileged: z.boolean(),
        provider: z.enum(["EDUAI", "EXTENSION"]),
        verifiedIdentity: z.boolean(),
        consent: z.object({ toEduAI: z.boolean(), toExtension: z.boolean() }).strict(),
        actorRef: z.literal("actor_demo"),
        extensionId: z.literal("ext_demo"),
        assignmentExtensionId: z.literal("ext_demo"),
        revision,
        approvedRevision: revision,
        requestedScope: z.enum(extensionScopes),
        application: z.array(z.enum(extensionScopes)),
        key: z.array(z.enum(extensionScopes)),
        role: z.array(z.enum(extensionScopes)),
        resource: z.array(z.enum(extensionScopes)),
        account: z.discriminatedUnion("linked", [
          z.object({ linked: z.literal(true), grants: z.array(z.enum(extensionScopes)) }).strict(),
          z.object({ linked: z.literal(false) }).strict(),
        ]),
      })
      .strict(),
  })
  .strict();

function response(
  body:
    | ReturnType<typeof registryView>
    | ReturnType<typeof mutationView>
    | { items: ReturnType<typeof registryView>[] }
    | { error: string; request_id: string }
    | { simulation: boolean; result: ReturnType<typeof previewRegistration> }
    | { simulation: boolean; policy: ReturnType<typeof validatePolicy> },
  status = 200,
) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Reject machine credentials and cross-origin writes even when a cookie is also present. */
async function actorFor(request: Request, requestId: string): Promise<RegistryActor> {
  if (
    !request.headers.get("cookie") ||
    request.headers.has("authorization") ||
    request.headers.has("x-api-key")
  )
    throw new RegistryError("unauthenticated", 401);
  const session = await getRequestSession(request);
  if (!session?.user || session.user.isTestStudent) throw new RegistryError("unauthenticated", 401);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { isActive: true, isTestStudent: true, isTemporaryTestUser: true },
  });
  if (!user?.isActive || user.isTestStudent || user.isTemporaryTestUser)
    throw new RegistryError("unauthenticated", 401);
  if (request.method !== "GET") {
    if (
      request.headers.get("origin") !== new URL(request.url).origin ||
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
        "application/json" ||
      request.headers.get("sec-fetch-site") === "cross-site"
    ) {
      throw new RegistryError("access_denied", 403);
    }
  }
  return { id: session.user.id, registrar: await isActiveAdminUser(session.user.id), requestId };
}

/** Workspace loaders must authenticate first, then use the scoped service with that actor. */
export { actorFor as registryActorFor, service as registryService };

// Retain fields for the strict policy or action parser selected by the route.
const requestBody = z.object({}).passthrough();
async function bodyOf(request: Request) {
  const body = requestBody.safeParse(await request.json().catch(() => null));
  if (!body.success) throw new RegistryError("invalid_policy", 422);
  return body.data;
}

function mutationView(record: ReturnType<typeof registryView>, status = record.status) {
  return {
    extension_id: record.extension_id,
    status,
    revision: record.revision,
    version: record.version,
    approved_revision: record.approved_revision ?? undefined,
  };
}

/** Dispatch only the methods explicitly exported by the matching route module. */
export async function handleRegistry(
  request: Request,
  id?: string,
  action?: string,
  childId?: string,
) {
  const requestId = `req_${randomUUID()}`;
  try {
    const actor = await actorFor(request, requestId);
    // Extension owners may maintain their own draft, never its privilege ceiling or secrets.
    if (
      id &&
      (action === "keys" || action === "role" || action === "rotate" || action === "revokeKey")
    ) {
      if (!actor.registrar) throw new RegistryError("access_denied", 403);
      const privateResponse = (
        data: Awaited<
          ReturnType<
            | typeof issueKey
            | typeof listKeys
            | typeof rotateKey
            | typeof revokeKey
            | typeof service.defineRole
          >
        >,
        status = 200,
      ) =>
        Response.json(data, {
          status,
          headers: { "Cache-Control": "private, no-store", Pragma: "no-cache" },
        });
      if (action === "keys" && request.method === "GET")
        return privateResponse(await listKeys(id, actor));
      if (action === "keys" && request.method === "POST")
        return privateResponse(await issueKey(id, await bodyOf(request), actor), 201);
      if (action === "role" && childId && request.method === "PUT")
        return privateResponse(await service.defineRole(id, childId, await bodyOf(request), actor));
      if (childId && request.method === "POST" && action === "rotate")
        return privateResponse(await rotateKey(id, childId, await bodyOf(request), actor), 201);
      if (childId && request.method === "POST" && action === "revokeKey")
        return privateResponse(await revokeKey(id, childId, await bodyOf(request), actor));
      throw new RegistryError("not_found", 404);
    }
    if (action === "preview" && !id && request.method === "POST") {
      if (!actor.registrar) throw new RegistryError("access_denied", 403);
      const body = await bodyOf(request);
      if (body.kind === "mapping") {
        const parsed = mappingSchema.safeParse(body);
        if (!parsed.success) throw new RegistryError("invalid_policy", 422);
        return response({ result: previewRegistration(parsed.data.mapping), simulation: true });
      }
      return response({ policy: validatePolicy(body), simulation: true });
    }
    if (!id && !action && request.method === "GET") {
      const status = new URL(request.url).searchParams.get("status") ?? undefined;
      if (
        status &&
        !["DRAFT", "PENDING", "REJECTED", "ACTIVE", "SUSPENDED", "REVOKED"].includes(status)
      ) {
        throw new RegistryError("invalid_policy", 422);
      }
      return response({ items: await service.list(actor, status) });
    }
    if (!id && !action && request.method === "POST") {
      if (!actor.registrar) throw new RegistryError("access_denied", 403);
      const { owner_id, client_reference, ...policy } = await bodyOf(request);
      const options = z
        .object({
          owner_id: z.string().min(1).max(200).optional(),
          client_reference: z
            .string()
            .regex(/^[a-zA-Z0-9_.:-]{1,100}$/)
            .optional(),
        })
        .strict()
        .safeParse({ owner_id, client_reference });
      if (!options.success) throw new RegistryError("invalid_policy", 422);
      const ownerId = options.data.owner_id ?? actor.id;
      const owner = await prisma.user.findUnique({
        where: { id: ownerId },
        select: { isActive: true, isTestStudent: true, isTemporaryTestUser: true },
      });
      if (!owner?.isActive || owner.isTestStudent || owner.isTemporaryTestUser)
        throw new RegistryError("invalid_policy", 422);
      const record = await service.create(policy, actor, ownerId, options.data.client_reference);
      return response(mutationView(registryView(record)), 201);
    }
    if (id && !action && request.method === "GET") return response(await service.get(id, actor));
    if (id && !action && request.method === "PATCH") {
      const { revision: rawRevision, ...changes } = await bodyOf(request);
      const parsed = revision.safeParse(rawRevision);
      if (!parsed.success || !Object.keys(changes).length)
        throw new RegistryError("invalid_policy", 422);
      const record = await service.edit(id, changes, parsed.data, actor);
      return response(mutationView(registryView(record), "DRAFT"));
    }
    if (
      id &&
      request.method === "POST" &&
      action &&
      ["submit", "approve", "reject", "suspend", "resume", "revoke"].includes(action)
    ) {
      const parsed = (action === "approve" ? approvalSchema : transitionSchema).safeParse(
        await bodyOf(request),
      );
      if (!parsed.success) throw new RegistryError("invalid_policy", 422);
      const record = await service.transition(id, action as RegistryAction, parsed.data, actor);
      const status =
        action === "submit" ? "PENDING" : action === "reject" ? "REJECTED" : record.status;
      return response(mutationView(registryView(record), status));
    }
    throw new RegistryError("not_found", 404);
  } catch (error) {
    if (error instanceof RegistryError)
      return response({ error: error.code, request_id: requestId }, error.status);
    if (error instanceof RegistryStorageError) {
      return response(
        { error: error.code, request_id: requestId },
        error.code === "not_found" ? 404 : 409,
      );
    }
    // Do not return database exceptions or request bodies to operators.
    return response({ error: "service_unavailable", request_id: requestId }, 503);
  }
}
