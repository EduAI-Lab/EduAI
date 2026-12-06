/**
 * Turns a model stream that throws mid-reply (#2260), e.g. undici's "terminated" when the
 * connection drops, into an in-band `error` part, so the normal chat error path runs.
 */
import type { LanguageModelV1Middleware, LanguageModelV1StreamPart } from "ai";

export const streamErrorPartMiddleware: LanguageModelV1Middleware = {
  wrapStream: async ({ doStream, params }) => {
    const result = await doStream();
    const reader = result.stream.getReader();
    const stream = new ReadableStream<LanguageModelV1StreamPart>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          // A client abort keeps its existing path.
          if (params.abortSignal?.aborted) {
            controller.error(error);
            return;
          }
          controller.enqueue({ type: "error", error });
          controller.close();
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });
    return { ...result, stream };
  },
};
