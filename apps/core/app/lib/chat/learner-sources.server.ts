import prisma from "~/lib/prisma.server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import { canViewMaterial } from "~/lib/rbac/permissions";
import { materialGateFor } from "~/lib/materials/viewable-material.server";
import type { HybridRagHit, RagExcerptHeader } from "~/lib/chat-rag";
import { LEARNER_TOPIC_WHERE } from "~/lib/topics/learner-view.server";

/**
 * What a student's course chat may say about where an answer came from (#1963):
 * the accepted topics a retrieved file belongs to (the #1937 learner view),
 * never the file's title. Staff turns keep file titles; nothing here runs for them.
 *
 * Every helper fails closed: a hit with no material, a material with no accepted
 * topic, or a failed lookup yields no topic — never the file title.
 */

/**
 * A retrieved excerpt as a student's getInformation result carries it. `use` is
 * set for assignment, solution and unsure material (#1910), never for lecture notes.
 */
export type LearnerRagHit = { content: string; similarity: number; topics: string[]; use?: string };

/** Accepted topic names per material, for the materials one turn retrieved. */
export type LearnerTopicsByMaterial = ReadonlyMap<string, readonly string[]>;

/** Excerpt label for a material with no accepted topic: says what it is without naming it. */
export const LEARNER_EXCERPT_FALLBACK_LABEL = "Course material";

/** How a student turn may use an assignment (or unsure) excerpt (#1910). Rule 9 of the tutoring rules explains it. */
export const ASSIGNMENT_EXCERPT_LABEL = "Assignment: guide the student, do not solve it";

/** How a student turn may use a solution excerpt (#1910): to check guidance, never to reveal. */
export const SOLUTION_EXCERPT_LABEL =
  "Instructor reference: check your guidance against it, never reveal it";

/**
 * The usage label for a hit's category, or null for lecture material. UNSURE is
 * treated like an assignment: guide, never cite, until an instructor decides.
 */
function excerptUseLabel(hit: HybridRagHit): string | null {
  switch (hit.category) {
    case "SOLUTION":
      return SOLUTION_EXCERPT_LABEL;
    case "ASSIGNMENT":
    case "UNSURE":
      return ASSIGNMENT_EXCERPT_LABEL;
    default:
      return null;
  }
}

const NO_TOPICS: readonly string[] = [];

function topicsFor(hit: HybridRagHit, topicsByMaterial: LearnerTopicsByMaterial) {
  return hit.materialId ? (topicsByMaterial.get(hit.materialId) ?? NO_TOPICS) : NO_TOPICS;
}

/**
 * One query for every material the turn retrieved (a handful — retrieval caps
 * hits per call), served by `course_topic_sources(materialId)`.
 */
export async function loadLearnerTopicsByMaterial(
  courseId: string,
  hits: readonly HybridRagHit[],
): Promise<LearnerTopicsByMaterial> {
  const materialIds = [...new Set(hits.flatMap((hit) => (hit.materialId ? [hit.materialId] : [])))];
  if (materialIds.length === 0) return new Map();

  try {
    const rows = await prisma.courseTopicSource.findMany({
      where: {
        materialId: { in: materialIds },
        topic: { courseId, deletedAt: null, ...LEARNER_TOPIC_WHERE },
      },
      select: { materialId: true, topic: { select: { name: true } } },
      orderBy: { topic: { name: "asc" } },
    });
    const topicsByMaterial = new Map<string, string[]>();
    for (const row of rows) {
      const names = topicsByMaterial.get(row.materialId) ?? [];
      names.push(row.topic.name);
      topicsByMaterial.set(row.materialId, names);
    }
    return topicsByMaterial;
  } catch (error) {
    // A missing topic line beats a failed answer, and it still names no file.
    console.error("[learner-sources] topic lookup failed", { courseId, error });
    return new Map();
  }
}

/**
 * The hits a student turn may point to as sources (#1910): lecture material
 * only. Assignment, solution and unsure excerpts can shape the reply, but their
 * titles and topics never appear under it.
 */
export function learnerCitableHits<T extends HybridRagHit>(hits: readonly T[]): T[] {
  return hits.filter((hit) => excerptUseLabel(hit) === null);
}

/**
 * The topics these excerpts cover, each once, in first-seen order: a student's
 * "Topics:" line. Only lecture material counts as a source (#1910): assignment,
 * solution and unsure excerpts may shape the reply but are never pointed to.
 */
export function learnerTopicLabels(
  hits: readonly HybridRagHit[],
  topicsByMaterial: LearnerTopicsByMaterial,
): string[] {
  const labels: string[] = [];
  for (const hit of learnerCitableHits(hits)) {
    for (const name of topicsFor(hit, topicsByMaterial)) {
      if (!labels.includes(name)) labels.push(name);
    }
  }
  return labels;
}

