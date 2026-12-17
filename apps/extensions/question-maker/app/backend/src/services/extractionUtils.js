/**
 * Pure helpers for OCR extraction: question-block splitting, chunking, and deduplication.
 * No database or config dependencies so unit tests can run without DATABASE_URL (e.g. in CI).
 */
/** Normalizes OCR text by trimming whitespace, collapsing blank lines, and removing tabs. */
export const normalizeExtractText = (text) => {
  if (!text) return "";
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, " ")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ ]{2,}/g, " ")
    .trim();
};

/** Splits long extraction text into chunkSize-safe segments. */
export const chunkText = (text, chunkSize = 6000) => {
  if (!text) return [];
  const chunks = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    chunks.push(text.slice(i, i + chunkSize));
  }
  return chunks;
};

/**
 * Detects question-block boundaries: numbered items (1. 2) 3.), "Question N", "Part A/1", "Task 1", "Exercise 1", "Section 1".
 * Sub-parts like (a), (b), (i), (ii) do NOT start a new block.
 */
export const splitIntoQuestionBlocks = (text) => {
  if (!text || !text.trim()) return [];
  const trimmed = text.trim();
  const blockStartRe =
    /\n\s*(?=(?:\d+[.)]\s|Question\s+\d+\s|Part\s+[A-Z0-9]\s*[:.]?\s|Task\s+\d+\s|Exercise\s+\d+\s|Section\s+\d+\s))/im;
  const parts = trimmed
    .split(blockStartRe)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 1) return trimmed ? [trimmed] : [];
  return parts;
};

/** Estimates how many questions to request for a chunk based on its length. */
export const calculateQuestionTarget = (chunk) => {
  if (!chunk) return 3;
  const estimated = Math.round(chunk.length / 900);
  return Math.max(3, Math.min(12, estimated));
};

// User-facing extraction limit messages, shared by the route's admission check
// and the service so both say the same thing.
const FEWER_PAGES = "Upload fewer pages at a time.";

/** Message for an upload whose text is over the character limit. */
export const extractTextTooLargeMessage = (length, maxChars) =>
  Number.isInteger(length)
    ? `This upload has ${length.toLocaleString("en-US")} characters of text, and the limit is ${maxChars.toLocaleString("en-US")}. ${FEWER_PAGES}`
    : `This upload has more than ${maxChars.toLocaleString("en-US")} characters of text. ${FEWER_PAGES}`;

/** Message for an upload that splits into more extraction calls than allowed. */
export const extractChunkLimitMessage = (chunkCount, maxChunks) =>
  `This upload is too long to extract at once: it splits into ${chunkCount} parts, and the limit is ${maxChunks}. ${FEWER_PAGES}`;

/** Message for an upload that used up its extraction provider calls. */
export const extractProviderCallLimitMessage = (maxCalls) =>
  `Question extraction used all ${maxCalls} of its AI calls before finishing. ${FEWER_PAGES}`;

/** Formats a timeout as "90 seconds" or "4.5 minutes". */
export const formatExtractDuration = (ms) => {
  if (ms < 120_000) return `${Math.round(ms / 1000)} seconds`;
  const minutes = Math.round(ms / 6_000) / 10;
  return `${minutes} minutes`;
};

/** Message for an upload that ran past its whole-upload deadline. */
export const extractDeadlineMessage = (deadlineMs) =>
  `Question extraction ran out of time after ${formatExtractDuration(deadlineMs)}. ${FEWER_PAGES}`;

/** Message for one extraction call that ran past its own timeout. */
export const extractProviderTimeoutMessage = (timeoutMs) =>
  `The AI model took more than ${formatExtractDuration(timeoutMs)} to read one part of this upload. Try again, or upload fewer pages at a time.`;

/** Characters of OCR text per extraction call, about one exam page (#2371). */
export const DEFAULT_EXTRACT_CHUNK_CHARS = 2_000;

/**
 * Chunks text by question blocks so no multipart question is split across chunks.
 * If no block boundaries are found, falls back to fixed-size chunking.
 */
