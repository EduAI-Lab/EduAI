// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/prisma.server", () => {
  const client = {
    chatMessage: { findFirst: vi.fn(), update: vi.fn() },
    chat: { update: vi.fn() },
  };
  return {
    default: {
      ...client,
      $transaction: vi.fn(async (fn: (tx: typeof client) => Promise<boolean>) => fn(client)),
    },
  };
});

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

function storedRow(content: JsonObject, role = "assistant", id = "row-1") {
  return { id, role, content } as unknown as Awaited<ReturnType<typeof findFirst>>;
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
        metadata: { adhdAssist: false, resolvedModelId: "openai:gpt", ragSources: ["a.pdf"] },
      }),
    );

    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      expectedRowId: "row-1",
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
          metadata: { resolvedModelId: "ollama:qwen", adhdAssist: true, ragSources: ["b.pdf"] },
        },
      ],
      adhdAssist: true,
    });

    expect(stored).toBe(true);
    const revived = revivedWrite();
    expect(revived.content).toBe("**Top summary**\n- Short.");
    expect(revived.metadata?.adhdAssist).toBe(true);
    expect(revived.metadata?.resolvedModelId).toBe("ollama:qwen");
    expect(revived.metadata?.ragSources).toEqual(["b.pdf"]);
    expect(updateMessage.mock.calls[0][0].data.content).toMatchObject({
      metadata: {
        assistVariants: {
          false: {
            text: "Plain answer.",
            metadata: { resolvedModelId: "openai:gpt", ragSources: ["a.pdf"] },
          },
          true: {
            text: "**Top summary**\n- Short.",
            metadata: { resolvedModelId: "ollama:qwen", ragSources: ["b.pdf"] },
          },
        },
      },
    });
    expect(updateChat).toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { adhdAssist: true },
    });
  });

  it("clears the cut-off marker when a cut-off reply is regenerated (#2269)", async () => {
    findFirst.mockResolvedValue(
      storedRow({
        id: "m1",
        role: "assistant",
        content: "Recursion is when",
        metadata: { adhdAssist: false, incomplete: true, replyTo: "u1", finishReason: "error" },
      }),
    );

    await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      expectedRowId: "row-1",
      regenerated: [{ role: "assistant", content: "Recursion is a function calling itself." }],
      adhdAssist: true,
    });

    const written = updateMessage.mock.calls[0][0].data.content as JsonObject;
    expect(written.metadata).not.toHaveProperty("incomplete");
    expect(written.metadata).not.toHaveProperty("replyTo");
    expect(revivedWrite().metadata).not.toHaveProperty("incomplete");
    // The cut-off text keeps its marker as the other mode's variant.
    expect(written).toMatchObject({
      metadata: { assistVariants: { false: { metadata: { incomplete: true, replyTo: "u1" } } } },
    });
  });

  it("writes nothing when the chat's last message is not an assistant reply", async () => {
    findFirst.mockResolvedValue(storedRow({ content: "question" }, "user"));
    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      expectedRowId: "row-1",
      regenerated: [{ role: "assistant", content: "answer" }],
      adhdAssist: true,
    });
    expect(stored).toBe(false);
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it("never overwrites a newer reply than the one the regenerate started from", async () => {
    findFirst.mockResolvedValue(storedRow({ content: "A newer answer." }, "assistant", "row-2"));
    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      expectedRowId: "row-1",
      regenerated: [{ role: "assistant", content: "answer to the older question" }],
      adhdAssist: true,
    });
    expect(stored).toBe(false);
    expect(updateMessage).not.toHaveBeenCalled();
    expect(updateChat).not.toHaveBeenCalled();
  });

  it("writes nothing for an empty regenerated reply", async () => {
    const stored = await storeRegeneratedAssistVariant({
      chatId: "chat-1",
      expectedRowId: "row-1",
      regenerated: [{ role: "assistant", content: "  " }],
      adhdAssist: true,
    });
    expect(stored).toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe("applyStoredAssistVariant (#2212)", () => {
  it("swaps the variant's sources and model along with its text", async () => {
    findFirst.mockResolvedValue(
      storedRow({
        content: "**Top summary**\n- Short.",
        metadata: {
          adhdAssist: true,
          resolvedModelId: "ollama:qwen",
          ragSources: ["b.pdf"],
          ragTopics: ["Recursion"],
          assistVariants: {
            true: {
              text: "**Top summary**\n- Short.",
              metadata: { resolvedModelId: "ollama:qwen" },
            },
            false: {
              text: "Plain.",
              metadata: { resolvedModelId: "openai:gpt", ragSources: ["a.pdf"] },
            },
          },
        },
      }),
    );

    expect(await applyStoredAssistVariant({ chatId: "chat-1", adhdAssist: false })).toBe(true);
    const revived = revivedWrite();
    expect(revived.content).toBe("Plain.");
    expect(revived.metadata?.resolvedModelId).toBe("openai:gpt");
    expect(revived.metadata?.ragSources).toEqual(["a.pdf"]);
    // Topics came from the other variant's retrieval, so they go too.
    expect(revived.metadata?.ragTopics).toBeUndefined();
  });

  it("switches the latest reply to a stored text-only variant", async () => {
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
    expect(updateMessage).not.toHaveBeenCalled();
  });
});
