const MAX_TITLE_CHARS = 60;

/**
 * A chat's auto title from its first user message (#2302): markdown markers
 * dropped, whitespace collapsed, cut on a word boundary to at most 60
 * characters including the "…". Null when nothing is left.
 */
export function titleFromFirstMessage(text: string): string | null {
  const clean = text
    .replace(/```[\w-]*/g, " ")
    .replace(/^\s*(?:#+|>+|[-*+]|\d+\.)\s+/gm, "")
    .replace(/`|\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return null;
  // Code points, so a cut never splits an emoji.
  const chars = Array.from(clean);
  if (chars.length <= MAX_TITLE_CHARS) return clean;
  const cut = chars.slice(0, MAX_TITLE_CHARS - 1).join("");
  const lastSpace = cut.lastIndexOf(" ");
  const head = lastSpace > 0 ? cut.slice(0, lastSpace) : cut;
  return `${head.replace(/[\s.,;:!?-]+$/, "")}…`;
}
