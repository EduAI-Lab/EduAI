/**
 * extractQuestionsFromText with mocked Course/Topics and EduAI — no real DB or network.
 * Uses ESM `vi.mock` so `aiService` sees the fakes.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const generateQuestions = vi.fn();
const findByPk = vi.fn();
const findAll = vi.fn();
const enrichCourseDetail = vi.fn();

vi.mock("../../src/services/eduaiService.js", () => ({
  default: {
    isConfigured: () => true,
    generateQuestions,
  },
}));

vi.mock("../../src/config/database.js", () => ({
  prisma: {
    questionMetadata: {},
    course: { findUnique: findByPk },
    topics: { findMany: findAll },
  },
}));

vi.mock("../../src/services/courseListService.js", () => ({
  enrichCourseDetail,
}));

vi.mock("../../src/config/settings.js", () => ({
  config: {
    qmMaxExtractTextChars: 120_000,
    qmMaxExtractChunks: 23,
    qmMaxExtractProviderCalls: 2,
    qmExtractDeadlineMs: 120_000,
    qmAiProviderTimeoutMs: 30_000,
  },
}));

const { extractQuestionsFromText } = await import("../../src/services/aiService.js");
const { config } = await import("../../src/config/settings.js");

describe("extractQuestionsFromText (EduAI mocked)", () => {
  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    // `code`/`name` are Core-owned and no longer stored locally (#1072 §4
    // step 10) — a course with no `coreCourseId` degrades to a placeholder
    // display code via enrichCourseDetail.
    findByPk.mockResolvedValue({
      id: 7,
      coreCourseId: null,
    });
    enrichCourseDetail.mockImplementation(async (course) => {
      const row = course?.toJSON ? course.toJSON() : course;
      return {
        ...row,
        code: null,
        name: "Unavailable (Core offline)",
        coreUnavailable: true,
      };
    });
    findAll.mockResolvedValue([]);
  });

  it("returns sanitized questions from EduAI output", async () => {
    generateQuestions.mockResolvedValue([
      {
        content: "1. What is 2+2? Show your work.",
        description: "Basic addition",
        difficulty: "easy",
        type: "SA",
        answer: "4",
        primary_topic_id: null,
        secondary_topic_ids: [],
      },
    ]);

    const out = await extractQuestionsFromText(
      "Exam paper snippet with a question.",
      7,
      "test:model",
      {},
    );

    expect(findByPk).toHaveBeenCalledWith({
      where: { id: 7 },
      select: { id: true, coreCourseId: true },
    });
    expect(findAll).toHaveBeenCalled();
    expect(generateQuestions).toHaveBeenCalled();
    const call = generateQuestions.mock.calls[0][0];
    expect(call.courseCode).toBe("COURSE-7");
    expect(call.courseId).toBeUndefined();
    expect(out).toHaveLength(1);
    expect(out[0].question).toContain("2+2");
    expect(out[0].summary).toBe("Basic addition");
    expect(out[0].type).toBe("SA");
    expect(out[0].answer).toBe("4");
  });

  it("rejects oversized OCR text before reading course metadata or calling EduAI", async () => {
    await expect(
      extractQuestionsFromText("x".repeat(120_001), 7, "test:model", {}),
    ).rejects.toMatchObject({ statusCode: 413 });
    expect(findByPk).not.toHaveBeenCalled();
    expect(generateQuestions).not.toHaveBeenCalled();
  });

  it("rejects a chunk budget overflow before calling EduAI", async () => {
    await expect(
      extractQuestionsFromText("x".repeat(120_000), 7, "test:model", {}),
    ).rejects.toMatchObject({ code: "QM_EXTRACT_CHUNK_LIMIT" });
    expect(generateQuestions).not.toHaveBeenCalled();
  });

  it("stops after the aggregate provider-call budget, including retries", async () => {
    generateQuestions
      .mockResolvedValueOnce([{ content: "First question", difficulty: "easy", type: "SA" }])
      .mockResolvedValue([{ description: "no content" }]);
    await expect(
      extractQuestionsFromText("x".repeat(11_000), 7, "test:model", {}),
    ).rejects.toMatchObject({ code: "QM_EXTRACT_PROVIDER_CALL_LIMIT" });
    expect(generateQuestions).toHaveBeenCalledTimes(2);
  });

  it("passes a synthetic course code when the course row is missing", async () => {
    findByPk.mockResolvedValue(null);
    generateQuestions.mockResolvedValue([
      {
        content: "Q?",
        description: "Short",
        difficulty: "medium",
        type: "SA",
        answer: null,
        primary_topic_id: null,
        secondary_topic_ids: [],
      },
    ]);

    await extractQuestionsFromText("Some exam text for extraction.", 99, "m", {});

    const call = generateQuestions.mock.calls[0][0];
    expect(call.courseCode).toBe("COURSE-UNKNOWN");
    expect(call.courseId).toBeUndefined();
  });

  it("forwards Core courseId when the QM course is linked", async () => {
    findByPk.mockResolvedValue({
      id: 7,
      coreCourseId: "cuid-core-cosc121",
    });
    enrichCourseDetail.mockResolvedValue({
      id: 7,
      coreCourseId: "cuid-core-cosc121",
      code: "COSC 121",
      name: "Intro",
    });
    generateQuestions.mockResolvedValue([
      {
        content: "Q?",
        description: "Short",
        difficulty: "medium",
        type: "SA",
        answer: null,
        primary_topic_id: null,
        secondary_topic_ids: [],
      },
    ]);

    await extractQuestionsFromText("Some exam text for extraction.", 7, "m", {});

    const call = generateQuestions.mock.calls[0][0];
    expect(call.courseCode).toBe("COSC 121");
    expect(call.courseId).toBe("cuid-core-cosc121");
  });

  it("forwards the shared operation signal and deadline to every provider call", async () => {
    const controller = new AbortController();
    const deadlineAt = Date.now() + 90_000;
    generateQuestions.mockResolvedValue([
      {
        content: "Q?",
        description: "Short",
        difficulty: "medium",
        type: "SA",
      },
    ]);

    await extractQuestionsFromText(
      "Some exam text for extraction.",
      7,
      "m",
      {},
      {
        signal: controller.signal,
        deadlineAt,
      },
    );

    // Each call gets a signal linked to the caller's, so one failed chunk can
    // cancel its siblings without cancelling the caller.
    expect(generateQuestions).toHaveBeenCalledWith(
      expect.objectContaining({ signal: expect.any(AbortSignal), deadlineAt }),
    );
    expect(enrichCourseDetail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it("stops before provider work when the shared operation is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      extractQuestionsFromText(
        "Some exam text for extraction.",
        7,
        "m",
        {},
        {
          signal: controller.signal,
        },
      ),
    ).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
    expect(findByPk).not.toHaveBeenCalled();
    expect(generateQuestions).not.toHaveBeenCalled();
  });

  it("does not retry after cancellation reaches an in-flight provider call", async () => {
    const controller = new AbortController();
    generateQuestions.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              const error = new Error("AI operation deadline exceeded");
              error.code = "QM_AI_OPERATION_DEADLINE";
              reject(error);
            },
            { once: true },
          );
        }),
    );

    const extraction = extractQuestionsFromText(
      "Some exam text for extraction.",
      7,
      "m",
      {},
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledOnce());
    controller.abort();

    await expect(extraction).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
    expect(generateQuestions).toHaveBeenCalledOnce();
  });
});

/** Builds `count` numbered blocks of roughly `blockChars` characters each. */
const buildExam = (count, blockChars = 1000) =>
  Array.from(
    { length: count },
    (_, index) => `${index + 1}. Question ${index + 1} ${"x".repeat(blockChars)}`,
  ).join("\n");

