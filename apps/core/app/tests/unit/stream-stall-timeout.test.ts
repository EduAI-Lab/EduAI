// @vitest-environment node
// #2259: the stall timer runs between chunks (and from the start of later steps); 0 turns it off.
import type {
  LanguageModelV1CallOptions,
  LanguageModelV1Middleware,
  LanguageModelV1StreamPart,
} from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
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

async function run(
  timeoutMs: number,
  steps: Step[],
  middleware: LanguageModelV1Middleware = streamStallTimeoutMiddleware(timeoutMs),
  model = scriptedModel(steps),
): Promise<LanguageModelV1StreamPart[]> {
  const params = {} as LanguageModelV1CallOptions;
  const { stream } = await middleware.wrapStream!({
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

  it("times the first chunk of a later step in the same turn", async () => {
    const middleware = streamStallTimeoutMiddleware(30);
    const first = await run(30, [{ delayMs: 0, part: token("a") }, { delayMs: 0 }], middleware);
    expect(first).toEqual([token("a")]);

    const second = await run(30, [{ delayMs: 10_000, part: token("b") }], middleware);
    expect(second).toMatchObject([{ type: "error", error: { name: "TimeoutError" } }]);
  });

  it("reports the stall and ends later steps without calling the model", async () => {
    const onStall = vi.fn();
    const middleware = streamStallTimeoutMiddleware(30, onStall);
    await run(30, [{ delayMs: 0, part: token("a") }, { delayMs: 10_000 }], middleware);
    expect(onStall).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));

    const model = scriptedModel([{ delayMs: 0, part: token("b") }, { delayMs: 0 }]);
    const doStream = vi.spyOn(model, "doStream");
    const next = await run(30, [], middleware, model);
    expect(doStream).not.toHaveBeenCalled();
    expect(next).toMatchObject([{ type: "finish", finishReason: "error" }]);
    expect(onStall).toHaveBeenCalledTimes(1);
  });
});
