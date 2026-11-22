import type { Prisma } from "@prisma/client";
import { z } from "zod";

import prisma from "~/lib/prisma.server";
import {
  asBoolean,
  asJsonArray,
  asJsonObject,
  asPresentText,
  type JsonObject,
  type JsonValue,
} from "~/lib/json-value";
import { messageToText } from "~/lib/chat/revive-message.server";

/**
 * Persisting an Assistive Mode toggle on the latest reply (#2212).
 *
 * Toggling re-generates the last reply for the other mode (#1246). That used to
 * be in-memory only, so a reopened chat showed the old text and mode. Both
 * variants now live on the stored row (`metadata.assistVariants`), keyed by
 * mode, so a toggle — fresh or a cached flip back — can be written server-side
 * from text the server produced, never from client-sent content.
 */

const assistVariantsSchema = z
  .object({ true: z.string().optional(), false: z.string().optional() })
  .catch({});

type AssistVariants = z.infer<typeof assistVariantsSchema>;

const variantKey = (adhdAssist: boolean) => (adhdAssist ? "true" : "false");

/** The chat's last stored message, when it is an assistant reply (the only one a toggle regenerates). */
async function latestAssistantRow(chatId: string) {
  const row = await prisma.chatMessage.findFirst({
    where: { chatId },
    orderBy: { position: "desc" },
    select: { id: true, role: true, content: true },
  });
  return row?.role === "assistant" ? row : null;
}

/** The stored message with its text replaced; tool and other non-text parts are kept. */
function withReplyText(stored: JsonObject, text: string, metadata: JsonObject): JsonObject {
  const otherParts = (asJsonArray(stored.parts) ?? []).filter(
    (part) => asJsonObject(part)?.type !== "text",
  );
  return { ...stored, content: text, parts: [...otherParts, { type: "text", text }], metadata };
}

async function writeReply(
  chatId: string,
  rowId: string,
  content: JsonObject,
  adhdAssist: boolean,
): Promise<void> {
  // SAFETY: built from a stored JSON row plus JSON-safe strings and booleans.
  const json = content as Prisma.InputJsonValue;
  await prisma.$transaction([
    prisma.chatMessage.update({ where: { id: rowId }, data: { content: json } }),
    // The chat's mode follows its latest reply, so a reopen restores the toggle too.
    prisma.chat.update({ where: { id: chatId }, data: { adhdAssist } }),
  ]);
}

/**
 * Store a regenerated reply over the chat's latest assistant row, keeping the
 * text it replaced as the other mode's variant. Returns false when nothing was written.
 */
export async function storeRegeneratedAssistVariant(input: {
  chatId: string;
  /** The regenerated assistant messages as they would otherwise have been persisted. */
  regenerated: JsonValue[];
  adhdAssist: boolean;
}): Promise<boolean> {
  // A multi-step turn has tool-call messages first; the answer is the last with text.
  const replies = input.regenerated
    .map((message) => asJsonObject(message))
    .filter((message): message is JsonObject => message !== null)
    .map((message) => ({ message, text: messageToText(message.content ?? message.parts) }))
    .filter(({ text }) => text.trim().length > 0);
  const reply = replies.at(-1);
  if (!reply) return false;
  const { text } = reply;
  const row = await latestAssistantRow(input.chatId);
  if (!row) return false;

  const stored = asJsonObject(row.content as JsonValue) ?? {};
  const storedMetadata = asJsonObject(stored.metadata) ?? {};
  // Same precedence as reviveStoredMessage: a non-empty string content wins.
  const previousText = messageToText(
    asPresentText(stored.content) !== null
      ? stored.content
      : (stored.parts ?? stored.content ?? (row.content as JsonValue)),
  );
  const previousMode = asBoolean(storedMetadata.adhdAssist) ?? !input.adhdAssist;
  const variants: AssistVariants = {
    ...assistVariantsSchema.parse(storedMetadata.assistVariants),
    [variantKey(previousMode)]: previousText,
    [variantKey(input.adhdAssist)]: text,
  };
  const metadata: JsonObject = {
    ...storedMetadata,
    ...asJsonObject(reply.message.metadata),
    adhdAssist: input.adhdAssist,
    assistVariants: variants,
  };

  await writeReply(input.chatId, row.id, withReplyText(stored, text, metadata), input.adhdAssist);
  return true;
}

/** Switch the latest reply to an already-stored variant (a cached toggle flip). */
export async function applyStoredAssistVariant(input: {
  chatId: string;
  adhdAssist: boolean;
}): Promise<boolean> {
  const row = await latestAssistantRow(input.chatId);
  if (!row) return false;

  const stored = asJsonObject(row.content as JsonValue) ?? {};
  const storedMetadata = asJsonObject(stored.metadata) ?? {};
  const text = assistVariantsSchema.parse(storedMetadata.assistVariants)[
    variantKey(input.adhdAssist)
  ];
  if (text === undefined) return false;

  const metadata: JsonObject = { ...storedMetadata, adhdAssist: input.adhdAssist };
  await writeReply(input.chatId, row.id, withReplyText(stored, text, metadata), input.adhdAssist);
  return true;
}
