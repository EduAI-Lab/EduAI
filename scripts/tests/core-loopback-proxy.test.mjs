// Protect the HTTPS origin observed by Core behind the development TLS terminator.
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { configureLoopbackProxy } from "../../apps/core/server/loopback-proxy.js";

const env = {
  HOST: "127.0.0.1",
  BETTER_AUTH_URL: "https://demo.example.org",
  CORE_TRUST_LOOPBACK_PROXY: "1",
};
test("proxy trust rejects wildcard or implicit binds and plaintext login", () => {
  for (const patch of [
    { HOST: "0.0.0.0" },
    { HOST: undefined },
    { HOST: "::" },
    { BETTER_AUTH_URL: "http://demo.example.org" },
  ]) {
    assert.throws(
      () => configureLoopbackProxy(express(), { ...env, ...patch }),
      /loopback listener/,
    );
  }
});
for (const enabled of [false, true]) {
  test("scheme and host with local proxy trust " + enabled, async () => {
    const app = express();
    configureLoopbackProxy(app, enabled ? env : {});
    app.get("/", (req, res) => res.json({ protocol: req.protocol, host: req.hostname }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const res = await fetch("http://127.0.0.1:" + server.address().port + "/", {
        headers: { "x-forwarded-host": "ignored.example.org", "x-forwarded-proto": "https" },
      });
      assert.deepEqual(await res.json(), {
        protocol: enabled ? "https" : "http",
        host: "127.0.0.1",
      });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
}
