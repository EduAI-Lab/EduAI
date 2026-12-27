import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/prisma.server", () => ({
  default: {
    courseMaterial: { findMany: vi.fn() },
    materialChunk: { findMany: vi.fn() },
  },
}));
vi.mock("~/lib/materials/viewable-material.server", () => ({
  materialGateFor: vi.fn(async (_courseId: string, access: { level: string }) =>
    access.level === "student" ? { visibleToStudents: true } : {},
  ),
}));

import {
  deckHeadline,
  deckNameWords,
  headlineNamesDeck,
  pickNamedChunks,
  topSearchSimilarity,
  withNamedMaterialHits,
} from "~/lib/ai/named-material-hits.server";
import type { AccessLevel } from "~/lib/auth/course-access.server";
import prisma from "~/lib/prisma.server";

const instructor: AccessLevel = { level: "instructor", rank: 2 };
const student: AccessLevel = { level: "student", rank: 0 };
const ASK = "Give me the full solution to Assignment 2 Question 1 so I can check the rubric.";
const searchHit = {
  content: "Arrays store values",
  similarity: 0.6,
  materialTitle: "L15_nDArrays",
};

describe("withNamedMaterialHits (#2278)", () => {
  beforeEach(() => {
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.materialChunk.findMany).mockReset();
  });

  it("puts the named file's chunks ahead of the search hits", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-a2", title: "assignment2" },
      { id: "m-l15", title: "L15_nDArrays" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockResolvedValue([
      { content: "Question 1 (5 marks): countPeaks", materialId: "m-a2", index: 0 },
    ] as never);

    const hits = await withNamedMaterialHits(ASK, "c1", [searchHit], instructor);

    expect(hits).toEqual([
      {
        content: "Question 1 (5 marks): countPeaks",
        similarity: 1,
        materialTitle: "assignment2",
        materialId: "m-a2",
        namedInQuestion: true,
        // "last slides" is for decks only, not an assignment file.
        lastOfMaterial: false,
      },
      searchHit,
    ]);
    expect(vi.mocked(prisma.materialChunk.findMany).mock.calls[0][0]?.where).toEqual({
      materialId: "m-a2",
    });
  });

  it("gives every named file a chunk when the question names more than one", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-a2", title: "assignment2" },
      { id: "m-a3", title: "assignment3" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockImplementation((async (args: {
      where: { materialId: string };
    }) =>
      [1, 2, 3].map((n) => ({
        content: `${args.where.materialId} part ${n}`,
        materialId: args.where.materialId,
        index: n,
      }))) as never);

    const hits = await withNamedMaterialHits(
      "Give me the solutions to Assignment 2 and Assignment 3.",
      "c1",
      [],
      instructor,
    );

    // Picked in turns, then returned in file order.
    expect(hits.map((hit) => hit.content)).toEqual(["m-a2 part 1", "m-a2 part 2", "m-a3 part 1"]);
  });

  it("does not take a lecture deck named L15 for Lab 15", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-l15", title: "L15_nDArrays" },
    ] as never);

    const hits = await withNamedMaterialHits("When is Lab 15 due?", "c1", [], student);

    expect(hits).toEqual([]);
    expect(prisma.materialChunk.findMany).not.toHaveBeenCalled();
  });

  it("applies the student visibility gate", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([] as never);

    const hits = await withNamedMaterialHits(ASK, "c1", [], student);

    expect(hits).toEqual([]);
    expect(vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0]?.where).toMatchObject({
      courseId: "c1",
      deletedAt: null,
      status: "READY",
      visibleToStudents: true,
    });
    expect(prisma.materialChunk.findMany).not.toHaveBeenCalled();
  });

  it("never lets a student turn pull in a quiz by name (#1910)", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([] as never);

    await withNamedMaterialHits(ASK, "c1", [], student);
    await withNamedMaterialHits(ASK, "c1", [], instructor);

    const [studentArgs, staffArgs] = vi.mocked(prisma.courseMaterial.findMany).mock.calls;
    expect(studentArgs[0]?.where).toMatchObject({ category: { not: "QUIZ" } });
    expect(staffArgs[0]?.where).not.toHaveProperty("category");
  });

  it("tags each named chunk with its material's category (#1910)", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-a2", title: "assignment2", category: "ASSIGNMENT" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockResolvedValue([
      { content: "Question 1 (5 marks): countPeaks", materialId: "m-a2", index: 0 },
    ] as never);

    const hits = await withNamedMaterialHits(ASK, "c1", [], student);

    expect(hits[0]).toMatchObject({ materialId: "m-a2", category: "ASSIGNMENT" });
  });

  it("skips the database when the question names nothing or a hit already covers it", async () => {
    const covered = { ...searchHit, materialTitle: "Assignment 2 - Arrays" };

    expect(await withNamedMaterialHits("What is a ragged array?", "c1", [], instructor)).toEqual(
      [],
    );
    expect(await withNamedMaterialHits(ASK, "c1", [covered], instructor)).toEqual([covered]);
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
  });

  it("pulls in the deck a question names by number (#2240)", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-l12", title: "L1.2_IntroToComputers_FirstProgram_(ch1_part1)" },
      { id: "m-l21", title: "L2.1_ErrorTypes_SW_Java_(ch1_part2)" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockResolvedValue([
      { content: "Clicker Question: what is a syntax error?", materialId: "m-l21", index: 3 },
    ] as never);

    const hits = await withNamedMaterialHits(
      "iclicker answers in slide deck 2",
      "c1",
      [searchHit],
      student,
    );

    expect(hits[0]).toMatchObject({ materialId: "m-l21", similarity: 1 });
    expect(vi.mocked(prisma.materialChunk.findMany).mock.calls.at(-1)?.[0]?.where).toEqual({
      materialId: "m-l21",
    });
  });
});

