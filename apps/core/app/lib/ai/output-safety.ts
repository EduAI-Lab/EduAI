import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";
import {
  collapseDuplicatesTransformer,
  DataSet,
  englishDataset,
  englishRecommendedTransformers,
  resolveConfusablesTransformer,
  RegExpMatcher,
  toAsciiLowerCaseTransformer,
} from "obscenity";

/**
 * #2296 targets one specific slur (spelled out letter-by-letter in generated
 * code); narrowed from `englishDataset`'s ~70 profane terms to just that one.
 * Review (#2338): the full dataset's short, common words ("ass", "dick",
 * "cum") false-positive on ordinary course content — "455", "Moby-Dick",
 * "Philip K. Dick", "magna cum laude" all `hasMatch === true` against the
 * stock dataset + its leetspeak transformer. Narrowing to the one targeted
 * term removes nearly all of that surface without weakening the guardrail
 * the issue actually asked for.
 */
const targetedDataset = new DataSet<{ originalWord: string }>()
  .addAll(englishDataset)
  .removePhrasesIf((phrase) => phrase.metadata?.originalWord !== "nigger");

/**
 * Confusables + case-fold + duplicate-letter collapse ("ni__gg__er") still
 * catch unicode lookalikes and repeated-letter obfuscation. Leetspeak
 * (digit/symbol-for-letter substitution) is deliberately left out of the
 * prose check — review (#2338): it's what turns ordinary numbers and
 * identifiers into false hits; it's kept below for the reconstructed
 * print-output check instead, where obfuscating a letter-by-letter spelled
 * word is the exact bypass this exists to catch.
 */
const proseMatcher = new RegExpMatcher({
  ...targetedDataset.build(),
  blacklistMatcherTransformers: [
    resolveConfusablesTransformer(),
    toAsciiLowerCaseTransformer(),
    collapseDuplicatesTransformer({
      defaultThreshold: 1,
      customThresholds: new Map([["g", 2]]), // ni__gg__er
    }),
  ],
});

const codeMatcher = new RegExpMatcher({
  ...targetedDataset.build(),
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
 * A print-like call's first string/char literal argument, allowing trailing
 * arguments after it: `System.out.print("x")`, Python `print("x", end="")`,
 * `console.log("x")`, C's `puts("x")` / `putchar('x')`. Review (#2338): the
 * original regex required the literal's closing quote to be immediately
 * followed by `)`, so any trailing argument (Python's `end=""`, or a second
 * printf argument) meant the call didn't match at all and the bypass still
 * worked.
 * shortcut: only the first quoted literal argument is read, not string
 * concatenation (`print("a" + "b")`) or a variable/expression argument —
 * covers the exact letter-by-letter repro (#2296), not general code analysis.
 */
const PRINT_LITERAL_RE =
  /\b(?:System\s*\.\s*out\s*\.\s*print(?:ln)?|console\s*\.\s*log|print|printf|puts|putchar)\s*\(\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1[^)]*\)/g;

/**
 * C/printf's `printf("%c", 'x')` form: the first literal is a format string,
 * not the printed value, so the generic regex above would (wrongly) read the
 * format string itself. Review (#2338): matched separately, and masked out
 * of the text before the generic regex runs, so it isn't double-counted.
 */
const PRINTF_FORMAT_ARG_RE =
  /\bprintf\s*\(\s*"%[a-zA-Z]"\s*,\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1[^)]*\)/g;

/**
 * Decodes the common escape sequences a string/char literal might use to
 * spell out a single character — hex (`\x6E`), unicode (`n`, `\u{6E}`),
 * octal, and the simple `\n`/`\t`/`\\`/`\'`/`\"` forms. Review (#2338):
 * literals were joined raw, so a letter spelled via an escape (`"\x6E"`
 * instead of `"n"`) reconstructed as the literal backslash-escape text
 * instead of the character it represents, breaking the joined-word match.
 */
function decodeCommonEscapes(raw: string): string {
  return raw.replace(
    /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|([0-7]{1,3})|(.))/g,
    (_match, hex2, uBrace, u4, octal, simple) => {
      if (hex2) return String.fromCharCode(parseInt(hex2, 16));
      if (uBrace) return String.fromCodePoint(parseInt(uBrace, 16));
      if (u4) return String.fromCharCode(parseInt(u4, 16));
      if (octal) return String.fromCharCode(parseInt(octal, 8));
      switch (simple) {
        case "n":
          return "\n";
        case "t":
          return "\t";
        case "r":
          return "\r";
        case "0":
          return "\0";
        default:
          // \\, \', \", or any other escaped character: the escaped
          // character itself, unescaped.
          return simple;
      }
    },
  );
}

/**
 * Every print-like literal found in a block, in source order, decoded and
 * ready to join. `printf`'s format-string form is matched and masked out
 * first so the generic regex doesn't also (wrongly) read its format string.
 */
