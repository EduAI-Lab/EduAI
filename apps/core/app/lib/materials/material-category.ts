/**
 * Course material categories (#1910/#1914) and the keyword rules that suggest
 * one from a material's title and filename. Rules only, no AI call: an
 * instructor confirms or corrects the suggestion, and anything unmatched is
 * UNSURE, which course chat treats cautiously (guide, never cite).
 *
 * Shared by upload, Canvas sync and the one-off backfill, so every path
 * suggests the same category for the same file. Safe for client bundles.
 */

export const MATERIAL_CATEGORIES = ["LECTURE", "ASSIGNMENT", "SOLUTION", "QUIZ", "UNSURE"] as const;

export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number];

// #2387: also answer, solved, completed and marked, so answer keys named
// without "solution" fail closed.
const SOLUTION_WORDS =
  /\b(solutions?|soln|sol|answer key|answers?|solved|completed|marked|marking scheme|rubric)\b/;
// #1910 review: words that usually mean an answer key ("A2 Key", "HW3 worked")
// but also appear in lecture titles ("Primary and Foreign Keys", "Worked
// examples"). They mark a solution only when no lecture word is present.
const WEAK_SOLUTION_WORDS = /\b(keys?|worked)\b/;
const PRACTICE_WORDS = /\b(practice|sample|review|past|mock)\b/;
const QUIZ_WORDS = /\b(quiz\d*|quizzes|midterm\d*|exam\d*|exams|final exam|test ?\d+)\b/;
const ASSIGNMENT_WORDS =
  /\b(assignment\d*|assignments|homework\d*|hw\d*|lab\d*|labs|problem set|pset\d*|worksheet|a\d+)\b/;
const LECTURE_WORDS =
  /\b(lecture\d*|lectures|slides?|notes|week\d*|chapter\d*|ch\d*|module\d*|unit\d*|intro|introduction|overview|syllabus|outline|l\d+)\b/;

/** Lowercase, and turn `_`, `-` and `.` into spaces so filenames split into words. */
function lowerWords(text: string): string {
  return text.toLowerCase().replace(/[_.-]+/g, " ");
}

/**
 * The text the rules read: the name as written, then again split at camelCase
 * and letter/digit boundaries, so joined names like `Assignment1Solutions.pdf`
 * or `Lab3sol.pdf` still match. Keeping both forms means a rule that matched
 * the name as written (`a2`, `hw3`) still does.
 */
function normalize(text: string): string {
  const split = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([A-Za-z])/g, "$1 $2");
  return `${lowerWords(text)} ${lowerWords(split)}`;
}

/**
 * Suggest a category for a material. Title and filename are read together.
 * The first matching rule wins: solution, a weak solution word with no lecture
 * word, practice exam (guided like an assignment), quiz/exam, assignment,
 * lecture, else UNSURE.
 */
export function suggestMaterialCategory(title: string, filename: string): MaterialCategory {
  const text = `${normalize(title)} ${normalize(filename)}`;
  if (SOLUTION_WORDS.test(text)) return "SOLUTION";
  if (WEAK_SOLUTION_WORDS.test(text) && !LECTURE_WORDS.test(text)) return "SOLUTION";
  if (QUIZ_WORDS.test(text) && PRACTICE_WORDS.test(text)) return "ASSIGNMENT";
  if (QUIZ_WORDS.test(text)) return "QUIZ";
  if (ASSIGNMENT_WORDS.test(text)) return "ASSIGNMENT";
  if (LECTURE_WORDS.test(text)) return "LECTURE";
  return "UNSURE";
}

/** Categories students' chat and the AI Tutor's tutor never read freely. */
const RESTRICTED: readonly MaterialCategory[] = ["SOLUTION", "QUIZ"];

/**
 * The category an unconfirmed material should have after it is renamed.
 *
 * Re-runs the keyword rules on the new title, so renaming "Week 3 notes" to
 * "Week 3 answer key" stops it being cited. It never loosens a SOLUTION or
 * QUIZ guess, though: that guess may have come from the upload's filename,
 * which isn't stored, so the new title alone can't overrule it. Callers skip
 * this for a confirmed category.
 */
export function resuggestCategoryOnRename(
  current: MaterialCategory,
  newTitle: string,
): MaterialCategory {
  const suggested = suggestMaterialCategory(newTitle, "");
  if (RESTRICTED.includes(current) && !RESTRICTED.includes(suggested)) return current;
  return suggested;
}
