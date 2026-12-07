import type { Prisma } from "@prisma/client";
import type { Message } from "ai";
import { z } from "zod";
import {
  adhdAssistFromMessage,
  courseScopeRedirectFromMessage,
  ragSourcesFromMessage,
  ragTopicsFromMessage,
  resolvedModelIdFromMessage,
  wasAutoRoutedFromMessage,
} from "~/lib/chat/chat-message-metadata";
import { decodeTextDataUrl } from "~/lib/chat/chat-attachments";
import { stripModelSourceCitations } from "~/lib/chat/material-citations";
import { stripThinking } from "~/lib/ai/strip-thinking";
import { asPresentText, asText, jsonObjectSchema, parseJsonText } from "~/lib/json-value";
import type { JsonObject, JsonValue } from "~/lib/json-value";

/** Per-message metadata Core persists alongside a stored assistant turn. */
export type StoredChatMessageMetadata = {
  resolvedModelId?: string;
  wasAutoRouted?: boolean;
  hitLongOutputCap?: boolean;
  /** The reply was cut off mid-stream and saved as far as it got (#2269). */
  incomplete?: boolean;
  courseScopeRedirect?: boolean;
  adhdAssist?: boolean;
  ragSources?: string[];
  ragTopics?: string[];
};

/** The only attachment shape a restored message carries back to the client (#1902). */
const storedTextAttachmentSchema = z.object({
  name: z.string(),
  contentType: z.literal("text/plain"),
  url: z.string(),
});

/**
 * A stored message revived for the client.
 *
 * AI-SDK's `Message` has no `metadata` field, so the two are named together
 * here rather than being re-asserted at every render site.
 */
export type StoredChatMessage = Message & {
  metadata?: StoredChatMessageMetadata;
};

/** A JSON object, as opposed to a scalar or an array. */
const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
  jsonObjectSchema.safeParse(value).success;

/** Decodes a JSON object from text, or `null` if the text is not one. */
function parseJsonObject(text: string): JsonObject | null {
  const decoded = jsonObjectSchema.safeParse(parseJsonText(text));
  return decoded.success ? decoded.data : null;
}

const isNonEmptyString = (value: JsonValue | undefined): value is string =>
  asPresentText(value) !== null;

/**
 * Recursively flattens any stored message-content shape down to its display
 * text. The DB has accumulated several historical shapes due to past save bugs:
 *
 *   - clean string:           "**Hello**"
 *   - AI-SDK content array:    [{ type: "text", text: "**Hello**" }]
 *   - UIMessage parts:         { parts: [{ type: "text", text: "..." }] }
 *   - double-serialized:       a text part whose `.text` is the JSON string of
 *                              a whole message object (cascaded corruption)
 *
 * We unwrap all of them — including JSON re-serialized into a text field — so
 * restore and the read-only transcript always render the real markdown text
 * instead of "[object Object]", a blank bubble, or a raw JSON blob.
 */
export function messageToText(value: JsonValue | undefined): string {
  if (value === null || value === undefined) return "";
  const plain = asText(value);
  if (plain !== null) {
    // Recover a message object that was JSON.stringified into a text field.
    const trimmed = plain.trim();
    if (
      trimmed.startsWith("{") &&
      (trimmed.includes('"role"') || trimmed.includes('"parts"') || trimmed.includes('"content"'))
    ) {
      const parsed = parseJsonObject(trimmed);
      if (parsed) return messageToText(parsed.content ?? parsed.parts ?? "");
      // Not actually a JSON object — fall through and treat as plain text.
    }
    return plain;
  }
  if (Array.isArray(value)) {
    return value
      .filter(isJsonObject)
      .filter((p) => p.type === "text" || asText(p.text) !== null)
      .map((p) => messageToText(p.text))
      .filter((t) => t.length > 0)
      .join("\n");
  }
  if (isJsonObject(value)) {
    const text = asText(value.text);
    if (text !== null) return messageToText(text);
    if (value.content !== undefined && value.content !== null) return messageToText(value.content);
    if (value.parts !== undefined && value.parts !== null) return messageToText(value.parts);
  }
  return "";
}

/**
 * Rehydrates a stored ChatMessage row back into an AI-SDK `Message` envelope so
 * the client can seed `useChat` (restore) or render a read-only transcript. The
 * DB stores the original JSON message; `messageId`/`role` are the escape hatch.
 *
 * Both `content` (string) and `parts` (text part) are normalized to the same
 * recovered text so ChatMessage renders consistent markdown regardless of which
 * field it reads first, and so legacy corrupted rows display correctly without a
 * data migration.
 */
