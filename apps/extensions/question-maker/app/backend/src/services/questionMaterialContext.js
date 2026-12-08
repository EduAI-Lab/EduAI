import { prisma } from "../config/database.js";
import { getTopicMaterialContextFromCore } from "./coreApiService.js";

const messages = {
  QM_TOPIC_CONTEXT_AUTH_REQUIRED: "Sign in again to load files for the selected topics.",
  QM_TOPIC_CONTEXT_FORBIDDEN: "You no longer have access to the selected topics’ course files.",
  QM_SELECTED_TOPICS_UNAVAILABLE:
    "A selected topic is no longer available in Core. Refresh the course topics and select an active topic.",
  INVALID_SELECTED_TOPICS: "Select valid topics belonging to this course.",
  TOPICS_NOT_LINKED_TO_CORE:
    "Selected topics must be synced with Core before generating questions.",
  SELECTED_TOPICS_HAVE_NO_USABLE_FILES:
    "A selected topic has no usable course files. Link a processed file to each selected topic before generating questions.",
  TOO_MANY_TOPIC_FILES:
    "Too many files are linked to these topics. Select fewer topics before generating questions.",
};

export function materialContextError(code, status = 400) {
  return Object.assign(new Error(messages[code] ?? "Unable to load selected-topic course files."), {
    code,
    status,
    isMaterialContextError: true,
  });
}

export async function questionMaterialContext({
  qmCourseId,
  coreCourseId,
  topicIds,
  prompt,
  cookie,
  signal,
}) {
  // No selection means general generation. Invalid or unusable explicit selections
  // must still fail rather than silently dropping the requested source grounding.
  if (topicIds == null || (Array.isArray(topicIds) && topicIds.length === 0)) return [];
  if (
    !Array.isArray(topicIds) ||
    topicIds.length > 20 ||
    topicIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 128)
  ) {
    throw materialContextError("INVALID_SELECTED_TOPICS");
  }
  const ids = [...new Set(topicIds)];
  const topics = await prisma.topics.findMany({
    where: { courseId: qmCourseId, id: { in: ids } },
    select: { id: true, coreTopicId: true },
  });
  if (topics.length !== ids.length) throw materialContextError("INVALID_SELECTED_TOPICS");
  if (!coreCourseId || topics.some((topic) => !topic.coreTopicId)) {
    throw materialContextError("TOPICS_NOT_LINKED_TO_CORE", 422);
  }
  let result;
  try {
    result = await getTopicMaterialContextFromCore(
      coreCourseId,
      topics.map((topic) => topic.coreTopicId),
      {
        query: prompt,
        cookie,
        signal,
      },
    );
  } catch (error) {
    const status = Number(error?.status ?? error?.statusCode);
    if (status === 401) throw materialContextError("QM_TOPIC_CONTEXT_AUTH_REQUIRED", 401);
    if (status === 403) throw materialContextError("QM_TOPIC_CONTEXT_FORBIDDEN", 403);
    if (error?.code === "INVALID_SELECTED_TOPICS") {
      throw materialContextError("QM_SELECTED_TOPICS_UNAVAILABLE", 400);
    }
    if (messages[error?.code]) throw materialContextError(error.code, error.status);
    throw error;
  }
  if (
    !Array.isArray(result?.sources) ||
    !result.sources.length ||
    result.sources.some((source) => typeof source.text !== "string" || !source.text.trim())
  ) {
    throw materialContextError("SELECTED_TOPICS_HAVE_NO_USABLE_FILES", 422);
  }
  return result.sources;
}
