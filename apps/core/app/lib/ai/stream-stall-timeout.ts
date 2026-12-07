/**
 * Ends a model stream that never starts (#2270) or goes quiet mid-reply (#2259): aborts
 * the upstream call and emits an in-band `error` part, so the normal chat error path runs.
 */
import type { LanguageModelV1Middleware, LanguageModelV1StreamPart } from "ai";
import { parseEnvInt } from "~/lib/auth/rate-limit.server";

/** Longest gap allowed between two model stream chunks (0 = no limit). */
export function aiStreamStallTimeoutMs(): number {
  return parseEnvInt(process.env.AI_STREAM_STALL_TIMEOUT_MS, 60_000);
}

/** Longest wait for the first chunk, covering vLLM queueing, prefill and Ollama model loads (0 = no limit). */
export function aiStreamFirstTokenTimeoutMs(): number {
  return parseEnvInt(process.env.AI_STREAM_FIRST_TOKEN_TIMEOUT_MS, 120_000);
}

/** Named `TimeoutError` so provider-error mapping reports `PROVIDER_TIMEOUT`. */
export class StreamStallTimeoutError extends Error {
  constructor(timeoutMs: number, firstChunk = false) {
    super(
      firstChunk
        ? `Model stream never started: no first chunk within ${timeoutMs} ms`
        : `Model stream stalled: no chunk for ${timeoutMs} ms`,
    );
    this.name = "TimeoutError";
  }
}

/**
 * One instance per turn. The first step's first chunk is timed by `firstChunkMs`; every later gap,
 * including a later step's first chunk, by `timeoutMs`. ai 4.3 can start another step after a
 * stall, so `onStall` aborts the turn and later steps end without a model call.
 */
export function streamStallTimeoutMiddleware(
  timeoutMs: number,
  firstChunkMs = 0,
  onStall?: (error: StreamStallTimeoutError) => void,
): LanguageModelV1Middleware {
  let calls = 0;
  let stall: StreamStallTimeoutError | undefined;
  return {
    wrapStream: async ({ doStream, model, params }) => {
      if (!(timeoutMs > 0) && !(firstChunkMs > 0)) return doStream();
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
      let firstTimer: ReturnType<typeof setTimeout> | undefined;
      // One deadline from the call until the first chunk, headers included.
      const firstChunkDeadline =
        !started && firstChunkMs > 0
          ? new Promise<StreamStallTimeoutError>((resolve) => {
              firstTimer = setTimeout(
                () => resolve(new StreamStallTimeoutError(firstChunkMs, true)),
                firstChunkMs,
              );
            })
          : null;
      const fail = (error: StreamStallTimeoutError, pending: Promise<unknown>) => {
        clearTimeout(firstTimer);
        pending.catch(() => {});
        stall = error;
        upstream.abort(error);
      };

      const call = Promise.resolve(model.doStream({ ...params, abortSignal }));
      let result: Awaited<typeof call>;
      try {
        const opened = firstChunkDeadline
          ? await Promise.race([call, firstChunkDeadline])
          : await call;
        if (opened instanceof StreamStallTimeoutError) {
          fail(opened, call);
          const stream = new ReadableStream<LanguageModelV1StreamPart>({
            start(controller) {
              controller.enqueue({ type: "error", error: opened });
              controller.close();
              onStall?.(opened);
            },
          });
          return { stream, rawCall: { rawPrompt: null, rawSettings: {} } };
        }
        result = opened;
      } catch (error) {
        clearTimeout(firstTimer);
        throw error;
      }

      const reader = result.stream.getReader();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        async pull(controller) {
          const next = reader.read();
          const deadline = !started
            ? firstChunkDeadline
            : timeoutMs > 0
              ? new Promise<StreamStallTimeoutError>((resolve) => {
                  timer = setTimeout(
                    () => resolve(new StreamStallTimeoutError(timeoutMs)),
                    timeoutMs,
                  );
                })
              : null;
          try {
            const outcome = deadline ? await Promise.race([next, deadline]) : await next;
            if (outcome instanceof StreamStallTimeoutError) {
              fail(outcome, next);
              void reader.cancel(outcome).catch(() => {});
              controller.enqueue({ type: "error", error: outcome });
              controller.close();
              onStall?.(outcome);
              return;
            }
            if (outcome.done) {
              clearTimeout(firstTimer);
              controller.close();
              return;
            }
            if (!started) clearTimeout(firstTimer);
            started = true;
            controller.enqueue(outcome.value);
          } catch (error) {
            clearTimeout(firstTimer);
            controller.error(error);
          } finally {
            clearTimeout(timer);
          }
        },
        async cancel(reason) {
          clearTimeout(timer);
          clearTimeout(firstTimer);
          await reader.cancel(reason);
        },
      });
      return { ...result, stream };
    },
  };
}