export function reviveStoredMessage(record: {
  messageId: string;
  role: string;
  content: Prisma.JsonValue;
}): StoredChatMessage {
  // SAFETY: the DB column is `Json`, so Prisma's `JsonValue` and ours describe
  // the same set of values. Named once here so every reader below works off the
  // named shape rather than re-asserting the row.
  //
  // Deliberately not run through `jsonValueSchema`: this is the transcript-load
  // hot path, and a recursive union decode would walk (and deep-clone) every
  // node of every message to prove something the column type already guarantees.
  const content = record.content as JsonValue;
  const parsed: JsonObject = isJsonObject(content) ? content : {};

  // Prefer an explicit non-empty string `content`; otherwise pull text out of
  // parts / array content / the whole stored value (handles every legacy shape).
  const source = isNonEmptyString(parsed.content)
    ? parsed.content
    : (parsed.parts ?? parsed.content ?? content);
  const text = messageToText(source);
  const role = isNonEmptyString(parsed.role) ? parsed.role : record.role;
  const resolvedModelId = role === "assistant" ? resolvedModelIdFromMessage(parsed) : null;
  const wasAutoRouted = role === "assistant" && wasAutoRoutedFromMessage(parsed);
  const courseScopeRedirect = role === "assistant" ? courseScopeRedirectFromMessage(parsed) : false;
  // Tri-state (true/false/undefined): undefined means this row predates the
  // field, and the consuming layout falls back to the live toggle only for
  // that case — a stored `false` must survive revive as `false`, not be
  // dropped like the other flags below (#1671).
  const adhdAssist = role === "assistant" ? adhdAssistFromMessage(parsed) : undefined;
  const ragSources = role === "assistant" ? ragSourcesFromMessage(parsed) : undefined;
  const ragTopics = role === "assistant" ? ragTopicsFromMessage(parsed) : undefined;
  // `hitLongOutputCap` is owned by this module rather than chat-message-metadata:
  // it is only ever read back out of a stored row, never written to a live turn.
  const hitLongOutputCap =
    role === "assistant" &&
    isJsonObject(parsed.metadata) &&
    parsed.metadata.hitLongOutputCap === true;
  const metadata: StoredChatMessageMetadata = {};
  if (resolvedModelId) {
    metadata.resolvedModelId = resolvedModelId;
    metadata.wasAutoRouted = wasAutoRouted;
  }
  if (hitLongOutputCap) metadata.hitLongOutputCap = true;
  if (role === "assistant" && isIncompleteReply(parsed)) metadata.incomplete = true;
  if (courseScopeRedirect) metadata.courseScopeRedirect = true;
  if (adhdAssist !== undefined) metadata.adhdAssist = adhdAssist;
  if (ragSources !== undefined) metadata.ragSources = ragSources;
  if (ragTopics !== undefined) metadata.ragTopics = ragTopics;

  const revived: StoredChatMessage = {
    id: isNonEmptyString(parsed.id) ? parsed.id : record.messageId,
    // SAFETY: `role` is whatever the row stored, and rows predate the current
    // role union. The value is only ever compared or rendered, never used to
    // pick a code path that assumes a narrower role, so preserving the stored
    // string is safer here than coercing an unrecognized one to a valid role.
    role: role as StoredChatMessage["role"],
    content: text,
    parts: [{ type: "text", text }],
  };
  // A turn with nothing worth recording carries no `metadata` key at all, so a
  // restored transcript matches the shape a fresh turn produces.
  if (Object.keys(metadata).length > 0) revived.metadata = metadata;

  // #1902: restore the chips a student saw when they sent the message. Only
  // text attachments that still pass the wire contract come back; anything
  // else would be rejected by /api/chat if the client ever resent it.
  const storedAttachments = parsed.experimental_attachments;
  if (role === "user" && Array.isArray(storedAttachments)) {
    const kept = storedAttachments.flatMap((item) => {
      const attachment = storedTextAttachmentSchema.safeParse(item);
      if (!attachment.success) return [];
      const data = attachment.data;
      // Validate name length (1-255 after trimming)
      const trimmedName = data.name.trim();
      if (trimmedName.length === 0 || trimmedName.length > 255) return [];
      // Validate URL can be decoded
      if (decodeTextDataUrl(data.url) === null) return [];
      return [data];
    });
    if (kept.length > 0) revived.experimental_attachments = kept;
  }

  return revived;
}

/** The fields of a chat turn that carry its text, whichever envelope holds it. */
type CitableMessage = { role?: string; content?: unknown; parts?: unknown };

const textPartSchema = z.object({ type: z.literal("text"), text: z.string() }).passthrough();

/**
 * An assistant turn without the file citations its text carries (#1963). Replies
 * written before #1963 (and before #1936) cite course files by name, so this one
 * scrub serves both places such a reply reaches a student: the history their model
 * is given back, and the transcript sent to their browser.
 */
