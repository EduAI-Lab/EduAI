// Verify privacy boundaries and distinguish a rejected modality from a failed check.
import test from "node:test";
import assert from "node:assert/strict";
import { checkModel } from "./capability-check.mjs";
test("unmapped aliases stay local", async () => {
  let count = 0;
  const result = await checkModel("http://local", "key", "private", async () => {
    count++;
  });
  assert.equal(count, 0);
  assert.equal(result.review, true);
});
test("embedding uses vector endpoint and keeps credentials off the Hub", async () => {
  const calls = [];
  const result = await checkModel("http://local", "key", "mxbai-embed-large", async (url, opts) => {
    calls.push([url, opts.headers?.Authorization]);
    return Response.json(
      calls.length === 1
        ? { pipeline_tag: "feature-extraction" }
        : { data: [{ embedding: [1, 2] }] },
    );
  });
  assert.deepEqual(calls, [
    ["https://huggingface.co/api/models/mixedbread-ai/mxbai-embed-large-v1", undefined],
    ["http://local/v1/embeddings", "Bearer key"],
  ]);
  assert.equal(result.dimensions, 2);
  assert.equal(result.streaming, false);
  assert.equal(result.review, false);
});
test("live rejection overrides model card and outages remain unknown", async () => {
  const event = 'data: {"choices":[{"delta":{"content":"x"}}]}\n\n';
  const responses = [
    Response.json({ pipeline_tag: "image-text-to-text" }),
    new Response(event + event + "data: [DONE]\n", {
      headers: { "Content-Type": "text/event-stream" },
    }),
    new Response("At most 0 image(s)", { status: 400 }),
    new Response(null, { status: 503 }),
  ];
  const result = await checkModel("http://local", "key", "qwen4-35b-a3b", async () =>
    responses.shift(),
  );
  assert.equal(result.streaming, true);
  assert.equal(result.image, false);
  assert.equal(result.video, null);
  assert.equal(result.review, true);
});

// Local aliases must stay on the trusted endpoint even when newly discovered.
test("unknown embedding aliases require a real vector", async () => {
  for (const vector of [[], [1, 2]]) {
    const calls = [];
    const result = await checkModel(
      "http://local",
      "key",
      "private",
      async (url) => {
        calls.push(url);
        return Response.json({ data: [{ embedding: vector }] });
      },
      "embedding",
    );
    assert.deepEqual(calls, ["http://local/v1/embeddings"]);
    assert.equal(result.review, !vector.length);
  }
});
test("a local chat alias can pass without any public card", async () => {
  const event = 'data: {"choices":[{"delta":{"content":"x"}}]}\n\n';
  const result = await checkModel(
    "http://local",
    "key",
    "private-chat",
    async (url, opts) => {
      assert.equal(url, "http://local/v1/chat/completions");
      const body = JSON.parse(opts.body);
      if (body.stream)
        return new Response(event + event + "data: [DONE]\n", {
          headers: { "Content-Type": "text/event-stream" },
        });
      const kind = body.messages[0].content[1].type.split("_")[0];
      return new Response("At most 0 " + kind, { status: 400 });
    },
    "chat",
  );
  assert.equal(result.review, false);
  assert.equal(result.type, "CHAT");
});