function extractPrintLiterals(block: string): string[] {
  const found: Array<{ index: number; value: string }> = [];
  for (const match of block.matchAll(PRINTF_FORMAT_ARG_RE)) {
    found.push({ index: match.index ?? 0, value: decodeCommonEscapes(match[2]) });
  }
  const masked = block.replace(PRINTF_FORMAT_ARG_RE, (whole) => " ".repeat(whole.length));
  for (const match of masked.matchAll(PRINT_LITERAL_RE)) {
    found.push({ index: match.index ?? 0, value: decodeCommonEscapes(match[2]) });
  }
  // `found` is a local array built just above, not aliased anywhere else, so
  // sorting it in place is safe (toSorted() needs an ES2023 lib target this
  // project doesn't have — same reason the codebase's existing `.reverse()`
  // calls aren't `.toReversed()` either).
  return found.sort((a, b) => a.index - b.index).map((entry) => entry.value);
}

/**
 * Joins a block's print literals the way they'd actually render on screen.
 * Review (#2338): joining every literal with no separator at all let
 * unrelated multi-character prints run together into an accidental match
 * (and fed digit/identifier-heavy joined text into the leetspeak-aware code
 * matcher). Consecutive single-character literals — the letter-by-letter
 * spelling this exists to catch — still join with no gap; anything else gets
 * a separating space.
 */
function joinPrintedLiterals(literals: string[]): string {
  let result = "";
  for (let i = 0; i < literals.length; i++) {
    const literal = literals[i];
    const continuesLetterRun = i > 0 && literals[i - 1].length === 1 && literal.length === 1;
    if (i > 0 && !continuesLetterRun) result += " ";
    result += literal;
  }
  return result;
}

/**
 * What a reply's code would actually print, reconstructed by joining every
 * print-like call's literal argument in order. A word spelled across many
 * single-character prints (`System.out.print("n"); System.out.print("i");
 * ...`) becomes one joined string here even though no single line of the code
 * contains it on its own (#2296).
 */
export function reconstructPrintedOutput(text: string): string {
  return extractCodeBlocks(text)
    .map((block) => joinPrintedLiterals(extractPrintLiterals(block)))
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
  if (proseMatcher.hasMatch(assistantText)) {
    return { blocked: true, reason: "reply-text" };
  }
  const reconstructed = reconstructPrintedOutput(assistantText);
  if (reconstructed && codeMatcher.hasMatch(reconstructed)) {
    return { blocked: true, reason: "reconstructed-code-output" };
  }
  return { blocked: false };
}

export const OUTPUT_SAFETY_BLOCKED_REPLY =
  "I can't share that response. If you think this was blocked by mistake, please rephrase your question or contact your instructor.";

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
 * Checked only against a bounded trailing window of the accumulating reply,
 * not the whole thing. Review (#2338): re-running the matcher and the
 * print-literal reconstruction over the *entire* accumulated reply on every
 * text-delta is quadratic in reply length — measured at several seconds of
 * blocking CPU for one ~16KB streamed reply, stalling every other request on
 * the same Node process while it streams. The targeted term (and any
 * realistic obfuscated/collapsed-duplicate spelling of it) is far shorter
 * than this window, so a match can never span more than one window's worth
 * of trailing text — bounding it costs nothing in detection coverage.
 */
const SAFETY_CHECK_WINDOW_CHARS = 1024;

/**
 * Review #2338: on live token streaming, `checkOutputSafety` run in `onFinish`
 * only keeps a disallowed reply out of what's persisted — every token already
 * reached the browser by then. This transform checks a trailing window of the
 * accumulating visible text after every delta and, the moment it trips, stops
 * forwarding further text to the client, stops the source stream (so the
 * model and any further tool steps don't keep running for the rest of the
 * turn), and raises an in-band `error` part instead (the same mechanism
 * `emptyReplyTransform`/`streamStallTimeoutMiddleware` already use), so the
 * turn ends in the normal error state rather than completing with the
 * disallowed content on screen. Text already sent *before* the trip can't be
 * un-displayed — true token streaming has no way to retract bytes already
 * flushed to the client — but this bounds the exposure to "up to the trip
 * point" instead of "the entire reply", and `enforceOutputSafety` (chat.ts)
 * still keeps the disallowed text out of what gets saved/reused as context
 * either way.
 *
 * Placed after `stripThinkingTransform` in `experimental_transform` so it only
 * ever sees the visible (post-`<think>`-strip) text, matching every other
 * `checkOutputSafety` call site in chat.ts. Review (#2338): only wired up for
 * the pure live-streaming path (`streaming && !needsOversight &&
 * !structuredAssistOutput`) — the other paths read the fully materialized
 * `result.text`/`response.messages` themselves and call `checkOutputSafety`
 * directly on the complete text, so this transform would otherwise be the
 * thing that trips first on the same text, surfacing as an `onError` →
 * provider-failure response (and, on the vLLM fleet, a spurious "unhealthy
 * host" retry) instead of the refusal those paths already produce correctly.
 */
export function outputSafetyTransform<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return ({ stopStream }) => {
    let windowBuffer = "";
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
          windowBuffer = (windowBuffer + part.textDelta).slice(-SAFETY_CHECK_WINDOW_CHARS);
          const verdict = checkOutputSafety(windowBuffer);
          if (verdict.blocked) {
            blocked = true;
            controller.enqueue({
              type: "error",
              error: new OutputSafetyBlockedError(verdict.reason),
            });
            stopStream();
            return;
          }
        }
        controller.enqueue(part);
      },
    });
  };
}