export function withoutSourceCitations<M extends CitableMessage>(message: M): M {
  if (message.role !== "assistant") return message;
  let next = message;
  const content = z.string().safeParse(message.content);
  if (content.success) {
    next = { ...next, content: stripModelSourceCitations(content.data) };
  }
  const parts = z.array(z.unknown()).safeParse(message.parts);
  if (parts.success) {
    next = {
      ...next,
      parts: parts.data.map((part) => {
        const text = textPartSchema.safeParse(part);
        return text.success
          ? { ...text.data, text: stripModelSourceCitations(text.data.text) }
          : part;
      }),
    };
  }
  return next;
}

const incompleteReplySchema = z.object({
  role: z.literal("assistant"),
  metadata: z.object({ incomplete: z.literal(true) }),
});

/** A saved assistant reply that was cut off mid-stream (#2269). */
export function isIncompleteReply(message: { role?: unknown; metadata?: unknown }): boolean {
  return incompleteReplySchema.safeParse(message).success;
}

/** Appended to a cut-off reply in the model's history, so it isn't read as a finished answer. */
export const INCOMPLETE_REPLY_MODEL_NOTE = "[This reply was cut off before it finished.]";

/** A cut-off assistant reply with the model note after its text (#2269); other turns unchanged. */
export function withIncompleteReplyNote<M extends CitableMessage & { metadata?: unknown }>(
  message: M,
): M {
  if (!isIncompleteReply(message)) return message;
  const noted = (text: string) => `${text}

${INCOMPLETE_REPLY_MODEL_NOTE}`;
  let next = message;
  const content = z.string().safeParse(message.content);
  if (content.success) next = { ...next, content: noted(content.data) };
  const parts = z.array(z.unknown()).safeParse(message.parts);
  if (parts.success) {
    let lastText = parts.data.length - 1;
    while (lastText >= 0 && !textPartSchema.safeParse(parts.data[lastText]).success) lastText--;
    if (lastText >= 0) {
      next = {
        ...next,
        parts: parts.data.map((part, index) => {
          const text = textPartSchema.safeParse(part);
          return index === lastText && text.success
            ? { ...text.data, text: noted(text.data.text) }
            : part;
        }),
      };
    }
  }
  return next;
}

/** An assistant turn without the model's `<think>` output (#2204), in content or parts. */
export function withoutModelThinking<M extends CitableMessage>(message: M): M {
  if (message.role !== "assistant") return message;
  const stripParts = (parts: unknown[]) =>
    parts.map((part) => {
      const text = textPartSchema.safeParse(part);
      return text.success ? { ...text.data, text: stripThinking(text.data.text) } : part;
    });
  let next = message;
  const content = z.string().safeParse(message.content);
  const contentParts = z.array(z.unknown()).safeParse(message.content);
  if (content.success) {
    next = { ...next, content: stripThinking(content.data) };
  } else if (contentParts.success) {
    next = { ...next, content: stripParts(contentParts.data) };
  }
  const parts = z.array(z.unknown()).safeParse(message.parts);
  if (parts.success) {
    next = { ...next, parts: stripParts(parts.data) };
  }
  return next;
}

/** A "Based on" label's file title: the label minus its " (slides …)"/" (pages …)" suffix. */
const SOURCE_LOCATION_SUFFIX = / \((?:slides?|pages?) [^()]*\)$/;

function sourceLabelTitle(label: string): string {
  return label.replace(SOURCE_LOCATION_SUFFIX, "");
}

/**
 * A transcript as a student may read it. The model's own citations are cut from
 * every reply's text (#1963). A turn's topics and "Based on" files (#2304) stay,
 * minus any not shown to students now, so one hidden since the turn (#2002) drops out.
 */
export function toLearnerTranscript(
  messages: StoredChatMessage[],
  visibleTopics: ReadonlySet<string>,
  visibleMaterialTitles: ReadonlySet<string>,
): StoredChatMessage[] {
  return messages.map((message) => {
    const scrubbed = withoutSourceCitations(message);
    const metadata = scrubbed.metadata;
    if (!metadata || (!metadata.ragTopics && !metadata.ragSources)) return scrubbed;
    const { ragTopics, ragSources } = metadata;
    return {
      ...scrubbed,
      metadata: {
        ...metadata,
        ...(ragTopics && { ragTopics: ragTopics.filter((topic) => visibleTopics.has(topic)) }),
        ...(ragSources && {
          ragSources: ragSources.filter(
            (label) =>
              visibleMaterialTitles.has(label) ||
              visibleMaterialTitles.has(sourceLabelTitle(label)),
          ),
        }),
      },
    };
  });
}