export const chunkByQuestionBlocks = (text, maxChunkSize = 5000) => {
  if (!text || !text.trim()) return { chunks: [], blockCountsPerChunk: [] };
  const blocks = splitIntoQuestionBlocks(text);
  if (blocks.length <= 1) {
    const chunks = chunkText(text, maxChunkSize);
    const blockCountsPerChunk = chunks.map((chunk) => calculateQuestionTarget(chunk));
    return { chunks, blockCountsPerChunk };
  }
  const chunks = [];
  const blockCountsPerChunk = [];
  let current = [];
  let currentLen = 0;
  for (const block of blocks) {
    const blockLen = block.length + (current.length ? 2 : 0);
    if (current.length > 0 && currentLen + blockLen > maxChunkSize) {
      chunks.push(current.join("\n\n"));
      blockCountsPerChunk.push(current.length);
      current = [];
      currentLen = 0;
    }
    current.push(block);
    currentLen += blockLen;
  }
  if (current.length > 0) {
    chunks.push(current.join("\n\n"));
    blockCountsPerChunk.push(current.length);
  }
  return { chunks, blockCountsPerChunk };
};

/**
 * Builds a stable dedupe key from raw question text (whitespace-collapsed, lowercased).
 * Shared by OCR extraction and bank variant generation (#1763) so both surfaces normalize
 * text the same way. The default 150-char prefix suits extraction, where it matches the
 * same question cut differently at overlapping chunk boundaries. Variants pass `Infinity`:
 * a real variant often changes only values late in a long stem, so a prefix match would
 * flag it as a duplicate.
 */
export const questionTextDedupeKey = (text, { maxLength = 150 } = {}) => {
  const q = typeof text === "string" ? text : "";
  const normalized = q.replace(/\s+/g, " ").trim().toLowerCase();
  return Number.isFinite(maxLength) ? normalized.slice(0, maxLength) : normalized;
};

/** Builds a stable dedupe key from an extracted question object. */
export const extractedQuestionDedupeKey = (question) => questionTextDedupeKey(question?.question);

/** Deduplicates extracted questions by key, preserves order, keeps longer version when same key. */
export const deduplicateExtractedQuestions = (questions) => {
  if (!Array.isArray(questions) || questions.length === 0) return [];
  const byKey = new Map();
  const keyOrder = new Map();
  let index = 0;
  for (const q of questions) {
    const key = extractedQuestionDedupeKey(q);
    if (!keyOrder.has(key)) keyOrder.set(key, index++);
    const existing = byKey.get(key);
    if (
      !existing ||
      (typeof q.question === "string" && q.question.length > (existing.question?.length ?? 0))
    ) {
      byKey.set(key, q);
    }
  }
  return [...byKey.entries()]
    .sort((a, b) => (keyOrder.get(a[0]) ?? 0) - (keyOrder.get(b[0]) ?? 0))
    .map(([, q]) => q);
};

/** Lowercases and collapses whitespace so OCR'd text compares equal to the model's copy. */
const comparableText = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Removes MCQ options that the model copied into the question text as well as
 * into `choices` (#2385). Only a trailing run that repeats every choice, in
 * order and labelled `(A)`, `A)` or `A.`, is removed, whether one per line or
 * all on one line. Lettered lines that are not the choices stay.
 */
export const stripRepeatedChoices = (content, choices) => {
  if (typeof content !== "string" || !Array.isArray(choices) || choices.length < 2) {
    return content;
  }
  const expected = choices.map((choice) => ({
    letter: choice.letter.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    text: comparableText(choice.text),
  }));
  /** True when `tail` is exactly the choices, each behind its own label. */
  const isChoiceRun = (tail) => {
    let rest = comparableText(tail);
    for (const { letter, text } of expected) {
      const label = rest.match(new RegExp(`^(?:\\(${letter}\\)|${letter}[).])\\s*`));
      if (!label) return false;
      rest = rest.slice(label[0].length);
      if (!rest.startsWith(text)) return false;
      rest = rest.slice(text.length).trimStart();
    }
    return rest === "";
  };
  const firstLetter = expected[0].letter;
  const firstLabel = new RegExp(`(^|\\s)(?:\\(${firstLetter}\\)|${firstLetter}[).])`, "gi");
  for (const match of content.matchAll(firstLabel)) {
    const start = match.index + match[1].length;
    const stem = content.slice(0, start).trimEnd();
    if (stem && isChoiceRun(content.slice(start))) return stem;
  }
  return content;
};
