// @vitest-environment node
// #2259: the stall timer runs between chunks (and from the start of later steps); 0 turns it off.
// #2270: a separate deadline covers the wait for the first chunk.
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
    const middleware = streamStallTimeoutMiddleware(30, 0, onStall);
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

/** A model that sends nothing: the body (or with `noHeaders`, the call) ends only on abort. */
function silentModel(noHeaders = false) {
  const seen = { upstream: undefined as AbortSignal | undefined };
  const model = new MockLanguageModelV1({
    doStream: ({ abortSignal }) => {
      seen.upstream = abortSignal;
      if (noHeaders) {
        return new Promise((_, reject) => {
          abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
        });
      }
      return Promise.resolve({
        stream: new ReadableStream<LanguageModelV1StreamPart>({
          start(controller) {
            abortSignal?.addEventListener("abort", () => controller.error(abortSignal.reason));
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      });
    },
  });
  return { model, seen };
}

const timeoutPart = expect.objectContaining({
  type: "error",
  error: expect.objectContaining({ name: "TimeoutError" }),
});

describe("streamStallTimeoutMiddleware first-chunk deadline (#2270)", () => {
  it("errors in-band and aborts upstream when the first chunk never arrives", async () => {
    const { model, seen } = silentModel();
    expect(await run(1_000, [], streamStallTimeoutMiddleware(1_000, 40), model)).toEqual([
      timeoutPart,
    ]);
    expect(seen.upstream?.aborted).toBe(true);
  });

  it("errors in-band when the response headers never arrive", async () => {
    const { model, seen } = silentModel(true);
    expect(await run(1_000, [], streamStallTimeoutMiddleware(1_000, 40), model)).toEqual([
      timeoutPart,
    ]);
    expect(seen.upstream?.aborted).toBe(true);
  });

  it("streams normally when the first chunk arrives just before the deadline", async () => {
    const parts = await run(
      1_000,
      [
        { delayMs: 60, part: token("a") },
        { delayMs: 50, part: token("b") },
        { delayMs: 50, part: token("c") },
        { delayMs: 0 },
      ],
      streamStallTimeoutMiddleware(1_000, 90),
    );
    expect(parts).toEqual([token("a"), token("b"), token("c")]);
  });

  it("still applies the stall timer after the first chunk", async () => {
    const parts = await run(
      30,
      [{ delayMs: 20, part: token("a") }, { delayMs: 10_000 }],
      streamStallTimeoutMiddleware(30, 1_000),
    );
    expect(parts[0]).toEqual(token("a"));
    expect(parts[1]).toMatchObject({
      type: "error",
      error: { message: expect.stringMatching(/stalled/) },
    });
  });

  it("reports a first-chunk timeout as a stall that ends the turn", async () => {
    const onStall = vi.fn();
    const middleware = streamStallTimeoutMiddleware(1_000, 40, onStall);
    expect(await run(1_000, [], middleware, silentModel().model)).toEqual([timeoutPart]);
    expect(onStall).toHaveBeenCalledTimes(1);
    expect(await run(1_000, [], middleware)).toMatchObject([
      { type: "finish", finishReason: "error" },
    ]);
  });

  it("is off when the first-chunk timeout is 0", async () => {
    expect(
      await run(
        1_000,
        [{ delayMs: 60, part: token("a") }, { delayMs: 0 }],
        streamStallTimeoutMiddleware(1_000, 0),
      ),
    ).toEqual([token("a")]);
  });
});
