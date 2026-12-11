/**
 * @file Question types QM stores.
 *
 * SA is the written-response type. Long answer (LA) was folded into it, but
 * older clients, Canvas data and model output can still say "LA", so every
 * input path maps it to SA here instead of rejecting it.
 */

/** Multiple choice and written response. */
export const QUESTION_TYPES = ["MCQ", "SA"];

/** The stored type for a requested one: "LA" becomes "SA"; anything unknown is undefined. */
export const toQuestionType = (type) =>
  type === "LA" ? "SA" : QUESTION_TYPES.includes(type) ? type : undefined;
