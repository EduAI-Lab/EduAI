import { useState } from "react";
import { IconHistory, IconMessagePlus, IconSearch, IconX } from "@tabler/icons-react";
import {
  Button,
  Input,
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
import { filterChatHistory } from "~/components/chat/chat-history-utils";
import { cn } from "~/lib/utils";

export type ChatHistoryPanelProps = Omit<ChatHistoryListProps, "className">;

function ChatHistorySearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <IconSearch
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onChange("");
          }
        }}
        placeholder="Search chats"
        aria-label="Search chats"
        className="h-8 pl-8 pr-8 text-[13px] [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <IconX className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** Search box over the loaded history, with the (filtered) list scrolling beneath it. */
function SearchableChatHistory({
  listClassName,
  searchClassName,
  ...props
}: ChatHistoryPanelProps & { listClassName: string; searchClassName: string }) {
  const [query, setQuery] = useState("");
  const filtered = filterChatHistory(props.chats, query);
  const showSearch = props.chats.length > 0 || query !== "";
  const noMatches = query.trim() !== "" && filtered.length === 0;

  return (
    <>
      {showSearch && (
        <div className={searchClassName}>
          <ChatHistorySearch value={query} onChange={setQuery} />
        </div>
      )}
      <div className={listClassName}>
        {noMatches ? (
          <p role="status" className="px-4 py-8 text-center text-[12px] text-muted-foreground">
            No chats match “{query.trim()}”.
          </p>
        ) : (
          <ChatHistoryList {...props} chats={filtered} />
        )}
      </div>
    </>
  );
}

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
      <SearchableChatHistory
        {...props}
        searchClassName="shrink-0 px-3 pt-3 pb-1"
        listClassName="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      />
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
          <SearchableChatHistory
            {...props}
            searchClassName="shrink-0 px-4 pt-3 pb-1"
            listClassName="min-h-0 flex-1 overflow-y-auto py-1"
            onSelect={(chatId) => {
              setOpen(false);
              props.onSelect(chatId);
            }}
            onNewChat={startNewChat}
          />
        </SheetContent>
      </Sheet>
    </TooltipProvider>
  );
}
