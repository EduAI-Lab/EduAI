/** Older composer clients encode the selected format in their prompt metadata. */
export function inferComposerQuestionType(prompt) {
  const match = prompt.match(
    /(?:^|\n)Question parameters \(use these in your response\):\r?\n- Type: (Multiple choice|Short answer|Long answer|Written response)[ \t]*(?:\r?\n|$)/i,
  );
  return match
    ? // Short and long answer were folded into written response (SA).
      {
        "multiple choice": "MCQ",
        "short answer": "SA",
        "long answer": "SA",
        "written response": "SA",
      }[match[1].toLowerCase()]
    : undefined;
}