/** A provider stub whose calls stay pending until the test settles them. */
const deferredProvider = () => {
  const pending = [];
  generateQuestions.mockImplementation(
    (params) =>
      new Promise((resolve, reject) => {
        pending.push({ params, resolve, reject });
      }),
  );
  return pending;
};

const extractedRow = (label) => ({
  content: label,
  description: `Summary of ${label}`,
  difficulty: "medium",
  type: "SA",
});

describe("extractQuestionsFromText chunk scheduling (#2344)", () => {
  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    findByPk.mockResolvedValue({ id: 7, coreCourseId: null });
    enrichCourseDetail.mockImplementation(async (course) => ({ ...course, code: null }));
    findAll.mockResolvedValue([]);
    config.qmMaxExtractProviderCalls = 36;
    // These cases are sized for 5,000-character chunks, three at a time.
    config.qmExtractChunkChars = 5_000;
    config.qmExtractConcurrency = 3;
  });

  afterEach(() => {
    config.qmMaxExtractProviderCalls = 2;
    delete config.qmExtractChunkChars;
    delete config.qmExtractConcurrency;
  });

  it("runs up to the configured number of chunks at once instead of one after another", async () => {
    // Four ~1,000-char blocks fit in one 5,000-char chunk, so 24 blocks make 6 chunks.
    const pending = deferredProvider();
    const extraction = extractQuestionsFromText(buildExam(24), 7, "m", {});

    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledTimes(3));
    // A fourth chunk must wait for a slot.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(generateQuestions).toHaveBeenCalledTimes(3);

    pending[0].resolve([extractedRow("chunk 1")]);
    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledTimes(4));

    for (let settled = 1; settled < 6; settled++) {
      await vi.waitFor(() => expect(pending.length).toBeGreaterThan(settled));
      pending[settled].resolve([extractedRow(`chunk ${settled + 1}`)]);
    }
    await expect(extraction).resolves.toHaveLength(6);
  });

  it("keeps questions in exam order when later chunks finish first", async () => {
    const pending = deferredProvider();
    // 12 blocks make exactly 3 chunks.
    const extraction = extractQuestionsFromText(buildExam(12), 7, "m", {});

    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledTimes(3));
    pending[2].resolve([extractedRow("third")]);
    pending[1].resolve([extractedRow("second")]);
    pending[0].resolve([extractedRow("first")]);

    const out = await extraction;
    expect(out.map((question) => question.question)).toEqual(["first", "second", "third"]);
  });

  it("does not cap a chunk with more than 15 questions at 15", async () => {
    generateQuestions.mockResolvedValue([extractedRow("q")]);

    // 25 short blocks fit in one 5,000-character chunk.
    await extractQuestionsFromText(buildExam(25, 100), 7, "m", {});

    expect(generateQuestions).toHaveBeenCalledOnce();
    expect(generateQuestions.mock.calls[0][0].numQuestions).toBe(25);
  });

  it("cancels sibling chunks once one chunk fails for good", async () => {
    const pending = deferredProvider();
    const extraction = extractQuestionsFromText(buildExam(15), 7, "m", {});

    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledTimes(3));
    const limitError = Object.assign(new Error("limit"), {
      code: "QM_EXTRACT_PROVIDER_CALL_LIMIT",
    });
    pending[0].reject(limitError);

    await expect(extraction).rejects.toBe(limitError);
    expect(pending[1].params.signal.aborted).toBe(true);
    expect(pending[2].params.signal.aborted).toBe(true);
  });

  it("links each provider call to the caller's cancellation signal", async () => {
    const controller = new AbortController();
    const pending = deferredProvider();
    const extraction = extractQuestionsFromText(
      "Some exam text for extraction.",
      7,
      "m",
      {},
      { signal: controller.signal },
    );

    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledOnce());
    controller.abort();
    expect(pending[0].params.signal.aborted).toBe(true);
    pending[0].reject(Object.assign(new Error("aborted"), { code: "QM_AI_OPERATION_DEADLINE" }));
    await expect(extraction).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
  });

  it("fails instead of returning a partial result when cancelled between chunks", async () => {
    // PR #2346 review: a provider call that finishes despite the abort used to
    // let its worker stop quietly, so the remaining chunks were skipped and a
    // truncated question set came back as a success.
    config.qmExtractConcurrency = 1;
    onTestFinished(() => {
      delete config.qmExtractConcurrency;
    });
    const controller = new AbortController();
    const pending = deferredProvider();
    const extraction = extractQuestionsFromText(
      buildExam(12),
      7,
      "m",
      {},
      { signal: controller.signal },
    );

    await vi.waitFor(() => expect(generateQuestions).toHaveBeenCalledOnce());
    controller.abort();
    pending[0].resolve([extractedRow("chunk 1")]);

    await expect(extraction).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
    expect(generateQuestions).toHaveBeenCalledOnce();
  });

  it("reports a timeout as the upload-specific extraction message", async () => {
    const deadlineAt = Date.now() + 30;
    generateQuestions.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      throw Object.assign(new Error("AI operation deadline exceeded"), {
        code: "QM_AI_OPERATION_DEADLINE",
      });
    });

    await expect(
      extractQuestionsFromText("Some exam text for extraction.", 7, "m", {}, { deadlineAt }),
    ).rejects.toMatchObject({
      code: "QM_EXTRACT_DEADLINE",
      statusCode: 504,
      message: expect.stringContaining("Upload fewer pages at a time"),
    });
  });
});

