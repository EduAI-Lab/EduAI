import { Button, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, cn } from "@eduai/ui";
import {
  IconSettings,
  IconBooks,
  IconRobot,
  IconChevronDown,
  IconSend,
  IconPlayerStop,
  IconBrain,
  IconFocusCentered,
  IconBooksOff,
  IconLoader2,
  IconPaperclip,
} from "@tabler/icons-react";
import { useRef, useState } from "react";
import { ApiKeySettings } from "./api-key-settings";
import { useApiKeys } from "~/hooks/use-api-keys";
import { useMotionReducedPreference } from "~/components/assistive/ui-preferences-provider";
import { PromptInput, PromptInputTextarea } from "@eduai/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@eduai/ui";
import {
  ASSISTIVE_INPUT_ANCHOR_CLASS,
  CHAT_MESSAGE_INPUT_ID,
} from "~/components/assistive/active-highlight";
import { CHAT_ATTACHMENT_ACCEPT } from "~/lib/chat/attachment-types";
import type { ChatTextAttachment } from "~/lib/chat/chat-attachments";
import { ChatAttachmentChips } from "./chat-attachment-chips";
import { useChatAttachments } from "./use-chat-attachments";

export type ChatSubmitOptions = { experimental_attachments?: ChatTextAttachment[] };

interface ChatInputProps {
  input: string;
  isLoading: boolean;
  onInputChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** Return `false` when the send was swallowed so the composer keeps its attached files. */
  onSubmit: (e: React.FormEvent<HTMLFormElement>, options?: ChatSubmitOptions) => boolean | void;
  onStop?: () => void;
  selectedCourseId: string | null;
  setSelectedCourseId: (value: string | null) => void;
  availableCourses: Array<{ id: string; name: string; code: string; label?: string }>;
  /**
   * Which field of `availableCourses` the selector keys/emits: "code"
   * (default — matches learning-mode chat's `?courseCode=` URL param and
   * persisted `chat.courseCode` contract) or "id". Course.code is NOT
   * globally unique (only (code, startDate, section) is — #1659 review), so
   * instructor chat, whose loader already resolves a real course id, keys by
   * "id" instead so duplicate-code offerings can't collide.
   */
  courseSelectionKey?: "code" | "id";
  selectedModel: string;
  setSelectedModel: (value: string) => void;
  chatModels: Array<{
    id: string;
    name: string;
    description: string;
    provider: string;
    maxTokens?: number;
    supportsImages?: boolean;
    supportsTools?: boolean;
  }>;
  selectedModelInfo?: {
    id: string;
    name: string;
    description: string;
    provider: string;
    maxTokens?: number;
    supportsImages?: boolean;
    supportsTools?: boolean;
  };
  showCourseSelector?: boolean;
  adhdAssist?: boolean;
  onAdhdAssistChange?: (v: boolean) => void;
  /** True while the latest response is being re-generated for the toggled Assist mode (#1246). */
  assistBusy?: boolean;
  focusMode?: boolean;
  onFocusModeChange?: (v: boolean) => void;
  assistiveHighlight?: boolean;
  systemPrompt?: string | null;
  onSystemPromptSave?: (p: string | null) => void;
  disabledReason?: string;
  /** #1902: show the paperclip and accept dropped files. */
  attachmentsEnabled?: boolean;
}

// #2249: sized up from h-7/11px — testers found the composer controls too small.
const TOOLBAR_CHIP =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border/50 bg-background/80 px-2.5 text-[13px] font-medium text-foreground/80 transition-colors hover:border-border hover:bg-muted hover:text-foreground";

const ATTACHMENT_HINT_ID = "chat-attachment-send-hint";

const ASSISTIVE_MODE_HINT_ID = "chat-assistive-mode-hint";
/** #2246: testers didn't know what the toggle does, so say it on the control itself. */
const ASSISTIVE_MODE_DESCRIPTION =
  "Gives each answer a short summary, short steps and a clear next step, so it's easier to read and stay focused. Replies may take a little longer.";

const TOOLBAR_ICON_BUTTON =
  "h-9 w-9 rounded-lg border border-border/50 bg-background/80 p-0 text-foreground/75 hover:bg-muted hover:text-foreground";

const TOOLBAR_CHIP_ACTIVE = "border-border bg-muted text-foreground";

