// @vitest-environment node
// Coverage for handleAiModelsApiRequest (app/lib/api/ai-models-api.server.ts) — admin CRUD
// over AIModel, mirroring the mocking pattern in users-api-pagination.test.ts.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/auth/guards.server", () => ({
  enforceAdminIfApiKey: vi.fn(async () => ({ response: null, session: null })),
  requireServiceKey: vi.fn(async () => null),
}));

vi.mock("~/lib/logging.server", () => ({
  fireAndForget: vi.fn(),
  logAuditAction: vi.fn(),
  logSecurityEvent: vi.fn(),
}));

vi.mock("~/lib/ai/routing/tiers", () => ({
  invalidateTierModelCache: vi.fn(),
}));

vi.mock("~/lib/prisma.server", () => ({
  default: {
    $transaction: vi.fn(),
    aIModel: {
      count: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

import { auth } from "~/lib/auth/server";
import { enforceAdminIfApiKey, requireServiceKey } from "~/lib/auth/guards.server";
import { cloudProvidersState } from "../helpers/cloud-providers";
import { invalidateTierModelCache } from "~/lib/ai/routing/tiers";
import prisma from "~/lib/prisma.server";
import { handleAiModelsApiRequest } from "~/lib/api/ai-models-api.server";
import type { RouteRequestBody } from "../helpers/route-fixtures";

const MODEL_ROW = {
  id: "model-1",
  modelId: "gpt-4o",
  name: "GPT-4o",
  description: "desc",
  type: "CHAT",
  providerId: "provider-1",
  supportsTools: true,
  provider: { id: "provider-1", name: "openai" },
};

function request(
  method: string,
  path = "/api/ai-models",
  body?: RouteRequestBody,
  headers?: HeadersInit,
) {
  return new Request(`http://core.test${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function body(response: Response) {
  return JSON.parse(await response.text());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  cloudProvidersState.enabled = true;
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "admin-1", role: "ADMIN" },
  } as never);
  vi.mocked(prisma.$transaction).mockResolvedValue([0, []] as never);
});

describe("GET /api/ai-models", () => {
  it("401s an anonymous caller with no bearer token", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25"),
    );
    expect(response.status).toBe(401);
  });

  it("falls through to the service-key guard for a bearer token with no session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    vi.mocked(requireServiceKey).mockResolvedValue(
      new Response(JSON.stringify({ error: "Invalid service key" }), {
        status: 401,
      }) as never,
    );

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25", undefined, {
        Authorization: "Bearer abc",
      }),
    );
    expect(response.status).toBe(401);
    expect(requireServiceKey).toHaveBeenCalled();
  });

  it("allows a bearer token that passes the service-key guard", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    vi.mocked(requireServiceKey).mockResolvedValue(null);
    vi.mocked(prisma.$transaction).mockResolvedValue([1, [MODEL_ROW]] as never);

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25", undefined, {
        Authorization: "Bearer abc",
      }),
    );
    expect(response.status).toBe(200);
  });

  it("403s a non-admin session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25"),
    );
    expect(response.status).toBe(403);
  });

  it("400s when pagination params are missing", async () => {
    const response = await handleAiModelsApiRequest(request("GET", "/api/ai-models"));
    expect(response.status).toBe(400);
  });

  it("returns paginated models filtered by search and providerId", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.mocked(prisma.$transaction).mockResolvedValue([1, [MODEL_ROW]] as never);

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25&search=gpt&providerId=provider-1"),
    );
    expect(response.status).toBe(200);
    const payload = await body(response);
    expect(payload.data).toEqual([{ ...MODEL_ROW, platformKeyAvailable: false }]);
    expect(payload.total).toBe(1);
  });

  // #1899: AI Tutor reads this flag to stop asking students for a key Core holds.
  it("flags models whose provider has a deployment key in Core", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
    vi.stubEnv("COMPLETION_PLATFORM_KEY_FALLBACK", "true");
    const bedrockRow = {
      ...MODEL_ROW,
      id: "model-2",
      provider: { id: "provider-2", name: "bedrock" },
    };
    vi.mocked(prisma.$transaction).mockResolvedValue([2, [MODEL_ROW, bedrockRow]] as never);

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25"),
    );
    const payload = await body(response);
    expect(
      payload.data.map((model: { platformKeyAvailable: boolean }) => model.platformKeyAvailable),
    ).toEqual([true, false]);
    // The flag is a boolean only; the key itself never leaves Core.
    expect(JSON.stringify(payload)).not.toContain("sk-deployment");
  });

  it("flags no model unless the deployment opts in to the completion fallback", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
    vi.stubEnv("COMPLETION_PLATFORM_KEY_FALLBACK", undefined);
    vi.mocked(prisma.$transaction).mockResolvedValue([1, [MODEL_ROW]] as never);

    const response = await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25"),
    );
    const payload = await body(response);
    expect(payload.data[0].platformKeyAvailable).toBe(false);
  });
});

// #2275: with cloud off, only the admin catalogue UI sees cloud models.
describe("GET /api/ai-models cloud filter", () => {
  function whereOfFirstCount() {
    return vi.mocked(prisma.aIModel.count).mock.calls[0]?.[0]?.where;
  }
  const LOCAL_ONLY = { name: { in: expect.arrayContaining(["vllm"]) } };

  // Apply hosting and text search together before pagination, preserving other providers.
  it("restricts only vLLM rows to the supplied live inventory", async () => {
    await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25&search=qwen&hostedVllm=%5B%22qwen4%22%5D"),
    );
    expect(whereOfFirstCount()).toMatchObject({
      OR: expect.any(Array),
      AND: {
        OR: [
          { provider: { name: { not: "vllm" } } },
          { modelId: { in: ["qwen4"], mode: "insensitive" } },
        ],
      },
    });
  });

  it("keeps the full catalogue for an admin cookie session", async () => {
    cloudProvidersState.enabled = false;
    await handleAiModelsApiRequest(request("GET", "/api/ai-models?page=1&pageSize=25"));
    expect(whereOfFirstCount()?.provider).toBeUndefined();
  });

  it("filters to local providers for an x-api-key call even though it runs as ADMIN", async () => {
    cloudProvidersState.enabled = false;
    vi.mocked(enforceAdminIfApiKey).mockResolvedValueOnce({
      response: null,
      session: { user: { id: "admin-1", role: "ADMIN" } },
    } as never);
    await handleAiModelsApiRequest(request("GET", "/api/ai-models?page=1&pageSize=25"));
    expect(whereOfFirstCount()?.provider).toEqual(LOCAL_ONLY);
  });

  it("filters to local providers for a service-key call", async () => {
    cloudProvidersState.enabled = false;
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    await handleAiModelsApiRequest(
      request("GET", "/api/ai-models?page=1&pageSize=25", undefined, {
        Authorization: "Bearer abc",
      }),
    );
    expect(whereOfFirstCount()?.provider).toEqual(LOCAL_ONLY);
  });

  it("filters an admin cookie session that asks for usable models only", async () => {
    cloudProvidersState.enabled = false;
    await handleAiModelsApiRequest(request("GET", "/api/ai-models?page=1&pageSize=25&usable=1"));
    expect(whereOfFirstCount()?.provider).toEqual(LOCAL_ONLY);
  });

  it("does not filter an x-api-key call while cloud is on", async () => {
    vi.mocked(enforceAdminIfApiKey).mockResolvedValueOnce({
      response: null,
      session: { user: { id: "admin-1", role: "ADMIN" } },
    } as never);
    await handleAiModelsApiRequest(request("GET", "/api/ai-models?page=1&pageSize=25"));
    expect(whereOfFirstCount()?.provider).toBeUndefined();
  });
});

describe("POST /api/ai-models", () => {
  // Direct API clients must obey the editor's parallel calling dependency.
  it("rejects parallel calls without function calling", async () => {
    const response = await handleAiModelsApiRequest(
      request("POST", "/api/ai-models", {
        ...validBody,
        supportsParallelTools: true,
      }),
    );
    expect(response.status).toBe(400);
    expect(prisma.aIModel.create).not.toHaveBeenCalled();
  });

  const validBody = {
    modelId: "gpt-4o",
    name: "GPT-4o",
    description: "desc",
    type: "CHAT",
    providerId: "provider-1",
  };

  it("403s a non-admin session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);

    const response = await handleAiModelsApiRequest(request("POST", "/api/ai-models", validBody));
    expect(response.status).toBe(403);
  });

  it("422s an invalid body", async () => {
    const response = await handleAiModelsApiRequest(
      request("POST", "/api/ai-models", { name: "" }),
    );
    expect(response.status).toBe(422);
  });

  it("400s when supportsTools is set on a non-CHAT model", async () => {
    const response = await handleAiModelsApiRequest(
      request("POST", "/api/ai-models", {
        ...validBody,
        type: "EMBEDDING",
        supportsTools: true,
      }),
    );
    expect(response.status).toBe(400);
  });

  it("400s when routerTier is set on a non-CHAT model", async () => {
    const response = await handleAiModelsApiRequest(
      request("POST", "/api/ai-models", {
        ...validBody,
        type: "EMBEDDING",
        routerTier: "TIER_1",
      }),
    );
    expect(response.status).toBe(400);
  });

  it("allows a null routerTier on a non-CHAT model", async () => {
    vi.mocked(prisma.aIModel.create).mockResolvedValue(MODEL_ROW as never);

    const response = await handleAiModelsApiRequest(
      request("POST", "/api/ai-models", {
        ...validBody,
        type: "EMBEDDING",
        routerTier: null,
      }),
    );
    expect(response.status).toBe(201);
  });

  it("creates the model, invalidates the tier cache, and returns 201", async () => {
    vi.mocked(prisma.aIModel.create).mockResolvedValue(MODEL_ROW as never);

    const response = await handleAiModelsApiRequest(request("POST", "/api/ai-models", validBody));
    expect(response.status).toBe(201);
    expect(await body(response)).toEqual(MODEL_ROW);
    expect(invalidateTierModelCache).toHaveBeenCalled();
  });

  it("409s a duplicate modelId (P2002)", async () => {
    vi.mocked(prisma.aIModel.create).mockRejectedValue({ code: "P2002" });

    const response = await handleAiModelsApiRequest(request("POST", "/api/ai-models", validBody));
    expect(response.status).toBe(409);
  });

  it("400s an unknown provider (P2003)", async () => {
    vi.mocked(prisma.aIModel.create).mockRejectedValue({ code: "P2003" });

    const response = await handleAiModelsApiRequest(request("POST", "/api/ai-models", validBody));
    expect(response.status).toBe(400);
  });

  it("rethrows unexpected create errors", async () => {
    vi.mocked(prisma.aIModel.create).mockRejectedValue(new Error("db exploded"));

    await expect(
      handleAiModelsApiRequest(request("POST", "/api/ai-models", validBody)),
    ).rejects.toThrow("db exploded");
  });
});

describe("PATCH /api/ai-models/:id", () => {
  it("checks the saved parallel flag when disabling function calling", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue({
      type: "CHAT",
      supportsTools: true,
      supportsParallelTools: true,
      routerTier: null,
    } as never);
    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/m", { supportsTools: false }),
    );
    expect(response.status).toBe(400);
    expect(prisma.aIModel.update).not.toHaveBeenCalled();
  });

  const patchBody = { name: "Renamed" };

  it("400s without a model id in the path", async () => {
    const response = await handleAiModelsApiRequest(request("PATCH", "/api/ai-models/", patchBody));
    expect(response.status).toBe(400);
  });

  it("403s a non-admin session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", patchBody),
    );
    expect(response.status).toBe(403);
  });

  it("422s an invalid body", async () => {
    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", { type: "NOT_A_TYPE" }),
    );
    expect(response.status).toBe(422);
  });

  it("404s when the model does not exist", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(null as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/missing", patchBody),
    );
    expect(response.status).toBe(404);
  });

  it("400s when the update would enable supportsTools on a non-CHAT model", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue({
      ...MODEL_ROW,
      type: "EMBEDDING",
      supportsTools: false,
    } as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", { supportsTools: true }),
    );
    expect(response.status).toBe(400);
  });

  it("400s when the update would set a routerTier on a non-CHAT model", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue({
      ...MODEL_ROW,
      type: "EMBEDDING",
      supportsTools: false,
      routerTier: null,
    } as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", { routerTier: "TIER_1" }),
    );
    expect(response.status).toBe(400);
  });

  it("400s when a non-CHAT model already has a stored routerTier and the type is left unchanged", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue({
      ...MODEL_ROW,
      type: "EMBEDDING",
      supportsTools: false,
      routerTier: "TIER_1",
    } as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", { name: "Renamed" }),
    );
    expect(response.status).toBe(400);
  });

  it("allows clearing routerTier on a non-CHAT model", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue({
      ...MODEL_ROW,
      type: "EMBEDDING",
      supportsTools: false,
      routerTier: "TIER_1",
    } as never);
    vi.mocked(prisma.aIModel.update).mockResolvedValue({
      ...MODEL_ROW,
      type: "EMBEDDING",
      supportsTools: false,
      routerTier: null,
    } as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", { routerTier: null }),
    );
    expect(response.status).toBe(200);
  });

  it("updates the model, invalidates the tier cache, and returns 200", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(MODEL_ROW as never);
    vi.mocked(prisma.aIModel.update).mockResolvedValue({
      ...MODEL_ROW,
      name: "Renamed",
    } as never);

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", patchBody),
    );
    expect(response.status).toBe(200);
    expect((await body(response)).name).toBe("Renamed");
    expect(invalidateTierModelCache).toHaveBeenCalled();
  });

  // Concurrent edits can invalidate the pair after the handler has read the row.
  it("returns a validation error for a database window violation without a Prisma code", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(MODEL_ROW as never);
    vi.mocked(prisma.aIModel.update).mockRejectedValueOnce(
      new Error('violates check constraint "ai_models_request_window_check"'),
    );
    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", { maxTokens: 1 }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Max Request Tokens");
  });

  it("404s when the row disappears mid-update (P2025)", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(MODEL_ROW as never);
    vi.mocked(prisma.aIModel.update).mockRejectedValue({ code: "P2025" });

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", patchBody),
    );
    expect(response.status).toBe(404);
  });

  it("409s a duplicate modelId on update (P2002)", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(MODEL_ROW as never);
    vi.mocked(prisma.aIModel.update).mockRejectedValue({ code: "P2002" });

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", patchBody),
    );
    expect(response.status).toBe(409);
  });

  it("400s an unknown provider on update (P2003)", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(MODEL_ROW as never);
    vi.mocked(prisma.aIModel.update).mockRejectedValue({ code: "P2003" });

    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", patchBody),
    );
    expect(response.status).toBe(400);
  });

  it("rethrows unexpected update errors", async () => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue(MODEL_ROW as never);
    vi.mocked(prisma.aIModel.update).mockRejectedValue(new Error("db exploded"));

    await expect(
      handleAiModelsApiRequest(request("PATCH", "/api/ai-models/model-1", patchBody)),
    ).rejects.toThrow("db exploded");
  });
});

describe("DELETE /api/ai-models/:id", () => {
  it("400s without a model id in the path", async () => {
    const response = await handleAiModelsApiRequest(request("DELETE", "/api/ai-models/"));
    expect(response.status).toBe(400);
  });

  it("403s a non-admin session", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "u1", role: "STUDENT" },
    } as never);

    const response = await handleAiModelsApiRequest(request("DELETE", "/api/ai-models/model-1"));
    expect(response.status).toBe(403);
  });

  it("deletes the model, invalidates the tier cache, and returns 204", async () => {
    vi.mocked(prisma.aIModel.delete).mockResolvedValue(MODEL_ROW as never);

    const response = await handleAiModelsApiRequest(request("DELETE", "/api/ai-models/model-1"));
    expect(response.status).toBe(204);
    expect(invalidateTierModelCache).toHaveBeenCalled();
  });

  it("404s when the model no longer exists (P2025)", async () => {
    vi.mocked(prisma.aIModel.delete).mockRejectedValue({ code: "P2025" });

    const response = await handleAiModelsApiRequest(request("DELETE", "/api/ai-models/model-1"));
    expect(response.status).toBe(404);
  });

  it("rethrows unexpected delete errors", async () => {
    vi.mocked(prisma.aIModel.delete).mockRejectedValue(new Error("db exploded"));

    await expect(
      handleAiModelsApiRequest(request("DELETE", "/api/ai-models/model-1")),
    ).rejects.toThrow("db exploded");
  });
});

describe("unsupported method", () => {
  it("405s", async () => {
    const response = await handleAiModelsApiRequest(request("PUT", "/api/ai-models"));
    expect(response.status).toBe(405);
  });
});

// A partial update must respect the other value already stored in the registry.
it.each([{ maxTokens: 1025 }, { contextWindowTokens: 511 }])(
  "rejects a request limit above the effective context window %j",
  async (patch) => {
    vi.mocked(prisma.aIModel.findUnique).mockResolvedValue({
      type: "CHAT",
      routerTier: null,
      maxTokens: 512,
      contextWindowTokens: 1024,
    } as never);
    const response = await handleAiModelsApiRequest(
      request("PATCH", "/api/ai-models/model-1", patch),
    );
    expect(response.status).toBe(400);
    expect(prisma.aIModel.update).not.toHaveBeenCalled();
  },
);
