import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("axios", () => ({ default: { post: vi.fn(), get: vi.fn() } }));
vi.mock("../../src/config/settings.js", () => ({
  config: {
    eduaiApiUrl: "http://eduai.test",
    eduaiApiKey: "test-key",
    eduaiIgnoredCourseCodes: [],
  },
}));
const axios = (await import("axios")).default;
const service = (await import("../../src/services/eduaiService.js")).default;
const { generateProgressiveQuestions } =
  await import("../../src/services/progressiveGeneration.js");
const params = () => ({
  prompt: "Python for-loop questions",
  courseCode: "DATA 301",
  questionType: "MCQ",
  numQuestions: 1,
  model: "vllm:qwen3.5-2b-instruct",
  mcqRequiredChoiceCount: 4,
  difficultyDistribution: { easy: 0, medium: 1, hard: 0 },
  reasoningDistribution: { factual: 0, analytical: 0, application: 100 },
  timeoutMs: 120000,
  deadlineAt: Date.now() + 240000,
});
const row = (content = "What happens when a for-loop iterates over an empty list?") => ({
  type: "MCQ",
  content,
  answer: "A",
  correct_choice_text: "The body never executes.",
  primary_topic_id: "topic-python",
  secondary_topic_ids: [],
});
const texts = [
  "The body executes once.",
  "An error is raised.",
  "The loop repeats forever.",
  "The body never executes.",
];
beforeEach(() => {
  vi.clearAllMocks();
  axios.post.mockReset();
});
describe("progressive MCQ provider contract", () => {
  it.each([true, false])(
    "preserves string choices (labeled=%s) and resolves the correct answer by text",
    async (labeled) => {
      axios.post.mockResolvedValue({
        status: 200,
        data: {
          content: JSON.stringify([
            {
              ...row(),
              choices: texts.map((text, index) =>
                labeled ? `${String.fromCharCode(65 + index)}. ${text}` : text,
              ),
            },
          ]),
        },
      });
      const result = await service.generateQuestions(params());
      expect(result[0]).toMatchObject({ answer: "D", primary_topic_id: "topic-python" });
      expect(result[0].choices).toEqual(
        texts.map((text, index) => ({ letter: String.fromCharCode(65 + index), text })),
      );
    },
  );
  it("replays omitted choices without emitting placeholders, then emits two complete replacements", async () => {
    let next = 0;
    axios.post.mockImplementation(async () => {
      const number = ++next;
      return {
        status: 200,
        data: {
          content: JSON.stringify([
            {
              ...row(`Question ${number}`),
              ...(number <= 2
                ? {}
                : {
                    choices: texts.map((text, index) => ({
                      letter: String.fromCharCode(65 + index),
                      text,
                    })),
                  }),
            },
          ]),
        },
      };
    });
    const emitted = [];
    const result = await generateProgressiveQuestions(
      (request) => service.generateQuestions(request),
      {
        ...params(),
        numQuestions: 2,
      },
      (question) => emitted.push(question),
    );
    expect(result.questions).toHaveLength(2);
    expect(emitted.map((question) => question.content)).toEqual(["Question 3", "Question 4"]);
    expect(
      emitted.every((question) => question.answer === "D" && question.choices.length === 4),
    ).toBe(true);
    expect(axios.post.mock.calls[0][1].systemPrompt).toContain('"choices": [{"letter":"A","text":');
  });
});