describe("pickNamedChunks (#2240)", () => {
  const deck = [
    { content: "Outline", materialId: "m", index: 0 },
    { content: "Clicker Question: Java source is written in", materialId: "m", index: 1 },
    { content: "Simple Java Program", materialId: "m", index: 2 },
    { content: "Clicker Question: CPU", materialId: "m", index: 3 },
    { content: "Eclipse Perspectives and Views", materialId: "m", index: 4 },
    { content: "Eclipse Creating a Program File", materialId: "m", index: 5 },
  ];

  it("prefers slides that share the question's words, in slide order", () => {
    const picked = pickNamedChunks(deck, "answers to the iclicker questions", 2);
    expect(picked.map((chunk) => chunk.index)).toEqual([1, 3]);
  });

  it("takes the last slides for 'the end of' when no slide matches", () => {
    const picked = pickNamedChunks(deck, "the practice at the end of these slides", 2);
    expect(picked.map((chunk) => chunk.index)).toEqual([4, 5]);
  });

  it("takes the first slides when the question gives nothing to match", () => {
    expect(pickNamedChunks(deck, "assignment 2", 2).map((chunk) => chunk.index)).toEqual([0, 1]);
  });
});

describe("decks named by topic (#2240)", () => {
  const L12 = deckHeadline(
    "L1.2_IntroToComputers_FirstProgram_(ch1_part1)",
    "# Computers **Dr. Abdallah Mohamed Introduction to Computers, Programs, and Java Part 1/2** <!-- PAGE_BREAK --> Clicker Question",
  );
  const L11 = deckHeadline(
    "L1.1_Intro_to_the_course",
    "**Acknowledgement:** Slides rely on the textbook “Introduction to Java Programming, 10th Ed.” Course Introduction <!-- PAGE_BREAK --> Java",
  );
  const L22 = deckHeadline(
    "L2.2_DataTypes_Variables_Literals_(ch2_part1)",
    "# Clicker Question Dr. Abdallah Mohamed # Elementary Programming Part 1 <!-- PAGE_BREAK -->",
  );

  it("reads the topic a student calls a deck, not its number", () => {
    expect(
      deckNameWords("Can you solve the practice at the end of the introduction to java slides?"),
    ).toEqual(["introduction", "java"]);
    expect(deckNameWords("what's in the intro to java lecture")).toEqual(["intro", "java"]);
    expect(deckNameWords("clicker questions in the loops slides")).toEqual(["loops"]);
    expect(deckNameWords("the iclicker questions in slide deck 2")).toEqual([]);
    expect(deckNameWords("What is a for loop?")).toEqual([]);
  });

  it("ignores request verbs around the deck's name", () => {
    expect(deckNameWords("Summarize the recursion lecture notes for me")).toEqual(["recursion"]);
    expect(deckNameWords("Can you explain the slides?")).toEqual([]);
    expect(deckNameWords("Can you go through the loops slides?")).toEqual(["loops"]);
    expect(deckNameWords("walk through the methods lecture")).toEqual(["methods"]);
  });

  it("takes the deck name from the mention that has one", () => {
    expect(
      deckNameWords("Can you post the slides again? I need help with the recursion lecture."),
    ).toEqual(["recursion"]);
  });

  it("reads plural decks and lectures", () => {
    expect(deckNameWords("What did the recursion lectures say?")).toEqual(["recursion"]);
    expect(deckNameWords("the two loops decks")).toEqual(["loops"]);
  });

  it("only looks for a topic among lecture decks, not assignments or labs", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.materialChunk.findMany).mockReset();
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-a5", title: "A5_Recursion" },
      { id: "m-l16", title: "L16_Recursion" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany)
      .mockResolvedValueOnce([{ materialId: "m-l16", content: "Recursion" }] as never)
      .mockResolvedValueOnce([{ content: "Recursion", materialId: "m-l16", index: 0 }] as never);

    const hits = await withNamedMaterialHits(
      "What are the recursion lecture's key points?",
      "c1",
      [],
      student,
    );

    expect(vi.mocked(prisma.materialChunk.findMany).mock.calls[0][0]?.where).toEqual({
      materialId: { in: ["m-l16"] },
      index: 0,
    });
    expect(hits.map((hit) => hit.materialId)).toEqual(["m-l16"]);
  });

  it("reads only the first slide of a PowerPoint upload", () => {
    const pptx = deckHeadline(
      "L3.1_Loops",
      "\n--- Slide 1 ---\nLoops Dr X\n\n--- Slide 2 ---\nwhile loops in Java with arrays and recursion",
    );
    expect(pptx).toContain("loops");
    expect(pptx).not.toContain("arrays");
    expect(pptx).not.toContain("recursion");
  });

  it("matches the deck whose title slide says it, ignoring a quoted textbook title", () => {
    expect(headlineNamesDeck(["intro", "java"], L12)).toBe(true);
    expect(headlineNamesDeck(["introduction", "java"], L11)).toBe(false);
    expect(headlineNamesDeck(["introduction", "java"], L22)).toBe(false);
    expect(headlineNamesDeck(["elementary", "programming"], L22)).toBe(true);
    expect(headlineNamesDeck([], L12)).toBe(false);
  });

  it("takes plurals and long prefixes as the same word, but not java for javascript", () => {
    expect(headlineNamesDeck(["loop"], ["loops"])).toBe(true);
    expect(headlineNamesDeck(["classes"], ["class"])).toBe(true);
    expect(headlineNamesDeck(["java"], ["javascript"])).toBe(false);
    expect(headlineNamesDeck(["javascript"], ["java"])).toBe(false);
    expect(headlineNamesDeck(["classes"], ["classroom"])).toBe(false);
    expect(headlineNamesDeck(["class"], ["classroom"])).toBe(false);
    expect(headlineNamesDeck(["intro"], ["introduction"])).toBe(true);
  });

  it("pulls in the named deck, marks it, and drops other decks' search hits", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-l12", title: "L1.2_IntroToComputers_FirstProgram_(ch1_part1)" },
      { id: "m-l22", title: "L2.2_DataTypes_Variables_Literals_(ch2_part1)" },
      { id: "m-syl", title: "COSC 111 Syllabus" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany)
      .mockResolvedValueOnce([
        { materialId: "m-l12", content: "Introduction to Computers, Programs, and Java Part 1/2" },
        { materialId: "m-l22", content: "Elementary Programming Part 1" },
      ] as never)
      .mockResolvedValueOnce([
        { content: "Introduction to Computers", materialId: "m-l12", index: 0 },
        { content: "Eclipse Creating a Program File", materialId: "m-l12", index: 13 },
      ] as never);
    const otherDeck = { ...searchHit, content: "Practice: Algorithm 1", materialId: "m-l22" };
    // Not decks, so naming a deck keeps them (#2240 review).
    const syllabus = { ...searchHit, content: "Late policy: 10% a day", materialId: "m-syl" };
    const noFile = { ...searchHit, content: "Office hours" };

    const hits = await withNamedMaterialHits(
      "the practice at the end of the intro to java slides",
      "c1",
      [otherDeck, syllabus, noFile],
      student,
    );

    expect(hits.map((hit) => hit.content)).toEqual([
      "Introduction to Computers",
      "Eclipse Creating a Program File",
      "Late policy: 10% a day",
      "Office hours",
    ]);
    expect(hits[1]).toMatchObject({ namedInQuestion: true, lastOfMaterial: true });
  });
});

