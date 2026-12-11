/** Older composer clients encode the selected format in their prompt metadata. */
export function inferComposerQuestionType(prompt) {
  const match = prompt.match(
    /(?:^|\n)Question parameters \(use these in your response\):\r?\n- Type: (Multiple choice|Short answer|Long answer)[ \t]*(?:\r?\n|$)/i,
  );
  return match
    ? { "multiple choice": "MCQ", "short answer": "SA", "long answer": "LA" }[
        match[1].toLowerCase()
      ]
    : undefined;
}
