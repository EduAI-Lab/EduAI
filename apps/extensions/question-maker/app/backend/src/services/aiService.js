/**
 * Legacy AI helper service for Groq/OpenAI/DeepSeek question generation and EduAI extraction utilities.
 * Provides text normalization helpers and topic assignment logic used by OCR uploads.
 */
import axios from "axios";
import { config } from "../config/settings.js";
import { prisma } from "../config/database.js";
import eduaiService from "./eduaiService.js";
import { FALLBACK_GENERATION_MODEL } from "./modelCatalog.js";
import { enrichCourseDetail } from "./courseListService.js";
import {
  assertQmAiDeadline,
  generationBudgetError,
  isQmAiDeadlineError,
  qmMaxQuestions,
  validateGenerationBudget,
} from "../middleware/aiAdmission.js";
import { toStableUpstreamError, safeRequestLogFields } from "../utils/safeLogging.js";
import { choiceLetterByText, mcqAnswerLetter } from "../utils/mcqAnswerLetter.js";
import {
  normalizeExtractText,
  chunkText,
  splitIntoQuestionBlocks,
  chunkByQuestionBlocks,
  calculateQuestionTarget,
  extractedQuestionDedupeKey,
  deduplicateExtractedQuestions,
  DEFAULT_EXTRACT_CHUNK_CHARS,
  extractChunkLimitMessage,
  extractDeadlineMessage,
  extractProviderCallLimitMessage,
  extractProviderTimeoutMessage,
  extractTextTooLargeMessage,
  stripRepeatedChoices,
} from "./extractionUtils.js";

const AI_PROVIDERS = {
  GROQ: "groq",
  OPENAI: "openai",
  DEEPSEEK: "deepseek",
};

const configuredPositiveInt = (value, fallback) =>
  Number.isInteger(value) && value > 0 ? value : fallback;

const qmMaxExtractTextChars = () => configuredPositiveInt(config.qmMaxExtractTextChars, 120_000);
const qmMaxExtractChunks = () => configuredPositiveInt(config.qmMaxExtractChunks, 24);
const qmMaxExtractProviderCalls = () => configuredPositiveInt(config.qmMaxExtractProviderCalls, 36);
const qmExtractChunkChars = () =>
  configuredPositiveInt(config.qmExtractChunkChars, DEFAULT_EXTRACT_CHUNK_CHARS);
const qmExtractDeadlineMs = () => configuredPositiveInt(config.qmExtractDeadlineMs, 270_000);
const qmExtractConcurrency = () => configuredPositiveInt(config.qmExtractConcurrency, 6);
const qmAiProviderTimeoutMs = () => configuredPositiveInt(config.qmAiProviderTimeoutMs, 30_000);
const qmExtractProviderTimeoutMs = () =>
  configuredPositiveInt(config.qmExtractProviderTimeoutMs, 120_000);

const extractionBudgetError = (message, status = 413, code = "QM_EXTRACT_LIMIT") => {
  const error = new Error(message);
  // errorHandler uses `status`; statusCode is retained for callers/services
  // that already consume the upstream-style field.
  error.status = status;
  error.statusCode = status;
  error.code = code;
  error.isPublic = true;
  return error;
};

const withTimeout = async (promise, timeoutMs, timeoutError) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(timeoutError), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Calls the Groq chat API with a structured prompt and returns the raw content string. */
const callGroqAPI = async (prompt, params) => {
  try {
    const response = await axios.post(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        model: "llama-3.3-70b-versatile",
        messages: [
          {
            role: "system",
            content: `You are a question generation assistant. Generate exactly ${params.numQuestions} high-quality questions with the following distribution:
          - Easy: ${params.difficultyDistribution.easy} questions
          - Medium: ${params.difficultyDistribution.medium} questions
          - Hard: ${params.difficultyDistribution.hard} questions

          For each question:
          1. Classify its difficulty (easy/medium/hard)
          2. Classify its Bloom's Taxonomy level (remember/understand/apply/analyze/evaluate/create)
          3. Format each question as a JSON object
          
          IMPORTANT: Your response must be ONLY a valid JSON array of question objects. Do not include any other text.
          Each object must have this exact format:
          {
            "content": "The question text",
            "difficulty": "easy/medium/hard",
            "bloom_level": "remember/understand/apply/analyze/evaluate/create"
          }`,
          },
          {
            role: "user",
            content: prompt,
          },
        ],
        temperature: 0.7,
        max_tokens: 2000,
        top_p: 0.9,
        stream: false,
      },
      {
        headers: {
          Authorization: `Bearer ${config.groqApiKey}`,
          "Content-Type": "application/json",
        },
        timeout: qmAiProviderTimeoutMs(),
      },
    );

    return response.data.choices[0].message.content;
  } catch (error) {
    throw toStableUpstreamError(error, { serviceName: "Groq API" });
  }
};

