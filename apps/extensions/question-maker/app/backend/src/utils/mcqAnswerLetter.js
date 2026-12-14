/**
 * @file Reads an MCQ answer as the letter of one of its choices.
 *
 * Shared by AI extraction (aiService) and AI generation (eduaiService), so both
 * accept the same answer formats.
 */

/**
 * A letter on its own, marked ("B)", "(b)", "B.", "B:"), or followed by a dash
 * or a new line and then its choice text or a rationale ("b. text", "A — text").
 * A letter followed by a space and a word is the start of a sentence ("A
 * protected field…", "Binary…"), not a choice.
 */
const MCQ_ANSWER_LETTER_PATTERN = /^\(?([A-Za-z])(?:[).:\]]|[ \t]*(?:[—–-]|\r?\n|$))/;

const normalizeChoiceText = (text) =>
  text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "")
    .toLowerCase();

/** The upper-case letter an answer names, or null. */
export const mcqAnswerLetter = (answer) => {
  if (typeof answer !== "string") return null;
  return answer.trim().match(MCQ_ANSWER_LETTER_PATTERN)?.[1].toUpperCase() ?? null;
};

/** The letter of the one choice whose text is `text`, or null when none or several match. */
export const choiceLetterByText = (choices, text) => {
  if (!Array.isArray(choices) || typeof text !== "string" || !text.trim()) return null;
  const target = normalizeChoiceText(text);
  const matches = choices.filter(
    (choice) => typeof choice?.text === "string" && normalizeChoiceText(choice.text) === target,
  );
  return matches.length === 1 ? matches[0].letter : null;
};
