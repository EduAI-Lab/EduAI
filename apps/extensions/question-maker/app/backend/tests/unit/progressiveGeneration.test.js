import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateProgressiveQuestions,
  progressiveAttemptLimit,
  progressiveProviderCost,
  validateComposerGeneration,
} from "../../src/services/progressiveGeneration.js";
const question = (number, type = "MCQ") => ({
  content: `Question ${number}`,
  type,
  difficulty: "medium",
  answer: type === "MCQ" ? "A" : "A written answer explaining the question.",
  choices:
    type === "MCQ"
      ? ["One", "Two", "Three", "Four"].map((text, index) => ({
          letter: String.fromCharCode(65 + index),
          text,
        }))
      : null,
});
const params = (count = 10, type = "MCQ") => ({
  numQuestions: count,
  questionType: type,
  model: "vllm:qwen3.8-27b-instruct",
  timeoutMs: 120_000,
  deadlineAt: Date.now() + 240_000,
  difficultyDistribution: { easy: 0, medium: count, hard: 0 },
});
afterEach(() => vi.useRealTimers());
describe("composer question limits", () => {
  it("treats a legacy long-answer (LA) request as a written response (SA)", () => {
    expect(validateComposerGeneration({ prompt: "loops", questionType: "LA" })).toMatchObject({
      questionType: "SA",
      maxQuestions: 5,
    });
  });
  it("reads an older composer's Long answer metadata as a written response (SA)", () => {
    const prompt =
      "loops\nQuestion parameters (use these in your response):\n- Type: Long answer\n";
    expect(validateComposerGeneration({ prompt })).toMatchObject({ questionType: "SA" });
  });
  it.each([
    ["MCQ", 10],
    ["SA", 5],
    [undefined, 5],
  ])("limits %s to %i", (questionType, limit) => {
    expect(
      validateComposerGeneration({ prompt: "loops", questionType, numQuestions: limit }),
    ).not.toHaveProperty("status");
    expect(
      validateComposerGeneration({ prompt: "loops", questionType, numQuestions: limit + 1 }),
    ).toMatchObject({ status: 400, code: "QM_QUESTION_COUNT_TOO_LARGE" });
  });
  it("rejects an invalid type and preserves existing prompt/count validation", () => {
    expect(validateComposerGeneration({ prompt: "loops", questionType: "essay" })).toMatchObject({
      code: "QM_QUESTION_TYPE_INVALID",
    });
    expect(validateComposerGeneration({ prompt: "", numQuestions: 10 })).toMatchObject({
      code: "QM_PROMPT_REQUIRED",
    });
    expect(validateComposerGeneration({ prompt: "loops", numQuestions: 1.5 })).toMatchObject({
      code: "QM_QUESTION_COUNT_INVALID",
    });
  });
  it("recognizes legacy MCQ metadata but does not infer a limit from arbitrary prompt words", () => {
    expect(
      validateComposerGeneration({
        prompt:
          "loops\nQuestion parameters (use these in your response):\n- Type: Multiple choice\n- Difficulty: medium",
        numQuestions: 10,
      }),
    ).toMatchObject({ questionType: "MCQ", maxQuestions: 10 });
    expect(validateComposerGeneration({ prompt: "MCQ please", numQuestions: 10 })).toMatchObject({
      status: 400,
    });
  });
});
describe("progressive generation", () => {
  it("uses bounded pairs for 2B MCQs without anchoring the prompt on earlier drafts", async () => {
    let next = 0;
    const generate = vi.fn(async (request) =>
      Array.from({ length: request.numQuestions }, () => question(++next)),
    );
    const onQuestion = vi.fn();
    const result = await generateProgressiveQuestions(
      generate,
      { ...params(10), model: "vllm:qwen3.5-2b-instruct" },
      onQuestion,
    );
    expect(result.questions).toHaveLength(10);
    expect(onQuestion).toHaveBeenCalledTimes(10);
    expect(generate).toHaveBeenCalledTimes(5);
    for (const [request] of generate.mock.calls) {
      expect(request.numQuestions).toBeLessThanOrEqual(2);
      expect(request.systemPromptOverride).toContain(
        `exactly ${request.numQuestions} distinct MCQ`,
      );
      expect(request.userPromptOverride).toContain("Focus for this batch:");
      expect(request.userPromptOverride).not.toContain(
        "Avoid repeating these earlier question texts",
      );
      expect(request.difficultyDistribution.medium).toBe(request.numQuestions);
    }
    expect(result.questionTimeoutMs).toBeGreaterThan(75_000);
  });
  it("splits 2B pairs at difficulty boundaries instead of overshooting the requested mix", async () => {
    let next = 0;
    const generate = vi.fn(async (request) =>
      Array.from({ length: request.numQuestions }, () => question(++next)),
    );
    await generateProgressiveQuestions(generate, {
      ...params(10),
      model: "vllm:qwen3.5-2b-instruct",
      difficultyDistribution: { easy: 3, medium: 4, hard: 3 },
    });
    const totals = { easy: 0, medium: 0, hard: 0 };
    for (const [request] of generate.mock.calls)
      for (const key of Object.keys(totals)) totals[key] += request.difficultyDistribution[key];
    expect(totals).toEqual({ easy: 3, medium: 4, hard: 3 });
  });
  it("replaces missing, placeholder, and unanswerable MCQs before emitting a complete draft", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([{ ...question(1), choices: [] }])
      .mockResolvedValueOnce([
        {
          ...question(2),
          choices: ["A", "B", "C", "D"].map((letter) => ({ letter, text: `Option ${letter}` })),
        },
      ])
      .mockResolvedValueOnce([{ ...question(3), answer: "Z" }])
      .mockResolvedValue([question(4)]);
    const onQuestion = vi.fn();
    const result = await generateProgressiveQuestions(generate, params(2), onQuestion);
    expect(result.questions).toEqual([question(4)]);
    expect(onQuestion).toHaveBeenCalledTimes(1);
    for (const [request] of generate.mock.calls) expect(request.mcqRequiredChoiceCount).toBe(4);
  });
  it("uses a single-question MCQ schema with the requested choice count and exact topic IDs", async () => {
    const generate = vi.fn(async () => [question(1)]);
    await generateProgressiveQuestions(generate, { ...params(1), mcqRequiredChoiceCount: 6 });
    const request = generate.mock.calls[0][0];
    expect(request.systemPromptOverride).toContain('"type": "MCQ"');
    expect(request.systemPromptOverride).toContain("Include exactly 6 distinct choices");
    expect(request.systemPromptOverride).toContain(
      "Copy any supplied topic IDs exactly as strings",
    );
    expect(request.systemPromptOverride).toContain("use standard subject knowledge");
  });
  it("uses a written-answer schema and passage grounding for written responses", async () => {
    const generate = vi.fn(async () => [question(1, "SA")]);
    await generateProgressiveQuestions(generate, {
      ...params(1, "SA"),
      materialSources: [{ text: "source" }],
    });
    const request = generate.mock.calls[0][0];
    expect(request.systemPromptOverride).toContain('"type": "SA"');
    expect(request.systemPromptOverride).toContain("Do not include choices");
    expect(request.systemPromptOverride).toContain("written model answer that answers every part");
    expect(request.systemPromptOverride).toContain(
      "Ground the question and answer in the supplied course passages",
    );
    expect(request.systemPromptOverride).not.toContain("use standard subject knowledge");
  });
  it("preserves an explicitly supplied system prompt", async () => {
    const generate = vi.fn(async () => [question(1)]);
    await generateProgressiveQuestions(generate, {
      ...params(1),
      systemPromptOverride: "Explicit format instructions",
    });
    expect(generate.mock.calls[0][0].systemPromptOverride).toBe("Explicit format instructions");
  });
  it("allows general-subject questions without treating topic labels as missing source material", async () => {
    const generate = vi.fn(async () => [question(1)]);
    await generateProgressiveQuestions(generate, {
      ...params(1),
      prompt: "Python for-loops. Course topics: Python (ID: topic-python)",
    });
    const request = generate.mock.calls[0][0];
    expect(request.userPromptOverride).toContain("use standard subject knowledge");
    expect(request.userPromptOverride).toContain("Honor any explicit user requirement");
    expect(request.userPromptOverride).toContain("Optional variation idea:");
    expect(request.userPromptOverride).not.toContain("When supported by the material");
    expect(request.refillDirection).toBeUndefined();
  });
  it("keeps supplied course passages mandatory and preserves user prompt overrides", async () => {
    const generate = vi.fn(async () => [question(1)]);
    const materialSources = [{ text: "A for-loop iterates over items in a sequence." }];
    await generateProgressiveQuestions(generate, {
      ...params(1),
      materialSources,
      userPromptOverride: "Use only the selected passage about loops.",
    });
    const request = generate.mock.calls[0][0];
    expect(request.materialSources).toBe(materialSources);
    expect(request.userPromptOverride).toContain("Use only the selected passage about loops.");
    expect(request.userPromptOverride).toContain("supported by those passages");
    expect(request.userPromptOverride).not.toContain("use standard subject knowledge");
  });
  it("emits completed questions while another provider call is still pending", async () => {
    let finishSecond;
    const generate = vi
      .fn()
      .mockResolvedValueOnce([question(1)])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSecond = resolve;
          }),
      );
    const onQuestion = vi.fn();
    const pending = generateProgressiveQuestions(generate, params(2), onQuestion);
    await vi.waitFor(() => expect(onQuestion).toHaveBeenCalledWith(question(1), 1));
    expect(onQuestion).toHaveBeenCalledTimes(1);
    finishSecond([question(2)]);
    expect((await pending).questions).toHaveLength(2);
  });
  it("limits concurrency to two and keeps adaptive deadlines within the operation budget", async () => {
    vi.useFakeTimers();
    let active = 0,
      peak = 0,
      next = 0;
    const generate = vi.fn(async (request) => {
      active++;
      peak = Math.max(peak, active);
      expect(request.numQuestions).toBe(1);
      expect(request.timeoutMs).toBeLessThanOrEqual(120_000);
      expect(request.deadlineAt).toBeLessThanOrEqual(operation.deadlineAt - 5_000);
      expect(request.deadlineAt - Date.now()).toBeGreaterThanOrEqual(request.timeoutMs);
      await new Promise((resolve) => setTimeout(resolve, 100));
      active--;
      return [question(++next)];
    });
    const operation = params();
    const pending = generateProgressiveQuestions(generate, operation);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.questions).toHaveLength(10);
    expect(peak).toBe(2);
    expect(result.questionTimeoutMs).toBe(47_000);
    expect(progressiveProviderCost(10)).toBe(30);
  });
  it("retries one unusable single draft within the original deadline", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([question(1)]);
    const operation = params(1);
    const result = await generateProgressiveQuestions(generate, operation);
    expect(result.questions).toHaveLength(1);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].deadlineAt).toBe(generate.mock.calls[0][0].deadlineAt);
    expect(progressiveProviderCost(1)).toBe(4);
  });

  it.each([401, 403])("does not retry a single draft after HTTP %s", async (status) => {
    const generate = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("Access denied"), { status }));
    const result = await generateProgressiveQuestions(generate, params(1));
    expect(result.failure).toMatchObject({ status });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("preserves the 120s provider allowance and repair time for a single question", async () => {
    const generate = vi.fn(async () => [question(1)]);
    await generateProgressiveQuestions(generate, params(1));
    const request = generate.mock.calls[0][0];
    expect(request.timeoutMs).toBe(120_000);
    expect(request.deadlineAt - Date.now()).toBeGreaterThan(120_000);
    expect(request.deadlineAt).toBeLessThanOrEqual(Date.now() + 240_000);
  });

  it("lets a late question use idle time instead of keeping the initial wave deadline", async () => {
    vi.useFakeTimers();
    let next = 0;
    const generate = vi.fn(async (request) => {
      const number = ++next;
      const duration = number >= 10 ? 65_000 : 10;
      if (number >= 10) expect(request.timeoutMs).toBeGreaterThan(duration);
      await new Promise((resolve) => setTimeout(resolve, duration));
      return [question(number)];
    });
    const pending = generateProgressiveQuestions(generate, params(10));
    await vi.runAllTimersAsync();
    expect((await pending).questions).toHaveLength(10);
  });

  it("replaces three refusals and a duplicate without exceeding the provider-call reservation", async () => {
    let next = 0;
    const generate = vi.fn(async () => {
      const attempt = ++next;
      if (attempt <= 3)
        throw Object.assign(new Error("declined"), { reasonCode: "PROVIDER_GENERATION_DECLINED" });
      return [question(attempt === 5 ? 4 : attempt)];
    });
    const result = await generateProgressiveQuestions(generate, params(10));
    expect(result.questions).toHaveLength(10);
    expect(generate.mock.calls.length).toBeLessThanOrEqual(progressiveAttemptLimit(10));
    expect(generate.mock.calls.length * 2).toBeLessThanOrEqual(progressiveProviderCost(10));
  });

  it("does not extend the overall deadline when attempts and repairs exhaust their allowances", async () => {
    vi.useFakeTimers();
    const operation = params(10);
    const generate = vi.fn(async (request) => {
      expect(request.deadlineAt).toBeLessThanOrEqual(operation.deadlineAt - 5_000);
      await new Promise((resolve) => setTimeout(resolve, request.deadlineAt - Date.now()));
      throw Object.assign(new Error("deadline"), { statusCode: 504 });
    });
    const pending = generateProgressiveQuestions(generate, operation);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.questions).toHaveLength(0);
    expect(Date.now()).toBeLessThanOrEqual(operation.deadlineAt);
    expect(generate.mock.calls.length).toBeLessThanOrEqual(progressiveAttemptLimit(10));
  });

  it("gives written responses larger per-question budgets without exceeding the overall deadline", async () => {
    const generate = vi.fn(async () => [question(generate.mock.calls.length, "SA")]);
    const result = await generateProgressiveQuestions(generate, params(5, "SA"));
    expect(result.questions).toHaveLength(5);
    expect(result.questionTimeoutMs).toBeGreaterThan(60_000);
    expect(generate.mock.calls.every(([request]) => request.timeoutMs <= 120_000)).toBe(true);
  });
  it("does not admit a provider call after cancellation or deadline expiry", async () => {
    const controller = new AbortController();
    controller.abort();
    const generate = vi.fn();
    await expect(
      generateProgressiveQuestions(generate, { ...params(), signal: controller.signal }),
    ).rejects.toThrow();
    await expect(
      generateProgressiveQuestions(generate, { ...params(), deadlineAt: Date.now() - 1 }),
    ).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
  });
  it("cancels in-flight work and preserves emitted drafts when the caller leaves", async () => {
    const controller = new AbortController();
    const generate = vi
      .fn()
      .mockResolvedValueOnce([question(1)])
      .mockImplementationOnce(
        (request) =>
          new Promise((_resolve, reject) => {
            request.signal.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          }),
      );
    const result = await generateProgressiveQuestions(
      generate,
      { ...params(5), signal: controller.signal },
      () => controller.abort(),
    );
    expect(result.questions).toEqual([question(1)]);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("keeps partial results and bounds duplicate/invalid-output replacement attempts", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([question(1)])
      .mockResolvedValue([question(1)]);
    const onQuestion = vi.fn();
    const result = await generateProgressiveQuestions(generate, params(5), onQuestion);
    expect(result.questions).toEqual([question(1)]);
    expect(generate).toHaveBeenCalledTimes(progressiveAttemptLimit(5));
    expect(onQuestion).toHaveBeenCalledTimes(1);
  });
  it("stops fanout for a rate limit and retains already emitted questions", async () => {
    const error = Object.assign(new Error("Rate limited"), { statusCode: 429 });
    const generate = vi
      .fn()
      .mockResolvedValueOnce([question(1)])
      .mockRejectedValue(error);
    const result = await generateProgressiveQuestions(generate, params(5));
    expect(result.questions).toEqual([question(1)]);
    expect(result.failure).toBe(error);
    expect(generate.mock.calls.length).toBeLessThanOrEqual(3);
  });
  it("does not emit questions of the wrong type or overproduce", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce([question("wrong", "SA")])
      .mockResolvedValueOnce([question(1), question("extra")])
      .mockResolvedValue([question(2)]);
    const result = await generateProgressiveQuestions(generate, params(2));
    expect(result.questions.map((q) => q.content)).toEqual(["Question 1", "Question 2"]);
  });
});
