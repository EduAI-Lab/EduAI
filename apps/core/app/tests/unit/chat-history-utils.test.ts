// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  chatHistoryRowLabel,
  relativeChatTime,
  withLiveMessageCount,
} from "~/components/chat/chat-history-utils";
import type { ChatHistoryItem } from "~/hooks/api/use-chat-history";

describe("chat-history-utils", () => {
  it("prefers title over preview for row label (#2302)", () => {
    const chat = {
      preview: "How does backprop work?",
      title: "CS101 chat",
    } as ChatHistoryItem;
    expect(chatHistoryRowLabel(chat)).toBe("CS101 chat");
    expect(chatHistoryRowLabel({ ...chat, title: null })).toBe("How does backprop work?");
  });

  it("formats recent timestamps", () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(relativeChatTime(recent)).toBe("5m ago");
  });

  it("raises only the open chat's count to the live transcript length (#1943)", () => {
    const chats = [
      { id: "a", messageCount: 2 },
      { id: "b", messageCount: 2 },
    ] as ChatHistoryItem[];
    expect(withLiveMessageCount(chats, "a", 12).map((c) => c.messageCount)).toEqual([12, 2]);
    expect(withLiveMessageCount(chats, "a", 1)[0].messageCount).toBe(2);
    expect(withLiveMessageCount(chats, null, 12)).toBe(chats);
  });
});
