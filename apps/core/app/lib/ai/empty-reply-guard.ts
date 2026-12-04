/**
 * Fails a chat turn whose finished stream has no visible text (#2262), so the student
 * sees the normal error banner instead of a silent blank reply.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";
import { stripThinking } from "~/lib/ai/strip-thinking";

export const EMPTY_MODEL_REPLY_MESSAGE = "The model returned an empty reply. Try again.";

export class EmptyModelReplyError extends Error {
  constructor() {
    super(EMPTY_MODEL_REPLY_MESSAGE);
    this.name = "EmptyModelReplyError";
  }
}

/** Emits an `error` part before the final `finish` when no text survives thinking removal and no tool ran. */
export function emptyReplyTransform<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return () => {
    let text = "";
    let failed = false;
    let usedTools = false;
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") text += part.textDelta;
        if (part.type === "error") failed = true;
        // A tool-only turn (e.g. admin enrollment) did work; retrying would re-run it.
        if (part.type === "tool-call" || part.type === "tool-result") usedTools = true;
        if (part.type === "finish" && !failed && !usedTools && !stripThinking(text).trim()) {
          controller.enqueue({ type: "error", error: new EmptyModelReplyError() });
        }
        controller.enqueue(part);
      },
    });
  };
}