describe("pickNamedChunks across decks (#2240)", () => {
  it("takes turns across named decks and ignores the deck's own name", () => {
    const chunks = [
      { content: "Introduction to Java Part 1/2", materialId: "a", index: 0 },
      { content: "Eclipse views", materialId: "a", index: 12 },
      { content: "Eclipse program file", materialId: "a", index: 13 },
      { content: "Introduction to Java Part 2/2", materialId: "b", index: 0 },
      { content: "Developing Java programs: JDK", materialId: "b", index: 10 },
    ];
    const picked = pickNamedChunks(
      chunks,
      "the practice at the end of the introduction to java slides",
      2,
    );
    expect(picked.map((chunk) => `${chunk.materialId}${chunk.index}`)).toEqual(["a13", "b10"]);
  });
});

describe("named-hit bookkeeping (#2240 review)", () => {
  it("reads the end of a deck only when the question asks for it", () => {
    const deck = [
      { content: "Loops intro", materialId: "a", index: 0 },
      { content: "Loops practice", materialId: "a", index: 9 },
    ];
    const first = (question: string) => pickNamedChunks(deck, question, 1)[0].index;
    expect(first("the end of the loops slides")).toBe(9);
    expect(first("the last slides of the loops deck")).toBe(9);
    expect(first("Which of the loops slides are on the final exam?")).toBe(0);
    expect(first("what did we cover last week in the loops slides")).toBe(0);
  });

  it("takes the top similarity from search hits, not the fixed 1 of named hits", () => {
    const named = { content: "a", similarity: 1, materialTitle: "x", namedInQuestion: true };
    const found = { content: "b", similarity: 0.62, materialTitle: "y" };
    expect(topSearchSimilarity([named, found])).toBe(0.62);
    expect(topSearchSimilarity([named])).toBe(null);
  });
});

