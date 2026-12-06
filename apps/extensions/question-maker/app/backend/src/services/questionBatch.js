import { assertQmAiDeadline } from "../middleware/aiAdmission.js";
import { FALLBACK_PROBE_MODEL } from "./modelCatalog.js";

const refillDirections = [
  "Use a different example from the course passages.",
  "Focus on a different detail supported by the course passages.",
  "Use a different scenario to assess the same requested skill.",
  "Address a different misconception supported by the passages.",
  "Assess a different step or relationship described in the passages.",
];

const longAnswerDirections = [
  "Ask the student to explain how a specific example works.",
  "Ask the student to trace a process or predict an outcome and explain why.",
  "Ask the student to diagnose a mistake and explain the correction.",
  "Ask the student to compare two approaches or cases and justify the difference.",
  "Ask the student to adapt an example to a new condition and explain the effect.",
  "Ask the student to explain what changes in a boundary case.",
  "Ask the student to justify one decision in a solution.",
];

export function questionBatchRefillLimit(model, count) {
  return model === FALLBACK_PROBE_MODEL && count > 1 ? Math.min(count * 2, 10) : 0;
}

export async function generateQuestionBatch(generate, params) {
  const limit = questionBatchRefillLimit(params.model, params.numQuestions);
  if (!limit) return generate(params);
  const longAnswer = params.questionType === "LA";

  const generateCandidate = async (request) => {
    try {
      return await generate(request);
    } catch (error) {
      // Try a different angle within the same budget when a reply is malformed
      // or the model declines one of the long-answer prompts.
      if (
        ["PROVIDER_QUESTION_SCHEMA_INVALID", "PROVIDER_MALFORMED_JSON"].includes(
          error?.reasonCode,
        ) ||
        (longAnswer && error?.reasonCode === "PROVIDER_GENERATION_DECLINED")
      ) {
        return [];
      }
      throw error;
    }
  };

  const questions = [];
  const seen = new Set();
  const add = (items) => {
    for (const item of items) {
      if (questions.length >= params.numQuestions) break;
      const key = item.content.trim().replace(/\s+/g, " ").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      questions.push(item);
    }
  };
  if (!longAnswer) add(await generateCandidate(params));

  // Long answers take more output per draft. Give the 2B model a single
  // question from the start, within the same reserved call budget.
  for (
    let attempt = longAnswer ? 0 : 1;
    attempt <= limit && questions.length < params.numQuestions;
    attempt++
  ) {
    assertQmAiDeadline(params);
    // Pick the largest unfilled difficulty bucket for the next single draft.
    const buckets = ["easy", "medium", "hard"];
    const remaining = Object.fromEntries(
      buckets.map((difficulty) => [
        difficulty,
        Number(params.difficultyDistribution?.[difficulty]) || 0,
      ]),
    );
    for (const question of questions) remaining[question.difficulty] -= 1;
    const difficulty = buckets.reduce((best, candidate) =>
      remaining[candidate] > remaining[best] ? candidate : best,
    );
    add(
      await generateCandidate({
        ...params,
        numQuestions: 1,
        refillDirection: longAnswer
          ? longAnswerDirections[attempt % longAnswerDirections.length]
          : refillDirections[(attempt - 1) % refillDirections.length],
        difficultyDistribution: { easy: 0, medium: 0, hard: 0, [difficulty]: 1 },
        avoidQuestions: questions.slice(-10).map((question) => question.content.slice(0, 300)),
      }),
    );
  }
  return questions;
}