// Legacy: OpenAI generator kept for reference; newer flows use EduAI instead.
/** Calls OpenAI chat completions to generate legacy questions for the question bank. */
const callOpenAIAPI = async (prompt, params) => {
  try {
    const response = await axios.post(
      "https://api.openai.com/v1/chat/completions",
      {
        model: "gpt-3.5-turbo",
        messages: [
          {
            role: "user",
            content: `Generate exactly ${params.numQuestions} high-quality questions with the following distribution:
          - Easy: ${params.difficultyDistribution.easy} questions
          - Medium: ${params.difficultyDistribution.medium} questions
          - Hard: ${params.difficultyDistribution.hard} questions

          For each question:
          1. Classify its difficulty (easy/medium/hard)
          2. Classify its Bloom's Taxonomy level (remember/understand/apply/analyze/evaluate/create)
          3. Format each question as a JSON object:
          {
            "content": "The question text",
            "difficulty": "easy/medium/hard",
            "bloom_level": "remember/understand/apply/analyze/evaluate/create"
          }

          IMPORTANT: Your response must be ONLY a valid JSON array of question objects. Do not include any other text.

          Topic to generate questions about: ${prompt}`,
          },
        ],
        temperature: 0.7,
        max_tokens: 4000,
      },
      {
        headers: {
          Authorization: `Bearer ${config.openaiApiKey}`,
          "Content-Type": "application/json",
        },
        timeout: qmAiProviderTimeoutMs(),
      },
    );

    return response.data.choices[0].message.content;
  } catch (error) {
    throw toStableUpstreamError(error, { serviceName: "OpenAI API" });
  }
};

/** Invokes DeepSeek’s chat endpoint to generate question payloads similar to Groq/OpenAI. */
const callDeepSeekAPI = async (prompt, params) => {
  try {
    const response = await axios.post(
      "https://api.deepseek.com/v1/chat/completions",
      {
        model: "deepseek-coder",
        messages: [
          {
            role: "user",
            content: `Generate exactly ${params.numQuestions} high-quality questions with the following distribution:
          - Easy: ${params.difficultyDistribution.easy} questions
          - Medium: ${params.difficultyDistribution.medium} questions
          - Hard: ${params.difficultyDistribution.hard} questions

          Each question MUST be formatted as a JSON object with these EXACT fields:
          {
            "content": "The complete question text here",
            "difficulty": "easy/medium/hard",
            "bloom_level": "remember/understand/apply/analyze/evaluate/create"
          }

          Your response MUST be a valid JSON array containing EXACTLY ${params.numQuestions} question objects.
          Do not include any text outside the JSON array.

          Topic to generate questions about: ${prompt}`,
          },
        ],
        temperature: 0.7,
        max_tokens: 4000,
        stream: false,
      },
      {
        headers: {
          Authorization: `Bearer ${config.deepseekApiKey}`,
          "Content-Type": "application/json",
        },
        timeout: qmAiProviderTimeoutMs(),
      },
    );

    return response.data.choices[0].message.content;
  } catch (error) {
    throw toStableUpstreamError(error, { serviceName: "DeepSeek API" });
  }
};

/** Derives a short summary/label from question text, capping at ~12 words. */
const summarizeQuestion = (text) => {
  if (!text) return "Question";
  const sanitized = text.replace(/\s+/g, " ").trim();
  if (!sanitized) return "Question";
  const words = sanitized.split(" ");
  if (words.length <= 12) {
    return sanitized.replace(/\?+$/, "");
  }
  return `${words.slice(0, 12).join(" ")}…`;
};

/** Splits a total count into easy/medium/hard buckets with guardrails. */
const buildDifficultyCounts = (total) => {
  let easy = Math.max(1, Math.floor(total * 0.4));
  let medium = Math.max(1, Math.floor(total * 0.4));
  let hard = total - easy - medium;
  if (hard < 0) {
    hard = 0;
  }
  if (hard === 0 && total > easy + medium) {
    hard = total - easy - medium;
  }
  let adjustment = total - (easy + medium + hard);
  if (adjustment !== 0) {
    hard += adjustment;
    if (hard < 0) {
      medium = Math.max(1, medium + hard);
      hard = 0;
    }
    adjustment = total - (easy + medium + hard);
    if (adjustment !== 0) {
      easy = Math.max(1, easy + adjustment);
    }
  }
  return {
    easy: Math.max(0, easy),
    medium: Math.max(0, medium),
    hard: Math.max(0, hard),
  };
};

/** An "Answer: …" or "Solution: …" line, when a source prints answers under its questions. */
const INLINE_ANSWER_LINE_RE = /^[ \t]*(?:correct\s+)?(?:answer|solution)\s*:[ \t]*(.*)$/i;

/** A blank "Answer: ______" line is space for the student, not an answer. */
const hasAnswerText = (text) => /[\p{L}\p{N}]/u.test(text);

