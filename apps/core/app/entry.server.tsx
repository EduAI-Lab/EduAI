import { PassThrough } from "node:stream";

import type { AppLoadContext, EntryContext } from "react-router";
import { createReadableStreamFromReadable } from "@react-router/node";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import type { RenderToPipeableStreamOptions } from "react-dom/server";
import { renderToPipeableStream } from "react-dom/server";

import { ensureMaterialSweeperRunning } from "~/lib/materials/extraction-job.server";
import { NonceProvider } from "~/lib/nonce";
import { redactErrorForConsole } from "~/lib/redact.server";
import { startCoreServerRuntime } from "~/lib/server-runtime.server";
import { applySecurityHeaders, generateNonce } from "~/lib/security-headers.server";

if (process.env.NODE_ENV !== "test") {
  startCoreServerRuntime();
}

export const streamTimeout = 5_000;

// Called by server/index.js after the shutdown drain (#2194).
export { stopCoreServerRuntime } from "~/lib/server-runtime.server";

// #949: recover material uploads stranded by whatever ended the previous
// process. This has to run at startup rather than only from the upload path —
// a stranded row is precisely what stops the next upload of those bytes from
// happening (it collides and answers 409), so waiting for one to arrive can
// wait forever. Guarded to one timer per process, and unref'd.
ensureMaterialSweeperRunning();

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  loadContext: AppLoadContext,
  // If you have middleware enabled:
  // loadContext: RouterContextProvider
) {
  const nonce = generateNonce();
  const isProd = process.env.NODE_ENV === "production";
  applySecurityHeaders(responseHeaders, { isProd, nonce });

  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, {
      status: responseStatusCode,
      headers: responseHeaders,
    });
  }

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    let userAgent = request.headers.get("user-agent");

    // Ensure requests from bots and SPA Mode renders wait for all content to load before responding
    // https://react.dev/reference/react-dom/server/renderToPipeableStream#waiting-for-all-content-to-load-for-crawlers-and-static-generation
    let readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode ? "onAllReady" : "onShellReady";

    // Abort the rendering stream after the `streamTimeout` so it has time to
    // flush down the rejected boundaries
    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => abort(),
      streamTimeout + 1000,
    );

    const { pipe, abort } = renderToPipeableStream(
      <NonceProvider value={nonce}>
        {/* Nonces the SSR data-stream scripts (`streamController.enqueue`/
            `.close()`); `<Scripts nonce>` does not cover them. */}
        <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
      </NonceProvider>,
      {
        // Nonces React's own `$RC`/`$RV`/`$RB` Suspense-reveal scripts.
        nonce,
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough({
            final(callback) {
              // Clear the timeout to prevent retaining the closure and memory leak
              clearTimeout(timeoutId);
              timeoutId = undefined;
              callback();
            },
          });
          const stream = createReadableStreamFromReadable(body);

          responseHeaders.set("Content-Type", "text/html");

          pipe(body);

          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            }),
          );
        },
        onShellError(cause: unknown) {
          reject(cause);
        },
        onError(cause: unknown) {
          responseStatusCode = 500;
          // Log streaming rendering errors from inside the shell.  Don't log
          // errors encountered during initial shell rendering since they'll
          // reject and get logged in handleDocumentRequest.
          if (shellRendered) {
            // Loader/action failures surface here with the upstream fetch URL (and its query
            // string) in the message, so redact before writing to stdout.
            console.error(redactErrorForConsole(cause));
          }
        },
      },
    );
  });
}
