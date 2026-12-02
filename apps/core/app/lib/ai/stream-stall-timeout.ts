/**
 * Ends a model stream that goes quiet mid-reply (#2259): aborts the upstream call and
 * emits an in-band `error` part, so the normal chat error path runs.
 */
import type { LanguageModelV1Middleware, LanguageModelV1StreamPart } from "ai";
import { parseEnvInt } from "~/lib/auth/rate-limit.server";

/** Longest gap allowed between two model stream chunks (0 = no limit). */
export function aiStreamStallTimeoutMs(): number {
  return parseEnvInt(process.env.AI_STREAM_STALL_TIMEOUT_MS, 60_000);
}

/** Named `TimeoutError` so provider-error mapping reports `PROVIDER_TIMEOUT`. */
export class StreamStallTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Model stream stalled: no chunk for ${timeoutMs} ms`);
    this.name = "TimeoutError";
  }
}

/**
 * One instance per turn: only the first step's first chunk is untimed. ai 4.3 can start another
 * step after a stall, so `onStall` aborts the turn and later steps end without a model call.
 */
export function streamStallTimeoutMiddleware(
  timeoutMs: number,
  onStall?: (error: StreamStallTimeoutError) => void,
): LanguageModelV1Middleware {
  let calls = 0;
  let stall: StreamStallTimeoutError | undefined;
  return {
    wrapStream: async ({ doStream, model, params }) => {
      if (!(timeoutMs > 0)) return doStream();
      if (stall) {
        return {
          stream: new ReadableStream<LanguageModelV1StreamPart>({
            start(controller) {
              controller.enqueue({
                type: "finish",
                finishReason: "error",
                usage: { promptTokens: 0, completionTokens: 0 },
              });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      }
      let started = calls++ > 0;
      const upstream = new AbortController();
      const abortSignal = params.abortSignal
        ? AbortSignal.any([params.abortSignal, upstream.signal])
        : upstream.signal;
      const result = await model.doStream({ ...params, abortSignal });
      const reader = result.stream.getReader();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        async pull(controller) {
          const next = reader.read();
          const stalled = started
            ? new Promise<"stalled">((resolve) => {
                timer = setTimeout(() => resolve("stalled"), timeoutMs);
              })
            : null;
          try {
            const outcome = stalled ? await Promise.race([next, stalled]) : await next;
            if (outcome === "stalled") {
              const error = new StreamStallTimeoutError(timeoutMs);
              stall = error;
              next.catch(() => {});
              upstream.abort(error);
              void reader.cancel(error).catch(() => {});
              controller.enqueue({ type: "error", error });
              controller.close();
              onStall?.(error);
              return;
            }
            if (outcome.done) {
              controller.close();
              return;
            }
            started = true;
            controller.enqueue(outcome.value);
          } catch (error) {
            controller.error(error);
          } finally {
            clearTimeout(timer);
          }
        },
        async cancel(reason) {
          clearTimeout(timer);
          await reader.cancel(reason);
        },
      });
      return { ...result, stream };
    },
  };
}
