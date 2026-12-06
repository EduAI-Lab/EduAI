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
  const perFileChars = Math.floor(MAX_CONTEXT_CHARS / Math.max(1, materials.length));
  const sources: MaterialContextSource[] = [];
  for (const material of materials) {
    const rows = await prisma.$queryRaw<{ content: string }[]>`
      SELECT c.content FROM material_chunks c
      JOIN course_materials m ON m.id = c."materialId"
      WHERE c."materialId" = ${material.id} AND m."courseId" = ${courseId}
        AND m."deletedAt" IS NULL AND m.status = 'READY'
        AND length(trim(c.content)) > 0
      ORDER BY ts_rank_cd(c.content_tsv, websearch_to_tsquery('english', ${queryText})) DESC,
        c."index" ASC
      LIMIT 4
    `;
    const passageChars = Math.floor(perFileChars / Math.max(1, rows.length));
    let text = rows
      .map((row) => row.content.slice(0, passageChars))
      .join("\n\n")
      .slice(0, perFileChars)
      .trim();
    if (!text) {
      // READY materials can predate chunking. Never use an unrelated file as a fallback.
      const fallback = await prisma.$queryRaw<{ content: string | null }[]>`
        SELECT left("rawText", ${perFileChars}::integer) AS content FROM course_materials
        WHERE id = ${material.id} AND "courseId" = ${courseId}
          AND "deletedAt" IS NULL AND status = 'READY'
      `;
      text = fallback[0]?.content?.trim() ?? "";
    }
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
