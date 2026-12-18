/** Shared operator and admin audit. Only reviewed public IDs may reach the Hub. */
// Synthetic green PNG and red-to-blue WebM are bundled so the server build needs no source paths.
import media from "./capability-fixtures.json" with { type: "json" };
const cards = new Map([
  ["qwen3.5-2b-instruct", "Qwen/Qwen3.5-2B"],
  ["qwen3.5-9b-instruct", "Qwen/Qwen3.5-9B"],
  ["qwen3.8-27b-instruct", "Qwen/Qwen3.8-27B-FP8"],
  ["qwen4-35b-a3b", "Qwen/Qwen4-35B-A3B"],
  ["mxbai-embed-large", "mixedbread-ai/mxbai-embed-large-v1"],
]);

/** Report observed support only. An outage or unexpected answer is inconclusive. */
export async function checkModel(base, key, model, request = fetch, mode = undefined) {
  const card = cards.get(model);
  // A trusted local declaration selects the endpoint. A successful request must
  // still confirm the type. Never construct a public Hub URL from a private alias.
  if (mode === "conflict") return { review: true, reason: "Conflicting deployment modes" };
  if (!card && mode !== "chat" && mode !== "embedding")
    return { review: true, reason: "Unmapped model" };
  const embedding = card ? card.startsWith("mixedbread-ai/") : mode === "embedding";
  if (mode && mode !== (embedding ? "embedding" : "chat"))
    return {
      review: true,
      reason: "Deployment mode conflicts with reviewed card",
    };
  let task;
  if (card)
    try {
      const response = await request("https://huggingface.co/api/models/" + card, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) task = (await response.json()).pipeline_tag;
    } catch {
      /* An offline Hub must not prevent local verification. */
    }
  const identified = Boolean(task || mode);
  const expected = embedding ? "feature-extraction" : "image-text-to-text";
  const evidence = { card, task: task ?? "unavailable" };
  if (task && task !== expected)
    return { ...evidence, review: true, reason: "Unexpected Hub task" };

  async function probe(kind) {
    const stream = kind === "stream";
    const content = stream
      ? "Count to ten"
      : [
          {
            type: "text",
            text:
              kind === "image"
                ? "Name the color. One word."
                : "Name first and last colors in order. Two words.",
          },
          {
            type: kind + "_url",
            [kind + "_url"]: {
              url:
                (kind === "image" ? "data:image/png;base64," : "data:video/webm;base64,") +
                media[kind],
            },
          },
        ];
    try {
      const r = await request(base + (embedding ? "/v1/embeddings" : "/v1/chat/completions"), {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify(
          embedding
            ? { model, input: ["test"], encoding_format: "float" }
            : {
                model,
                stream,
                messages: [{ role: "user", content }],
                max_tokens: 64,
                temperature: 0,
                chat_template_kwargs: { enable_thinking: false },
              },
        ),
      });
      if (!r.ok) {
        if (
          r.status === 400 &&
          (kind === "image" || kind === "video") &&
          (await r.text()).toLowerCase().includes("at most 0 " + kind)
        )
          return false;
        return null;
      }
      if (embedding) {
        const vector = (await r.json()).data?.[0]?.embedding;
        return Array.isArray(vector) && vector.length && vector.every(Number.isFinite)
          ? vector.length
          : null;
      }
      if (stream) {
        const events = (await r.text())
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim());
        if (
          !r.headers.get("content-type")?.includes("text/event-stream") ||
          events.pop() !== "[DONE]"
        )
          return null;
        return (
          events.filter((event) => JSON.parse(event).choices?.[0]?.delta?.content).length > 1 ||
          null
        );
      }
      const answer = (await r.json()).choices[0].message.content;
      return (kind === "image" ? /\bgreen\b/i : /\bred\b.*\bblue\b/is).test(answer) || null;
    } catch {
      return null;
    }
  }

  if (embedding) {
    const dimensions = await probe("embedding");
    return {
      ...evidence,
      type: "EMBEDDING",
      dimensions,
      streaming: false,
      review: !dimensions || !identified,
    };
  }
  const streaming = await probe("stream");
  const image = await probe("image");
  const video = await probe("video");
  return {
    ...evidence,
    type: "CHAT",
    streaming,
    image,
    video,
    review: !identified || [streaming, image, video].includes(null),
  };
}
