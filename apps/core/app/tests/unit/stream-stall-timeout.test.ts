// @vitest-environment node
// #2259: the stall timer runs between chunks only, and 0 turns it off.
import type { LanguageModelV1CallOptions, LanguageModelV1StreamPart } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { describe, expect, it } from "vitest";
import { streamStallTimeoutMiddleware } from "~/lib/ai/stream-stall-timeout";

type Step = { delayMs: number; part?: LanguageModelV1StreamPart };

/** A stream that emits each part after its delay, then hangs unless aborted. */
function scriptedModel(steps: Step[]) {
  return new MockLanguageModelV1({
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream<LanguageModelV1StreamPart>({
        async start(controller) {
          abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason));
          for (const step of steps) {
            await new Promise((resolve) => setTimeout(resolve, step.delayMs));
            if (abortSignal?.aborted) return;
            if (step.part) controller.enqueue(step.part);
            else controller.close();
          }
        },
      }),
      rawCall: { rawPrompt: null, rawSettings: {} },
    }),
  });
}

async function run(timeoutMs: number, steps: Step[]): Promise<LanguageModelV1StreamPart[]> {
  const model = scriptedModel(steps);
  const params = {} as LanguageModelV1CallOptions;
  const { stream } = await streamStallTimeoutMiddleware(timeoutMs).wrapStream!({
    doStream: () => model.doStream(params),
    doGenerate: () => model.doGenerate(params),
    params,
    model,
  });
  const parts: LanguageModelV1StreamPart[] = [];
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
}

const token = (textDelta: string): LanguageModelV1StreamPart => ({ type: "text-delta", textDelta });

describe("streamStallTimeoutMiddleware (#2259)", () => {
  it("errors in-band when the gap after a chunk exceeds the timeout", async () => {
    const parts = await run(30, [{ delayMs: 0, part: token("a") }, { delayMs: 10_000 }]);
    expect(parts[0]).toEqual(token("a"));
    expect(parts[1]).toMatchObject({ type: "error", error: { name: "TimeoutError" } });
  });

  it("does not time the wait for the first chunk", async () => {
    const parts = await run(30, [
      { delayMs: 80, part: token("a") },
      { delayMs: 5, part: token("b") },
      { delayMs: 5 },
    ]);
    expect(parts).toEqual([token("a"), token("b")]);
  });

  it("is off when the timeout is 0", async () => {
    const parts = await run(0, [
      { delayMs: 0, part: token("a") },
      { delayMs: 60, part: token("b") },
      { delayMs: 0 },
    ]);
    expect(parts).toEqual([token("a"), token("b")]);
  });
});
