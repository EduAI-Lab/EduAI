// Exercise the operator command without campus network access or real credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { diagnose } from "./diagnose-cmps03.mjs";

const env = { VLLM_BASE_URL: "http://admin/v1/", VLLM_API_KEY: "test-secret" };
const models = (...ids) => Response.json({ data: ids.map((id) => ({ id })) });

test("a dedicated cmps03 model is a healthy difference", async () => {
  const result = await diagnose(env, ["qwen4"], async (url) =>
    url.includes("cmps03") ? models("qwen4") : models("old"),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.onlyOnCmps03, ["qwen4"]);
});

test("separates absent edge models from single-proxy discovery gaps", async () => {
  const result = await diagnose(env, ["new", "missing"], async (url, options) => {
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.Authorization, "Bearer test-secret");
    return url === "http://admin/v1/models" ? models("old") : models("old", "new");
  });
  assert.deepEqual(result.onlyOnCmps03, ["new"]);
  assert.deepEqual(result.missingOnCmps03, ["missing"]);
  assert.equal(result.ok, false);
});

test("same endpoint uses one snapshot and empty inventory fails", async () => {
  let calls = 0;
  const same = { ...env, VLLM_BASE_URL: "http://cmps03.ok.ubc.ca:8001" };
  assert.equal(
    (
      await diagnose(same, ["new"], async () => {
        calls++;
        return models("new");
      })
    ).ok,
    true,
  );
  assert.equal(calls, 1);
  assert.equal((await diagnose(same, [], async () => models())).ok, false);
});

test("failures never imply absence or expose credentials", async () => {
  for (const request of [
    async () => new Response("test-secret", { status: 403 }),
    async () => Response.json({ data: [{}] }),
    async () => {
      throw new Error("test-secret");
    },
  ]) {
    const result = await diagnose(env, ["new"], request);
    assert.equal(result.ok, false);
    assert.equal(result.missingOnCmps03, undefined);
    assert.doesNotMatch(JSON.stringify(result), /test-secret/);
  }
  assert.equal((await diagnose({}, [])).ok, false);
});
