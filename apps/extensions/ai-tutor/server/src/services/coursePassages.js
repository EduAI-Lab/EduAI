/**
 * #2387: course-material passages for one AI Tutor turn.
 *
 * Core returns two lists (see `fetchCoursePassages`): what the tutor may read
 * (lecture notes and assignments the student can see) and what only the
 * supervisor may read (solutions and unclassified files, hidden ones included).
 * This module builds the prompt blocks for each and the search text per mode.
 * Nothing here is ever sent to the student's browser, a trace or a log.
 */

/** Categories the tutor model may read. */
export const TUTOR_PASSAGE_CATEGORIES = Object.freeze(["LECTURE", "ASSIGNMENT"]);

/**
 * Categories only the supervisor may read. UNSURE is here, not with the tutor:
 * an unclassified file could be an answer key, so it fails closed.
 */
export const SUPERVISOR_PASSAGE_CATEGORIES = Object.freeze(["SOLUTION", "UNSURE"]);

/** No passages: a course not linked to Core, or a failed/empty search. */
export const EMPTY_COURSE_PASSAGES = Object.freeze({
  tutor: Object.freeze([]),
  supervisor: Object.freeze([]),
});

/**
 * Character budgets for each block, so tutor turns stay inside the turn
 * deadline (#2028) and a small model's context. Passages are added in rank
 * order; one that doesn't fit is skipped, so a single huge passage can't
 * crowd out the smaller ones ranked after it.
 */
export const TUTOR_MATERIAL_CHAR_BUDGET = 6_000;
export const SUPERVISOR_MATERIAL_CHAR_BUDGET = 6_000;

/** Core's query limit (`courses.material-passages.ts`). */
const MAX_QUERY_LENGTH = 2_000;

const PASSAGE_LABELS = Object.freeze({
  LECTURE: "Lecture notes",
  ASSIGNMENT: "Assignment: guide, don't solve",
  SOLUTION: "Solution",
  UNSURE: "Unclassified",
});

const TUTOR_HEADER =
  "Course material (from this course's files; follow its conventions, guide rather than solve assignment questions, and don't mention files not shown here):";

const SOLUTION_HEADER =
  "SUPERVISOR ONLY — course solutions. Reject any draft that contradicts these or reveals them:";

// An unclassified file is as likely to be lecture notes as an answer key, so
// a draft covering the same topic is no reason to reject it.
const UNSURE_HEADER =
  "SUPERVISOR ONLY — unclassified course files. They may be notes or answers; use them to check the draft is accurate, but don't reject a draft just for covering the same topic:";

/**
 * Join a header and as many passages as fit in `budget` characters, each
 * headed `[<file title> · <label>]`. Returns "" when no passage is given or
 * none fits, so callers can skip the block entirely.
 */
function buildBlock(header, passages, budget) {
  const parts = [];
  let used = header.length;
  for (const passage of passages ?? []) {
    const label = PASSAGE_LABELS[passage.category];
    if (!label) continue;
    const part = `[${passage.materialTitle} · ${label}]\n${passage.content}`;
    if (used + part.length + 2 > budget) continue;
    parts.push(part);
    used += part.length + 2;
  }
  return parts.length === 0 ? "" : `${header}\n\n${parts.join("\n\n")}`;
}

/** The tutor's block: lecture and assignment passages only. */
export function buildTutorMaterialBlock(passages) {
  const allowed = (passages ?? []).filter((p) => TUTOR_PASSAGE_CATEGORIES.includes(p.category));
  return buildBlock(TUTOR_HEADER, allowed, TUTOR_MATERIAL_CHAR_BUDGET);
}

/**
 * The supervisor's hidden block: solutions under the reject-if-revealed rule,
 * then unclassified files under a header without it. Both share one budget,
 * solutions first.
 */
export function buildSupervisorMaterialBlock(passages) {
  const of = (category) => (passages ?? []).filter((p) => p.category === category);
  const solutions = buildBlock(SOLUTION_HEADER, of("SOLUTION"), SUPERVISOR_MATERIAL_CHAR_BUDGET);
  const remaining = SUPERVISOR_MATERIAL_CHAR_BUDGET - (solutions ? solutions.length + 2 : 0);
  const unsure = buildBlock(UNSURE_HEADER, of("UNSURE"), remaining);
  return [solutions, unsure].filter(Boolean).join("\n\n");
}

/**
 * The search text for a turn: what the student is working on plus what they
 * asked. Teach me has no graded question, so it uses the topic name. The
 * student's submitted answer is never included: a wrong answer would pull the
 * search toward material that supports it.
 */
export function buildPassageQuery({ mode, activity, topicName, message }) {
  const subject =
    mode === "teach"
      ? topicName || activity?.mainTopic?.name || ""
      : activity?.config?.question || activity?.instructionsMd || "";
  return `${subject}\n${message ?? ""}`.trim().slice(0, MAX_QUERY_LENGTH);
}
