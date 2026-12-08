import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("axios", () => ({ default: { post: vi.fn(), get: vi.fn() } }));
vi.mock("../../src/config/settings.js", () => ({
  config: { eduaiApiUrl: "http://core.test", eduaiApiKey: "test-key", eduaiIgnoredCourseCodes: [] },
}));
const axios = (await import("axios")).default;
const service = (await import("../../src/services/eduaiService.js")).default;
const params = {
  prompt:
    'for loop coding question\n\nQuestion parameters (use these in your response):\n- Type: Multiple choice\n- Difficulty: medium\n- Reasoning focus: application\n- Primary topic: Python (ID: cmu5pythonlocaltopic)\n\nCourse topics:\n- [cmu5pythonlocaltopic] Python\n\nUse these topic IDs for "primary_topic_id" and "secondary_topic_ids".',
  courseCode: "DATA 301",
  numQuestions: 5,
};
const question = { content: "What does the Python loop print?", type: "SA", answer: "0 1 2" };
beforeEach(() => {
  vi.clearAllMocks();
  for (const method of ["log", "warn", "error"])
    vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
const reply = (value) =>
  axios.post.mockResolvedValueOnce({ data: { content: JSON.stringify(value) } });

describe("generation topic ID contract", () => {
  it("retains mixed labelled and unlabelled MCQ options without letter collisions", async () => {
    reply([
      {
        content: "Pick the second option",
        type: "MCQ",
        choices: ["B) first", "second", "C) third", "fourth"],
        answer: "A",
        correct_choice_text: "second",
      },
    ]);
    const [output] = await service.generateQuestions({ ...params, numQuestions: 1 });
    expect(output.choices).toEqual([
      { letter: "B", text: "first" },
      { letter: "A", text: "second" },
      { letter: "C", text: "third" },
      { letter: "D", text: "fourth" },
    ]);
    expect(output.answer).toBe("A");
  });
  it.each(["", "   ", {}, [], null])(
    "accepts a written long answer with empty stray choices: %j",
    async (choices) => {
      reply([
        {
          content: "Explain graph traversal",
          type: "LA",
          answer: "Visit reachable vertices while tracking the visited set.",
          choices,
        },
      ]);
      const [output] = await service.generateQuestions({
        ...params,
        numQuestions: 1,
        questionType: "LA",
      });
      expect(output.type).toBe("LA");
      expect(output.choices).toBeNull();
      expect(axios.post).toHaveBeenCalledTimes(1);
    },
  );
  it("instructs providers to copy string topic IDs without imposing numeric IDs", async () => {
    reply([question]);
    await service.generateQuestions(params);
    const payload = axios.post.mock.calls[0][1];
    expect(payload.systemPrompt).toContain("copy those topic IDs exactly as strings");
    expect(payload.systemPrompt).not.toContain("use those numeric IDs");
    expect(payload.systemPrompt).not.toContain('"primary_topic_id": number');
    expect(payload.systemPrompt).toContain("An absent topic list is not a reason to reject");
    expect(payload.messages.at(-1).content).toContain("cmu5pythonlocaltopic");
  });
  it("preserves CUID primary and secondary IDs, deduplicates, and removes the primary", async () => {
    reply([
      {
        ...question,
        primary_topic_id: " cmu5pythonlocaltopic ",
        secondary_topic_ids: [
          "cmu5pythonlocaltopic",
          "cmu5loopstopic",
          " cmu5loopstopic ",
          "cmu5rangetopic",
        ],
      },
    ]);
    const [output] = await service.generateQuestions(params);
    expect(output.primary_topic_id).toBe("cmu5pythonlocaltopic");
    expect(output.secondary_topic_ids).toEqual(["cmu5loopstopic", "cmu5rangetopic"]);
  });
  it("preserves legacy positive numeric IDs and numeric string compatibility", async () => {
    reply([{ ...question, primary_topic_id: "5", secondary_topic_ids: [5, "6", 6, 7] }]);
    const [output] = await service.generateQuestions(params);
    expect(output.primary_topic_id).toBe(5);
    expect(output.secondary_topic_ids).toEqual([6, 7]);
  });
  it.each([undefined, null, "", " ", 0, -1, 1.5, true, {}, [], "1.5", "-1"])(
    "rejects invalid topic ID %j without inventing topic zero",
    async (value) => {
      reply([{ ...question, primary_topic_id: value, secondary_topic_ids: [value] }]);
      const [output] = await service.generateQuestions(params);
      expect(output.primary_topic_id).toBeNull();
      expect(output.secondary_topic_ids).toEqual([]);
    },
  );
});

describe("safe generation validation diagnostics", () => {
  it.each([
    [
      { error: true, reason: "PRIVATE_MODEL_RESPONSE_CANARY" },
      "PROVIDER_GENERATION_DECLINED",
      "model_declined",
    ],
    [
      { unexpected: "PRIVATE_MODEL_RESPONSE_CANARY" },
      "PROVIDER_QUESTION_SCHEMA_INVALID",
      "invalid_question_schema",
    ],
    [
      [{ text: "PRIVATE_MODEL_RESPONSE_CANARY" }],
      "PROVIDER_QUESTION_SCHEMA_INVALID",
      "invalid_question_schema",
    ],
    [[], "PROVIDER_QUESTION_SCHEMA_INVALID", "invalid_question_schema"],
  ])(
    "classifies unusable model output without logging the reply",
    async (value, reasonCode, failureReason) => {
      reply(value);
      await expect(service.generateQuestions(params)).rejects.toMatchObject({ reasonCode });
      const failure = console.error.mock.calls.find(([message]) =>
        message.includes("generateQuestions failed"),
      );
      expect(failure[1]).toMatchObject({ failureReason, count: 5, attemptCount: 1 });
      expect(JSON.stringify(console.error.mock.calls)).not.toContain(
        "PRIVATE_MODEL_RESPONSE_CANARY",
      );
      expect(axios.post).toHaveBeenCalledTimes(1);
    },
  );
});

describe("readable generated question contract", () => {
  it.each(["MCQ", "SA", "LA"])(
    "requests readable Markdown inside valid JSON for %s",
    async (type) => {
      const row = {
        ...question,
        type,
        answer:
          type === "MCQ" ? "A" : "Start at zero.\n\n1. Visit each value.\n2. Print the result.",
      };
      if (type === "MCQ") {
        row.choices = [
          { letter: "A", text: "`range(3)`" },
          { letter: "B", text: "`range(4)`" },
        ];
      }
      reply([row]);
      await service.generateQuestions({ ...params, numQuestions: 1, questionType: type });
      const payload = axios.post.mock.calls[0][1];
      expect(payload.systemPrompt).toContain("Markdown INSIDE the JSON string fields");
      expect(payload.systemPrompt).toContain("preserve indentation");
      expect(payload.systemPrompt).toContain("numbered steps");
      expect(payload.systemPrompt).toContain('MCQ "answer" remains only the correct choice letter');
      expect(payload.messages.at(-1).content).toContain(
        "Markdown belongs inside the JSON text fields",
      );
    },
  );

  it("preserves Markdown, paragraph breaks and code indentation in parsed questions and answers", async () => {
    const content =
      "Trace this loop.\n\n```python\nfor n in range(2):\n    print(n)\n```\n\n1. State the output.\n2. Explain why.";
    const answer =
      "The output is 0 then 1.\n\n### Explanation\n\n- `range(2)` starts at zero.\n- Each iteration calls `print(n)`.";
    reply([{ ...question, content, answer, type: "LA" }]);
    const [result] = await service.generateQuestions({
      ...params,
      numQuestions: 1,
      questionType: "LA",
    });
    expect(result.content).toBe(content);
    expect(result.answer).toBe(answer);
  });

  it("keeps the formatting instructions during JSON repair", async () => {
    axios.post.mockResolvedValueOnce({ data: { content: "not valid JSON" } });
    reply([question]);
    await service.generateQuestions({ ...params, numQuestions: 1 });
    const repair = axios.post.mock.calls[1][1];
    expect(repair.systemPrompt).toContain("READABLE QUESTION AND ANSWER TEXT");
    expect(repair.systemPrompt).toContain("Markdown formatting is allowed inside JSON text fields");
    expect(repair.systemPrompt).not.toContain("No markdown, code fences, or prose.");
  });
});