/**
 * Takes Answer lines out of a question's text so they never reach students,
 * and returns what they held. The last filled Answer line keeps the lines
 * after it as a rationale; an earlier one (one per part) is a single line, so
 * the parts that follow it stay in the question. The first line is never an
 * Answer line, so a block can't be emptied.
 */
const splitInlineAnswers = (rawContent) => {
  const lines = rawContent.split("\n");
  const answerLineIndexes = lines.flatMap((line, index) =>
    index > 0 && INLINE_ANSWER_LINE_RE.test(line) ? [index] : [],
  );
  const lastFilled = answerLineIndexes.findLast((index) =>
    hasAnswerText(lines[index].match(INLINE_ANSWER_LINE_RE)[1]),
  );
  const contentLines = [];
  const answers = [];
  for (const [index, line] of lines.entries()) {
    if (lastFilled !== undefined && index > lastFilled) {
      answers.push(line);
      continue;
    }
    const answerText = answerLineIndexes.includes(index)
      ? line.match(INLINE_ANSWER_LINE_RE)[1].trim()
      : null;
    if (answerText === null) contentLines.push(line);
    else if (hasAnswerText(answerText)) answers.push(answerText);
  }
  const answer = answers.join("\n").trim();
  return { content: contentLines.join("\n").trim(), inlineAnswer: answer || null };
};

/**
 * Reduces an MCQ answer to the letter of one of its choices, or null. Models
 * often echo the source line ("A — choice text. Rationale…"); the review UI
 * and Canvas export need the bare letter. Without choices, only A–E count.
 */
const normalizeMcqAnswer = (answer, choices) => {
  const letter = choiceLetterByText(choices, answer) ?? mcqAnswerLetter(answer);
  if (!letter) return null;
  const choiceLetters = choices ? choices.map((choice) => choice.letter) : null;
  if (choiceLetters ? !choiceLetters.includes(letter) : !/^[A-E]$/.test(letter)) return null;
  return letter;
};

/** Cleans and normalizes EduAI question objects into the format expected by uploads. */
const sanitizeEduAIQuestion = (question, courseTopicIds = new Map()) => {
  const rawContent = typeof question?.content === "string" ? question.content.trim() : "";
  const { content, inlineAnswer } = splitInlineAnswers(rawContent);
  if (!content) return null;
  const summarySource =
    typeof question?.description === "string" && question.description.trim().length > 0
      ? question.description.trim()
      : summarizeQuestion(content);

  const difficulty = ["easy", "medium", "hard"].includes(question?.difficulty?.toLowerCase())
    ? question.difficulty.toLowerCase()
    : "medium";

  // Anything but MCQ is a written response (SA); long answer (LA) was folded into it.
  const type = question?.type === "MCQ" ? "MCQ" : "SA";
  // Topic IDs are CUID strings (#2385). Keep only IDs of this course's topics,
  // so a made-up ID never reaches the review dialog or the save.
  const courseTopicId = (value) =>
    (typeof value === "string" || typeof value === "number") &&
    courseTopicIds.has(String(value).trim())
      ? courseTopicIds.get(String(value).trim())
      : null;
  const primaryTopicId = courseTopicId(question?.primary_topic_id);
  const secondaryTopicIds = Array.isArray(question?.secondary_topic_ids)
    ? Array.from(
        new Set(
          question.secondary_topic_ids
            .map(courseTopicId)
            .filter((value) => value !== null && value !== primaryTopicId),
        ),
      )
    : [];

  // Preserve MCQ choices (array of { letter, text }) for OCR upload flow
  let choices = null;
  if (type === "MCQ" && Array.isArray(question?.choices) && question.choices.length > 0) {
    choices = question.choices
      .filter(
        (c) =>
          c && typeof c === "object" && typeof c.letter === "string" && typeof c.text === "string",
      )
      .map((c) => ({
        letter: String(c.letter).trim().toUpperCase() || "A",
        text: String(c.text).trim(),
      }))
      .filter((c) => c.text.length > 0);
    if (choices.length < 2) choices = null;
  }
  // The model often copies the printed options into "content" as well as
  // "choices" (#2385); show them only once.
  const questionText = choices ? stripRepeatedChoices(content, choices) : content;

  // Preserve answer (letter for MCQ, full text for a written response)
  const modelAnswer =
    typeof question?.answer === "string" && question.answer.trim().length > 0
      ? question.answer.trim()
      : null;
  const rawAnswer = modelAnswer ?? inlineAnswer;
  const answer = type === "MCQ" ? normalizeMcqAnswer(rawAnswer, choices) : rawAnswer;

  return {
    summary: summarySource,
    question: questionText,
    instructions: undefined,
    difficulty,
    answer,
    type,
    primaryTopicId,
    secondaryTopicIds,
    choices,
  };
};

