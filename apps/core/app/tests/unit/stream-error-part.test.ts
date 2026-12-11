// @vitest-environment node
// #2260: a model stream that throws becomes an in-band error part, except on a client abort.
import type { LanguageModelV1CallOptions, LanguageModelV1StreamPart } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { describe, expect, it } from "vitest";
import { streamErrorPartMiddleware } from "~/lib/ai/stream-error-part";

const token: LanguageModelV1StreamPart = { type: "text-delta", textDelta: "a" };

async function run(abortSignal?: AbortSignal) {
  const failure = new TypeError("terminated");
  const model = new MockLanguageModelV1({
    doStream: async () => ({
      stream: new ReadableStream<LanguageModelV1StreamPart>({
        start(controller) {
          controller.enqueue(token);
          setTimeout(() => controller.error(failure), 5);
        },
      }),
      rawCall: { rawPrompt: null, rawSettings: {} },
    }),
  });
  const params = { abortSignal } as LanguageModelV1CallOptions;
  const { stream } = await streamErrorPartMiddleware.wrapStream!({
    doStream: () => model.doStream(params),
    doGenerate: () => model.doGenerate(params),
    params,
    model,
  });
  const parts: LanguageModelV1StreamPart[] = [];
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return { parts, failure, thrown: undefined };
      parts.push(value);
    }
  } catch (thrown) {
    return { parts, failure, thrown };
  }
}

describe("streamErrorPartMiddleware (#2260)", () => {
  it("turns a mid-stream throw into an error part and closes the stream", async () => {
    const { parts, failure, thrown } = await run();
    expect(thrown).toBeUndefined();
    expect(parts).toEqual([token, { type: "error", error: failure }]);
  });

  it("still errors the stream when the request was aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { failure, thrown } = await run(controller.signal);
    expect(thrown).toBe(failure);
  });
});
