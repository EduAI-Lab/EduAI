import { useCallback, useMemo, useRef, useState, useLayoutEffect } from "react";
import { Outlet, useMatches, useNavigate, useParams } from "react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@eduai/ui";

import {
  ChatChromeContext,
  retainBreadcrumbCourseCode,
  type ChatChromeApi,
  type ChatChromeBridge,
  type ChatPageController,
} from "~/components/chat/chat-chrome";
import { ChatHistoryColumn, ChatHistoryHeaderActions } from "~/components/chat/chat-history-panel";
import { withLiveMessageCount } from "~/components/chat/chat-history-utils";
import { CoreAppShell } from "~/components/layout/core-app-shell";
import { useChatHistory } from "~/hooks/api/use-chat-history";
import type { ChatBaseData } from "~/lib/chat/chat-route.server";

export type OwnChatHistory = ReturnType<typeof useChatHistory>;

function useChatShellUser() {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i--) {
    const data = matches[i]?.data;
    if (data instanceof Object && "user" in data && (data as ChatBaseData).user) {
      return (data as ChatBaseData).user;
    }
  }
  return null;
}

/**
 * The chat frame stays mounted while the open conversation changes. Switching
 * chats or starting a new one only swaps the transcript; the history column
 * and the rest of the page keep their size.
 */
export default function ChatLayout() {
  const history = useChatHistory({ scope: "own", limit: 50 });
  const user = useChatShellUser();
  const navigate = useNavigate();
  const params = useParams();
  const [bridge, setBridge] = useState<ChatChromeBridge | null>(null);
  const controllerRef = useRef<ChatPageController | null>(null);
  const api = useMemo<ChatChromeApi>(() => ({ setBridge, controllerRef }), []);

  const onNewChat = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.newChat();
      return;
    }
    navigate("/chat");
  }, [navigate]);

  const onSelect = useCallback(
    (id: string) => {
      if (controllerRef.current) {
        controllerRef.current.selectChat(id);
        return;
      }
      navigate(`/chat/${id}`);
    },
    [navigate],
  );

  useLayoutEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
    };
  }, []);

  const historyListProps = {
    chats: withLiveMessageCount(
      history.chats,
      bridge?.activeChatId ?? params.chatId ?? null,
      bridge?.liveMessageCount ?? 0,
    ),
    isLoading: history.isLoading,
    error: history.error,
    activeChatId: bridge?.activeChatId ?? params.chatId ?? null,
    onSelect,
    onNewChat,
    onRefresh: history.refresh,
  };

  // Before the open chat reports, keep the last code so a switch does not
  // flash the crumb. A reported null is a chat with no course and clears it.
  const courseCodeRef = useRef<string | null>(null);
  const reportedCourseCode = bridge ? (bridge.courseCode ?? null) : undefined;
  const courseCode = retainBreadcrumbCourseCode(reportedCourseCode, courseCodeRef.current);
  if (bridge) courseCodeRef.current = courseCode;

  return (
    <ChatChromeContext.Provider value={api}>
      {user ? (
        <CoreAppShell
          user={user}
          title="Course Chat"
          breadcrumbs={
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>Course Chat</BreadcrumbItem>
                {courseCode ? (
                  <>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      <BreadcrumbPage>{courseCode}</BreadcrumbPage>
                    </BreadcrumbItem>
                  </>
                ) : null}
              </BreadcrumbList>
            </Breadcrumb>
          }
          actions={
            <ChatHistoryHeaderActions {...historyListProps} alwaysVisible={bridge?.focusMode} />
          }
          chatApp={{ onNewChat, courseId: bridge?.courseId ?? null }}
          insetClassName="min-h-0 h-svh max-h-svh overflow-hidden"
          mainClassName="flex flex-1 min-h-0 flex-col overflow-hidden"
          providerClassName="h-svh max-h-svh overflow-hidden"
        >
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {!bridge?.focusMode && <ChatHistoryColumn {...historyListProps} />}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <Outlet context={history} />
            </div>
          </div>
        </CoreAppShell>
      ) : (
        <Outlet context={history} />
      )}
    </ChatChromeContext.Provider>
  );
}
