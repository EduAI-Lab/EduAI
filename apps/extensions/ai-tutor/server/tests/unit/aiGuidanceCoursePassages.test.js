/**
 * #2387: course passages in tutor turns. The tutor gets lecture and assignment
 * passages; only the supervisor gets solutions; neither block is kept in the
 * stored trace.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/database.js", () => ({
  prisma: {
    promptTemplate: {
      findUnique: vi.fn().mockResolvedValue({ systemPrompt: "Be a safe tutor." }),
    },
  },
}));

vi.mock("../../src/services/eduaiClient.js", () => ({
  getEduAiCompletionUrl: () => "http://eduai.test/api/completion",
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const LECTURE_TEXT = "Each call pushes an 8-byte frame.";
const ASSIGNMENT_TEXT = "Q4: trace fact(3) by hand.";
const SOLUTION_TEXT = "fact(3) uses 24 bytes of stack.";

const COURSE_PASSAGES = {
  tutor: [
    { content: LECTURE_TEXT, materialTitle: "Week 3.pdf", materialId: "l", category: "LECTURE" },
    { content: ASSIGNMENT_TEXT, materialTitle: "A2.pdf", materialId: "a", category: "ASSIGNMENT" },
  ],
  supervisor: [
    { content: SOLUTION_TEXT, materialTitle: "A2 Sol.pdf", materialId: "s", category: "SOLUTION" },
  ],
};

const activity = {
  mainTopic: { name: "Recursion" },
  customPrompt: "Custom tutor prompt.",
  config: {
    questionType: "MCQ",
    question: "How much stack does fact(3) use?",
    options: ["8 bytes", "24 bytes"],
    answer: { correctIndex: 1 },
    hints: [],
  },
};

const baseArgs = {
  activity,
  knowledgeLevel: "beginner",
  message: "I'm stuck",
  studentAnswer: 0,
  tutorModelId: "vllm:llama-3",
  supervisorModelId: "vllm:llama-3",
  dualLoopEnabled: true,
  maxSupervisorIterations: 1,
  cookie: "session=canary",
};

function stubTutorAndSupervisor() {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ content: "What happens per call?" }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ content: '{"approved":true}' }) }),
  );
}

/** The user message of each model call, in order: [tutor, supervisor]. */
const sentMessages = () =>
  global.fetch.mock.calls.map(([, init]) => JSON.parse(init.body).messages[0].content);

const MODES = ["generateTeachResponse", "generateGuideResponse", "generateCustomResponse"];

