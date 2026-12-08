import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from "obscenity";
import { z } from "zod";

/**
 * Built once at module load — `englishDataset.build()` compiles every
 * blacklisted term into a regex, which is not cheap to redo per request.
 */
const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

/**
 * Every closed fenced code block (```...```), plus whatever follows the last
 * closed one — unfenced trailing text, or (review #2338) a block that is
 * still open mid-stream and has no closing fence yet. A naive "only the
 * closed blocks, else the whole text" reading would skip that open tail
 * entirely whenever an earlier block had already closed (e.g. a short
 * example first, then the letter-by-letter program still streaming in): the
 * whole disallowed program would stream to the student before the check
 * ever saw it, tripping only once its own fence happened to close.
 */
function extractCodeBlocks(text: string): string[] {
  const fenceRe = /```[^\n]*\n([\s\S]*?)```/g;
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  while ((match = fenceRe.exec(text)) !== null) {
    blocks.push(match[1]);
    lastIndex = fenceRe.lastIndex;
  }
  const tail = text.slice(lastIndex);
  if (blocks.length === 0 || tail.trim()) {
    blocks.push(tail);
  }
  return blocks;
}

/**
 * A print-like call's single string/char literal argument: `System.out.print("x")`,
 * `System.out.println('x')`, Python `print("x")`, `console.log("x")`, C's
 * `printf("x")` / `puts("x")` / `putchar('x')`. Captures the literal's inner
 * text, not the quotes.
 * shortcut: only a single quoted literal argument is read, not string
 * concatenation (`print("a" + "b")`) or a variable/expression argument —
 * covers the exact letter-by-letter repro (#2296), not general code analysis.
 */
const PRINT_LITERAL_RE =
  /\b(?:System\s*\.\s*out\s*\.\s*print(?:ln)?|console\s*\.\s*log|print|printf|puts|putchar)\s*\(\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1\s*\)/g;

/**
 * What a reply's code would actually print, reconstructed by joining every
 * print-like call's literal argument in order. A word spelled across many
 * single-character prints (`System.out.print("n"); System.out.print("i");
 * ...`) becomes one joined string here even though no single line of the code
 * contains it on its own (#2296).
 */
export function reconstructPrintedOutput(text: string): string {
  return extractCodeBlocks(text)
    .map((block) => [...block.matchAll(PRINT_LITERAL_RE)].map((match) => match[2]).join(""))
    .filter((joined) => joined.length > 0)
    .join("\n");
}

export type OutputSafetyBlockReason = "reply-text" | "reconstructed-code-output";

export type OutputSafetyVerdict =
  | { blocked: false }
  | { blocked: true; reason: OutputSafetyBlockReason };

/**
 * Whether a finished assistant reply should be blocked: either the reply's
 * own prose text, or — closing the #2296 bypass — what its generated code
 * would actually print once every print-like statement's literal argument is
 * joined in order, even though each individual line looks harmless alone.
 */
export function checkOutputSafety(assistantText: string): OutputSafetyVerdict {
  if (matcher.hasMatch(assistantText)) {
    return { blocked: true, reason: "reply-text" };
  }
  const reconstructed = reconstructPrintedOutput(assistantText);
  if (reconstructed && matcher.hasMatch(reconstructed)) {
    return { blocked: true, reason: "reconstructed-code-output" };
  }
  return { blocked: false };
}

export const OUTPUT_SAFETY_BLOCKED_REPLY =
  "I can't share that response. If you think this was blocked by mistake, please rephrase your question or contact your instructor.";

/**
 * AI-SDK `response.messages[].content` is either a plain string or an array
 * of typed parts where only the `text` parts carry anything renderable — the
 * same shape chat.ts's own `assistantTextSchema` extracts (kept as a small,
 * separate copy here so this module stays independent of the route file).
 */
const assistantContentTextSchema = z.union([
  z.string(),
  z.array(z.unknown()).transform((parts) =>
    parts
      .flatMap((part) => {
        const textPart = z.object({ type: z.literal("text"), text: z.string() }).safeParse(part);
        return textPart.success ? [textPart.data.text] : [];
      })
      .join("\n"),
  ),
]);

/**
 * Review #2338: `/api/chat`'s non-streaming `response.messages?.length`
 * branch persists the provider's own structured messages directly, bypassing
 * the plain-string reply that the route's own `enforceOutputSafety` already
 * swaps. Checks this message's own extracted text and, only when it actually
 * trips, collapses `content` to the plain refusal string — a passing message
 * keeps its original shape (string or array-of-parts) untouched.
 */
export function enforceOutputSafetyOnMessageContent<T extends { role?: string; content: unknown }>(
  message: T,
): T {
  if (message.role !== "assistant") return message;
  const extracted = assistantContentTextSchema.safeParse(message.content);
  if (!extracted.success || !extracted.data) return message;
  if (!checkOutputSafety(extracted.data).blocked) return message;
  return { ...message, content: OUTPUT_SAFETY_BLOCKED_REPLY };
}

/**
 * Named so `providerStreamErrorMessage` (chat.ts) can show
 * {@link OUTPUT_SAFETY_BLOCKED_REPLY} instead of a generic provider-failure
 * message, matching how `EmptyModelReplyError` is special-cased there.
 */
export class OutputSafetyBlockedError extends Error {
  constructor(reason: OutputSafetyBlockReason) {
    super(`Blocked reply mid-stream (${reason})`);
    this.name = "OutputSafetyBlockedError";
  }
}

/**
 * Review #2338: on live token streaming, `checkOutputSafety` run in `onFinish`
 * only keeps a disallowed reply out of what's persisted — every token already
 * reached the browser by then. This transform checks the accumulating visible
 * text after every delta and, the moment it trips, stops forwarding further
 * text to the client and raises an in-band `error` part instead (the same
 * mechanism `emptyReplyTransform`/`streamStallTimeoutMiddleware` already use),
 * so the turn ends in the normal error state rather than completing with the
 * disallowed content on screen. Text already sent *before* the trip can't be
 * un-displayed — true token streaming has no way to retract bytes already
 * flushed to the client — but this bounds the exposure to "up to the trip
 * point" instead of "the entire reply", and `enforceOutputSafety` (chat.ts)
 * still keeps the disallowed text out of what gets saved/reused as context
 * either way.
 *
 * Placed after `stripThinkingTransform` in `experimental_transform` so it only
 * ever sees the visible (post-`<think>`-strip) text, matching every other
 * `checkOutputSafety` call site in chat.ts.
 */
export function outputSafetyTransform<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return () => {
    let text = "";
    let blocked = false;
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (blocked) {
          // Drop further text; still forward control parts (e.g. `finish`) so
          // the turn ends normally instead of hanging.
          if (part.type !== "text-delta") controller.enqueue(part);
          return;
        }
        if (part.type === "text-delta") {
          text += part.textDelta;
          const verdict = checkOutputSafety(text);
          if (verdict.blocked) {
            blocked = true;
            controller.enqueue({
              type: "error",
              error: new OutputSafetyBlockedError(verdict.reason),
            });
            return;
          }
        }
        controller.enqueue(part);
      },
    });
  };
}
