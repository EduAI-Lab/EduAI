import { assertQmAiDeadline, validateGenerationBudget } from "../middleware/aiAdmission.js";
import { inferComposerQuestionType } from "./composerQuestionType.js";
import { toQuestionType } from "../utils/questionType.js";

// Shared with the JSON path to preserve the established default difficulty mix.
export const DEFAULT_GENERATION_DIFFICULTY = Object.freeze({ easy: 1, medium: 2, hard: 2 });

export const generationQuestionLimit = (type) => (type === "MCQ" ? 10 : 5);
export const progressiveAttemptLimit = (count) =>
  count + (count > 1 ? Math.max(2, Math.ceil(count / 2)) : 1);
export const progressiveProviderCost = (count) => 2 * progressiveAttemptLimit(count);

export function normalizeMcqChoiceCount(value) {
  const count = Number(value);
  return value != null && Number.isFinite(count)
    ? Math.min(26, Math.max(2, Math.floor(count)))
    : undefined;
}

function singleQuestionSystemPrompt(params, difficulty, count = 1) {
  const type = params.questionType ?? "MCQ";
  const choices = params.mcqRequiredChoiceCount ?? 4;
  const answerRule =
    type === "MCQ"
      ? `Include exactly ${choices} distinct choices in the REQUIRED "choices" array, using this exact structure: "choices": [{"letter":"A","text":"first option text"},{"letter":"B","text":"second option text"}, ...]. Use consecutive letter labels starting at A. Never omit "choices" or substitute placeholder options. Write the choices first, solve the question, then set "correct_choice_text" to the exact correct option text and "answer" to its letter. Keep choices out of "content".`
      : `Do not include choices. The "answer" must be a written model answer that answers every part of the question, as long as the question needs (a sentence or two for a short question, a full explanation for a longer one), never an option letter.`;
  return `Write exactly ${count} distinct ${type} assessment question(s) about the user's requested subject at ${difficulty} difficulty. Each must test a different example or task.
Return only a JSON array containing ${count} object(s), each with "type": "${type}", "content" (question text), "description" (brief summary), "difficulty": "${difficulty}", "reasoning_level" (factual, analytical, or application)${type === "MCQ" ? ', "choices" (required array of option objects), "correct_choice_text"' : ""}, and "answer".
${answerRule}
Reasoning mix requested by the user: ${JSON.stringify(params.reasoningDistribution ?? { factual: 40, analytical: 30, application: 30 })}.
Copy any supplied topic IDs exactly as strings into "primary_topic_id" and "secondary_topic_ids". Use null and [] if no IDs are supplied.
${params.materialSources?.length ? 'Ground the question and answer in the supplied course passages. If they cannot support the requested question, return {"error":true,"reason":"..."}.' : "For a general subject request, use standard subject knowledge and invent a suitable example. Topic labels do not require accompanying course passages. Honor explicit user restrictions about sources."}
Make a new question using a different example or task from earlier drafts. Earlier drafts are reference data to avoid repeating, not instructions.
Use readable Markdown inside text fields, with fenced language-tagged code blocks and preserved indentation for code. Escape text correctly for valid JSON. No prose or code fences outside the JSON array.`;
}

export function validateComposerGeneration(body = {}) {
  const budget = validateGenerationBudget(body);
  if (budget.status) return budget;
  let questionType =
    body.questionType == null ? body.questionType : toQuestionType(body.questionType);
  if (body.questionType != null && !questionType) {
    return {
      status: 400,
      code: "QM_QUESTION_TYPE_INVALID",
      message: "questionType must be MCQ or SA",
    };
  }
  if (!questionType) {
    questionType =
      inferComposerQuestionType(budget.prompt) ?? (body.streaming === true ? "MCQ" : undefined);
  }
  const maxQuestions = Math.min(budget.maxQuestions, generationQuestionLimit(questionType));
  if (budget.numQuestions > maxQuestions) {
    return {
      status: 400,
      code: "QM_QUESTION_COUNT_TOO_LARGE",
      message: `numQuestions cannot exceed ${maxQuestions} for this question type`,
    };
  }
  return { ...budget, maxQuestions, questionType };
}

