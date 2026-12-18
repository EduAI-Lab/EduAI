// Shared model IDs must reflect all reporting replicas before sync changes a row.
import { afterEach, expect, it, vi } from "vitest";
import { auditInventory } from "~/lib/ai/audit-vllm.server";
import { checkModel } from "../../../scripts/lib/capability-check.mjs";

vi.mock("../../../scripts/lib/capability-check.mjs", () => ({
  checkModel: vi.fn(),
}));
vi.mock("~/lib/ai/routing/fleet/registry", () => ({
  getAllFleetServers: () => ["a", "b"].map((id) => ({ id, baseUrl: "http://" + id })),
}));
vi.mock("~/lib/ai/vllm-url.server", () => ({
  resolveAllowedVllmBaseUrl: (raw: string) => raw,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("requires evidence for each replica and keeps disabled video separate from unknown", async () => {
  vi.stubEnv("VLLM_API_KEY", "test");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => Response.json({ data: [] })),
  );
  const inventory = {
    ok: true as const,
    baseUrl: "http://a",
    models: [{ id: "shared", owned_by: undefined, created: undefined }],
    servers: ["a", "b"].map((serverId) => ({
      serverId,
      models: ["shared"],
      error: undefined,
    })),
  };
  const chat = {
    review: false,
    type: "CHAT" as const,
    streaming: true,
    image: true,
    video: true,
  };
  vi.mocked(checkModel)
    .mockResolvedValueOnce(chat)
    .mockResolvedValueOnce({ ...chat, video: false });
  expect(await auditInventory(inventory)).toMatchObject([
    {
      capabilities: {
        type: "CHAT",
        supportsVideoInput: false,
        supportsImages: true,
        supportsStreaming: true,
      },
    },
  ]);
  vi.mocked(checkModel).mockResolvedValueOnce(chat).mockResolvedValueOnce({ review: true });
  expect(await auditInventory(inventory)).toEqual(inventory.models);
});

// A positive proxy flag cannot override a rejected image or stand in for
// a missing probe result when video or streaming verification fails.
it.each([false, null])(
  "keeps vision conservative after an incomplete audit (%s)",
  async (image) => {
    vi.stubEnv("VLLM_API_KEY", "test");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        Response.json({
          data: [
            {
              model_name: "shared",
              model_info: { supports_vision: true, supports_reasoning: true },
            },
          ],
        }),
      ),
    );
    vi.mocked(checkModel).mockResolvedValue({
      type: "CHAT",
      streaming: true,
      image,
      video: null,
      review: true,
    });
    const result = await auditInventory({
      ok: true,
      baseUrl: "http://a",
      models: [{ id: "shared", owned_by: undefined, created: undefined }],
      servers: ["a", "b"].map((serverId) => ({ serverId, models: ["shared"], error: undefined })),
    });
    expect(result[0]).not.toHaveProperty("capabilities");
    expect(result[0]).toHaveProperty("metadata.supportsReasoning", true);
    if (image === false) expect(result[0]).toHaveProperty("metadata.supportsImages", false);
    else expect(result[0]).not.toHaveProperty("metadata.supportsImages");
  },
);

// An unavailable host can hold a second copy of any advertised model.
it("returns discovery only when a replica is unavailable", async () => {
  vi.stubEnv("VLLM_API_KEY", "test");
  vi.stubGlobal("fetch", vi.fn());
  const models = [{ id: "shared", owned_by: undefined, created: undefined }];
  expect(
    await auditInventory({
      ok: true,
      baseUrl: "http://a",
      models,
      servers: [
        { serverId: "a", models: ["shared"], error: undefined },
        { serverId: "b", models: [], error: "offline" },
      ],
    }),
  ).toEqual(models);
  expect(fetch).not.toHaveBeenCalled();
  expect(checkModel).not.toHaveBeenCalled();
});

it("uses a new local embedding alias only after its mode and vector probe agree", async () => {
  vi.stubEnv("VLLM_API_KEY", "test");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () =>
      Response.json({
        data: [{ model_name: "private", model_info: { mode: "embedding" } }],
      }),
    ),
  );
  vi.mocked(checkModel).mockResolvedValueOnce({
    type: "EMBEDDING",
    streaming: false,
    review: false,
  });
  const result = await auditInventory({
    ok: true,
    baseUrl: "http://a",
    models: [{ id: "private", owned_by: undefined, created: undefined }],
    servers: [
      { serverId: "a", models: ["private"], error: undefined },
      { serverId: "b", models: [], error: undefined },
    ],
  });
  expect(checkModel).toHaveBeenCalledWith("http://a", "test", "private", undefined, "embedding");
  expect(result).toMatchObject([{ capabilities: { type: "EMBEDDING", supportsStreaming: false } }]);
});
