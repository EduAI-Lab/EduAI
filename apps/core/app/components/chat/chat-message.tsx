import type { JsonObject, JsonValue } from "~/lib/json-value";
import { asJsonArray, asJsonObject, asText } from "~/lib/json-value";
import { type Message } from "ai";
import { Button } from "@eduai/ui";
import { IconCopy, IconCheck } from "@tabler/icons-react";
import { useState } from "react";
import { Message as BasicMessage, MessageContent, MessageActions, MessageAction } from "@eduai/ui";
import { READING_SURFACE_CLASS } from "~/components/assistive/reading-surface";
import { Tool, MarkdownStylesProvider, type MarkdownStyles } from "@eduai/ui";
import {
  CHAT_MESSAGE_ACTIVE_CLASS,
  CHAT_MESSAGE_INACTIVE_CLASS,
  type MessageHighlightRole,
} from "~/components/assistive/active-highlight";
import { normalizeMathMarkdown } from "@eduai/ui/math-markdown";
import { getChatToolDisplayName, isWebChatToolName } from "~/lib/ai/web-tool-ui";
import {
  relabelAssistiveHeadings,
  transformAssistiveDisplayCopy,
} from "~/components/chat/assistive-display-transform";
import { shouldApplyAssistiveDisplayTransform } from "~/components/chat/chat-progress-stage";
import { EduaiDiagram } from "~/components/chat/diagrams/eduai-diagram";
import { splitEduaiDiagrams } from "~/components/chat/diagrams/split-eduai-diagrams";
import { cn } from "~/lib/utils";
import { stripModelSourceCitations } from "~/lib/chat/material-citations";
import { stripThinking } from "~/lib/ai/strip-thinking";
import { ChatAttachmentChips } from "./chat-attachment-chips";
import { ChatVisual } from "./visuals/chat-visual";
import { chartFromTable, copyVisuals, splitVisuals } from "./visuals/visual";
// Streamdown CSS, scoped to this chunk instead of the global sheet (#1222).
// Every Core surface that renders markdown reaches ChatMessage, so importing here
// keeps the stylesheet off routes that render no markdown. KaTeX's sheet is not
// in here — it loads on demand per message, see MARKDOWN_STYLES below (#1342).
import "~/styles/chat-markdown.css";

export interface ChatMessageProps {
  message: Message;
  precedingQuestion?: string;
  isStreaming?: boolean;
  /** Human-readable model name recorded for this assistant message. */
  answeredByLabel?: string | null;
  highlightRole?: MessageHighlightRole;
  webToolsEnabled?: boolean;
  assistiveDisplay?: boolean;
  showContinue?: boolean;
  onContinue?: () => void;
  continueDisabled?: boolean;
  /** Offer a "More detail" follow-up under this reply (#2244). */
  showMoreDetail?: boolean;
  onMoreDetail?: () => void;
  /**
   * Course materials retrieved for this turn, from server metadata (#1936), shown
   * as "Based on" under the reply (#2304); undefined when no retrieval ran.
   */
  materialSources?: string[];
  /** Accepted topics a student turn also shows (#1963); undefined on staff turns. */
  materialTopics?: string[];
  /** The user is a student in this chat's course: course-material searches show as a status chip (#1963). */
  learnerView?: boolean;
  /** A saved reply that was cut off mid-stream (#2269). */
  incomplete?: boolean;
}

/**
 * Safely coerces an unknown message content value to a display string.
 *
 * Restored messages from the DB have a `content` field typed as Prisma's
 * `JsonValue`, which survives JSON deserialization as a plain object. Rendering
 * that object directly as a React child produces "[object Object]". This helper
 * extracts a human-readable string from any shape we might receive:
 *
 *   - string  → returned as-is
 *   - object with `.text` string  → use that
 *   - array of parts with `.type === "text"` → join their `.text` values
 *   - anything else  → JSON.stringify (last resort, always a string)
 */