/** Uses EduAI to extract questions from OCR’d text, chunking input and deduplicating outputs. */
const extractQuestionsWithEduAI = async (
  text,
  course,
  model = FALLBACK_GENERATION_MODEL,
  apiKeys = {},
  { cookie, signal, deadlineAt } = {},
) => {
  assertQmAiDeadline({ signal, deadlineAt });
  const maxTextChars = qmMaxExtractTextChars();
  if (typeof text !== "string" || text.length > maxTextChars) {
    throw extractionBudgetError(
      extractTextTooLargeMessage(typeof text === "string" ? text.length : undefined, maxTextChars),
      413,
      "QM_EXTRACT_TEXT_TOO_LARGE",
    );
  }

  if (!eduaiService.isConfigured()) {
    throw new Error("EduAI service is not configured. Please set EDUAI_API_KEY.");
  }

  // Preserve original spacing/casing so Core can resolve by code when
  // coreCourseId is absent. Prefer course.coreCourseId (Core CUID) below.
  const courseCode = (course?.code && course.code.trim()) || `COURSE-${course?.id ?? "UNKNOWN"}`;
  const coreCourseId =
    typeof course?.coreCourseId === "string" && course.coreCourseId.trim()
      ? course.coreCourseId.trim()
      : undefined;
  const { chunks, blockCountsPerChunk } = chunkByQuestionBlocks(text, qmExtractChunkChars());
  const maxChunks = qmMaxExtractChunks();
  if (chunks.length > maxChunks) {
    throw extractionBudgetError(
      extractChunkLimitMessage(chunks.length, maxChunks),
      413,
      "QM_EXTRACT_CHUNK_LIMIT",
    );
  }

  const extractionStartedAt = Date.now();
  let providerCalls = 0;
  const maxProviderCalls = qmMaxExtractProviderCalls();
  const deadlineMs = qmExtractDeadlineMs();
  const providerTimeoutMs = qmExtractProviderTimeoutMs();
  const extracted = [];

  // Fetch topics for the course to include in the prompt
  let topics = [];
  if (course?.id) {
    try {
      topics = await prisma.topics.findMany({
        where: { courseId: course.id },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
    } catch (error) {
      console.error("Failed to fetch topics for course", safeRequestLogFields(error));
      // Continue without topics if fetch fails
    }
  }

  // Format topics for the prompt
  const courseTopicIds = new Map(topics.map((topic) => [String(topic.id), topic.id]));
  const topicsSection =
    topics.length > 0
      ? `\n\nCourse topics:\n${topics.map((t) => `- ID ${t.id}: ${t.name}`).join("\n")}\n`
      : "";

  /** Extracts one chunk; `chunkSignal` is cancelled when a sibling chunk fails for good. */
  const extractChunk = async (i, chunkSignal) => {
    const chunk = chunks[i];
    const blockCount = blockCountsPerChunk[i];
    // With the extraction prompts this count is only a ceiling on how many
    // returned questions are kept, so it follows the chunk's block count up to
    // the deployment-wide maximum that validateGenerationBudget enforces.
    const numQuestions =
      blockCount != null && blockCount > 0
        ? Math.max(1, Math.min(blockCount, qmMaxQuestions()))
        : calculateQuestionTarget(chunk);
    const difficultyDistribution = buildDifficultyCounts(numQuestions);
    const reasoningDistribution = {
      factual: 40,
      analytical: 30,
      application: 30,
    };

    const continuationNote =
      i > 0
        ? ' This segment continues from the previous one; do not treat content as a new "Question 1" unless the source explicitly starts a new numbered question.\n\n'
        : "";

    const extractionSystemPrompt = `You are an assistant that EXTRACTS exam-ready questions from source material. Your job is to list every complete question block that appears in the text. Do NOT generate new questions or improvise—only extract or paraphrase what is actually in the source.

CRITICAL — extraction only:
- EXTRACT or preserve the exact wording of tasks/questions from the source. Do not invent new questions (e.g. do not turn assignment instructions into MCQs about time complexity).
- One output question = one logical question block. A block includes ALL its sub-parts: (a), (b), (c), (i), (ii), etc.
- **AP / standardized tests**: Phrases like "Consider the following method(s)", "1.", "2.", "SECTION I: Multiple-Choice", and blocks with Java/UML/code followed by (A)(B)(C)(D) options ARE questions. Extract each numbered item as one question (type MCQ when choices exist).
- Treat assignment parts as question blocks even when not in classic "1. (a)(b)(c)" form: e.g. "Part 1", "Task 1", "Exercise 1", "Section 1" or prose instructions are valid blocks—extract each as one question with full text.
- Do NOT split a single numbered question into multiple entries. Do NOT merge two different questions into one entry.
- **Boilerplate** (e.g. "DO NOT OPEN THIS BOOKLET", "GO ON TO THE NEXT PAGE", copyright lines) is NOT a question—skip it, but if the SAME chunk also contains real numbered questions, extract those.
${continuationNote}Requirements:
- Preserve numbering, sub-parts, and instructions exactly as in the source. Use \\n for line breaks inside the question text.
- Provide a concise "description" (<= 12 words) that summarizes the question without repeating it verbatim.
- Set answer to null if unknown. Do NOT fabricate answers.
- For MCQ, the answer is the correct choice letter only (e.g. "A"), never the choice text. For SA (written response), the answer is the answer text.
- For MCQ, never put the options in "content": "content" holds only the question stem, and every option goes in "choices", even though the source prints the options under the question.
- If the source prints an "Answer:" or "Solution:" line under a question, use it as that question's answer and leave that line out of content.
- Assign primary_topic_id and secondary_topic_ids from the course topics in the user message when relevant. Copy each topic ID exactly as a string; use null and [] when no topic fits.
- Always set "reasoning_level" to one of: factual, analytical, application (use "factual" if unsure).

Format each question as a JSON object with these exact fields:
  {
    "content": "Full question/task text as in source (for MCQ: question only, put options in choices)",
    "description": "Brief summary (<= 12 words)",
    "difficulty": "easy/medium/hard",
    "reasoning_level": "factual/analytical/application",
    "type": "MCQ/SA",
    "answer": null, "A" (MCQ choice letter) or "answer text" (SA),
    "primary_topic_id": "course topic ID" | null,
    "secondary_topic_ids": ["course topic ID", ...],
    "choices": [{"letter": "A", "text": "..."}, ...]  // REQUIRED for MCQ only
  }

ERROR HANDLING: Return {"error": true, "reason": "..."} ONLY if the segment is empty, whitespace-only, or contains no question-like content (no numbers, no code, no "Consider"/"Question"/choice letters). If you see ANY numbered exam item or MCQ, you MUST return a JSON array, not an error. No markdown, no code fence.`;

    const extractionUserPrompt = `Extract every complete question or task block from the source material below. Preserve wording; do not generate new questions.${topicsSection}

Source material:
"""
${chunk}
"""`;

    const extractionRetrySystemPrompt = `You extract exam questions from text. The input is always from a real exam (e.g. AP Computer Science). Extract EVERY numbered or "Consider the following" item as one JSON object. Use type MCQ when (A)-(E) or (A)-(D) choices appear, otherwise SA (written response). For MCQ, never put the options in "content": "content" holds only the question stem and the options go in "choices". Use difficulty "medium" and reasoning_level "factual" when unsure. Return ONLY a JSON array of objects with fields: content, description, difficulty, reasoning_level, type, answer (MCQ: the choice letter only; SA: the answer text; null if the source shows none), primary_topic_id (the ID of the best-fitting course topic listed in the user message, copied exactly as a string, or null), secondary_topic_ids (other listed course topic IDs, or []), choices (for MCQ). Never return {"error":true} unless the text is literally empty.`;

    const extractionRetryUserPrompt = `Extract all questions from:\n"""${chunk}"""${topicsSection}`;

    const runChunkExtraction = async (systemPrompt, userPrompt) => {
      assertQmAiDeadline({ signal: chunkSignal, deadlineAt });
      const elapsedMs = Date.now() - extractionStartedAt;
      const remainingMs = deadlineMs - elapsedMs;
      if (remainingMs <= 0) {
        throw extractionBudgetError(extractDeadlineMessage(deadlineMs), 504, "QM_EXTRACT_DEADLINE");
      }
      if (providerCalls >= maxProviderCalls) {
        throw extractionBudgetError(
          extractProviderCallLimitMessage(maxProviderCalls),
          429,
          "QM_EXTRACT_PROVIDER_CALL_LIMIT",
        );
      }

      providerCalls += 1;
      const callTimeoutMs = Math.min(providerTimeoutMs, remainingMs);
      const questionsPromise = eduaiService.generateQuestions({
        prompt: chunk,
        courseCode,
        courseId: coreCourseId,
        model,
        apiKeys,
        numQuestions,
        difficultyDistribution,
        reasoningDistribution,
        systemPromptOverride: systemPrompt,
        userPromptOverride: userPrompt,
        cookie,
        timeoutMs: callTimeoutMs,
        signal: chunkSignal,
        deadlineAt,
      });
      const questions = await withTimeout(
        questionsPromise,
        callTimeoutMs,
        callTimeoutMs < providerTimeoutMs
          ? extractionBudgetError(extractDeadlineMessage(deadlineMs), 504, "QM_EXTRACT_DEADLINE")
          : extractionBudgetError(
              extractProviderTimeoutMessage(callTimeoutMs),
              504,
              "QM_EXTRACT_PROVIDER_TIMEOUT",
            ),
      );
      return questions
        .map((question) => sanitizeEduAIQuestion(question, courseTopicIds))
        .filter(Boolean);
    };

    try {
      const sanitized = await runChunkExtraction(extractionSystemPrompt, extractionUserPrompt);
      if (sanitized.length === 0) {
        throw new Error("No questions extracted from chunk after sanitization");
      }
      return sanitized;
    } catch (error) {
      // The upload still had time left, but this one call ran past its own
      // timeout. The simplified retry prompt asks for the same output, so it
      // would be just as slow (#2371).
      if (isQmAiDeadlineError(error) && error.timeoutBoundary === "provider_timeout") {
        throw extractionBudgetError(
          extractProviderTimeoutMessage(error.timeoutMs ?? providerTimeoutMs),
          504,
          "QM_EXTRACT_PROVIDER_TIMEOUT",
        );
      }
      if (
        isQmAiDeadlineError(error) ||
        (typeof error?.code === "string" && error.code.startsWith("QM_EXTRACT_"))
      ) {
        throw error;
      }
      console.warn("EduAI extraction chunk failed, retrying with simplified prompt", {
        chunkIndex: i,
        ...safeRequestLogFields(error),
      });
      try {
        const sanitizedRetry = await runChunkExtraction(
          extractionRetrySystemPrompt,
          extractionRetryUserPrompt,
        );
        if (sanitizedRetry.length === 0) {
          throw new Error("Extraction produced no questions");
        }
        return sanitizedRetry;
      } catch (retryError) {
        console.error("EduAI extraction failed for chunk", safeRequestLogFields(retryError));
        throw retryError;
      }
    }
  };

  // Chunks are independent, so run a few at once (#2344): one at a time, a
  // full-length exam outlasts the request deadline. Results are slotted by
  // chunk index so questions stay in exam order whatever finishes first.
  const siblingsController = new AbortController();
  const chunkSignal = signal
    ? AbortSignal.any([signal, siblingsController.signal])
    : siblingsController.signal;
  const results = Array.from({ length: chunks.length });
  let nextChunk = 0;
  const runWorker = async () => {
    // No early exit on an aborted signal: each chunk asserts the deadline and
    // signal before its provider call, so a cancelled run always throws
    // rather than returning a truncated result as success.
    while (nextChunk < chunks.length) {
      const index = nextChunk++;
      try {
        results[index] = await extractChunk(index, chunkSignal);
      } catch (error) {
        siblingsController.abort(error);
        throw error;
      }
    }
  };

  try {
    const workerCount = Math.min(qmExtractConcurrency(), chunks.length);
    await Promise.all(Array.from({ length: workerCount }, runWorker));
  } catch (error) {
    // The request deadline aborts with a generic AI error; on an upload the
    // useful advice is to send less text.
    if (isQmAiDeadlineError(error) && Number.isFinite(deadlineAt) && deadlineAt <= Date.now()) {
      throw extractionBudgetError(extractDeadlineMessage(deadlineMs), 504, "QM_EXTRACT_DEADLINE");
    }
    throw error;
  }

  extracted.push(...results.flat());
  const deduped = deduplicateExtractedQuestions(extracted);
  return deduped;
};

// Legacy: OpenAI extractor retained for reference; current upload flow uses EduAI.
/** Legacy helper that asks OpenAI to extract structured questions from a chunk of text. */
const callOpenAIForExtraction = async (textChunk) => {
  if (!config.openaiApiKey) {
    throw new Error("OpenAI API key is not configured. Please add it to the .env file.");
  }

  const systemPrompt = `You are an assistant that extracts study questions from source material.
Return a JSON array (no additional text). Each object must follow this shape exactly:
{
  "summary": "Short descriptive sentence (<=12 words, no trailing question mark)",
  "question": "Full question text exactly as presented to students. Include all sub-parts, numbering, and instructions. Use \\n to represent line breaks.",
  "instructions": "Optional teaching notes or context (string, omit or set to null if not available)",
  "difficulty": "easy | medium | hard",
  "answer": "Optional short answer text or null",
  "type": "MCQ | SA"
}

Guidelines:
- Treat each contiguous question block as a single entry even when it contains sub-parts (a), (b), etc.
- Preserve the question wording verbatim; do not omit instructions, numbering, or formatting cues.
- Use the instructions field only for teacher-facing notes that are separate from the student prompt.
- Do not fabricate content. If no valid question exists, return [].`;

  const userPrompt = `Extract distinct assessment questions from the following content. Focus on question statements that can be asked to students.

Ensure each question you return includes every related instruction, bullet, and sub-part that accompanies it. Never split multi-part questions into separate entries. Preserve the original formatting by inserting \\n where new lines occur.

Source material:
"""
${textChunk}
"""`;

  let response;
  try {
    response = await axios.post(
      "https://api.openai.com/v1/chat/completions",
      {
        model: "gpt-3.5-turbo",
        temperature: 0.2,
        max_tokens: 1500,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${config.openaiApiKey}`,
          "Content-Type": "application/json",
        },
      },
    );
  } catch (error) {
    throw toStableUpstreamError(error, { serviceName: "OpenAI API" });
  }

  const content = response.data?.choices?.[0]?.message?.content ?? "[]";
  return content;
};

/** Validates and normalizes a raw extracted question entry before persistence. */
const sanitizeExtractedQuestion = (raw) => {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const questionText = typeof raw.question === "string" ? raw.question.trim() : "";
  if (!questionText) {
    return null;
  }

  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  if (!summary) {
    return null;
  }

  const difficulty = typeof raw.difficulty === "string" ? raw.difficulty.toLowerCase().trim() : "";

  const allowedDifficulty = ["easy", "medium", "hard"].includes(difficulty) ? difficulty : "medium";
  const type = raw.type === "MCQ" ? "MCQ" : "SA";

  return {
    summary,
    question: questionText,
    instructions:
      typeof raw.instructions === "string" ? raw.instructions.trim() || undefined : undefined,
    difficulty: allowedDifficulty,
    answer: typeof raw.answer === "string" ? raw.answer.trim() || null : null,
    type,
    primaryTopicId: null,
    secondaryTopicIds: [],
  };
};

// Legacy: OpenAI topic assignment retained for reference; current pipeline uses EduAI metadata.
/** Legacy helper that calls OpenAI to assign topic IDs to extracted questions. */
const callOpenAIForTopicAssignment = async (questions, topics) => {
  if (!config.openaiApiKey) {
    throw new Error("OpenAI API key is not configured. Please add it to the .env file.");
  }

  const systemPrompt = `You are an assistant that assigns course topics to questions.
You will receive JSON with two arrays: topics and questions.
- topics: array of { "id": number, "name": string }
- questions: array of { "index": number, "summary": string, "question": string }

Return ONLY a JSON array. Each element must have:
{
  "index": number,                 // matches the question index from input
  "primaryTopicId": number | null, // id from provided topics, or null if no good match
  "secondaryTopicIds": number[]    // optional additional topic ids, exclude the primary id, no duplicates
}

Use only IDs from the provided topics. Keep the array order identical to the input questions.`;

  const payload = JSON.stringify(
    {
      topics: topics.map((topic) => ({
        id: topic.id,
        name: topic.name,
      })),
      questions: questions.map((question, index) => ({
        index,
        summary: question.summary,
        question: question.question,
      })),
    },
    null,
    2,
  );

  let response;
  try {
    response = await axios.post(
      "https://api.openai.com/v1/chat/completions",
      {
        model: "gpt-3.5-turbo",
        temperature: 0,
        max_tokens: 1200,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: payload },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${config.openaiApiKey}`,
          "Content-Type": "application/json",
        },
      },
    );
  } catch (error) {
    throw toStableUpstreamError(error, { serviceName: "OpenAI API" });
  }

  return response.data?.choices?.[0]?.message?.content ?? "[]";
};

/** Normalizes the topic assignment payload, ensuring IDs exist and removing duplicates. */
const sanitizeTopicAssignment = (raw, validTopicIds) => {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const index = Number(raw.index);
  if (!Number.isInteger(index) || index < 0) {
    return null;
  }

  let primaryTopicId = raw.primaryTopicId;
  if (primaryTopicId === null || primaryTopicId === undefined) {
    primaryTopicId = null;
  } else {
    primaryTopicId = Number(primaryTopicId);
    if (!validTopicIds.has(primaryTopicId)) {
      primaryTopicId = null;
    }
  }

  let secondaryTopicIds = [];
  if (Array.isArray(raw.secondaryTopicIds)) {
    const seen = new Set();
    secondaryTopicIds = raw.secondaryTopicIds
      .map((value) => Number(value))
      .filter((value) => {
        if (!validTopicIds.has(value)) {
          return false;
        }
        if (value === primaryTopicId) {
          return false;
        }
        if (seen.has(value)) {
          return false;
        }
        seen.add(value);
        return true;
      });
  }

  return {
    index,
    primaryTopicId,
    secondaryTopicIds,
  };
};

/** Enriches extracted questions with topic IDs using OpenAI when local topics are available. */
const enrichQuestionsWithTopics = async (questions, courseId) => {
  if (!courseId) {
    return questions;
  }

  const topics = await prisma.topics.findMany({
    where: { courseId },
    orderBy: { id: "asc" },
  });

  if (topics.length === 0) {
    return questions;
  }

  try {
    const response = await callOpenAIForTopicAssignment(questions, topics);
    const parsed = JSON.parse(response);
    if (!Array.isArray(parsed)) {
      return questions;
    }

    const validTopicIds = new Set(topics.map((topic) => topic.id));
    const assignmentMap = new Map();

    parsed.forEach((item) => {
      const sanitized = sanitizeTopicAssignment(item, validTopicIds);
      if (sanitized) {
        assignmentMap.set(sanitized.index, sanitized);
      }
    });

    const fallbackTopicId = topics[0]?.id ?? null;

    return questions.map((question, index) => {
      const assignment = assignmentMap.get(index);
      const primaryTopicId =
        assignment?.primaryTopicId ?? fallbackTopicId ?? question.primaryTopicId ?? null;
      const candidateSecondary = Array.isArray(assignment?.secondaryTopicIds)
        ? [...assignment.secondaryTopicIds]
        : Array.isArray(question.secondaryTopicIds)
          ? [...question.secondaryTopicIds]
          : [];
      const secondaryTopicIds = candidateSecondary.filter((id) => id !== primaryTopicId);

      return {
        ...question,
        primaryTopicId,
        secondaryTopicIds,
      };
    });
  } catch (error) {
    console.error("Failed to assign topics via AI", safeRequestLogFields(error));
    return questions;
  }
};

/** Public API to normalize raw upload text and run EduAI extraction for a course. */
export const extractQuestionsFromText = async (
  rawText,
  courseId,
  model,
  apiKeys,
  { cookie, signal, deadlineAt } = {},
) => {
  assertQmAiDeadline({ signal, deadlineAt });
  const maxTextChars = qmMaxExtractTextChars();
  if (typeof rawText === "string" && rawText.length > maxTextChars) {
    throw extractionBudgetError(
      extractTextTooLargeMessage(rawText.length, maxTextChars),
      413,
      "QM_EXTRACT_TEXT_TOO_LARGE",
    );
  }
  const normalized = normalizeExtractText(rawText);
  if (!normalized) {
    return [];
  }
  if (normalized.length > maxTextChars) {
    throw extractionBudgetError(
      extractTextTooLargeMessage(normalized.length, maxTextChars),
      413,
      "QM_EXTRACT_TEXT_TOO_LARGE",
    );
  }

  // `code`/`name` are Core-owned and no longer stored locally (#1072 §4 step
  // 10) — read through Core for the display code used in the extraction prompt.
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { id: true, coreCourseId: true },
  });
  const enrichedCourse = course ? await enrichCourseDetail(course, { cookie, signal }) : null;
  assertQmAiDeadline({ signal, deadlineAt });

  const extracted = await extractQuestionsWithEduAI(normalized, enrichedCourse, model, apiKeys, {
    cookie,
    signal,
    deadlineAt,
  });
  return extracted;
};