describe("extractQuestionsFromText call sizing (#2371)", () => {
  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    findByPk.mockResolvedValue({ id: 7, coreCourseId: null });
    enrichCourseDetail.mockImplementation(async (course) => ({ ...course, code: null }));
    findAll.mockResolvedValue([]);
    generateQuestions.mockResolvedValue([extractedRow("q")]);
    config.qmMaxExtractProviderCalls = 36;
  });

  afterEach(() => {
    config.qmMaxExtractProviderCalls = 2;
    delete config.qmExtractChunkChars;
    delete config.qmExtractProviderTimeoutMs;
  });

  it("sends about a page of text per call by default", async () => {
    // Six ~900-character blocks: two fit in 2,000 characters, five in 5,000.
    await extractQuestionsFromText(buildExam(6, 900), 7, "m", {});

    expect(generateQuestions).toHaveBeenCalledTimes(3);
  });

  it("sends the configured amount of text per call", async () => {
    config.qmExtractChunkChars = 1_000;

    await extractQuestionsFromText(buildExam(6, 900), 7, "m", {});

    expect(generateQuestions).toHaveBeenCalledTimes(6);
  });

  it("gives each call extraction's own timeout instead of the shared 30s AI timeout", async () => {
    config.qmExtractProviderTimeoutMs = 45_000;

    await extractQuestionsFromText("Some exam text for extraction.", 7, "m", {});

    expect(generateQuestions.mock.calls[0][0].timeoutMs).toBe(45_000);
  });

  it("allows a call more than 30s when no extraction timeout is configured", async () => {
    await extractQuestionsFromText("Some exam text for extraction.", 7, "m", {});

    expect(generateQuestions.mock.calls[0][0].timeoutMs).toBeGreaterThan(30_000);
  });

  it("reports one slow call as a provider timeout and does not retry it", async () => {
    generateQuestions.mockRejectedValue(
      Object.assign(new Error("AI operation deadline exceeded"), {
        code: "QM_AI_OPERATION_DEADLINE",
        timeoutBoundary: "provider_timeout",
        timeoutMs: 120_000,
      }),
    );

    await expect(
      extractQuestionsFromText("Some exam text for extraction.", 7, "m", {}),
    ).rejects.toMatchObject({
      code: "QM_EXTRACT_PROVIDER_TIMEOUT",
      statusCode: 504,
      message:
        "The AI model took more than 2 minutes to read one part of this upload. Try again, or upload fewer pages at a time.",
    });
    expect(generateQuestions).toHaveBeenCalledOnce();
  });

  it("names the configured per-call timeout in the slow-call message", async () => {
    config.qmExtractProviderTimeoutMs = 90_000;
    // Like eduaiService, report the timeout this call was given.
    generateQuestions.mockImplementation(async (params) => {
      throw Object.assign(new Error("AI operation deadline exceeded"), {
        code: "QM_AI_OPERATION_DEADLINE",
        timeoutBoundary: "provider_timeout",
        timeoutMs: params.timeoutMs,
      });
    });

    await expect(
      extractQuestionsFromText("Some exam text for extraction.", 7, "m", {}),
    ).rejects.toMatchObject({
      code: "QM_EXTRACT_PROVIDER_TIMEOUT",
      message:
        "The AI model took more than 90 seconds to read one part of this upload. Try again, or upload fewer pages at a time.",
    });
  });

  it("says how long extraction ran when the whole upload runs out of time", async () => {
    config.qmExtractDeadlineMs = 270_000;
    onTestFinished(() => {
      config.qmExtractDeadlineMs = 120_000;
    });
    const deadlineAt = Date.now() + 30;
    generateQuestions.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      throw Object.assign(new Error("AI operation deadline exceeded"), {
        code: "QM_AI_OPERATION_DEADLINE",
      });
    });

    await expect(
      extractQuestionsFromText("Some exam text for extraction.", 7, "m", {}, { deadlineAt }),
    ).rejects.toMatchObject({
      code: "QM_EXTRACT_DEADLINE",
      message:
        "Question extraction ran out of time after 4.5 minutes. Upload fewer pages at a time.",
    });
  });

  it("explains an upload that splits into too many parts", async () => {
    config.qmExtractChunkChars = 1_000;

    await expect(extractQuestionsFromText(buildExam(24, 900), 7, "m", {})).rejects.toMatchObject({
      code: "QM_EXTRACT_CHUNK_LIMIT",
      message:
        "This upload is too long to extract at once: it splits into 24 parts, and the limit is 23. Upload fewer pages at a time.",
    });
  });

  it("explains an upload that used up its AI calls", async () => {
    config.qmMaxExtractProviderCalls = 1;
    generateQuestions.mockResolvedValue([]);

    await expect(
      extractQuestionsFromText("Some exam text for extraction.", 7, "m", {}),
    ).rejects.toMatchObject({
      code: "QM_EXTRACT_PROVIDER_CALL_LIMIT",
      message:
        "Question extraction used all 1 of its AI calls before finishing. Upload fewer pages at a time.",
    });
  });

  it("explains an upload with too much text", async () => {
    await expect(extractQuestionsFromText("x".repeat(120_001), 7, "m", {})).rejects.toMatchObject({
      code: "QM_EXTRACT_TEXT_TOO_LARGE",
      message:
        "This upload has 120,001 characters of text, and the limit is 120,000. Upload fewer pages at a time.",
    });
  });
});

