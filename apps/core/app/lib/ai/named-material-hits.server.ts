import {
  extractDeckRefs,
  isDeckTitle,
  findUncoveredCourseItemRefs,
  titleNamesCourseItem,
  titleNamesDeck,
} from "~/lib/ai/course-grounding";
import type { Prisma } from "@prisma/client";
import type { AccessLevel } from "~/lib/auth/course-access.server";
import type { HybridRagHit } from "~/lib/chat-rag";
import { materialGateFor } from "~/lib/materials/viewable-material.server";
import prisma from "~/lib/prisma.server";

/** Chunks taken from named materials, leaving room for the search's own hits. */
const NAMED_MATERIAL_MAX_CHUNKS = 3;

/** Chunks read per named file before picking; a lecture deck is ~10-30 chunks. */
const NAMED_MATERIAL_SCAN_LIMIT = 200;

/** More decks than this matching a topic name means the name is too vague to use. */
const MAX_DECKS_PER_NAME = 3;

/** A chunk of a named material, with its position in the file. */
export type NamedChunk = { content: string; materialId: string; index: number };

/** Words that say nothing about which slide or deck is meant. */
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
  "through",
  "walk",
  "over",
  "going",
  "cover",
  "discuss",
  "look",
  "teach",
  "find",
  "mean",
  "explain",
  "summarize",
  "summarise",
  "review",
  "understand",
  "describe",
  "help",
  "need",
  "want",
  "could",
  "would",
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
  "part",
]);

/** Words worth matching, lowercased. Students say "iClicker"; the slides say "Clicker". */
function contentWords(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return [...new Set(words.map((word) => (word === "iclicker" ? "clicker" : word)))].filter(
    (word) => !IGNORED_WORDS.has(word),
  );
}

/**
 * Short forms students use for a deck's topic. A general prefix rule matched
 * "class" to "classroom" and "java" to "javascript", so only these count.
 */
const SHORT_FORMS: ReadonlyArray<readonly [string, string]> = [
  ["intro", "introduction"],
  ["intro", "introductory"],
  ["prog", "programming"],
  ["calc", "calculus"],
  ["stats", "statistics"],
  ["algo", "algorithm"],
  ["algos", "algorithms"],
];

/** The same word, its plural, or a known short form ("intro" for "introduction"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.startsWith(short) && ["s", "es"].includes(long.slice(short.length))) return true;
  return SHORT_FORMS.some(([form, word]) => form === short && word === long);
}

/**
 * The words a student uses to name a deck by its topic, from the few words
 * before "slides", "deck" or "lecture": "the end of the intro to java slides"
 * gives ["intro", "java"]. Students only know a deck by what its slides say,
 * never by the uploaded file's name or number (#2240).
 */
