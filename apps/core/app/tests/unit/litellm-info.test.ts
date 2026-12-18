// Exercise the metadata boundary without contacting a live proxy or sending a real key.
import { expect, it, afterEach, vi } from "vitest";
import {
  commonCapabilities,
  deploymentMode,
  parseModelInfo,
  readModelInfo,
} from "~/lib/ai/litellm-info.server";
import { buildVllmModelCreatePayload, reconcileVllmModels } from "~/lib/ai/local-model-sync";
import { CreateAIModelSchema, UpdateAIModelSchema } from "~/lib/ai/schemas";
import type { AIModel } from "~/types/ai";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const model_info = {
  supports_function_calling: true,
  supports_parallel_function_calling: true,
  supports_vision: true,
  supports_response_schema: true,
  supports_reasoning: true,
  max_input_tokens: 262144,
  max_tokens: 2048,
  supports_audio_input: false,
};
const row = { model_name: "qwen4-35b-a3b", model_info, litellm_params: { api_key: "private" } };
const expected = {
  supportsTools: true,
  supportsParallelTools: true,
  supportsImages: true,
  supportsStructuredOutput: true,
  supportsReasoning: true,
  contextWindowTokens: 262144,
  supportsAudioInput: false,
};

// A proxy can route one public alias to multiple underlying deployments.
it("rejects ambiguous types and unsupported parallel tool claims", () => {
  expect(deploymentMode([{ mode: "chat" }, { mode: "embedding" }])).toBe("conflict");
  expect(deploymentMode([{ mode: "chat" }, {}])).toBe("conflict");
  expect(deploymentMode([{ mode: "chat" }, { mode: "chat" }])).toBe("chat");
  expect(commonCapabilities([{ supportsParallelTools: true }])).toEqual({});
  expect(commonCapabilities([{ supportsTools: false, supportsParallelTools: true }])).toEqual({
    supportsTools: false,
    supportsParallelTools: false,
  });
});

it("keeps only seven known fields and uses the least capable deployment", () => {
  const grouped = parseModelInfo({ data: [row, row, { ...row, model_name: "other" }] });
  const rows = grouped.get(row.model_name)!;
  expect(rows).toEqual([expected, expected]);
  expect(
    commonCapabilities([...rows, { ...expected, contextWindowTokens: 8192, supportsTools: false }]),
  ).toEqual({
    ...expected,
    contextWindowTokens: 8192,
    supportsTools: false,
    supportsParallelTools: false,
  });
  expect(commonCapabilities([...rows, {}])).toEqual({ supportsAudioInput: false });
});

it("never guesses input capacity from output tokens or treats strings as booleans", () => {
  const rows = parseModelInfo({
    data: [
      {
        model_name: "m",
        model_info: { max_tokens: 999, max_input_tokens: -1, supports_vision: "false" },
      },
    ],
  });
  expect(rows.get("m")).toEqual([{}]);
});

it("uses trusted endpoints without following redirects and tolerates denied access", async () => {
  vi.stubEnv("VLLM_BASE_URL", "http://localhost:8001");
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ data: [row] }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const info = await readModelInfo("http://localhost:8001/v1", "test");
  expect(request).toHaveBeenLastCalledWith(
    "http://localhost:8001/v1/model/info",
    expect.objectContaining({ redirect: "error" }),
  );
  expect(info.get(row.model_name)).toEqual([expected]);
  expect((await readModelInfo("http://localhost:8001", "test")).size).toBe(0);
});

it("persists explicit false on create and patches only reported metadata on a partial audit", async () => {
  const caps = {
    ...expected,
    type: "CHAT" as const,
    supportsStreaming: true,
    supportsVideoInput: true,
  };
  const payload = buildVllmModelCreatePayload({ id: row.model_name, capabilities: caps });
  expect(CreateAIModelSchema.parse({ ...payload, providerId: "p" })).toMatchObject(expected);
  const patch = vi.fn(),
    create = vi.fn();
  const existing = {
    id: "1",
    modelId: row.model_name,
    type: "CHAT",
    providerId: "p",
    maxTokens: 512,
  } as AIModel;
  await reconcileVllmModels(
    [existing],
    "p",
    [
      { id: row.model_name, metadata: expected },
      { id: "unknown", metadata: expected },
    ],
    create,
    patch,
  );
  expect(create).not.toHaveBeenCalled();
  expect(patch).toHaveBeenCalledExactlyOnceWith("1", expected);
  expect(UpdateAIModelSchema.parse(patch.mock.calls[0][1])).toEqual(expected);
});