/** Invokes the selected AI provider to generate structured questions, parsing/validating results. */
export const generateQuestions = async (prompt, provider, params = {}) => {
  const safeParams = params && typeof params === "object" ? params : {};
  const budget = validateGenerationBudget({
    prompt,
    numQuestions: safeParams.numQuestions,
  });
  if (budget.status) {
    throw generationBudgetError(budget);
  }

  const boundedParams = {
    ...safeParams,
    numQuestions: budget.numQuestions,
    difficultyDistribution: safeParams.difficultyDistribution ?? {
      easy: 1,
      medium: 2,
      hard: 2,
    },
  };

  let response;

  switch (provider) {
    case AI_PROVIDERS.GROQ:
      response = await callGroqAPI(budget.prompt, boundedParams);
      break;
    case AI_PROVIDERS.OPENAI:
      response = await callOpenAIAPI(budget.prompt, boundedParams);
      break;
    case AI_PROVIDERS.DEEPSEEK:
      response = await callDeepSeekAPI(budget.prompt, boundedParams);
      break;
    default:
      throw Object.assign(new Error("Unsupported AI provider"), {
        status: 400,
        statusCode: 400,
        code: "QM_PROVIDER_UNSUPPORTED",
        isPublic: true,
      });
  }

  try {
    const questions = JSON.parse(response);
    if (!Array.isArray(questions)) {
      throw new Error("Response is not an array");
    }

    // Validate each question
    const validQuestions = questions.filter(
      (q) =>
        q.content &&
        q.difficulty &&
        q.bloom_level &&
        ["easy", "medium", "hard"].includes(q.difficulty) &&
        ["remember", "understand", "apply", "analyze", "evaluate", "create"].includes(
          q.bloom_level,
        ),
    );

    if (validQuestions.length === 0) {
      throw new Error("No valid questions found in response");
    }

    // Legacy providers may return more rows than requested despite the prompt.
    return validQuestions.slice(0, budget.numQuestions);
  } catch (parseError) {
    // If parsing fails, return a single question with the response text
    return [
      {
        content: response,
        difficulty: "medium",
        bloom_level: "understand",
      },
    ];
  }
};

export {
  AI_PROVIDERS,
  splitIntoQuestionBlocks,
  chunkByQuestionBlocks,
  extractedQuestionDedupeKey,
  deduplicateExtractedQuestions,
  normalizeExtractText,
};
