/**
 * Question text is plain text with no code fences, so code is recognised by
 * shape: an indented line, a `//` comment, a line ending in `;`, `{` or `}`,
 * an annotation, a line before an Allman `{`, or a block header (a line ending
 * in `)` or `else`/`do`/`try`, followed by an indented one, like `for (...)`).
 * Prose ending in `?`, `.` or `:` is never a header.
 */
function isCodeLine(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  const next = lines[index + 1] ?? "";
  if (!line.trim()) return false;
  if (
    /^[ \t]+\S/.test(line) ||
    /^\s*(\/\/|@)/.test(line) ||
    /[;{}][ \t]*$/.test(line) ||
    /^\s*\{/.test(next)
  ) {
    return true;
  }
  return /^[ \t]+\S/.test(next) && /(\)|^\s*(else|do|try))[ \t]*$/.test(line);
}

/** Flags code lines, pulling a wrapped statement's earlier lines (`a +`) into the code. */
function codeFlags(lines: string[]): boolean[] {
  const code = lines.map((_, index) => isCodeLine(lines, index));
  for (let i = lines.length - 2; i >= 0; i--) {
    if (code[i + 1] && /([+(]|&&|\|\|)[ \t]*$/.test(lines[i] ?? "")) code[i] = true;
  }
  return code;
}

export function looksLikeCode(chunk: string): boolean {
  return codeFlags(chunk.replace(/\r\n?/g, "\n").split("\n")).some(Boolean);
}

/**
 * Splits question text into display chunks. Blank lines separate chunks, and
 * within a chunk any prose before the first code line or after the last one
 * becomes its own chunk, so a prompt written directly above its code (no blank
 * line) stays out of the code block. Blank edge lines are dropped, but the
 * indentation of the first remaining line is kept.
 */
export function splitQuestionText(question: string): string[] {
  const chunks: string[] = [];
  for (const block of question.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    while (lines.length > 0 && !(lines[0] ?? "").trim()) lines.shift();
    while (lines.length > 0 && !(lines[lines.length - 1] ?? "").trim()) lines.pop();
    if (lines.length === 0) continue;
    const code = codeFlags(lines);
    const first = code.indexOf(true);
    if (first === -1) {
      chunks.push(lines.join("\n"));
      continue;
    }
    const last = code.lastIndexOf(true);
    for (const part of [
      lines.slice(0, first),
      lines.slice(first, last + 1),
      lines.slice(last + 1),
    ]) {
      if (part.length > 0) chunks.push(part.join("\n"));
    }
  }
  return chunks;
}