describe("course passages in tutor turns (#2387)", () => {
  for (const name of MODES) {
    it(`${name} gives the tutor lecture and assignment passages`, async () => {
      stubTutorAndSupervisor();
      const mod = await import("../../src/services/aiGuidance.js");
      await mod[name]({ ...baseArgs, coursePassages: COURSE_PASSAGES });

      const [tutorMessage, supervisorMessage] = sentMessages();
      expect(tutorMessage).toContain("Course material");
      expect(tutorMessage).toContain(LECTURE_TEXT);
      expect(tutorMessage).toContain(ASSIGNMENT_TEXT);
      // The supervisor knows what the tutor was shown.
      expect(supervisorMessage).toContain(LECTURE_TEXT);
    });

    it(`${name} never gives the tutor solution text`, async () => {
      stubTutorAndSupervisor();
      const mod = await import("../../src/services/aiGuidance.js");
      await mod[name]({ ...baseArgs, coursePassages: COURSE_PASSAGES });

      const [tutorMessage, supervisorMessage] = sentMessages();
      expect(tutorMessage).not.toContain(SOLUTION_TEXT);
      const hidden = supervisorMessage.split("HIDDEN REVIEW CONTEXT (NOT FOR TUTOR):")[1];
      expect(hidden.split("LATEST STUDENT MESSAGE:")[0]).toContain(SOLUTION_TEXT);
    });

    it(`${name} keeps passage text out of the stored trace`, async () => {
      stubTutorAndSupervisor();
      const mod = await import("../../src/services/aiGuidance.js");
      const result = await mod[name]({ ...baseArgs, coursePassages: COURSE_PASSAGES });

      const trace = JSON.stringify(result.trace);
      expect(trace).not.toContain(LECTURE_TEXT);
      expect(trace).not.toContain(SOLUTION_TEXT);
    });

    it(`${name} leaves prompts unchanged with no passages`, async () => {
      const mod = await import("../../src/services/aiGuidance.js");
      stubTutorAndSupervisor();
      await mod[name]({ ...baseArgs });
      const without = sentMessages();
      stubTutorAndSupervisor();
      await mod[name]({ ...baseArgs, coursePassages: { tutor: [], supervisor: [] } });

      expect(sentMessages()).toEqual(without);
      expect(without[0]).not.toContain("Course material");
    });
  }

  it("keeps every model message under Core's per-message cap, dropping the tutor copy first", async () => {
    stubTutorAndSupervisor();
    const { generateGuideResponse } = await import("../../src/services/aiGuidance.js");
    const bigSolution = `${SOLUTION_TEXT} ${"s".repeat(5_400)}`;
    const big = {
      tutor: [{ ...COURSE_PASSAGES.tutor[0], content: `${LECTURE_TEXT} ${"l".repeat(5_400)}` }],
      supervisor: [{ ...COURSE_PASSAGES.supervisor[0], content: bigSolution }],
    };

    await generateGuideResponse({ ...baseArgs, message: "m".repeat(8_000), coursePassages: big });

    const [tutorMessage, supervisorMessage] = sentMessages();
    // Core rejects any single message over 32,768 characters.
    expect(tutorMessage.length).toBeLessThanOrEqual(32_768);
    expect(supervisorMessage.length).toBeLessThanOrEqual(32_768);
    expect(supervisorMessage).toContain(SOLUTION_TEXT);
  });

  // The student's message has no length limit, so a long paste plus the
  // course-material block could pass Core's cap and fail the whole turn.
  const bigLecture = {
    tutor: [{ ...COURSE_PASSAGES.tutor[0], content: `${LECTURE_TEXT} ${"l".repeat(5_400)}` }],
    supervisor: [],
  };

  it("drops the tutor's material block when it would push the message over Core's cap", async () => {
    stubTutorAndSupervisor();
    const { generateGuideResponse } = await import("../../src/services/aiGuidance.js");

    await generateGuideResponse({
      ...baseArgs,
      message: "m".repeat(28_000),
      coursePassages: bigLecture,
    });

    const [tutorMessage] = sentMessages();
    expect(tutorMessage.length).toBeLessThanOrEqual(32_768);
    expect(tutorMessage).toContain("m".repeat(28_000));
    expect(tutorMessage).not.toContain(LECTURE_TEXT);
  });

  it("drops the block on a revision once the supervisor's feedback no longer fits", async () => {
    const { generateGuideResponse } = await import("../../src/services/aiGuidance.js");
    const { buildTutorMaterialBlock } = await import("../../src/services/coursePassages.js");
    // Measure the tutor message's fixed overhead with no passages.
    stubTutorAndSupervisor();
    await generateGuideResponse({ ...baseArgs, message: "m" });
    const overhead = sentMessages()[0].length - 1;
    vi.unstubAllGlobals();

    // A message that leaves 10 characters to spare under the 32,000 limit
    // (Core's 32,768 cap less headroom) with the block on the first pass, so
    // the revision's feedback line pushes it over.
    const blockLength = buildTutorMaterialBlock(bigLecture.tutor).length;
    const message = "m".repeat(32_000 - overhead - blockLength - 2 - 10);
    const reject = { ok: true, json: async () => ({ content: '{"approved":false}' }) };
    const approve = { ok: true, json: async () => ({ content: '{"approved":true}' }) };
    const draft = { ok: true, json: async () => ({ content: "What happens per call?" }) };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(draft)
        .mockResolvedValueOnce(reject)
        .mockResolvedValueOnce(draft)
        .mockResolvedValueOnce(approve),
    );

    await generateGuideResponse({
      ...baseArgs,
      message,
      maxSupervisorIterations: 2,
      coursePassages: bigLecture,
    });

    const [first, , revision] = sentMessages();
    expect(first).toContain(LECTURE_TEXT);
    expect(first.length).toBeLessThanOrEqual(32_768);
    expect(revision).toContain("[SUPERVISOR FEEDBACK:");
    expect(revision).not.toContain(LECTURE_TEXT);
    expect(revision.length).toBeLessThanOrEqual(32_768);
  });
});