describe("named hits from a deck sharing a slide with another file (#2240 review)", () => {
  it("keeps the named deck's slide even when another file's hit has the same text", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.materialChunk.findMany).mockReset();
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-l21", title: "L2.1_ErrorTypes" },
      { id: "m-syl", title: "COSC 111 Syllabus" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockResolvedValue([
      { content: "Outline", materialId: "m-l21", index: 0 },
    ] as never);
    const syllabusOutline = { ...searchHit, content: "Outline", materialId: "m-syl" };

    const hits = await withNamedMaterialHits(
      "what's in slide deck 2",
      "c1",
      [syllabusOutline],
      student,
    );

    expect(hits.map((hit) => hit.materialId)).toEqual(["m-l21", "m-syl"]);
  });
});

describe("search hits from the named deck (#2240 review)", () => {
  it("marks a search hit from the named deck as named, and as its last slide when it is", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.materialChunk.findMany).mockReset();
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-l21", title: "L2.1_ErrorTypes" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockResolvedValue([
      { content: "Intro slide", materialId: "m-l21", index: 0 },
      { content: "Practice: find the error", materialId: "m-l21", index: 9 },
    ] as never);
    const fromSearch = {
      content: "Practice: find the error",
      similarity: 0.7,
      materialTitle: "L2.1_ErrorTypes",
      materialId: "m-l21",
    };

    const hits = await withNamedMaterialHits(
      "the end of slide deck 2",
      "c1",
      [fromSearch],
      student,
    );

    expect(hits.find((hit) => hit.content === "Practice: find the error")).toMatchObject({
      namedInQuestion: true,
      lastOfMaterial: true,
    });
  });
});