const vehicleChoices = [
  { letter: "A", text: "Access speed in its own instance methods." },
  { letter: "B", text: "Access speed only through Vehicle.speed." },
  { letter: "C", text: "Access speed only if it is static." },
  { letter: "D", text: "Never access speed." },
];

const vehicleMcq = (overrides) => ({
  content: "1. A class Vehicle declares protected int speed. What can a subclass Car do?",
  description: "Protected field access from a subclass",
  difficulty: "easy",
  type: "MCQ",
  choices: vehicleChoices,
  ...overrides,
});

describe("extractQuestionsFromText inline MCQ answers", () => {
  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    findByPk.mockResolvedValue({ id: 7, coreCourseId: null });
    enrichCourseDetail.mockImplementation(async (course) => ({ ...course, code: null }));
    findAll.mockResolvedValue([]);
  });

  /** Runs one extraction whose provider returns `row`, and gives back the one question. */
  const extractOne = async (row) => {
    generateQuestions.mockResolvedValue([row]);
    const out = await extractQuestionsFromText("1. Some exam question text.", 7, "m", {});
    expect(out).toHaveLength(1);
    return out[0];
  };

  it("asks the model for the choice letter alone as an MCQ answer", async () => {
    await extractOne(vehicleMcq({ answer: "A" }));
    const { systemPromptOverride } = generateQuestions.mock.calls[0][0];
    expect(systemPromptOverride).toMatch(/MCQ[^\n]*answer[^\n]*letter/i);
  });

  it("keeps only the letter when the model returns the letter with the choice text", async () => {
    const question = await extractOne(
      vehicleMcq({
        answer:
          "A — Access speed in its own instance methods.. A protected instance field is accessible from subclass code.",
      }),
    );
    expect(question.answer).toBe("A");
  });

  it("keeps only the letter when a lowercase letter comes with the choice text", async () => {
    const question = await extractOne(
      vehicleMcq({ answer: "b. Access speed only through Vehicle.speed — subclass code only." }),
    );
    expect(question.answer).toBe("B");
  });

  it("does not read a sentence that starts with a capital A as choice A", async () => {
    const question = await extractOne(
      vehicleMcq({ answer: "A protected instance field is accessible from subclass code." }),
    );
    expect(question.answer).toBeNull();
  });

  it("reads a lowercase letter in parentheses as that choice", async () => {
    const question = await extractOne(vehicleMcq({ answer: "(b)" }));
    expect(question.answer).toBe("B");
  });

  it("maps an answer given as a choice's text to that choice's letter", async () => {
    const question = await extractOne(vehicleMcq({ answer: "never access speed" }));
    expect(question.answer).toBe("D");
  });

  it("drops an MCQ answer whose letter is not one of the choices", async () => {
    const question = await extractOne(vehicleMcq({ answer: "E" }));
    expect(question.answer).toBeNull();
  });

  it("takes the answer from an Answer line left in the question text", async () => {
    const question = await extractOne(
      vehicleMcq({
        content:
          "1. A class Vehicle declares protected int speed. What can a subclass Car do?\nAnswer: A — Access speed in its own instance methods.. A protected instance field is accessible from subclass code.",
        answer: null,
      }),
    );
    expect(question.answer).toBe("A");
    expect(question.question).toBe(
      "1. A class Vehicle declares protected int speed. What can a subclass Car do?",
    );
  });

  it("removes an Answer line from the question text even when the answer is set", async () => {
    const question = await extractOne(
      vehicleMcq({
        content:
          "1. A class Vehicle declares protected int speed. What can a subclass Car do?\nAnswer: A",
        answer: "A",
      }),
    );
    expect(question.question).not.toMatch(/Answer:/);
    expect(question.answer).toBe("A");
  });

  it("does not take a blank Answer line for students to write on as the answer", async () => {
    const question = await extractOne({
      content: "3. Name the keyword that calls a superclass constructor.\nAnswer: ____________",
      difficulty: "easy",
      type: "SA",
      answer: null,
    });
    expect(question.answer).toBeNull();
  });

  it("keeps every part of a question whose parts each have a blank Answer line", async () => {
    const question = await extractOne({
      content:
        "5. Consider class Car.\n(a) Explain what protected means.\nAnswer: ________\n(b) Write a constructor for Car.\nAnswer: ________",
      difficulty: "medium",
      type: "SA",
      answer: null,
    });
    expect(question.question).toBe(
      "5. Consider class Car.\n(a) Explain what protected means.\n(b) Write a constructor for Car.",
    );
    expect(question.answer).toBeNull();
  });

  it("takes the answer from a filled Answer line after a blank one", async () => {
    const question = await extractOne(
      vehicleMcq({
        content:
          "1. A class Vehicle declares protected int speed. What can a subclass Car do?\nAnswer: ____\n\nAnswer: A",
        answer: null,
      }),
    );
    expect(question.answer).toBe("A");
    expect(question.question).toBe(
      "1. A class Vehicle declares protected int speed. What can a subclass Car do?",
    );
  });

  it("moves each part's filled Answer line out of the question text and into the answer", async () => {
    const question = await extractOne({
      content:
        "6. Consider class Car.\n(a) What does protected mean?\nAnswer: Visible to subclasses.\n(b) Can Car read speed?\nAnswer: Yes, through inheritance.\nIt is declared protected.",
      difficulty: "medium",
      type: "SA",
      answer: null,
    });
    expect(question.question).toBe(
      "6. Consider class Car.\n(a) What does protected mean?\n(b) Can Car read speed?",
    );
    expect(question.answer).toBe(
      "Visible to subclasses.\nYes, through inheritance.\nIt is declared protected.",
    );
  });

  it("keeps a written answer's full text", async () => {
    const question = await extractOne({
      content: "2. Explain why constructors are not inherited.",
      difficulty: "medium",
      type: "SA",
      answer: "C — they are invoked with super(...), not inherited.",
    });
    expect(question.answer).toBe("C — they are invoked with super(...), not inherited.");
  });
});

