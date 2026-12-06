import { isString } from "@eduai/ui/primitive-union";
import type { Topic } from "@/types/topic";

export interface QuestionTopicSelection {
  primaryTopicId: string;
  secondaryTopicIds: string[];
}

const storageKey = (userId: string, courseId: number) =>
  `qm:question-topics:${encodeURIComponent(userId)}:${courseId}`;

export function loadQuestionTopicPreferences(
  userId: string | undefined,
  courseId: number,
  topics: readonly Pick<Topic, "id">[],
): QuestionTopicSelection {
  const available = new Set(topics.map((topic) => String(topic.id)));
  let primaryTopicId = topics[0] ? String(topics[0].id) : "";
  let secondaryTopicIds: string[] = [];
  if (!userId) return { primaryTopicId, secondaryTopicIds };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(userId, courseId)) ?? "null");
    if (isString(saved?.primaryTopicId) && available.has(saved.primaryTopicId)) {
      primaryTopicId = saved.primaryTopicId;
    }
    if (Array.isArray(saved?.secondaryTopicIds)) {
      secondaryTopicIds = [
        ...new Set<string>(
          saved.secondaryTopicIds.filter(
            (id: string) => isString(id) && available.has(id) && id !== primaryTopicId,
          ),
        ),
      ];
    }
  } catch {
    // Browser storage is optional; unavailable or damaged preferences use defaults.
  }
  return { primaryTopicId, secondaryTopicIds };
}

export function saveQuestionTopicPreferences(
  userId: string | undefined,
  courseId: number,
  selection: QuestionTopicSelection,
) {
  if (!userId) return;
  try {
    localStorage.setItem(storageKey(userId, courseId), JSON.stringify(selection));
  } catch {
    // Saving a preference must never block authoring a question.
  }
}