export function coerceMessageContent(content: JsonValue | undefined): string {
  const plain = asText(content);
  if (plain !== null) return plain;
  if (content === null || content === undefined) return "";

  const parts = asJsonArray(content);
  if (parts) {
    // Array of message parts — gather text parts
    const texts = parts.flatMap((part) => {
      const fields = asJsonObject(part);
      if (!fields || fields.type !== "text") return [];
      const partText = asText(fields.text);
      return partText === null ? [] : [partText];
    });
    if (texts.length > 0) return texts.join("\n");
    // Fall through to JSON.stringify below
  }

  const objectText = asText(asJsonObject(content)?.text);
  if (objectText !== null) return objectText;
  return JSON.stringify(content);
}

/**
 * KaTeX's stylesheet is loaded on demand, only for messages that actually
 * contain math (#1342). Module-level so its identity is stable — the shared
 * markdown renderer caches a Streamdown variant per loader.
 */
const MARKDOWN_STYLES: MarkdownStyles = {
  loadKatexStyles: () => import("katex/dist/katex.min.css"),
};

export function ChatMessage(props: ChatMessageProps) {
  return (
    <MarkdownStylesProvider value={MARKDOWN_STYLES}>
      <ChatMessageBody {...props} />
    </MarkdownStylesProvider>
  );
}

