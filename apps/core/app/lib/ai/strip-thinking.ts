/**
 * Hides a reasoning model's `<think>…</think>` output from chat replies (#2204).
 *
 * Qwen-style chat templates can inject the opening `<think>` into the prompt, so
 * the reply may carry only the closing `</think>` after the reasoning.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

const OPEN = "<think>";
const CLOSE = "</think>";

/** The reply without any thinking: tagged blocks, an orphan closer's prefix, or an unclosed opener's tail. */
export function stripThinking(text: string): string {
  if (!text.includes(OPEN) && !text.includes(CLOSE)) return text;
  let out = text;
  const firstClose = out.indexOf(CLOSE);
  const firstOpen = out.indexOf(OPEN);
  if (firstClose !== -1 && (firstOpen === -1 || firstOpen > firstClose)) {
    out = out.slice(firstClose + CLOSE.length);
  }
  out = out.replace(/<think>[\s\S]*?<\/think>/g, "");
  const unclosed = out.indexOf(OPEN);
  if (unclosed !== -1) out = out.slice(0, unclosed);
  return out.replace(/^\s+/, "");
}

/** Length of the longest proper prefix of `tag` that `text` ends with. */
function partialTagLength(text: string, tag: string): number {
  for (let k = Math.min(tag.length - 1, text.length); k > 0; k--) {
    if (text.endsWith(tag.slice(0, k))) return k;
  }
  return 0;
}

/**
 * Incremental `<think>` block remover for streamed text. Holds back a possible
 * partial tag at a chunk boundary. An orphan `</think>` passes through so
 * {@link stripThinking} can hide what came before it once the text is whole.
 */
export function createThinkingStripper() {
  let inThink = false;
  let pending = "";
  let emittedAny = false;

  return {
    push(chunk: string): string {
      let input = pending + chunk;
      pending = "";
      let out = "";
      while (input) {
        if (inThink) {
          const close = input.indexOf(CLOSE);
          if (close === -1) {
            pending = input.slice(input.length - partialTagLength(input, CLOSE));
            break;
          }
          input = input.slice(close + CLOSE.length);
          inThink = false;
          continue;
        }
        const open = input.indexOf(OPEN);
        if (open !== -1) {
          out += input.slice(0, open);
          input = input.slice(open + OPEN.length);
          inThink = true;
          continue;
        }
        const keep = partialTagLength(input, OPEN);
        out += input.slice(0, input.length - keep);
        pending = input.slice(input.length - keep);
        break;
      }
      if (!emittedAny) out = out.replace(/^\s+/, "");
      if (out) emittedAny = true;
      return out;
    },
    /** Releases held text at the end of a step; an unclosed block is dropped. */
    flush(): string {
      const out = inThink ? "" : pending;
      inThink = false;
      pending = "";
      emittedAny = false;
      return out;
    },
  };
}

/** `streamText` transform that removes `<think>` blocks from text deltas, per step. */
export function stripThinkingTransform<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return () => {
    const stripper = createThinkingStripper();
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") {
          const textDelta = stripper.push(part.textDelta);
          if (textDelta) controller.enqueue({ ...part, textDelta });
          return;
        }
        if (part.type === "step-finish" || part.type === "finish") {
          const rest = stripper.flush();
          if (rest) controller.enqueue({ type: "text-delta", textDelta: rest });
        }
        controller.enqueue(part);
      },
      flush(controller) {
        const rest = stripper.flush();
        if (rest) controller.enqueue({ type: "text-delta", textDelta: rest });
      },
    });
  };
}