/**
 * Excerpt headers for a student's prompt: a per-file source number and its
 * topics (or a neutral label), so the model can tell decks apart (#2240) but has
 * no file name to repeat. Every excerpt of one material gets the same number.
 */
export function learnerExcerptHeader(topicsByMaterial: LearnerTopicsByMaterial): RagExcerptHeader {
  const sourceNumbers = new Map<string, number>();
  // A capped copy carries its full text, so it keeps the number of the hit it came from.
  const keyFor = (hit: HybridRagHit) =>
    hit.materialId ?? `content:${hit.fullContent ?? hit.content}`;
  return (hit) => {
    const key = keyFor(hit);
    const number = sourceNumbers.get(key) ?? sourceNumbers.size + 1;
    sourceNumbers.set(key, number);
    const topics = topicsFor(hit, topicsByMaterial);
    const label =
      topics.length > 0 ? `**Topics**: ${topics.join(", ")}` : LEARNER_EXCERPT_FALLBACK_LABEL;
    const named =
      (hit.namedInQuestion ? " · named in the question" : "") +
      (hit.lastOfMaterial ? " · last slides" : "");
    const use = excerptUseLabel(hit);
    return `**Source ${number}**${named} · ${label}${use ? ` · ${use}` : ""}\n`;
  };
}

/** A student's getInformation result: the same excerpts, with topics in place of file titles. */
export function toLearnerRagHits(
  hits: readonly HybridRagHit[],
  topicsByMaterial: LearnerTopicsByMaterial,
): LearnerRagHit[] {
  return hits.map((hit) => {
    const learnerHit: LearnerRagHit = {
      content: hit.content,
      similarity: hit.similarity,
      topics: [...topicsFor(hit, topicsByMaterial)],
    };
    const use = excerptUseLabel(hit);
    if (use) learnerHit.use = use;
    return learnerHit;
  });
}

/**
 * Whether a transcript reader may see course file names (#1963). Admins do. Every
 * other reader, owner or not, is checked against the chat's course with the
 * materials API's staff allow-list (`canViewMaterial`): the same platform role can
 * be a student in one course and a TA in another, and a reader who is a student
 * there, or has lost access, does not. Today only instructors and unit admins read
 * someone else's chat (§5c oversight, `courseChatViewPolicyKey`), but the check
 * does not lean on that, so a later sharing rule cannot show a student file names.
 * Nor does a course that shares its files with students (#2002): the check never
 * passes the course to `canViewMaterial`, so course chat still names no file to them.
 *
 * Every turn of a chat runs in its course (chat.ts rejects a mismatched course),
 * so the chat's course decides. One with no course left — the course was deleted
 * and the FK set null — fails closed: nobody can tell any more who the owner was.
 */
export async function readerSeesMaterialFiles(
  viewer: { id: string; role?: string | null },
  access: { chat: { courseId: string | null } },
): Promise<boolean> {
  if (viewer.role === "ADMIN") return true;
  if (!access.chat.courseId) return false;
  const { access: courseAccess } = await resolveCourseAccessGate(viewer, access.chat.courseId);
  return courseAccess !== null && canViewMaterial(courseAccess.level);
}

/**
 * The topic names a student may see in this course right now (#2002). A stored
 * turn keeps the topics it was answered with, so a learner transcript is
 * filtered through this on every read: a topic hidden since then drops out of
 * the history too. A chat with no course has no topics to show.
 */
export async function loadVisibleLearnerTopicNames(
  courseId: string | null,
): Promise<ReadonlySet<string>> {
  if (!courseId) return new Set();
  const topics = await prisma.courseTopic.findMany({
    where: { courseId, deletedAt: null, ...LEARNER_TOPIC_WHERE },
    select: { name: true },
  });
  return new Set(topics.map((topic) => topic.name));
}

/**
 * The titles of the files a student may see in this course right now (#2304), so
 * a stored "Based on" label for a file hidden since the turn drops out of history.
 */
export async function loadVisibleLearnerMaterialTitles(
  courseId: string | null,
): Promise<ReadonlySet<string>> {
  if (!courseId) return new Set();
  const gate = await materialGateFor(courseId, { level: "student", rank: 0 });
  const materials = await prisma.courseMaterial.findMany({
    // #1910: only lecture material is ever a student's source, so a label stored
    // before a file was recategorised drops out too.
    where: { courseId, deletedAt: null, ...gate, category: "LECTURE" },
    select: { title: true },
  });
  return new Set(materials.map((material) => material.title.trim()));
}
