// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/prisma.server", () => ({
  default: {
    chatMessage: { findFirst: vi.fn(), update: vi.fn() },
    chat: { update: vi.fn() },
    $transaction: vi.fn(async () => []),
  },
}));

import type { JsonObject } from "~/lib/json-value";
import prisma from "~/lib/prisma.server";
import {
  applyStoredAssistVariant,
  storeRegeneratedAssistVariant,
} from "~/lib/chat/assist-variant.server";
import { reviveStoredMessage } from "~/lib/chat/revive-message.server";

const findFirst = vi.mocked(prisma.chatMessage.findFirst);
const updateMessage = vi.mocked(prisma.chatMessage.update);
const updateChat = vi.mocked(prisma.chat.update);

function storedRow(content: JsonObject, role = "assistant") {
  return { id: "row-1", role, content } as unknown as Awaited<ReturnType<typeof findFirst>>;
}

/** The content written to the reply row, revived the way a reopened chat loads it. */
function revivedWrite() {
  const content = updateMessage.mock.calls.at(-1)?.[0].data.content;
  return reviveStoredMessage({
    messageId: "m1",
    role: "assistant",
    content: content as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("storeRegeneratedAssistVariant (#2212)", () => {
  it("replaces the latest reply and keeps the old text as the other mode's variant", async () => {
    findFirst.mockResolvedValue(
      storedRow({
        id: "m1",
        role: "assistant",
        content: "Plain answer.",
        metadata: { adhdAssist: false },
      }),
    );

    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      regenerated: [
        {
          id: "x",
          role: "assistant",
          content: [{ type: "tool-call", toolName: "getInformation" }],
        },
        {
          id: "y",
          role: "assistant",
          content: "**Top summary**\n- Short.",
          metadata: { resolvedModelId: "ollama:qwen", adhdAssist: true },
        },
      ],
      adhdAssist: true,
    });

    expect(stored).toBe(true);
    const revived = revivedWrite();
    expect(revived.content).toBe("**Top summary**\n- Short.");
    expect(revived.metadata?.adhdAssist).toBe(true);
    expect(revived.metadata?.resolvedModelId).toBe("ollama:qwen");
    expect(updateMessage.mock.calls[0][0].data.content).toMatchObject({
      metadata: { assistVariants: { false: "Plain answer.", true: "**Top summary**\n- Short." } },
    });
    expect(updateChat).toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { adhdAssist: true },
    });
  });

  it("writes nothing when the chat's last message is not an assistant reply", async () => {
    findFirst.mockResolvedValue(storedRow({ content: "question" }, "user"));
    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      regenerated: [{ role: "assistant", content: "answer" }],
      adhdAssist: true,
    });
    expect(stored).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("writes nothing for an empty regenerated reply", async () => {
    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      regenerated: [{ role: "assistant", content: "  " }],
      adhdAssist: true,
    });
    expect(stored).toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe("applyStoredAssistVariant (#2212)", () => {
  it("switches the latest reply to a stored variant", async () => {
    findFirst.mockResolvedValue(
      storedRow({
        content: "**Top summary**\n- Short.",
        metadata: {
          adhdAssist: true,
          assistVariants: { true: "**Top summary**\n- Short.", false: "Plain." },
        },
      }),
    );

    expect(await applyStoredAssistVariant({ chatId: "chat-1", adhdAssist: false })).toBe(true);
    const revived = revivedWrite();
    expect(revived.content).toBe("Plain.");
    expect(revived.metadata?.adhdAssist).toBe(false);
    expect(updateChat).toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { adhdAssist: false },
    });
  });

  it("does nothing without a stored variant for that mode", async () => {
    findFirst.mockResolvedValue(storedRow({ content: "Plain.", metadata: { adhdAssist: false } }));
    expect(await applyStoredAssistVariant({ chatId: "chat-1", adhdAssist: true })).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
