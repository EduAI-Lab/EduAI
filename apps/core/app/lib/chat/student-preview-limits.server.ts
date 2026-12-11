import { resolveChatInputLimits } from "~/lib/chat-input.server";
import { PREVIEW_MESSAGE_LIMIT, type PreviewChatLimits } from "./student-preview-history";

export function resolvePreviewChatLimits(limits = resolveChatInputLimits()): PreviewChatLimits {
  const bodyOverhead = 64;
  const messageOverhead = 44;
  // Leave at least half the bytes after the envelope available for text when
  // the deployment limits the size of the whole request.
  const bodyMessageCount = Math.max(
    1,
    Math.floor((limits.maxBodyBytes - bodyOverhead) / (2 * messageOverhead)),
  );
  const messageCount = Math.min(25, limits.maxMessages, bodyMessageCount);
  // JSON can escape one UTF-16 code unit into six ASCII bytes.
  const totalChars = Math.max(
    0,
    Math.min(
      64_000,
      limits.maxTotalMessageChars,
      Math.floor((limits.maxBodyBytes - bodyOverhead - messageOverhead * messageCount) / 6),
    ),
  );
  return {
    messageCount,
    totalChars,
    messageChars: Math.min(PREVIEW_MESSAGE_LIMIT, limits.maxMessageChars, totalChars),
  };
}
