import { z } from "zod";
import prisma from "~/lib/prisma.server";
import type { Prisma } from "@prisma/client";
import { enforceAdminIfApiKey, requireServiceKey } from "~/lib/auth/guards.server";
import { CreateAIModelSchema, UpdateAIModelSchema } from "~/lib/ai/schemas";
import { apiError, validationErrorFromZod } from "~/lib/api-error.server";
import { fireAndForget, logAuditAction, logSecurityEvent } from "~/lib/logging.server";
import { getActorContext, getRequestContext } from "~/lib/request-context.server";
import { invalidateTierModelCache } from "~/lib/ai/routing/tiers";
import {
  paginatedResponse,
  parsePaginationParams,
  parseSearchParam,
} from "~/lib/pagination.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { withNoStore } from "~/lib/api/cache-control.server";
import {
  LOCAL_INFERENCE_PROVIDERS,
  PROVIDER_CONFIGS,
  type SupportedProvider,
} from "~/lib/ai/provider-types";
import { areCloudProvidersEnabled } from "~/lib/ai/cloud-providers.server";
import { completionPlatformKey } from "~/lib/assistant/user-ai-keys.server";

// Keyed providers only: local inference needs no key, and Bedrock never serves a pick.
function hasPlatformKey(providerName: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(PROVIDER_CONFIGS, providerName)) return false;
  // SAFETY: the own-property check above proves `providerName` is a PROVIDER_CONFIGS key.
  return completionPlatformKey(providerName as SupportedProvider) !== null;
}

