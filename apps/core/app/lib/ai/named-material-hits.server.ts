import { findUncoveredCourseItemRefs, titleNamesCourseItem } from "~/lib/ai/course-grounding";
import type { AccessLevel } from "~/lib/auth/course-access.server";
import type { HybridRagHit } from "~/lib/chat-rag";
import { materialGateFor } from "~/lib/materials/viewable-material.server";
import prisma from "~/lib/prisma.server";

/** Chunks taken from a named material, leaving room for the search's own hits. */
const NAMED_MATERIAL_MAX_CHUNKS = 3;

/**
 * "Give me the solution to Assignment 2 Question 1" names a file but says
 * nothing about its content, so the similarity search misses it (#2278). When
 * the question names a course item no hit covers and a material's title names
 * it, put that material's opening chunks first.
 * shortcut: takes the first chunks in file order, not the ones about the named
 * question; rank them by the query if later questions in long files get missed.
 */
export async function withNamedMaterialHits(
  question: string,
  courseId: string,
  hits: HybridRagHit[],
  /** Students only see materials visible to them (`materialGateFor`). */
  access: AccessLevel,
): Promise<HybridRagHit[]> {
  const refs = findUncoveredCourseItemRefs(question, hits);
  if (refs.length === 0) return hits;

  const materials = await prisma.courseMaterial.findMany({
    where: {
      courseId,
      deletedAt: null,
      status: "READY",
      ...(await materialGateFor(courseId, access)),
    },
    select: { id: true, title: true },
  });
  const named = materials.filter((material) =>
    refs.some((ref) => titleNamesCourseItem(material.title, ref)),
  );
  if (named.length === 0) return hits;

  const titleById = new Map(named.map((material) => [material.id, material.title]));
  // One query per file: a shared `take` let the first-sorted file fill every slot.
  const perMaterial = await Promise.all(
    named.map((material) =>
      prisma.materialChunk.findMany({
        where: { materialId: material.id },
        orderBy: { index: "asc" },
        take: NAMED_MATERIAL_MAX_CHUNKS,
        select: { content: true, materialId: true },
      }),
    ),
  );
  // Files take turns, so "Assignment 2 and Assignment 3" gets chunks from both.
  const chunks: (typeof perMaterial)[number] = [];
  for (let round = 0; round < NAMED_MATERIAL_MAX_CHUNKS; round++) {
    for (const list of perMaterial) {
      if (round < list.length && chunks.length < NAMED_MATERIAL_MAX_CHUNKS)
        chunks.push(list[round]);
    }
  }
  const namedHits = chunks.map((chunk) => ({
    content: chunk.content,
    // Matched by name, not by vector, so it ranks above every search hit.
    similarity: 1,
    materialTitle: titleById.get(chunk.materialId) ?? "",
    materialId: chunk.materialId,
  }));
  return [...namedHits, ...hits];
}
