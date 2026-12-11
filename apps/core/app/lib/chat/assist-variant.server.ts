import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import {
  asBoolean,
  asJsonArray,
  asJsonObject,
  asPresentText,
  jsonObjectSchema,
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

/** Reply metadata that belongs to one variant's generation, swapped with its text. */
const VARIANT_METADATA_KEYS = [
  "ragSources",
  "ragTopics",
  "resolvedModelId",
  "wasAutoRouted",
  "incomplete",
  "replyTo",
];

/** One stored variant; a bare string is the earlier text-only shape. */
const storedVariantSchema = z.union([
  z.string().transform((text) => ({ text, metadata: {} })),
  z.object({ text: z.string(), metadata: jsonObjectSchema.catch({}) }),
]);

function readVariant(value: JsonValue | undefined): { text: string; metadata: JsonObject } | null {
  const parsed = storedVariantSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const variantKey = (adhdAssist: boolean) => (adhdAssist ? "true" : "false");

function variantMetadata(metadata: JsonObject): JsonObject {
  return Object.fromEntries(
    VARIANT_METADATA_KEYS.filter((key) => metadata[key] !== undefined).map((key) => [
      key,
      metadata[key],
    ]),
  );
}

function withoutVariantMetadata(metadata: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(metadata).filter(([key]) => !VARIANT_METADATA_KEYS.includes(key)),
  );
}

/** The chat's last stored message, when it is an assistant reply (the only one a toggle regenerates). */
async function latestAssistantRow(chatId: string, client: Prisma.TransactionClient = prisma) {
  const row = await client.chatMessage.findFirst({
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

type StoredRow = NonNullable<Awaited<ReturnType<typeof latestAssistantRow>>>;

/**
 * Rewrite the chat's latest reply inside one transaction, only while it is still
 * the latest row (and `expectedRowId`, when given). Returns false when nothing was written.
 */
async function rewriteLatestReply(
  chatId: string,
  expectedRowId: string | null,
  build: (row: StoredRow) => { content: JsonObject; adhdAssist: boolean } | null,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const row = await latestAssistantRow(chatId, tx);
    if (!row || (expectedRowId !== null && row.id !== expectedRowId)) return false;
    const next = build(row);
    if (!next) return false;
    // SAFETY: built from a stored JSON row plus JSON-safe strings and booleans.
    const json = next.content as Prisma.InputJsonValue;
    await tx.chatMessage.update({ where: { id: row.id }, data: { content: json } });
    // The chat's mode follows its latest reply, so a reopen restores the toggle too.
    await tx.chat.update({ where: { id: chatId }, data: { adhdAssist: next.adhdAssist } });
    return true;
  });
}

/**
 * Store a regenerated reply over the chat's latest assistant row, keeping the
 * text it replaced as the other mode's variant. Returns false when nothing was written.
 */
export async function storeRegeneratedAssistVariant(input: {
  chatId: string;
  /** The reply row the regenerate started from; a newer reply is never overwritten. */
  expectedRowId: string;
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
  const replyMetadata = asJsonObject(reply.message.metadata) ?? {};

  return rewriteLatestReply(input.chatId, input.expectedRowId, (row) => {
    const stored = asJsonObject(row.content as JsonValue) ?? {};
    const storedMetadata = asJsonObject(stored.metadata) ?? {};
    // Same precedence as reviveStoredMessage: a non-empty string content wins.
    const previousText = messageToText(
      asPresentText(stored.content) !== null
        ? stored.content
        : (stored.parts ?? stored.content ?? (row.content as JsonValue)),
    );
    const previousMode = asBoolean(storedMetadata.adhdAssist) ?? !input.adhdAssist;
    const variants: JsonObject = {
      ...asJsonObject(storedMetadata.assistVariants),
      [variantKey(previousMode)]: {
        text: previousText,
        metadata: variantMetadata(storedMetadata),
      },
      [variantKey(input.adhdAssist)]: { text, metadata: variantMetadata(replyMetadata) },
    };
    const metadata: JsonObject = {
      // The new reply's sources/model replace the old ones, even where it has none.
      ...withoutVariantMetadata(storedMetadata),
      ...replyMetadata,
      adhdAssist: input.adhdAssist,
      assistVariants: variants,
    };
    return { content: withReplyText(stored, text, metadata), adhdAssist: input.adhdAssist };
  });
}

/** Switch the latest reply to an already-stored variant (a cached toggle flip). */
export async function applyStoredAssistVariant(input: {
  chatId: string;
  adhdAssist: boolean;
}): Promise<boolean> {
  return rewriteLatestReply(input.chatId, null, (row) => {
    const stored = asJsonObject(row.content as JsonValue) ?? {};
    const storedMetadata = asJsonObject(stored.metadata) ?? {};
    const variant = readVariant(
      asJsonObject(storedMetadata.assistVariants)?.[variantKey(input.adhdAssist)],
    );
    if (!variant) return null;

    const metadata: JsonObject = {
      ...withoutVariantMetadata(storedMetadata),
      ...variant.metadata,
      adhdAssist: input.adhdAssist,
    };
    return {
      content: withReplyText(stored, variant.text, metadata),
      adhdAssist: input.adhdAssist,
    };
  });
}
