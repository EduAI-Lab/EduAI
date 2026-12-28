import type { MaterialCategory } from "@prisma/client";
import { findRelevantContent } from "~/lib/ai/embedding";

/** One course-material passage handed to the AI Tutor server (#2387). */
export type TutorPassage = {
  content: string;
  materialTitle: string;
  materialId: string;
  category: MaterialCategory;
};

/** What the tutor model may read: material the student is meant to work from. */
const TUTOR_CATEGORIES = ["LECTURE", "ASSIGNMENT"] as const satisfies readonly MaterialCategory[];

/**
 * What only the supervisor may read: solutions, plus unclassified files, which
 * could be an answer key and so must never reach the tutor (fail closed).
 */
const SUPERVISOR_CATEGORIES = ["SOLUTION", "UNSURE"] as const satisfies readonly MaterialCategory[];

/**
 * Two course-scoped searches for one AI Tutor turn (#2387), sharing one query embedding.
 *
 * - Tutor passages use the caller's own visibility rules, so a student never
 *   gets a lecture or assignment hidden from them.
 * - Supervisor passages skip student visibility on purpose: the supervisor
 *   already sees the activity's answer key, and solutions are usually hidden
 *   while an assignment is open. They keep every other rule (same course, not
 *   deleted, embedded).
 *
 * Each search ranks only its own categories (the filter runs in SQL before
 * ranking), and each list is re-filtered here so a passage's audience never
 * depends on the search alone. QUIZ is in neither list, for any caller.
 */
export async function findTutorPassages(
  courseId: string,
  query: string,
  restrictToStudentVisible: boolean,
  limit: number,
): Promise<{ tutorPassages: TutorPassage[]; supervisorPassages: TutorPassage[] }> {
  // One after the other, not in parallel: the query embedding cache only holds
  // finished vectors, so parallel searches would embed the same query twice
  // (doubling latency on a local embedder and eating the AI Tutor's fetch
  // timeout). The second search reuses the first one's cached vector.
  const tutorHits = await findRelevantContent(
    query,
    courseId,
    limit,
    undefined,
    restrictToStudentVisible,
    undefined,
    { categories: TUTOR_CATEGORIES },
  );
  const supervisorHits = await findRelevantContent(
    query,
    courseId,
    limit,
    undefined,
    false,
    undefined,
    {
      categories: SUPERVISOR_CATEGORIES,
    },
  );
  return {
    tutorPassages: toPassages(tutorHits, TUTOR_CATEGORIES),
    supervisorPassages: toPassages(supervisorHits, SUPERVISOR_CATEGORIES),
  };
}

type SearchHit = Awaited<ReturnType<typeof findRelevantContent>>[number];

/** Keep only hits in `allowed` with a known material, in rank order. */
function toPassages(hits: SearchHit[], allowed: readonly MaterialCategory[]): TutorPassage[] {
  const passages: TutorPassage[] = [];
  for (const hit of hits) {
    if (!hit.materialId || !hit.category || !allowed.includes(hit.category)) continue;
    passages.push({
      content: hit.content,
      materialTitle: hit.materialTitle,
      materialId: hit.materialId,
      category: hit.category,
    });
  }
  return passages;
}
