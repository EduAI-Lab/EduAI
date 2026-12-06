import { useState } from "react";
import { IconHistory, IconMessagePlus } from "@tabler/icons-react";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@eduai/ui";

import { ChatHistoryList, type ChatHistoryListProps } from "~/components/chat/chat-history-list";
import { cn } from "~/lib/utils";

export type ChatHistoryPanelProps = Omit<ChatHistoryListProps, "className">;

function NewChatButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" variant="outline" className="w-full justify-start" onClick={onClick}>
      <IconMessagePlus className="h-4 w-4" />
      New chat
    </Button>
  );
}

/** The chat page's own history column (#2208): New chat on top, past chats below. md+ only. */
export function ChatHistoryColumn({
  className,
  ...props
}: ChatHistoryPanelProps & { className?: string }) {
  return (
    <aside
      aria-label="Chat history"
      className={cn(
        "hidden h-full min-h-0 w-[240px] shrink-0 flex-col overflow-hidden border-r border-border/50 md:flex lg:w-[260px]",
        className,
      )}
    >
      <div className="shrink-0 border-b border-border/50 p-3">
        <NewChatButton onClick={props.onNewChat} />
      </div>
      <div className="scrollbar-hover min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
        <ChatHistoryList {...props} />
      </div>
    </aside>
  );
}

/**
 * Header buttons for when the column is hidden (mobile, or focus mode via
 * `alwaysVisible`): New chat, and History opening the list in a sheet.
 */
export function ChatHistoryHeaderActions({
  alwaysVisible = false,
  ...props
}: ChatHistoryPanelProps & { alwaysVisible?: boolean }) {
  const [open, setOpen] = useState(false);
  const visibility = alwaysVisible ? undefined : "md:hidden";
  const startNewChat = () => {
    setOpen(false);
    props.onNewChat();
  };

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="New chat"
            className={cn("h-8 w-8", visibility)}
            onClick={startNewChat}
          >
            <IconMessagePlus className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">New chat</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open chat history"
            className={cn("h-8 w-8", visibility)}
            onClick={() => setOpen(true)}
          >
            <IconHistory className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Chat history</TooltipContent>
      </Tooltip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="left"
          className="flex w-[320px] flex-col gap-0 p-0 sm:w-[360px]"
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <SheetHeader className="border-b border-border px-5 pb-3 pt-5">
            <SheetTitle className="text-[15px]">Chat history</SheetTitle>
            <SheetDescription className="text-[13px]">
              Pick up a past conversation or start a new one.
            </SheetDescription>
          </SheetHeader>
          <div className="border-b border-border px-4 py-3">
            <NewChatButton onClick={startNewChat} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            <ChatHistoryList
              {...props}
              onSelect={(chatId) => {
                setOpen(false);
                props.onSelect(chatId);
              }}
              onNewChat={startNewChat}
            />
          </div>
        </SheetContent>
      </Sheet>
    </TooltipProvider>
  );
}
