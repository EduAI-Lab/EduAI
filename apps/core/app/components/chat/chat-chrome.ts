import { createContext, useContext } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

/** What the open conversation reports up so the frame around it can stay put. */
export type ChatChromeBridge = {
  courseCode?: string | null;
  focusMode: boolean;
  activeChatId: string | null;
  liveMessageCount: number;
};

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
