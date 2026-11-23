/**
 * @file The two study tools students reach for, Course Chat and AI Tutor, with
 * one name, icon and colour each (#2206). The app switcher, course cards, the
 * course page and the nav rail all draw them from here, so students see the
 * same tool in every place it appears.
 */
import { IconMessageChatbot, IconMessages, type Icon } from "@tabler/icons-react";

export type StudyToolId = "course-chat" | "ai-tutor";

export type StudyTool = {
  id: StudyToolId;
  name: string;
  icon: Icon;
  /** Brand accent as a CSS colour; tints the tool's icon and buttons. */
  color: string;
};

export const COURSE_CHAT_TOOL = {
  id: "course-chat",
  name: "Course Chat",
  icon: IconMessages,
  color: "oklch(0.570 0.170 340)",
} as const satisfies StudyTool;

export const AI_TUTOR_TOOL = {
  id: "ai-tutor",
  name: "AI Tutor",
  icon: IconMessageChatbot,
  color: "oklch(0.560 0.130 165)",
} as const satisfies StudyTool;

const STUDY_TOOLS: ReadonlyMap<string, StudyTool> = new Map<string, StudyTool>([
  [COURSE_CHAT_TOOL.id, COURSE_CHAT_TOOL],
  [AI_TUTOR_TOOL.id, AI_TUTOR_TOOL],
]);

/** The study tool an app id stands for, if it is one. */
export function studyToolFor(appId: string): StudyTool | undefined {
  return STUDY_TOOLS.get(appId);
}
