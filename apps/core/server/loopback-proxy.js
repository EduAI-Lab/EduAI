/** Trust only a local TLS terminator that overwrites the scheme. Refuse public binds. */
export function configureLoopbackProxy(app, env) {
  if (env.CORE_TRUST_LOOPBACK_PROXY !== "1") return;
  if (
    !["127.0.0.1", "::1"].includes(env.HOST) ||
    new URL(env.BETTER_AUTH_URL).protocol !== "https:"
  ) {
    throw new Error("Core proxy trust requires a loopback listener and HTTPS login origin.");
  }
  app.set("trust proxy", "loopback");
  // The adapter otherwise takes the hostname and port from a forwarded host header.
  app.use((req, _res, next) => {
    delete req.headers["x-forwarded-host"];
    delete req.headers.forwarded;
    next();
  });
}