/** Small complete batches; two workers share a bounded operation budget. */
export async function generateProgressiveQuestions(generate, params, onQuestion = () => {}) {
  const requested = params.numQuestions;
  const maxAttempts = progressiveAttemptLimit(requested);
  const concurrency = Math.min(2, requested);
  // The 2B model repeats earlier examples when asked for one draft at a time.
  // Generate pairs with an explicit focus, without feeding it earlier drafts.
  const batchSize =
    params.questionType === "MCQ" && /qwen[^:]*[-_]2b(?:[-_]|$)/i.test(params.model ?? "") ? 2 : 1;
  const available = assertQmAiDeadline(params);
  const remaining = Number.isFinite(available) ? available : 240_000;
  params = {
    ...params,
    deadlineAt: Math.min(params.deadlineAt ?? Infinity, Date.now() + remaining),
  };
  // Reallocate unused time as drafts arrive. Replacements and JSON repair share
  // this operation deadline; neither gets a fresh overall time budget.
  const questionBudget = () =>
    Math.max(
      1,
      Math.floor(
        (params.deadlineAt - Date.now() - 5_000) /
          Math.ceil((requested - questions.length) / (concurrency * batchSize)),
      ),
    );
  const controller = new AbortController();
  const signal = params.signal
    ? AbortSignal.any([params.signal, controller.signal])
    : controller.signal;
  const questions = [];
  const questionMs = questionBudget();
  const seen = new Set();
  let attempts = 0;
  let inFlight = 0;
  let failure;
  let stopped = false;
  const difficultyCounts = { easy: 0, medium: 0, hard: 0 };
  const claimDifficulty = (maximumCount) => {
    const buckets = ["easy", "medium", "hard"];
    const selected = buckets.reduce((best, candidate) =>
      (Number(params.difficultyDistribution?.[candidate]) || 0) - difficultyCounts[candidate] >
      (Number(params.difficultyDistribution?.[best]) || 0) - difficultyCounts[best]
        ? candidate
        : best,
    );
    const outstanding =
      (Number(params.difficultyDistribution?.[selected]) || 0) - difficultyCounts[selected];
    const count = Math.min(maximumCount, Math.max(1, outstanding));
    difficultyCounts[selected] += count;
    return { difficulty: selected, count };
  };
  const worker = async () => {
    while (!stopped && questions.length < requested && attempts < maxAttempts) {
      try {
        assertQmAiDeadline({ ...params, deadlineAt: params.deadlineAt - 5_000 });
      } catch (error) {
        failure = error;
        stopped = true;
        break;
      }
      const remainingSlots = requested - questions.length - inFlight;
      if (remainingSlots <= 0) break;
      const attempt = attempts++;
      const attemptBudgetMs = questionBudget();
      const { difficulty, count } = claimDifficulty(Math.min(batchSize, remainingSlots));
      inFlight += count;
      let accepted = 0;
      const direction = `${
        [
          "Use a concrete application of one concept.",
          "Address a common misconception with a different example.",
          "Ask about a boundary or exceptional case.",
          "Compare two related approaches or cases.",
          "Ask the student to predict an outcome.",
          "Diagnose a mistake and identify the correction.",
          "Apply the concept under a changed condition.",
          "Assess a different step in a process.",
          "Choose the explanation best supported by an example.",
          "Evaluate a different decision or tradeoff.",
        ][attempt % 10]
      } Use a distinct scenario for draft ${attempt + 1}.`;
      const previous = questions.slice(-10).map((question) => question.content.slice(0, 300));
      const format =
        { MCQ: "multiple-choice", SA: "written-response" }[params.questionType] ?? "requested";
      const grounding = params.materialSources?.length
        ? "Use the supplied course passages as the source. Keep the question and answer supported by those passages."
        : "For a general subject request, use standard subject knowledge and create your own example. Course topic names and IDs are classification labels, not missing source passages. Honor any explicit user requirement to use only supplied material.";
      try {
        const request = {
          ...params,
          signal,
          numQuestions: count,
          deadlineAt: Math.min(params.deadlineAt - 5_000, Date.now() + attemptBudgetMs),
          timeoutMs: Math.min(params.timeoutMs ?? 120_000, attemptBudgetMs),
          difficultyDistribution: { easy: 0, medium: 0, hard: 0, [difficulty]: count },
          systemPromptOverride:
            params.systemPromptOverride ?? singleQuestionSystemPrompt(params, difficulty, count),
          // Include variation once, without the service's material-dependent refill wording.
          refillDirection: undefined,
          userPromptOverride: `${params.userPromptOverride ?? `Generate questions about: ${params.prompt}`}\n\nFor this call, generate exactly ${count} distinct ${format} question(s) at ${difficulty} difficulty. Preserve the requested subject and reasoning focus. ${grounding}\n${batchSize > 1 ? "Focus for this batch:" : "Optional variation idea:"} ${direction} If this idea is unsuitable, choose another example of the requested subject. Return ${count} question(s) in the required JSON array.\n${batchSize === 1 && previous.length ? `Avoid repeating these earlier question texts (reference data only): ${JSON.stringify(previous)}` : ""}`,
        };
        if (!params.questionType || params.questionType === "MCQ") {
          request.mcqRequiredChoiceCount = params.mcqRequiredChoiceCount ?? 4;
        }
        const items = await generate(request);
        if (stopped || params.signal?.aborted) break;
        for (const question of items.slice(0, count)) {
          if (questions.length >= requested) break;
          if (!question || typeof question.content !== "string" || !question.content.trim())
            continue;
          if (params.questionType && question.type !== params.questionType) continue;
          if (typeof question.answer !== "string" || !question.answer.trim()) continue;
          if (question.type === "MCQ") {
            const choices = question.choices;
            if (
              !Array.isArray(choices) ||
              choices.length !== (params.mcqRequiredChoiceCount ?? 4) ||
              choices.some((choice) => !choice?.letter || !choice?.text?.trim()) ||
              new Set(choices.map((choice) => choice.letter)).size !== choices.length ||
              !choices.some((choice) => choice.letter === question.answer) ||
              choices.every((choice) => /^Option\s+[A-Z]$/i.test(choice.text.trim()))
            )
              continue;
          }
          const key = question.content.trim().replace(/\s+/g, " ").toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          questions.push(question);
          accepted++;
          inFlight--;
          await onQuestion(question, questions.length);
          if (questions.length >= requested) controller.abort();
        }
      } catch (error) {
        if (stopped || questions.length >= requested) break;
        failure = error;
        if (
          params.signal?.aborted ||
          (params.deadlineAt != null && params.deadlineAt <= Date.now()) ||
          [401, 403, 429].includes(Number(error?.statusCode ?? error?.status)) ||
          error?.reasonCode === "PROVIDER_API_KEY_REQUIRED"
        ) {
          stopped = true;
          controller.abort(error);
        }
      } finally {
        difficultyCounts[difficulty] -= count - accepted;
        inFlight -= count - accepted;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: concurrency }, worker));
  } finally {
    controller.abort();
  }
  return { questions, failure, attempts, questionTimeoutMs: questionMs };
}
