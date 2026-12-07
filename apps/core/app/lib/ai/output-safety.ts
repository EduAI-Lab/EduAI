import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from "obscenity";

/**
 * Built once at module load — `englishDataset.build()` compiles every
 * blacklisted term into a regex, which is not cheap to redo per request.
 */
const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

/** Fenced code blocks (```...```), or the whole reply as one block if there's no fence. */
function extractCodeBlocks(text: string): string[] {
  const fenced = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1]);
  return fenced.length > 0 ? fenced : [text];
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

export type OutputSafetyVerdict =
  | { blocked: false }
  | { blocked: true; reason: "reply-text" | "reconstructed-code-output" };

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
