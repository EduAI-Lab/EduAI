import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "~/lib/prisma.server";

/** A stored cut-off reply's link to the user turn it answers (#2269). */
const replyToSchema = z.object({ metadata: z.object({ replyTo: z.string() }) });

/** The advisory lock key that serializes a chat's partial-reply writes (#2269). */
export const chatMessagesLockKey = (chatId: string) => `chat-messages:${chatId}`;

export type LockedChatAppend = {
  chatId: string;
  rows: Prisma.ChatMessageCreateManyInput[];
  /** Deletes the saved partial reply to this user message in the same write. */
  replacePartialOf?: string | null;
  /** Saves only while this user message, or a partial reply to it, is the chat's latest row. */
  onlyAfterUserId?: string | null;
};

/**
 * Appends rows under a per-chat lock, so a late partial can't slip in after a newer row (#2269).
 * Returns false when `onlyAfterUserId` no longer holds and nothing was saved.
 */
export async function appendChatMessagesLocked({
  chatId,
  rows,
  replacePartialOf,
  onlyAfterUserId,
}: LockedChatAppend): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // `$executeRaw`: the lock function returns `void`, which Prisma can't deserialize.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chatMessagesLockKey(chatId)}))`;
    if (onlyAfterUserId) {
      const latest = await tx.chatMessage.findFirst({
        where: { chatId },
        orderBy: { position: "desc" },
        select: { messageId: true, content: true },
      });
      const latestReplyTo = replyToSchema.safeParse(latest?.content).data?.metadata.replyTo;
      if (latest && latest.messageId !== onlyAfterUserId && latestReplyTo !== onlyAfterUserId) {
        return false;
      }
    }
    if (replacePartialOf) {
      await tx.chatMessage.deleteMany({
        where: {
          chatId,
          role: "assistant",
          content: { path: ["metadata", "replyTo"], equals: replacePartialOf },
        },
      });
    }
    await tx.chatMessage.createMany({ data: rows, skipDuplicates: true });
    return true;
  });
}
