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
  if (unclosed !== -1) out = out.slice(0, unclosed).replace(/\s+$/, "");
  return out.replace(/^\s+/, "");
}

/** Visible characters held at the start of a step while an orphan `</think>` is still possible. */
export const THINK_HOLD_CHARS = 64;
/** Longer hold when the step opens the way Qwen reasoning usually does. */
export const THINK_REASONING_HOLD_CHARS = 4000;
// Only openers a tutor reply almost never uses, so normal answers keep streaming.
const REASONING_START =
  /^(?:(?:okay|ok|alright|so)[,.]?\s+(?:so,?\s+)?(?:the (?:user|student)\b|let me think\b|let's see\b)|hmm+\b|wait[,.]|let me think\b|the (?:user|student) (?:is|wants|asks|asked|has)\b)/i;

/** Length of the longest proper prefix of `tag` that `text` ends with. */
function partialTagLength(text: string, tag: string): number {
  for (let k = Math.min(tag.length - 1, text.length); k > 0; k--) {
    if (text.endsWith(tag.slice(0, k))) return k;
  }
  return 0;
}

/**
 * Incremental `<think>` remover for streamed text, matching {@link stripThinking}.
 * Each step's start is held until a `</think>` (drop what came before it), a
 * `<think>`, or the hold budget; a later orphan closer streams through so
 * stripThinking still hides its prefix in the saved reply.
 */
export function createThinkingStripper() {
  let holding = true;
  let held = "";
  let inThink = false;
  let pending = "";
  // Trailing whitespace waits so an unclosed `<think>` after it can drop it too.
  let space = "";
  let emittedAny = false;

  function emit(text: string): string {
    let next = space + text;
    if (!emittedAny) next = next.replace(/^\s+/, "");
    space = /\s*$/.exec(next)?.[0] ?? "";
    const out = next.slice(0, next.length - space.length);
    if (out) emittedAny = true;
    return out;
  }

  function scan(chunk: string): string {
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
        out += emit(input.slice(0, open));
        input = input.slice(open + OPEN.length);
        inThink = true;
        continue;
      }
      const keep = partialTagLength(input, OPEN);
      out += emit(input.slice(0, input.length - keep));
      pending = input.slice(input.length - keep);
      break;
    }
    return out;
  }

  return {
    push(chunk: string): string {
      if (!holding) return scan(chunk);
      held += chunk;
      const close = held.indexOf(CLOSE);
      const open = held.indexOf(OPEN);
      if (close !== -1 && (open === -1 || open > close)) {
        const rest = held.slice(close + CLOSE.length);
        holding = false;
        held = "";
        return scan(rest);
      }
      const visible = held.replace(/^\s+/, "");
      const limit = REASONING_START.test(visible) ? THINK_REASONING_HOLD_CHARS : THINK_HOLD_CHARS;
      if (open === -1 && visible.length < limit) return "";
      const rest = held;
      holding = false;
      held = "";
      return scan(rest);
    },
    /** Releases held text at the end of a step; an unclosed block and the whitespace before it are dropped. */
    flush(): string {
      let out = holding ? scan(held) : "";
      if (!inThink) out += (emittedAny ? space : "") + pending;
      holding = true;
      held = "";
      inThink = false;
      pending = "";
      space = "";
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
        // Held text goes out before a tool call so the parts keep their order.
        if (part.type === "step-finish" || part.type === "finish" || part.type === "tool-call") {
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
