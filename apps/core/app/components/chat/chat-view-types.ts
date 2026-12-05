import type { ChatErrorNotice } from "~/lib/chat-error-copy";
import type { ChatSubmitOptions } from "~/components/chat/chat-input";

export type ChatModelOption = {
  id: string;
  name: string;
  description: string;
  provider: string;
  maxTokens?: number;
  supportsImages?: boolean;
  supportsTools?: boolean;
};

export type ChatCourseOption = {
  id: string;
  name: string;
  code: string;
  /**
   * Optional disambiguation label shown instead of the bare code when a
   * caller's course list contains more than one offering sharing the same
   * `code` (Course.code is not globally unique — only (code, startDate,
   * section) is — #1659 review). Falls back to `code` when absent.
   */
  label?: string;
  /** True when the caller is enrolled as a student in this course: the chat shows topics, never files (#1963). */
  isLearner?: boolean;
};

/** Minimal message shape for live chat + in-flight tool/progress detection. */
export type ChatViewMessage = {
  id: string;
  role: string;
  content: string | { text?: string } | Array<{ type?: string; text?: string }>;
  parts?: Array<{
    type?: string;
    text?: string;
    toolInvocation?: {
      toolName?: string;
      state?: string;
      toolCallId?: string;
      args?: unknown;
    };
    toolName?: string;
    state?: string;
  } | null>;
};

export type ChatViewSharedProps = {
  chatModels: ChatModelOption[];
  selectedModel: string;
  setSelectedModel: (value: string) => void;
  selectedModelInfo?: ChatModelOption;
  selectedCourseId: string | null;
  selectedCourseCode: string | null;
  setSelectedCourseId: (value: string | null) => void;
  availableCourses: ChatCourseOption[];
  /**
   * Which field of `ChatCourseOption` the selector uses to match and emit
   * through `selectedCourseId`/`setSelectedCourseId` — "code" (default) or
   * "id". Course-scoped chat overrides this to "id" because its handler and
   * request payload use course IDs; `selectedCourseCode` remains display-only.
   * See `ChatCourseOption.label` / chat-input.tsx's `courseSelectionKey`.
   */
  courseSelectionKey?: "code" | "id";
  messages: ChatViewMessage[];
  input: string;
  isLoading: boolean;
  adhdAssist: boolean;
  assistive: boolean;
  onAssistiveChange: (value: boolean) => void;
  /** True while the latest response is being re-generated for the toggled Assist mode (#1246). */
  assistBusy?: boolean;
  focusMode: boolean;
  onFocusModeChange: (value: boolean) => void;
  systemPrompt: string | null;
  onSystemPromptSave: (prompt: string | null) => Promise<void>;
  webToolsEnabled: boolean;
  onInputChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** Return `false` when the send was swallowed so the composer keeps its attached files. */
  onSubmit: (e: React.FormEvent<HTMLFormElement>, options?: ChatSubmitOptions) => boolean | void;
  onStop?: () => void;
  onSelectPrompt: (prompt: string) => void;
  isStudentWithCourseChat?: boolean;
  disabledReason?: string;
  cappedMessageIds?: Set<string>;
  /** Saved replies that were cut off mid-stream (#2269). */
  incompleteMessageIds?: Set<string>;
  onContinue?: (messageId: string) => void;
  /** Ask for a fuller version of the latest reply (#2244); omitted where the view offers none. */
  onMoreDetail?: () => void;

  /** Registry ids from X-Routed-Model, keyed by assistant message id. */
  routedModelByMessageId?: Record<string, string>;
  /** In-flight assistant bubble before onFinish assigns message id. */
  streamingRoutedRegistryId?: string | null;
  /**
   * Whether the model selector was set to an auto mode ("auto"/"auto-llm")
   * at the time each assistant message was requested, keyed by message id.
   * Read this instead of the live `selectedModel` so switching the selector
   * mid-conversation doesn't retroactively change older messages' labels.
   */
  wasAutoRoutedByMessageId?: Record<string, boolean>;
  /** Whether the in-flight request was made with an auto mode selected. */
  streamingWasAutoRouted?: boolean;
  /**
   * Whether Assist was on for the request that produced each assistant
   * message, keyed by message id (#1671). Read this instead of the live
   * `adhdAssist` toggle when deciding how to render a message, so flipping
   * Assist mid-conversation doesn't retroactively reformat older messages.
   */
  adhdAssistByMessageId?: Record<string, boolean>;
  /** Whether the in-flight request was made with Assist on. */
  streamingAdhdAssist?: boolean;
  /**
   * Course materials retrieved for each assistant message, keyed by message id
   * (#1936). Shown as the message's sources instead of model-written citations.
   */
  ragSourcesByMessageId?: Record<string, string[]>;
  /** Topics a student's turn shows in place of file titles, keyed by message id (#1963). */
  ragTopicsByMessageId?: Record<string, string[]>;
  /** The user is a student in this chat's course: course-material tool output is not shown (#1963). */
  learnerView?: boolean;

  /**
   * The failure to surface inline in the conversation when the latest turn
   * failed, or null/undefined when nothing has failed (#1510). Classified by
   * `describeStudentChatError` so the copy matches what the student can
   * actually do about it.
   */
  chatError?: ChatErrorNotice | null;
  /**
   * Re-sends the failed turn without retyping it. Omit it and the banner
   * renders without a retry control rather than an inert button.
   */
  onRetryChat?: () => void;
};
