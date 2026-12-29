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

// #2387: also key, answer, worked, solved, completed and marked, so answer keys
// named without "solution" fail closed. A lecture like "Key Concepts" lands
// here too; that only hides it until an instructor corrects the category.
const SOLUTION_WORDS =
  /\b(solutions?|soln|sol|answer key|answers?|keys?|worked|solved|completed|marked|marking scheme|rubric)\b/;
const PRACTICE_WORDS = /\b(practice|sample|review|past|mock)\b/;
const QUIZ_WORDS = /\b(quiz\d*|quizzes|midterm\d*|exam\d*|exams|final exam|test ?\d+)\b/;
const ASSIGNMENT_WORDS =
  /\b(assignment\d*|assignments|homework\d*|hw\d*|lab\d*|labs|problem set|pset\d*|worksheet|a\d+)\b/;
const LECTURE_WORDS =
  /\b(lecture\d*|lectures|slides?|notes|week\d*|chapter\d*|ch\d*|module\d*|unit\d*|intro|introduction|overview|syllabus|outline|l\d+)\b/;

/** Lowercase, and turn `_`, `-` and `.` into spaces so filenames split into words. */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[_.-]+/g, " ");
}

/**
 * Suggest a category for a material. Title and filename are read together.
 * The first matching rule wins: solution, practice exam (guided like an
 * assignment), quiz/exam, assignment, lecture, else UNSURE.
 */
export function suggestMaterialCategory(title: string, filename: string): MaterialCategory {
  const text = `${normalize(title)} ${normalize(filename)}`;
  if (SOLUTION_WORDS.test(text)) return "SOLUTION";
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
