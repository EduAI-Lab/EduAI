import {
  extractDeckRefs,
  findUncoveredCourseItemRefs,
  titleNamesCourseItem,
  titleNamesDeck,
} from "~/lib/ai/course-grounding";
import type { AccessLevel } from "~/lib/auth/course-access.server";
import type { HybridRagHit } from "~/lib/chat-rag";
import { materialGateFor } from "~/lib/materials/viewable-material.server";
import prisma from "~/lib/prisma.server";

/** Chunks taken from named materials, leaving room for the search's own hits. */
const NAMED_MATERIAL_MAX_CHUNKS = 3;

/** Chunks read per lookup before picking; a lecture deck is ~10-30 chunks. */
const NAMED_MATERIAL_SCAN_LIMIT = 200;

/** A chunk of a named material, with its position in the file. */
export type NamedChunk = { content: string; materialId: string; index: number };

/** Words that say nothing about which slide is meant. */
const IGNORED_WORDS = new Set([
  "what",
  "which",
  "where",
  "when",
  "there",
  "this",
  "that",
  "these",
  "those",
  "with",
  "from",
  "about",
  "your",
  "have",
  "does",
  "give",
  "show",
  "tell",
  "solve",
  "please",
  "answer",
  "answers",
  "question",
  "questions",
  "slide",
  "slides",
  "deck",
  "lecture",
  "notes",
  "course",
  "assignment",
  "the",
  "and",
  "for",
  "end",
  "last",
  "final",
]);

/** Question words worth finding in a slide. Students say "iClicker"; the slides say "Clicker". */
function questionWords(question: string): string[] {
  const words = question.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return [...new Set(words.map((word) => (word === "iclicker" ? "clicker" : word)))].filter(
    (word) => !IGNORED_WORDS.has(word),
  );
}

/**
 * The chunks of the named materials that best fit the question (#2240): the
 * ones sharing most of its words, and for "the end of" / "the last" the latest
 * slides. Returned in slide order so the model reads them as the deck runs.
 */
export function pickNamedChunks(
  chunks: readonly NamedChunk[],
  question: string,
  max: number,
): NamedChunk[] {
  const words = questionWords(question);
  const fromEnd = /\b(?:end|last|final)\b/i.test(question);
  const score = (chunk: NamedChunk) => {
    const text = chunk.content.toLowerCase();
    return words.filter((word) => text.includes(word)).length;
  };
  return [...chunks]
    .sort((a, b) => score(b) - score(a) || (fromEnd ? b.index - a.index : a.index - b.index))
    .slice(0, max)
    .sort((a, b) => a.materialId.localeCompare(b.materialId) || a.index - b.index);
}

/**
 * "Give me the solution to Assignment 2 Question 1" or "the clicker questions
 * in slide deck 2" names a file but says little about its content, so the
 * similarity search misses it or mixes in other decks (#2278, #2240). When the
 * question names a graded item no hit covers, or a lecture deck, and a
 * material's title names it, put that material's best-fitting chunks first.
 */
export async function withNamedMaterialHits(
  question: string,
  courseId: string,
  hits: HybridRagHit[],
  /** Students only see materials visible to them (`materialGateFor`). */
  access: AccessLevel,
): Promise<HybridRagHit[]> {
  const items = findUncoveredCourseItemRefs(question, hits);
  const decks = extractDeckRefs(question);
  if (items.length === 0 && decks.length === 0) return hits;

  const materials = await prisma.courseMaterial.findMany({
    where: {
      courseId,
      deletedAt: null,
      status: "READY",
      ...(await materialGateFor(courseId, access)),
    },
    select: { id: true, title: true },
  });
  const named = materials.filter(
    (material) =>
      items.some((ref) => titleNamesCourseItem(material.title, ref)) ||
      decks.some((ref) => titleNamesDeck(material.title, ref)),
  );
  if (named.length === 0) return hits;

  const titleById = new Map(named.map((material) => [material.id, material.title]));
  const chunks = await prisma.materialChunk.findMany({
    where: { materialId: { in: [...titleById.keys()] } },
    orderBy: [{ materialId: "asc" }, { index: "asc" }],
    take: NAMED_MATERIAL_SCAN_LIMIT,
    select: { content: true, materialId: true, index: true },
  });
  const seen = new Set(hits.map((hit) => hit.content));
  const namedHits = pickNamedChunks(
    chunks.filter((chunk) => !seen.has(chunk.content)),
    question,
    NAMED_MATERIAL_MAX_CHUNKS,
  ).map((chunk) => ({
    content: chunk.content,
    // Matched by name, not by vector, so it ranks above every search hit.
    similarity: 1,
    materialTitle: titleById.get(chunk.materialId) ?? "",
    materialId: chunk.materialId,
  }));
  return [...namedHits, ...hits];
}