describe("extractQuestionsFromText question types", () => {
  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    findByPk.mockResolvedValue({ id: 7, coreCourseId: null });
    enrichCourseDetail.mockImplementation(async (course) => ({ ...course, code: null }));
    findAll.mockResolvedValue([]);
  });

  it("stores a long-answer (LA) question as a written response (SA)", async () => {
    generateQuestions.mockResolvedValue([
      { content: "4. Explain dynamic dispatch.", difficulty: "hard", type: "LA", answer: "…" },
    ]);
    const [question] = await extractQuestionsFromText("4. Explain dynamic dispatch.", 7, "m", {});
    expect(question.type).toBe("SA");
  });

  it("asks the model for MCQ or SA types only", async () => {
    generateQuestions.mockResolvedValue([{ content: "1. Q", type: "SA" }]);
    await extractQuestionsFromText("1. Q", 7, "m", {});
    const { systemPromptOverride } = generateQuestions.mock.calls[0][0];
    expect(systemPromptOverride).toContain('"type": "MCQ/SA"');
    expect(systemPromptOverride).not.toMatch(/\bLA\b/);
  });
});

describe("extractQuestionsFromText MCQ options in the question text (#2385)", () => {
  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    findByPk.mockResolvedValue({ id: 7, coreCourseId: null });
    enrichCourseDetail.mockImplementation(async (course) => ({ ...course, code: null }));
    findAll.mockResolvedValue([]);
  });

  const stem = "1. A class Vehicle declares protected int speed. What can a subclass Car do?";

  /** Runs one extraction whose provider returns `row`, and gives back the one question. */
  const extractOne = async (row) => {
    generateQuestions.mockResolvedValue([row]);
    const [question] = await extractQuestionsFromText("1. Some exam question text.", 7, "m", {});
    return question;
  };

  it.each([
    ["(A) text", (c) => `(${c.letter}) ${c.text}`],
    ["A) text", (c) => `${c.letter}) ${c.text}`],
    ["A. text", (c) => `${c.letter}. ${c.text}`],
  ])("removes options labelled like %s that repeat the choices", async (_label, format) => {
    const question = await extractOne(
      vehicleMcq({ content: `${stem}\n${vehicleChoices.map(format).join("\n")}` }),
    );
    expect(question.question).toBe(stem);
    expect(question.choices).toEqual(vehicleChoices);
  });

  it("removes options that repeat the choices on one line", async () => {
    const inline = vehicleChoices.map((c) => `(${c.letter}) ${c.text}`).join(" ");
    const question = await extractOne(vehicleMcq({ content: `${stem} ${inline}` }));
    expect(question.question).toBe(stem);
  });

  it("keeps lettered lines that are not the question's choices", async () => {
    const content = `${stem}\nA) Car extends Vehicle.\nB) Car is declared in another package.`;
    const question = await extractOne(vehicleMcq({ content }));
    expect(question.question).toBe(content);
  });

  it("tells both extraction prompts to keep MCQ options out of the question text", async () => {
    generateQuestions.mockResolvedValueOnce([]).mockResolvedValueOnce([vehicleMcq({})]);
    await extractQuestionsFromText("1. Some exam question text.", 7, "m", {});
    const [first, retry] = generateQuestions.mock.calls.map(([args]) => args.systemPromptOverride);
    for (const prompt of [first, retry]) {
      expect(prompt).toMatch(/never (put|include|repeat) (the )?(MCQ )?options in "content"/i);
    }
  });
});

