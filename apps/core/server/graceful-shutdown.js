// Drain on shutdown (#2194): stop accepting, close idle sockets, wait up to drainMs for
// in-flight requests, cut the rest, run a bounded cleanup, exit. A second call skips the wait.
export function createGracefulShutdown(server, options) {
  const { drainMs, cleanupMs = 5_000, cleanup, exit = process.exit, log = console } = options;
  let shutdown;
  let force;

  return (reason) => {
    if (shutdown) {
      force?.();
      return shutdown;
    }
    shutdown = drain(reason);
    return shutdown;
  };

  async function drain(reason) {
    log.log(`[shutdown] ${reason}: draining in-flight requests for up to ${drainMs}ms`);
    // Answers on reused keep-alive sockets close them, so the proxy stops sending more.
    server.prependListener("request", (_req, res) => {
      if (!res.headersSent) res.setHeader("Connection", "close");
    });
    const closed = new Promise((resolve) => server.close(() => resolve("closed")));
    server.closeIdleConnections();
    const idleSweep = setInterval(() => server.closeIdleConnections(), 250);

    let deadline;
    const outcome = await Promise.race([
      closed,
      new Promise((resolve) => {
        deadline = setTimeout(() => resolve("timeout"), drainMs);
        force = () => resolve("forced");
      }),
    ]);
    clearTimeout(deadline);
    clearInterval(idleSweep);

    if (outcome !== "closed") {
      log.warn(`[shutdown] drain ${outcome}; closing remaining connections`);
      server.closeAllConnections();
    }

    if (cleanup) {
      let cleanupTimer;
      try {
        await Promise.race([
          Promise.resolve().then(cleanup),
          new Promise((_, reject) => {
            cleanupTimer = setTimeout(
              () => reject(new Error(`cleanup exceeded ${cleanupMs}ms`)),
              cleanupMs,
            );
          }),
        ]);
      } catch (err) {
        log.error("[shutdown] cleanup failed:", err instanceof Error ? err.message : err);
      } finally {
        clearTimeout(cleanupTimer);
      }
    }

    log.log("[shutdown] done");
    exit(0);
  }
}

// Express 5 hands listen errors (e.g. EADDRINUSE) to the callback; exit so systemd restarts us.
export function createListenCallback(url, { exit = process.exit, log = console } = {}) {
  return (err) => {
    if (err) {
      log.error(`[core-server] failed to listen on ${url}:`, err.message);
      exit(1);
      return;
    }
    log.log(`[core-server] ${url}`);
  };
}
