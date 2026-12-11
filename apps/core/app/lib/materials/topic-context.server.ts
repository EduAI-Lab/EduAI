import { Prisma } from "@prisma/client";
import prisma from "~/lib/prisma.server";
import { MATERIAL_TOPIC_WHERE } from "~/lib/topics/material-topics.server";

const MAX_FILES = 40;
const MAX_CONTEXT_CHARS = 48_000;

type MaterialContextSource = { id: string; title: string; topicIds: string[]; text: string };

export class TopicContextError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code);
  }
}

/** Staff-only caller: scope files by live, accepted topic links before reading any text. */
export async function getTopicMaterialContext(courseId: string, topicIds: string[], query: string) {
  const topics = await prisma.courseTopic.findMany({
    where: { courseId, id: { in: topicIds }, ...MATERIAL_TOPIC_WHERE },
    select: { id: true, name: true },
  });
  if (topics.length !== topicIds.length)
    throw new TopicContextError("INVALID_SELECTED_TOPICS", 400);

  const materials = await prisma.courseMaterial.findMany({
    where: {
      courseId,
      deletedAt: null,
      status: "READY",
      duplicateOfId: null,
      derivedTopics: { some: { topicId: { in: topicIds }, topic: MATERIAL_TOPIC_WHERE } },
    },
    select: {
      id: true,
      title: true,
      derivedTopics: {
        where: { topicId: { in: topicIds }, topic: MATERIAL_TOPIC_WHERE },
        select: { topicId: true },
      },
    },
    orderBy: { id: "asc" },
    take: MAX_FILES + 1,
  });
  if (materials.length > MAX_FILES) throw new TopicContextError("TOO_MANY_TOPIC_FILES", 422);

  // Rank passages inside each eligible file. A limited query keeps the result bounded
  // while searching the whole document, rather than always using its first page.
  // A whole generation prompt contains many instruction words. Requiring all
  // of them to occur in one passage would make every relevance score zero.
  const words =
    [...topics.map((topic) => topic.name), query].join(" ").match(/[\p{L}\p{N}]+/gu) ?? [];
  const queryText = [...new Set(words)].slice(0, 150).join(" OR ");
  if (!materials.length) throw new TopicContextError("SELECTED_TOPICS_HAVE_NO_USABLE_FILES", 422);
  const perFileChars = Math.floor(MAX_CONTEXT_CHARS / materials.length);
  const rows = await prisma.$queryRaw<
    { materialId: string; chunks: string[] | null; fallbackText: string | null }[]
  >`
    SELECT m.id AS "materialId", passages.chunks,
      left(m."rawText", ${perFileChars}::integer) AS "fallbackText"
    FROM course_materials m
    CROSS JOIN LATERAL (
      SELECT array_agg(ranked.content ORDER BY ranked.relevance DESC, ranked."index" ASC) AS chunks
      FROM (
        SELECT c.content, c."index",
          ts_rank_cd(c.content_tsv, websearch_to_tsquery('english', ${queryText})) AS relevance
        FROM material_chunks c
        WHERE c."materialId" = m.id AND length(trim(c.content)) > 0
        ORDER BY relevance DESC, c."index" ASC
        LIMIT 4
      ) ranked
    ) passages
    WHERE m.id IN (${Prisma.join(materials.map((material) => material.id))})
      AND m."courseId" = ${courseId}
      AND m."deletedAt" IS NULL AND m.status = 'READY' AND m."duplicateOfId" IS NULL
  `;
  const rowsByFile = new Map(rows.map((row) => [row.materialId, row]));
  const sources: MaterialContextSource[] = [];
  for (const material of materials) {
    const row = rowsByFile.get(material.id);
    const chunks = row?.chunks ?? [];
    const passageChars = Math.floor(perFileChars / Math.max(1, chunks.length));
    const text =
      chunks
        .map((content) => content.slice(0, passageChars))
        .join("\n\n")
        .slice(0, perFileChars)
        .trim() || row?.fallbackText?.trim();
    if (text)
      sources.push({
        id: material.id,
        title: material.title,
        topicIds: material.derivedTopics.map((link) => link.topicId),
        text,
      });
  }
  if (topicIds.some((id) => !sources.some((source) => source.topicIds.includes(id)))) {
    throw new TopicContextError("SELECTED_TOPICS_HAVE_NO_USABLE_FILES", 422);
  }
  return { sources };
}