describe("extractQuestionsFromText topic assignment (#2385)", () => {
  const topics = [
    { id: "cmrecursion0001", name: "Recursion" },
    { id: "cmsorting000002", name: "Sorting" },
  ];

  beforeEach(() => {
    generateQuestions.mockReset();
    findByPk.mockReset();
    findAll.mockReset();
    enrichCourseDetail.mockReset();
    findByPk.mockResolvedValue({ id: 7, coreCourseId: null });
    enrichCourseDetail.mockImplementation(async (course) => ({ ...course, code: null }));
    findAll.mockResolvedValue(topics);
  });

  const extractOne = async (row) => {
    generateQuestions.mockResolvedValue([{ content: "1. Trace fib(4).", type: "SA", ...row }]);
    const [question] = await extractQuestionsFromText("1. Trace fib(4).", 7, "m", {});
    return question;
  };

  it("keeps the course topic IDs the model assigns", async () => {
    const question = await extractOne({
      primary_topic_id: "cmrecursion0001",
      secondary_topic_ids: ["cmsorting000002"],
    });
    expect(question.primaryTopicId).toBe("cmrecursion0001");
    expect(question.secondaryTopicIds).toEqual(["cmsorting000002"]);
  });

  it("drops topic IDs that are not one of the course's topics", async () => {
    const question = await extractOne({
      primary_topic_id: "cmmadeup0000003",
      secondary_topic_ids: ["cmsorting000002", "cmmadeup0000004", 3],
    });
    expect(question.primaryTopicId).toBeNull();
    expect(question.secondaryTopicIds).toEqual(["cmsorting000002"]);
  });

  it("does not repeat the primary topic among the secondary topics", async () => {
    const question = await extractOne({
      primary_topic_id: "cmrecursion0001",
      secondary_topic_ids: ["cmrecursion0001", "cmsorting000002"],
    });
    expect(question.secondaryTopicIds).toEqual(["cmsorting000002"]);
  });

  it("describes topic IDs to the model as strings", async () => {
    await extractOne({});
    const { systemPromptOverride } = generateQuestions.mock.calls[0][0];
    expect(systemPromptOverride).not.toMatch(/"primary_topic_id": number/);
  });

  it("gives the retry prompt the course topics and asks it to assign them", async () => {
    generateQuestions
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { content: "1. Trace fib(4).", type: "SA", primary_topic_id: "cmrecursion0001" },
      ]);
    const [question] = await extractQuestionsFromText("1. Trace fib(4).", 7, "m", {});
    const retry = generateQuestions.mock.calls[1][0];
    expect(retry.userPromptOverride).toContain("cmrecursion0001");
    expect(retry.systemPromptOverride).not.toContain("primary_topic_id (null)");
    expect(question.primaryTopicId).toBe("cmrecursion0001");
  });
});
