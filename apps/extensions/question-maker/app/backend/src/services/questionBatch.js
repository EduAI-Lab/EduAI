import { assertQmAiDeadline } from "../middleware/aiAdmission.js";
import { FALLBACK_PROBE_MODEL } from "./modelCatalog.js";

const refillDirections = [
  "Use a different example from the course passages.",
  "Focus on a different detail supported by the course passages.",
  "Use a different scenario to assess the same requested skill.",
  "Address a different misconception supported by the passages.",
  "Assess a different step or relationship described in the passages.",
];

export function questionBatchRefillLimit(model, count) {
  return model === FALLBACK_PROBE_MODEL && count > 1 ? Math.min(count * 2, 10) : 0;
}

export async function generateQuestionBatch(generate, params) {
  const limit = questionBatchRefillLimit(params.model, params.numQuestions);
  if (!limit) return generate(params);

  const generateCandidate = async (request) => {
    try {
      return await generate(request);
    } catch (error) {
      // Retry malformed or declined replies within the reserved call budget.
      if (
        ["PROVIDER_QUESTION_SCHEMA_INVALID", "PROVIDER_MALFORMED_JSON"].includes(
          error?.reasonCode,
        ) ||
        error?.reasonCode === "PROVIDER_GENERATION_DECLINED"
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
  add(await generateCandidate(params));

  for (let attempt = 1; attempt <= limit && questions.length < params.numQuestions; attempt++) {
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
        refillDirection: refillDirections[(attempt - 1) % refillDirections.length],
        difficultyDistribution: { easy: 0, medium: 0, hard: 0, [difficulty]: 1 },
        avoidQuestions: questions.slice(-10).map((question) => question.content.slice(0, 300)),
      }),
    );
  }
  return questions;
}