function ChatMessageBody({
  message,
  precedingQuestion,
  isStreaming = false,
  answeredByLabel,
  highlightRole = null,
  webToolsEnabled = false,
  assistiveDisplay = false,
  showContinue = false,
  onContinue,
  continueDisabled = false,
  showMoreDetail = false,
  onMoreDetail,
  materialSources,
  materialTopics,
  learnerView = false,
  incomplete = false,
}: ChatMessageProps) {
  const [copied, setCopied] = useState(false);
  // Only turns the server tagged with retrieved sources (course retrieval ran)
  // lose model-written citations; admin and general chat keep their text as-is.
  // #1963: a student turn strips from the first streamed token — its topics only
  // arrive with the finish annotation.
  const stripsCitations =
    message.role === "assistant" &&
    (materialSources !== undefined || materialTopics !== undefined || learnerView);

  const handleCopy = async () => {
    // Extract text content from all text parts
    const rawText =
      message.parts
        ?.filter((part) => part != null && part.type === "text")
        .map((part) => (part as any).text as string)
        .join("\n") ||
      coerceMessageContent(message.content) ||
      "";
    const textContent = message.role === "assistant" ? stripThinking(rawText) : rawText;

    // Copy what the student sees: no invented citation on a course turn (#1936).
    const clean = stripsCitations ? stripModelSourceCitations(textContent) : textContent;
    await navigator.clipboard.writeText(message.role === "assistant" ? copyVisuals(clean) : clean);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const isUser = message.role === "user";

  // Convert tool parts to the format expected by Tool component
  const convertToolPart = (part: any) => {
    const partType = asText(part?.type);
    if (partType === null) return null;

    if (partType === "tool-invocation") {
      // Guard against missing toolInvocation on a nominally-typed part
      if (!part.toolInvocation) return null;
      return {
        type: part.toolInvocation.toolName ?? "unknown",
        state: part.toolInvocation.state === "result" ? "output-available" : "input-available",
        input: part.toolInvocation.args,
        output:
          part.toolInvocation.state === "result" ? (part.toolInvocation as any).result : undefined,
        toolCallId: part.toolInvocation.toolCallId,
        errorText: undefined,
      };
    }

    // Handle dynamic tool parts from AI SDK v5+ format
    if (partType.startsWith("tool-")) {
      return {
        type: part.toolName || partType.replace("tool-", ""),
        state: part.state || "input-available",
        input: part.input,
        output: part.output,
        toolCallId: part.toolCallId,
        errorText: part.errorText,
      };
    }

    return null;
  };

  // Filter out null/undefined parts before splitting by type
  const safeParts = message.parts?.filter((part) => part != null) ?? [];
  const textParts = safeParts.filter((part) => part.type === "text");
  const toolParts = safeParts.filter((part) => {
    const t = asText((part as any).type);
    if (t === null || (t !== "tool-invocation" && !t.startsWith("tool-"))) {
      return false;
    }

    // Hide web tools (webSearch/fetchPage) when the deployment disables them
    const toolPart = convertToolPart(part);
    if (!toolPart) return false;
    if (!webToolsEnabled && isWebChatToolName(toolPart.type)) {
      return false;
    }
    return true;
  });

  // If no parts, fallback to message content — coerce to string regardless of DB shape
  const rawTextFromParts = textParts.map((part) => (part as any).text as string).join("\n");
  const rawTextContent = rawTextFromParts || coerceMessageContent(message.content);
  // #1936: a model's own "(Source: …)" can name a file that doesn't exist; the
  // retrieved materials are listed below the reply from metadata instead.
  // #2204: hide reasoning while streaming (an orphan `</think>` arrives late) and in older replies.
  const visibleTextContent = isUser ? rawTextContent : stripThinking(rawTextContent);
  const normalizedContent = isUser
    ? rawTextContent
    : normalizeMathMarkdown(
        stripsCitations ? stripModelSourceCitations(visibleTextContent) : visibleTextContent,
      );
  // #699: relabel Assistive policy headings at display time only (non-user).
  // #1171: progressive mid-stream relabel (Top summary → TLDR, Next? → Continue);
  // defer full reorder + diagram widgets until structure is safe (idle stream,
  // or Next?/closed diagram — never wait for both Top+Next, which snapped).
  const applyAssistiveReorder =
    assistiveDisplay &&
    !isUser &&
    shouldApplyAssistiveDisplayTransform(normalizedContent, isStreaming);
  const textContent =
    assistiveDisplay && !isUser
      ? applyAssistiveReorder
        ? transformAssistiveDisplayCopy(normalizedContent)
        : relabelAssistiveHeadings(normalizedContent)
      : normalizedContent;

  const hasTextContent = textContent.length > 0;
  const tableChart =
    precedingQuestion &&
    message.role === "assistant" &&
    !isStreaming &&
    !incomplete &&
    !assistiveDisplay
      ? chartFromTable(precedingQuestion, textContent)
      : null;

  const highlightClass =
    highlightRole === "active"
      ? CHAT_MESSAGE_ACTIVE_CLASS
      : highlightRole === "inactive"
        ? CHAT_MESSAGE_INACTIVE_CLASS
        : undefined;

  if (isUser) {
    // User message - flat transcript layout: right-aligned muted bubble, no avatar
    return (
      <div className={cn("flex justify-end mb-4", highlightClass)}>
        <div className="rounded-2xl bg-muted/60 px-4 py-3 max-w-[80%] min-w-0 text-foreground dark:bg-muted dark:ring-1 dark:ring-border">
          <ChatAttachmentChips
            className="mb-2"
            items={(message.experimental_attachments ?? [])
              .filter((attachment) => attachment.contentType === "text/plain")
              .map((attachment, index) => ({
                id: `${message.id}-attachment-${index}`,
                name: attachment.name ?? "attachment",
                status: "ready" as const,
              }))}
          />
          <div
            className={cn(
              "whitespace-pre-wrap break-words [overflow-wrap:anywhere]",
              READING_SURFACE_CLASS,
            )}
          >
            {textContent}
          </div>
        </div>
      </div>
    );
  }

  // AI message with tool calls
  return (
    <div className={cn("space-y-4 mb-4", highlightClass)}>
      {/* Tool calls rendered FIRST, before message content */}
      {toolParts.length > 0 && (
        <div className="space-y-3">
          {toolParts.map((part, index) => {
            const toolPart = convertToolPart(part);
            if (!toolPart) return null;
            // #1963: a student's course-material search shows as a status chip —
            // its result is course excerpts, not something to browse.
            const hidesDetail = learnerView && toolPart.type === "getInformation";

            return (
              <Tool
                key={`tool-${toolPart.toolCallId || index}`}
                toolPart={
                  hidesDetail ? { ...toolPart, input: undefined, output: undefined } : toolPart
                }
                collapsible={!hidesDetail}
                displayName={
                  getChatToolDisplayName(toolPart.type, webToolsEnabled) ?? toolPart.type
                }
                defaultOpen={
                  toolPart.state === "input-streaming" ||
                  (toolPart.state === "output-available" &&
                    (toolPart.output?.mutation === true ||
                      toolPart.output?.writeSucceeded === false ||
                      Boolean(toolPart.output?.error)))
                }
              />
            );
          })}
        </div>
      )}

      {/* AI message content rendered AFTER tool calls */}
      {hasTextContent && (
        <BasicMessage className="group">
          <div className="flex flex-col gap-2 flex-1 min-w-0">
            {/* Interactive eduai-diagram widgets are Assist-only so baseline
                chat keeps fences as ordinary markdown code blocks. While an
                Assist reply is still streaming incomplete structure, keep plain
                markdown (#1171) so half fences don't mount broken widgets. */}
            {applyAssistiveReorder ? (
              splitEduaiDiagrams(textContent).map((segment, index) =>
                segment.kind === "diagram" ? (
                  <EduaiDiagram
                    key={`diagram-${index}-${segment.payload.typeId}`}
                    payload={segment.payload}
                  />
                ) : segment.text.trim().length === 0 ? null : (
                  <MessageContent
                    key={`md-${index}`}
                    markdown={true}
                    isAnimating={isStreaming}
                    className="bg-transparent p-0 text-foreground"
                  >
                    {segment.text}
                  </MessageContent>
                ),
              )
            ) : message.role === "assistant" && /eduai-visual/i.test(textContent) ? (
              splitVisuals(textContent, isStreaming).map((part, index) => {
                if (part.kind === "visual") return <ChatVisual key={index} spec={part.spec} />;
                if (part.kind === "markdown")
                  return part.text.trim() ? (
                    <MessageContent
                      key={index}
                      markdown
                      isAnimating={isStreaming}
                      className="bg-transparent p-0 text-foreground"
                    >
                      {part.text}
                    </MessageContent>
                  ) : null;
                return (
                  <p key={index} role="status" className="text-sm text-muted-foreground">
                    {part.kind === "pending"
                      ? "Drawing visual…"
                      : "This visual couldn’t be drawn. Try asking for it again."}
                  </p>
                );
              })
            ) : (
              <MessageContent
                markdown={true}
                isAnimating={isStreaming}
                className="bg-transparent p-0 text-foreground"
              >
                {textContent}
              </MessageContent>
            )}

            {tableChart && <ChatVisual spec={tableChart} />}
            {incomplete ? (
              <p className="text-xs text-muted-foreground px-1">This reply was cut off.</p>
            ) : null}

            {showContinue && onContinue && (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onContinue}
                  disabled={continueDisabled}
                >
                  Continue
                </Button>
              </div>
            )}

            {showMoreDetail && onMoreDetail && (
              <div>
                <Button type="button" variant="outline" size="sm" onClick={onMoreDetail}>
                  More detail
                </Button>
              </div>
            )}

            {materialSources && materialSources.length > 0 ? (
              <p className="text-xs text-muted-foreground px-1">
                Based on: {materialSources.join("; ")}
              </p>
            ) : null}

            {materialTopics && materialTopics.length > 0 ? (
              <p className="text-xs text-muted-foreground px-1">
                Topics: {materialTopics.join(", ")}
              </p>
            ) : null}

            {answeredByLabel ? (
              <p className="text-xs text-muted-foreground px-1">Answered by {answeredByLabel}</p>
            ) : null}

            <MessageActions className="opacity-0 group-hover:opacity-100 transition-opacity">
              <MessageAction tooltip="Copy message">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCopy}
                  className="h-8 w-8 p-0"
                  aria-label={copied ? "Copied" : "Copy message"}
                >
                  {copied ? (
                    <IconCheck className="h-4 w-4 text-green-600 dark:text-green-400" />
                  ) : (
                    <IconCopy className="h-4 w-4" />
                  )}
                </Button>
              </MessageAction>
            </MessageActions>
          </div>
        </BasicMessage>
      )}
    </div>
  );
}