export function deckNameWords(question: string): string[] {
  const matches = question.matchAll(
    /((?:[\w'’,.-]+\s+){1,6}?)(?:slides?|slide\s*decks?|decks?|lectures?(?:\s+notes)?|powerpoint|ppt)\b/gi,
  );
  // "Can you post the slides again? I need the recursion lecture": the last mention names the deck.
  let words: string[] = [];
  for (const match of matches) {
    // "clicker questions in the loops slides": the name starts after the last "in"/"of".
    const name = match[1].split(/\b(?:in|of|from|on|at|about|for|within)\b/i).at(-1) ?? "";
    const found = contentWords(name);
    if (found.length > 0) words = found;
  }
  return words;
}

/**
 * What a deck is called: its file title split into words, plus its title
 * slide (the first chunk up to the first page break). Quoted text is dropped so
 * a textbook title in the acknowledgement ("Introduction to Java Programming")
 * doesn't name every deck.
 */
export function deckHeadline(title: string, firstChunk: string): string[] {
  // PDFs (pdf2md) mark pages with PAGE_BREAK; PPTX extraction opens each slide with "--- Slide N ---".
  const titleSlide = (
    firstChunk.split(/<!-- PAGE_BREAK -->|\n?--- Slide \d+ ---\n/).find((part) => part.trim()) ?? ""
  ).replace(/[“"][^”"]*[”"]/g, " ");
  const titleWords = title.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_()-]/g, " ");
  return contentWords(`${titleWords} ${titleSlide}`);
}

/** True when every word the student used appears in the deck's headline. */
export function headlineNamesDeck(
  nameWords: readonly string[],
  headline: readonly string[],
): boolean {
  return (
    nameWords.length > 0 &&
    nameWords.every((word) => headline.some((headlineWord) => sameWord(word, headlineWord)))
  );
}

/**
 * The chunks of the named materials that best fit the question (#2240): the
 * ones sharing most of its words, and for "the end of" / "the last" the latest
 * slides. Picks take turns across materials so two named decks both show, and
 * come back in slide order so the model reads them as each deck runs.
 */
export function pickNamedChunks(
  chunks: readonly NamedChunk[],
  question: string,
  max: number,
): NamedChunk[] {
  // The deck's own name is on its title slide; it says nothing about which slide is meant.
  const nameWords = deckNameWords(question);
  const words = contentWords(question).filter((word) => !nameWords.includes(word));
  // "the end of the loops slides", not "on the final exam" or "last week".
  const fromEnd = /\bend\s+of\b|\b(?:last|final)\s+(?:slides?|pages?|part|section)\b/i.test(
    question,
  );
  const score = (chunk: NamedChunk) => {
    const text = chunk.content.toLowerCase();
    return words.filter((word) => text.includes(word)).length;
  };
  const ranked = new Map<string, NamedChunk[]>();
  for (const chunk of chunks) {
    ranked.set(chunk.materialId, [...(ranked.get(chunk.materialId) ?? []), chunk]);
  }
  for (const list of ranked.values()) {
    list.sort((a, b) => score(b) - score(a) || (fromEnd ? b.index - a.index : a.index - b.index));
  }
  // The materials with the best-fitting chunk go first.
  const queues = [...ranked.values()].sort((a, b) => score(b[0]) - score(a[0]));
  const picked: NamedChunk[] = [];
  for (
    let round = 0;
    picked.length < max && queues.some((queue) => round < queue.length);
    round++
  ) {
    for (const queue of queues) {
      if (round < queue.length && picked.length < max) picked.push(queue[round]);
    }
  }
  return picked.sort((a, b) => a.materialId.localeCompare(b.materialId) || a.index - b.index);
}

/**
 * "Give me the solution to Assignment 2 Question 1" or "the practice at the end
 * of the intro to java slides" names a file but says little about its content,
 * so the similarity search misses it or mixes in other decks (#2278, #2240).
 * When the question names a graded item no hit covers, or a lecture deck by
 * number or by its topic, put that material's best-fitting chunks first,
 * marked as the material the student named.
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
  const nameWords = deckNameWords(question);
  if (items.length === 0 && decks.length === 0 && nameWords.length === 0) return hits;

  const where: Prisma.CourseMaterialWhereInput = {
    courseId,
    deletedAt: null,
    status: "READY",
    ...(await materialGateFor(courseId, access)),
  };
  // #1910: a student turn never sees a quiz, even one the question names.
  if (access.level === "student") where.category = { not: "QUIZ" };
  const materials = await prisma.courseMaterial.findMany({
    where,
    select: { id: true, title: true, category: true },
  });
  const named = materials.filter(
    (material) =>
      items.some((ref) => titleNamesCourseItem(material.title, ref)) ||
      decks.some((ref) => titleNamesDeck(material.title, ref)),
  );
  // Only lecture decks are named by topic; an assignment or lab titled "Recursion" is not one.
  const deckMaterials = materials.filter((material) => isDeckTitle(material.title));
  if (nameWords.length > 0 && deckMaterials.length > 0) {
    const titleSlides = await prisma.materialChunk.findMany({
      where: { materialId: { in: deckMaterials.map((material) => material.id) }, index: 0 },
      select: { materialId: true, content: true },
    });
    const titleById = new Map(materials.map((material) => [material.id, material.title]));
    const byTopic = titleSlides.filter((slide) =>
      headlineNamesDeck(
        nameWords,
        deckHeadline(titleById.get(slide.materialId) ?? "", slide.content),
      ),
    );
    if (byTopic.length <= MAX_DECKS_PER_NAME) {
      for (const slide of byTopic) {
        const material = materials.find((candidate) => candidate.id === slide.materialId);
        if (material && !named.includes(material)) named.push(material);
      }
    }
  }
  if (named.length === 0) return hits;
  // A named deck answers the question, so drop other decks' search hits; they only get
  // mixed in (#2240). Hits from the syllabus, assignments or no single file stay.
  const namesDeck = named.some(
    (material) => !items.some((ref) => titleNamesCourseItem(material.title, ref)),
  );
  const namedIds = new Set(named.map((material) => material.id));
  const otherDeckIds = new Set(
    materials
      .filter((material) => !namedIds.has(material.id) && isDeckTitle(material.title))
      .map((material) => material.id),
  );
  const keptHits = namesDeck
    ? hits.filter((hit) => !hit.materialId || !otherDeckIds.has(hit.materialId))
    : hits;

  const titleById = new Map(named.map((material) => [material.id, material.title]));
  const categoryById = new Map(named.map((material) => [material.id, material.category]));
  // One scan per file: a shared `take` let the first-sorted files use up the scan (#2240, #2278).
  const chunks = (
    await Promise.all(
      named.map((material) =>
        prisma.materialChunk.findMany({
          where: { materialId: material.id },
          orderBy: { index: "asc" },
          // One extra row says whether the file goes on past the limit.
          take: NAMED_MATERIAL_SCAN_LIMIT + 1,
          select: { content: true, materialId: true, index: true },
        }),
      ),
    )
  ).flat();
  // "last slides" only for decks, and not for a file cut off at the scan limit.
  const lastIndex = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    lastIndex.set(chunk.materialId, Math.max(lastIndex.get(chunk.materialId) ?? 0, chunk.index));
    counts.set(chunk.materialId, (counts.get(chunk.materialId) ?? 0) + 1);
  }
  const endsKnown = (materialId: string) =>
    isDeckTitle(titleById.get(materialId) ?? "") &&
    (counts.get(materialId) ?? 0) <= NAMED_MATERIAL_SCAN_LIMIT;
  // Per file: two decks can share a slide such as "Outline", and each should still show it.
  const seen = new Set(keptHits.map((hit) => `${hit.materialId ?? ""}\u0000${hit.content}`));
  // pickNamedChunks takes turns across files, so each named file gets a slot.
  const namedHits = pickNamedChunks(
    chunks.filter((chunk) => !seen.has(`${chunk.materialId}\u0000${chunk.content}`)),
    question,
    NAMED_MATERIAL_MAX_CHUNKS,
  ).map((chunk) => ({
    content: chunk.content,
    // Matched by name, not by vector, so it ranks above every search hit.
    similarity: 1,
    materialTitle: titleById.get(chunk.materialId) ?? "",
    materialId: chunk.materialId,
    category: categoryById.get(chunk.materialId),
    namedInQuestion: true,
    lastOfMaterial: endsKnown(chunk.materialId) && chunk.index === lastIndex.get(chunk.materialId),
  }));
  // A search hit from a named file is part of what the student named, so it gets the same marks.
  const lastContent = new Map(
    chunks
      .filter((chunk) => chunk.index === lastIndex.get(chunk.materialId))
      .map((chunk) => [chunk.materialId, chunk.content]),
  );
  const markedKept = keptHits.map((hit) =>
    hit.materialId && namedIds.has(hit.materialId)
      ? {
          ...hit,
          namedInQuestion: true,
          lastOfMaterial:
            endsKnown(hit.materialId) && lastContent.get(hit.materialId) === hit.content,
        }
      : hit,
  );
  return [...namedHits, ...markedKept];
}

/** The best similarity the search itself found; named hits carry a fixed 1 that isn't one. */
export function topSearchSimilarity(hits: readonly HybridRagHit[]): number | null {
  return hits.find((hit) => !hit.namedInQuestion)?.similarity ?? null;
}