/** Solid accent fill — accent-foreground is light, so never pair it with bg-accent/10. */
const TOOLBAR_TOGGLE_ACTIVE =
  "border-accent bg-accent text-accent-foreground shadow-sm hover:bg-accent hover:text-accent-foreground";

export function ChatInput({
  input,
  isLoading,
  onInputChange,
  onSubmit,
  onStop,
  selectedCourseId,
  setSelectedCourseId,
  availableCourses,
  courseSelectionKey = "code",
  selectedModel,
  setSelectedModel,
  chatModels,
  selectedModelInfo,
  showCourseSelector = true,
  adhdAssist = false,
  onAdhdAssistChange,
  assistBusy = false,
  focusMode = false,
  onFocusModeChange,
  assistiveHighlight = false,
  systemPrompt,
  onSystemPromptSave,
  disabledReason,
  attachmentsEnabled = true,
}: ChatInputProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { apiKeys, isProviderConfigured, updateProviderSettings, removeProviderSettings } =
    useApiKeys();

  const attachments = useChatAttachments();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleValueChange = (value: string) => {
    const event = {
      target: { value },
      currentTarget: { value },
    } as React.ChangeEvent<HTMLInputElement>;
    onInputChange(event);
  };

  // A regenerate-in-flight preview must block a normal send too — otherwise
  // the send uses the pre-toggle mode while the preview can later flip it,
  // leaving the new answer and the toggle out of sync (#1365 review).
  const canSend =
    !isLoading &&
    !assistBusy &&
    !disabledReason &&
    input.trim().length > 0 &&
    !attachments.isBlocking;

  // Why a typed message can't go yet — shown instead of a silent no-op (#2212).
  const attachmentHint = attachments.items.some((item) => item.status === "pending")
    ? "Wait for the file to finish uploading before sending."
    : attachments.items.some((item) => item.status === "failed")
      ? "Remove or retry the file that couldn't be attached before sending."
      : null;
  const [sendBlocked, setSendBlocked] = useState(false);
  if (sendBlocked && attachmentHint === null) setSendBlocked(false);
  const showAttachmentHint = sendBlocked && attachmentHint !== null;

  const handleSubmit = () => {
    if (!canSend) {
      if (attachments.isBlocking && input.trim().length > 0) setSendBlocked(true);
      return;
    }
    setSendBlocked(false);
    const formEvent = {
      preventDefault: () => {},
      currentTarget: {} as HTMLFormElement,
    } as React.FormEvent<HTMLFormElement>;
    const sent =
      attachments.attachments.length > 0
        ? onSubmit(formEvent, { experimental_attachments: attachments.attachments })
        : onSubmit(formEvent);
    if (sent !== false) attachments.clear();
  };

  const selectedCourse = selectedCourseId
    ? availableCourses.find((c) => c[courseSelectionKey] === selectedCourseId)
    : undefined;
  const selectedCourseLabel = selectedCourseId
    ? (selectedCourse?.label ?? selectedCourse?.code ?? selectedCourseId)
    : null;

  const controlsDisabled = !!disabledReason;
  const motionReduced = useMotionReducedPreference();
  const chipPress = motionReduced
    ? ""
    : "transition-[transform,background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.34,1.2,0.64,1)] active:scale-[0.96]";

  return (
    <>
      <div className="shrink-0 border-t border-border/40 bg-background/95 backdrop-blur-sm">
        <div className="mx-auto max-w-5xl px-2 pb-3 pt-2 md:px-3">
          {disabledReason === "no-courses" && (
            <div className="mb-2.5 flex items-start gap-2 rounded-xl bg-muted/60 p-3">
              <IconBooksOff size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">
                Chat is disabled — you are not enrolled in any courses. Once you're enrolled in a
                course, you can start chatting.
              </span>
            </div>
          )}

          <div
            data-testid="chat-composer"
            onDragOver={(e) => {
              if (attachmentsEnabled) e.preventDefault();
            }}
            onDrop={(e) => {
              // Always claim the drop so the browser never navigates to the file.
              if (!attachmentsEnabled) return;
              e.preventDefault();
              if (controlsDisabled || isLoading) return;
              attachments.add(Array.from(e.dataTransfer.files));
            }}
            className={cn(
              "overflow-hidden rounded-2xl border border-border/60 bg-muted/10 shadow-sm transition-[box-shadow,border-color,transform] duration-300 ease-out focus-within:border-border/80 focus-within:shadow-md",
              !motionReduced && "focus-within:scale-[1.004]",
              assistiveHighlight && ASSISTIVE_INPUT_ANCHOR_CLASS,
              controlsDisabled && "pointer-events-none opacity-40",
            )}
          >
            {attachmentsEnabled && (attachments.items.length > 0 || attachments.limitError) && (
              <div className="px-3 pt-2.5">
                <ChatAttachmentChips
                  items={attachments.items}
                  onRemove={attachments.remove}
                  onRetry={attachments.retry}
                />
                {attachments.limitError && (
                  <p className="mt-1 text-xs text-destructive">{attachments.limitError}</p>
                )}
                <p
                  id={ATTACHMENT_HINT_ID}
                  role="status"
                  aria-live="polite"
                  className={cn("text-xs text-muted-foreground", showAttachmentHint && "mt-1")}
                >
                  {showAttachmentHint ? attachmentHint : null}
                </p>
              </div>
            )}
            <PromptInput
              value={input}
              onValueChange={handleValueChange}
              onSubmit={handleSubmit}
              isLoading={isLoading}
              className="cursor-text border-none bg-transparent p-0 shadow-none"
            >
              <PromptInputTextarea
                id={CHAT_MESSAGE_INPUT_ID}
                placeholder={
                  disabledReason === "switching-course"
                    ? "Switching courses…"
                    : selectedCourseLabel
                      ? `Ask about ${selectedCourseLabel}…`
                      : "Ask anything…"
                }
                disabled={isLoading || assistBusy || !!disabledReason}
                onPaste={(e) => {
                  // Same gate as a drop: pasting an image or file attaches it.
                  if (!attachmentsEnabled || controlsDisabled || isLoading) return;
                  if (attachments.paste(e.clipboardData)) e.preventDefault();
                }}
                className="max-h-[144px] min-h-[56px] resize-none border-none bg-transparent px-4 py-3.5 text-[17px] text-foreground placeholder:text-muted-foreground/50 dark:placeholder:text-muted-foreground focus-visible:ring-0 focus-visible:ring-offset-0 disabled:opacity-60"
              />
            </PromptInput>

            {/* The toolbar wraps instead of scrolling sideways: in a narrow composer (a
                phone, or beside the chat history) the larger course and model chips would
                otherwise push Assistive Mode out of view (#2246). */}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/40 px-2 py-1.5">
              <div className="contents">
                {showCourseSelector && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        disabled={controlsDisabled}
                        className={cn(
                          TOOLBAR_CHIP,
                          "max-w-full",
                          chipPress,
                          selectedCourseId && TOOLBAR_CHIP_ACTIVE,
                        )}
                      >
                        <IconBooks size={15} stroke={2} className="hidden sm:block" />
                        <span className="shrink-0">
                          {selectedCourseLabel ? "Switch course" : "Choose course"}
                        </span>
                        {selectedCourseLabel && (
                          <span className="max-w-[110px] truncate border-l border-border pl-1">
                            {selectedCourseLabel}
                          </span>
                        )}
                        <IconChevronDown size={12} stroke={2.5} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" side="top" className="min-w-[220px]">
                      {availableCourses.map((course) => (
                        <DropdownMenuItem
                          key={course.id}
                          onSelect={() => setSelectedCourseId(course[courseSelectionKey])}
                          className={
                            selectedCourseId === course[courseSelectionKey] ? "bg-primary/5" : ""
                          }
                        >
                          <span className="mr-1 font-semibold">{course.label ?? course.code}</span>
                          <span className="truncate text-muted-foreground">— {course.name}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={controlsDisabled}
                      className={cn(TOOLBAR_CHIP, chipPress, TOOLBAR_CHIP_ACTIVE)}
                    >
                      <IconRobot size={15} stroke={2} />
                      <span className="max-w-[150px] truncate">
                        {selectedModelInfo?.name ?? "Model"}
                      </span>
                      <IconChevronDown size={12} stroke={2.5} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" side="top" className="min-w-[200px]">
                    {chatModels.map((model) => (
                      <DropdownMenuItem
                        key={model.id}
                        onSelect={() => setSelectedModel(model.id)}
                        className={selectedModel === model.id ? "bg-primary/5" : ""}
                      >
                        <span className="font-semibold">{model.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                {(onAdhdAssistChange || onFocusModeChange) && (
                  <span
                    aria-hidden
                    className="mx-0.5 hidden h-5 w-px shrink-0 bg-border/60 sm:block"
                  />
                )}

                {onAdhdAssistChange && (
                  <TooltipProvider delayDuration={300}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          disabled={controlsDisabled || assistBusy || isLoading}
                          aria-pressed={adhdAssist}
                          aria-busy={assistBusy}
                          aria-label="Assistive Mode"
                          aria-describedby={ASSISTIVE_MODE_HINT_ID}
                          onClick={() => onAdhdAssistChange(!adhdAssist)}
                          className={cn(
                            TOOLBAR_CHIP,
                            chipPress,
                            adhdAssist && TOOLBAR_TOGGLE_ACTIVE,
                          )}
                        >
                          {assistBusy ? (
                            <IconLoader2 size={15} stroke={2} className="animate-spin" />
                          ) : (
                            <IconBrain size={15} stroke={2} />
                          )}
                          <span>Assistive Mode</span>
                          <span id={ASSISTIVE_MODE_HINT_ID} className="sr-only">
                            {ASSISTIVE_MODE_DESCRIPTION}
                          </span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-[260px]">
                        <p>
                          {assistBusy
                            ? "Re-generating the response for this mode…"
                            : ASSISTIVE_MODE_DESCRIPTION}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}

                {onFocusModeChange && (
                  <TooltipProvider delayDuration={300}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          disabled={controlsDisabled}
                          aria-pressed={focusMode}
                          aria-label="Focus mode"
                          onClick={() => onFocusModeChange(!focusMode)}
                          className={cn(
                            TOOLBAR_CHIP,
                            chipPress,
                            focusMode && TOOLBAR_TOGGLE_ACTIVE,
                          )}
                        >
                          <IconFocusCentered size={15} stroke={2} />
                          <span className="hidden sm:inline">Focus</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-[220px]">
                        <p>Dims everything except the current exchange.</p>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-1">
                {attachmentsEnabled && (
                  <>
                    <input
                      ref={fileInputRef}
                      data-testid="chat-attachment-input"
                      type="file"
                      multiple
                      accept={CHAT_ATTACHMENT_ACCEPT}
                      className="hidden"
                      onChange={(e) => {
                        attachments.add(Array.from(e.target.files ?? []));
                        e.target.value = "";
                      }}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={controlsDisabled || isLoading}
                      onClick={() => fileInputRef.current?.click()}
                      className={cn(TOOLBAR_ICON_BUTTON, chipPress)}
                      aria-label="Attach files"
                    >
                      <IconPaperclip size={17} stroke={2} />
                    </Button>
                  </>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={controlsDisabled}
                  onClick={() => setSettingsOpen(true)}
                  className={cn(TOOLBAR_ICON_BUTTON, chipPress)}
                  aria-label="Chat settings"
                >
                  <IconSettings size={17} stroke={2} />
                </Button>

                {isLoading && onStop ? (
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="Stop generating"
                    className={cn(
                      "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border/60 bg-muted/40 text-muted-foreground transition-colors hover:bg-muted/70",
                      chipPress,
                    )}
                  >
                    <IconPlayerStop size={18} stroke={2} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!canSend}
                    aria-label="Send message"
                    title={attachmentHint ?? undefined}
                    aria-describedby={showAttachmentHint ? ATTACHMENT_HINT_ID : undefined}
                    className={cn(
                      "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all duration-200 ease-[cubic-bezier(0.34,1.2,0.64,1)]",
                      !motionReduced && canSend && "hover:scale-105 active:scale-95",
                      canSend
                        ? "bg-primary text-primary-foreground hover:opacity-90"
                        : "border border-border/50 bg-muted text-muted-foreground",
                    )}
                  >
                    <IconSend size={18} stroke={2.5} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <ApiKeySettings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        apiKeys={apiKeys}
        isProviderConfigured={isProviderConfigured}
        onUpdateProvider={updateProviderSettings}
        onRemoveProvider={removeProviderSettings}
        systemPrompt={systemPrompt}
        onSystemPromptSave={onSystemPromptSave}
      />
    </>
  );
}
