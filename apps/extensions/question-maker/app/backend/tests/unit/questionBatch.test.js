import { describe, expect, it, vi } from "vitest";
import {
  generateQuestionBatch,
  questionBatchRefillLimit,
} from "../../src/services/questionBatch.js";
import { FALLBACK_PROBE_MODEL } from "../../src/services/modelCatalog.js";

const params = {
  model: FALLBACK_PROBE_MODEL,
  numQuestions: 5,
  difficultyDistribution: { easy: 0, medium: 5, hard: 0 },
  materialSources: [{ text: "Course context" }],
  deadlineAt: Date.now() + 30_000,
};
const question = (content) => ({ content, difficulty: "medium" });

describe("2B question batch recovery", () => {
  it.each(["MCQ", "SA"])("keeps valid %s drafts after declined refills", async (questionType) => {
    const decline = Object.assign(new Error("Model declined"), {
      reasonCode: "PROVIDER_GENERATION_DECLINED",
    });
    const first = question("First");
    const generate = vi.fn().mockResolvedValueOnce([first]).mockRejectedValue(decline);

    expect(await generateQuestionBatch(generate, { ...params, questionType })).toEqual([first]);
    expect(generate).toHaveBeenCalledTimes(1 + questionBatchRefillLimit(params.model, 5));
  });

  it("fills five long-answer slots despite a duplicate and a declined angle", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([question("Question 1")])
      .mockResolvedValueOnce([question("Question 1")])
      .mockRejectedValueOnce(
        Object.assign(new Error("Model declined"), {
          reasonCode: "PROVIDER_GENERATION_DECLINED",
        }),
      );
    for (const index of [2, 3, 4, 5]) {
      generate.mockResolvedValueOnce([question(`Question ${index}`)]);
    }

    const result = await generateQuestionBatch(generate, { ...params, questionType: "LA" });

    expect(result).toHaveLength(5);
    expect(generate).toHaveBeenCalledTimes(7);
    expect(new Set(generate.mock.calls.map(([request]) => request.refillDirection)).size).toBe(7);
    for (const [request] of generate.mock.calls) {
      expect(request).toMatchObject({
        questionType: "LA",
        numQuestions: 1,
        difficultyDistribution: { easy: 0, medium: 1, hard: 0 },
      });
    }
    expect(generate.mock.calls[6][0].avoidQuestions).toEqual([
      "Question 1",
      "Question 2",
      "Question 3",
      "Question 4",
    ]);
  });

  it("fills a five-question request when the provider only returns one per call", async () => {
    let next = 0;
    const generate = vi.fn(async () => [question(`Question ${++next}`)]);
    const result = await generateQuestionBatch(generate, params);
    expect(result.map((item) => item.content)).toEqual([
      "Question 1",
      "Question 2",
      "Question 3",
      "Question 4",
      "Question 5",
    ]);
    expect(generate).toHaveBeenCalledTimes(5);
    expect(generate).toHaveBeenNthCalledWith(2, {
      ...params,
      numQuestions: 1,
      avoidQuestions: ["Question 1"],
      refillDirection: "Use a different example from the course passages.",
      difficultyDistribution: { easy: 0, medium: 1, hard: 0 },
    });
  });

  it("recovers five distinct drafts after the old retry budget would have stopped at three", async () => {
    const generate = vi.fn();
    for (const text of [
      "First",
      "First",
      "Second",
      "Second",
      "Third",
      "Third",
      "Fourth",
      "Fifth",
    ]) {
      generate.mockResolvedValueOnce([question(text)]);
    }
    expect((await generateQuestionBatch(generate, params)).map((item) => item.content)).toEqual([
      "First",
      "Second",
      "Third",
      "Fourth",
      "Fifth",
    ]);
    expect(generate).toHaveBeenCalledTimes(8);
    expect(generate.mock.calls[1][0].refillDirection).not.toBe(
      generate.mock.calls[2][0].refillDirection,
    );
  });

  it("deduplicates normalized question text and keeps retries bounded", async () => {
    const generate = vi.fn(async () => [question(" Same   question "), question("same question")]);
    expect(await generateQuestionBatch(generate, params)).toHaveLength(1);
    expect(generate).toHaveBeenCalledTimes(1 + questionBatchRefillLimit(params.model, 5));
  });

  it("continues after invalid provider schemas without throwing away valid drafts", async () => {
    const invalid = Object.assign(new Error("Invalid schema"), {
      reasonCode: "PROVIDER_QUESTION_SCHEMA_INVALID",
    });
    const generate = vi
      .fn()
      .mockRejectedValueOnce(invalid)
      .mockResolvedValueOnce([question("First")])
      .mockRejectedValueOnce(invalid)
      .mockResolvedValueOnce([question("Second")])
      .mockRejectedValue(invalid);
    const result = await generateQuestionBatch(generate, { ...params, numQuestions: 3 });
    expect(result.map((item) => item.content)).toEqual(["First", "Second"]);
    expect(generate).toHaveBeenCalledTimes(7);
  });

  it("leaves other models and single-question requests unchanged", async () => {
    const generate = vi.fn(async () => [question("Original")]);
    await generateQuestionBatch(generate, { ...params, model: "vllm:qwen3.5-27b-instruct" });
    await generateQuestionBatch(generate, { ...params, numQuestions: 1 });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("does not start a follow-up after the operation deadline", async () => {
    const generate = vi.fn(async () => [question("Original")]);
    await expect(
      generateQuestionBatch(generate, { ...params, deadlineAt: Date.now() - 1 }),
    ).rejects.toThrow();
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