export async function handleAiModelsApiRequest(request: Request) {
  const url = new URL(request.url);
  const requestContext = getRequestContext(request);

  const logAdminDenied = (actor: { id: string; role?: string | null } | null) =>
    fireAndForget(
      logSecurityEvent({
        ...getActorContext(actor),
        ...requestContext,
        actionCode: "ADMIN_ACCESS_DENIED",
        outcome: "DENIED",
        entityType: "AIModel",
      }),
    );

  const { response: apiKeyGuard, session: apiKeySession } = await enforceAdminIfApiKey(request);
  if (apiKeyGuard) return apiKeyGuard;

  switch (request.method) {
    case "GET": {
      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user) {
        if (request.headers.get("Authorization")?.startsWith("Bearer ")) {
          const serviceKeyGuard = await requireServiceKey(request);
          if (serviceKeyGuard) return serviceKeyGuard;
        } else {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
      } else if (session.user.role !== "ADMIN") {
        logAdminDenied(session.user ?? null);
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }

      // #1041: pagination is required — no full-list fallback. Search and the
      // provider filter are resolved here too, so the admin table's controls
      // apply across all models rather than the page it happens to hold.
      const paginationResult = parsePaginationParams(url.searchParams);
      if ("response" in paginationResult) return paginationResult.response;
      const { pagination } = paginationResult;

      const search = parseSearchParam(url.searchParams);
      const providerId = url.searchParams.get("providerId")?.trim() || null;

      const where: Prisma.AIModelWhereInput = {};
      if (providerId) where.providerId = providerId;
      // #2275: only the admin catalogue UI (cookie session) sees cloud models while cloud is off.
      // An x-api-key call is an extension acting for a user, even though it runs as ADMIN, and
      // `usable=1` lets an extension forwarding an admin's cookie ask for callable models only.
      const isAdminCatalogue =
        !apiKeySession && session?.user?.role === "ADMIN" && url.searchParams.get("usable") !== "1";
      if (!isAdminCatalogue && !(await areCloudProvidersEnabled())) {
        where.provider = { name: { in: LOCAL_INFERENCE_PROVIDERS } };
      }
      // This optional admin display filter never affects routing or the unfiltered
      // sync lookup. Apply it before count/skip so hidden records leave no gaps.
      const hosted = url.searchParams.get("hostedVllm");
      if (isAdminCatalogue && hosted !== null) {
        let ids: string[];
        try {
          ids = z.array(z.string().refine((id) => id.trim().length > 0)).parse(JSON.parse(hosted));
        } catch {
          return apiError(400, "INVALID_HOSTED_MODELS");
        }

        where.AND = {
          OR: [
            { provider: { name: { not: "vllm" } } },
            // Match the exact served alias used for sync and routing. Free-text search stays case-insensitive.
            { modelId: { in: ids } },
          ],
        };
      }
      if (search) {
        where.OR = [
          { name: { contains: search, mode: "insensitive" } },
          { modelId: { contains: search, mode: "insensitive" } },
        ];
      }

      const [total, models] = await prisma.$transaction([
        prisma.aIModel.count({ where }),
        prisma.aIModel.findMany({
          where,
          include: { provider: true },
          // The registry can contain multiple aliases with the same display name.
          orderBy: [{ name: "asc" }, { id: "asc" }],
          skip: pagination.skip,
          take: pagination.take,
        }),
      ]);
      // #1899: extensions (AI Tutor) read this flag to know Core can serve the
      // model with the deployment's own key, so a student needs no key of their own.
      const withPlatformKey = models.map((model) => ({
        ...model,
        platformKeyAvailable: hasPlatformKey(model.provider.name),
      }));
      // #1453: ADMIN-only, and the browser cache key is method + URL with no
      // session or role component, so a stored body would be served to the next
      // caller on the same profile before the role check above ever runs.
      return withNoStore(paginatedResponse(withPlatformKey, total, pagination));
    }

    case "POST": {
      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user || session.user.role !== "ADMIN") {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      const body = await request.json();
      const result = CreateAIModelSchema.safeParse(body);

      if (!result.success) {
        return validationErrorFromZod(result.error);
      }

      const { maxTokens, contextWindowTokens } = result.data;
      if (maxTokens != null && contextWindowTokens != null && maxTokens > contextWindowTokens) {
        return apiError(400, "Max Request Tokens cannot exceed the context window.");
      }

      if (result.data.supportsParallelTools && !result.data.supportsTools) {
        return apiError(400, "Parallel tool calling requires function calling.");
      }
      if (result.data.supportsTools && result.data.type !== "CHAT") {
        return new Response(
          JSON.stringify({
            error: "Only CHAT models can have supportsTools enabled",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      // Auto routing's tier pool is CHAT-only (loadTierRows in routing/tiers.ts
      // filters `type: "CHAT"`), so a tier set on any other model type would
      // never take effect — reject it up front rather than let it sit unused.
      if (
        result.data.routerTier !== null &&
        result.data.routerTier !== undefined &&
        result.data.type !== "CHAT"
      ) {
        return new Response(
          JSON.stringify({
            error: "Only CHAT models can have an Auto Routing Tier",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      try {
        const model = await prisma.aIModel.create({
          data: result.data,
          include: {
            provider: true,
          },
        });
        invalidateTierModelCache();

        fireAndForget(
          logAuditAction({
            ...getActorContext(session.user),
            ...requestContext,
            actionCode: "AI_MODEL_CREATED",
            category: "AI_CONFIG",
            entityType: "AIModel",
            entityId: model.id,
            entityLabel: model.name,
          }),
        );

        return new Response(JSON.stringify(model), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      } catch (error: any) {
        // Prisma may surface a PostgreSQL check violation without a P-code.
        // Match only our named constraint and keep database details private.
        if (
          String(error.meta?.database_error ?? error.message).includes(
            "ai_models_request_window_check",
          )
        ) {
          return apiError(400, "Max Request Tokens cannot exceed the context window.");
        }
        if (error.code === "P2002") {
          return apiError(409, "MODEL_ID_NOT_UNIQUE");
        }
        if (error.code === "P2003") {
          return apiError(400, "PROVIDER_NOT_FOUND");
        }
        throw error;
      }
    }

    case "PATCH": {
      const idMatch = url.pathname.match(/\/api\/ai-models\/([^/]+)/);
      const modelId = idMatch?.[1];

      if (!modelId) {
        return apiError(400, "MODEL_ID_REQUIRED");
      }

      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user || session.user.role !== "ADMIN") {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      const body = await request.json();
      const result = UpdateAIModelSchema.safeParse(body);

      if (!result.success) {
        return validationErrorFromZod(result.error);
      }

      const existingModel = await prisma.aIModel.findUnique({
        where: { id: modelId },
      });
      if (!existingModel) {
        return new Response("Model not found", { status: 404 });
      }

      // PATCH can change either limit alone. Preserve explicit nulls and let admins
      // deactivate older inconsistent records without first repairing their limits.
      if (result.data.maxTokens !== undefined || result.data.contextWindowTokens !== undefined) {
        const { maxTokens, contextWindowTokens } = {
          ...existingModel,
          ...result.data,
        };
        if (maxTokens != null && contextWindowTokens != null && maxTokens > contextWindowTokens) {
          return apiError(400, "Max Request Tokens cannot exceed the context window.");
        }
      }

      const nextType = result.data.type ?? existingModel.type;
      const nextSupportsTools = result.data.supportsTools ?? existingModel.supportsTools;
      // Validate the effective pair for partial updates, including disabling
      // function calling while parallel calls were previously enabled.
      const nextParallel = result.data.supportsParallelTools ?? existingModel.supportsParallelTools;
      if (nextParallel && !nextSupportsTools) {
        return apiError(400, "Parallel tool calling requires function calling.");
      }
      const nextRouterTier =
        result.data.routerTier !== undefined ? result.data.routerTier : existingModel.routerTier;

      if (nextSupportsTools && nextType !== "CHAT") {
        return new Response(
          JSON.stringify({
            error: "Only CHAT models can have supportsTools enabled",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      if (nextRouterTier !== null && nextType !== "CHAT") {
        return new Response(
          JSON.stringify({
            error: "Only CHAT models can have an Auto Routing Tier",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      try {
        const model = await prisma.aIModel.update({
          where: { id: modelId },
          data: result.data,
          include: {
            provider: true,
          },
        });
        invalidateTierModelCache();

        fireAndForget(
          logAuditAction({
            ...getActorContext(session.user),
            ...requestContext,
            actionCode: "AI_MODEL_UPDATED",
            category: "AI_CONFIG",
            entityType: "AIModel",
            entityId: model.id,
            entityLabel: model.name,
          }),
        );

        return new Response(JSON.stringify(model), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      } catch (error: any) {
        if (error.code === "P2025") {
          return apiError(404, "MODEL_NOT_FOUND");
        }
        // Prisma may surface a PostgreSQL check violation without a P-code.
        // Match only our named constraint and keep database details private.
        if (
          String(error.meta?.database_error ?? error.message).includes(
            "ai_models_request_window_check",
          )
        ) {
          return apiError(400, "Max Request Tokens cannot exceed the context window.");
        }
        if (error.code === "P2002") {
          return apiError(409, "MODEL_ID_NOT_UNIQUE");
        }
        if (error.code === "P2003") {
          return apiError(400, "PROVIDER_NOT_FOUND");
        }
        throw error;
      }
    }

    case "DELETE": {
      const idMatch = url.pathname.match(/\/api\/ai-models\/([^/]+)/);
      const modelId = idMatch?.[1];

      if (!modelId) {
        return apiError(400, "MODEL_ID_REQUIRED");
      }

      const session = apiKeySession ?? (await getRequestSession(request));
      if (!session?.user || session.user.role !== "ADMIN") {
        logAdminDenied(session?.user ?? null);
        return apiError(403, "Forbidden");
      }

      try {
        const model = await prisma.aIModel.delete({
          where: { id: modelId },
        });
        invalidateTierModelCache();

        fireAndForget(
          logAuditAction({
            ...getActorContext(session.user),
            ...requestContext,
            actionCode: "AI_MODEL_DELETED",
            category: "AI_CONFIG",
            entityType: "AIModel",
            entityId: model.id,
            entityLabel: model.name,
          }),
        );

        return new Response(null, { status: 204 });
      } catch (error: any) {
        if (error.code === "P2025") {
          return apiError(404, "MODEL_NOT_FOUND");
        }
        throw error;
      }
    }

    default:
      return apiError(405, "METHOD_NOT_ALLOWED");
  }
}
