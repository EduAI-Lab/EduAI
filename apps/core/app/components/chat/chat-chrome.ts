import { createContext, useContext } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

/** What the open conversation reports up so the frame around it can stay put. */
export type ChatChromeBridge = {
  courseCode?: string | null;
  /**
   * The open chat's course id, for the rail's AI Tutor/Question Maker links
   * (review on #2360) — the URL itself can't carry this live: its handoff
   * `?courseId=` is stripped once read, and the composer's "clean URL" state
   * depends on that staying true (see chat-screen.tsx).
   */
  courseId?: string | null;
  focusMode: boolean;
  activeChatId: string | null;
  liveMessageCount: number;
};

/**
 * Course code published to the chat frame.
 *
 * A selected course always wins. While the open chat's course is still
 * resolving (the list is loading, or a blank chat is about to pick its
 * default), keep the code already on screen so the crumb does not flash.
 * Once that resolves to no course — a new chat with nothing to pick, or a
 * global chat that has none — publish null. Reusing the previous code there
 * leaves the last course in the breadcrumb for good.
 */
export function resolveChromeCourseCode({
  selectedCourseCode,
  previousCourseCode = null,
  pending,
}: {
  selectedCourseCode: string | null;
  previousCourseCode?: string | null;
  pending: boolean;
}): string | null {
  if (selectedCourseCode) return selectedCourseCode;
  if (pending) return previousCourseCode;
  return null;
}

/**
 * What the breadcrumb renders.
 *
 * `undefined` means the open chat has not reported yet, so the last code
 * stays up across that instant. A reported `null` is a conversation with no
 * course and clears the crumb.
 */
export function retainBreadcrumbCourseCode(
  reported: string | null | undefined,
  remembered: string | null,
): string | null {
  if (reported === undefined) return remembered;
  return reported;
}

export type ChatPageController = {
  newChat: () => void;
  selectChat: (id: string) => void;
};

export type ChatChromeApi = {
  setBridge: Dispatch<SetStateAction<ChatChromeBridge | null>>;
  controllerRef: MutableRefObject<ChatPageController | null>;
};

/**
 * Lives outside the route module. Importing the layout route from the chat
 * screen loads a second copy of that module, so a context created there never
 * reaches the screen and the screen draws a second shell.
 */
const ChatChromeContext = createContext<ChatChromeApi | null>(null);

/** Null when chat is rendered outside this layout (unit tests). */
export function useChatChrome(): ChatChromeApi | null {
  return useContext(ChatChromeContext);
}

export { ChatChromeContext };
