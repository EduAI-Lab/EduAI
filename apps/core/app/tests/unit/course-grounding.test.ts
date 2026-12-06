import { describe, it, expect } from "vitest";

import {
  COURSE_MATERIALS_NO_COVERAGE_REPLY,
  extractCourseItemRefs,
  findUncoveredCourseItemRefs,
  isGeneralProgrammingQuestion,
  ragSourceTitles,
  resolveNoCoverageReason,
} from "~/lib/ai/course-grounding";
import type { HybridRagHit } from "~/lib/chat-rag";

const hit = (
  content: string,
  materialTitle = "ZZ-TEST-DATA301-L14-Data-Cleaning",
): HybridRagHit => ({
  content,
  materialTitle,
  similarity: 0.7,
});

describe("extractCourseItemRefs", () => {
  it("pulls numbered graded items out of a question", () => {
    expect(extractCourseItemRefs("When is Lab 15 due, and what topic does it cover?")).toEqual([
      { kind: "lab", number: 15 },
    ]);
    expect(extractCourseItemRefs("Compare assignment #3 with Quiz no. 2")).toEqual([
      { kind: "assignment", number: 3 },
      { kind: "quiz", number: 2 },
    ]);
    expect(extractCourseItemRefs("Is HW3 harder than problem set 4?")).toEqual([
      { kind: "homework", number: 3 },
      { kind: "problem set", number: 4 },
    ]);
  });

  it("ignores unnumbered items and de-duplicates", () => {
    expect(extractCourseItemRefs("What is the lab about?")).toEqual([]);
    expect(extractCourseItemRefs("lab 4 vs Lab 04")).toEqual([{ kind: "lab", number: 4 }]);
  });

  it("does not read a weight, time, or section number as an item (PR #1946 review)", () => {
    expect(extractCourseItemRefs("Is the exam 40% of the grade?")).toEqual([]);
    expect(extractCourseItemRefs("Is the midterm 2pm or 4pm?")).toEqual([]);
    expect(extractCourseItemRefs("Is quiz 5 marks?")).toEqual([]);
    expect(extractCourseItemRefs("exam 3.2 heaps")).toEqual([]);
  });

  it("leaves content containers alone — their chunks rarely repeat the number", () => {
    expect(extractCourseItemRefs("Explain tidy data from lecture 14 and chapter 3")).toEqual([]);
  });
});

describe("findUncoveredCourseItemRefs", () => {
  it("flags a lab the excerpts never mention (#1936 Lab 15)", () => {
    const excerpts = [hit("Lab 14 is due Nov 20. Late penalty 7%/day."), hit("Tidy data")];
    expect(findUncoveredCourseItemRefs("When is Lab 15 due?", excerpts)).toEqual([
      { kind: "lab", number: 15 },
    ]);
  });

  it("accepts a lab the excerpts do mention", () => {
    const excerpts = [hit("Lab 14 is due Nov 20. Late penalty 7%/day.")];
    expect(findUncoveredCourseItemRefs("When is Lab 14 due?", excerpts)).toEqual([]);
    expect(findUncoveredCourseItemRefs("When is lab14 due?", [hit("LAB-14 due Nov 20")])).toEqual(
      [],
    );
  });

  it("accepts aliases and abbreviations (PR #1946 review)", () => {
    expect(findUncoveredCourseItemRefs("assignment 2?", [hit("A2 is due Friday", "x")])).toEqual(
      [],
    );
    expect(findUncoveredCourseItemRefs("homework 3?", [hit("HW3 covers joins", "x")])).toEqual([]);
    expect(findUncoveredCourseItemRefs("assignment 2?", [hit("Asg 2 rubric", "x")])).toEqual([]);
    expect(findUncoveredCourseItemRefs("lab 14?", [hit("tidy data", "Lab14_handout")])).toEqual([]);
  });

  it("counts a material title, including a one-letter abbreviation, as coverage", () => {
    const excerpts = [hit("Tidy data with melt() and pivot_longer()")];
    expect(findUncoveredCourseItemRefs("What does lab 14 ask?", excerpts)).toEqual([]);
    expect(
      findUncoveredCourseItemRefs("What does lab 15 ask?", excerpts).map((r) => r.number),
    ).toEqual([15]);
  });

  it("does not let a longer number satisfy a shorter one", () => {
    expect(findUncoveredCourseItemRefs("Lab 1 deadline?", [hit("Lab 14 due", "Notes")])).toEqual([
      { kind: "lab", number: 1 },
    ]);
  });
});

describe("resolveNoCoverageReason", () => {
  const base = { eligible: true, courseRagNeeded: true, isFollowUp: false };

  it("is null when the turn is not eligible or not a course question", () => {
    expect(
      resolveNoCoverageReason({ ...base, eligible: false, question: "x?", excerpts: [] }),
    ).toBe(null);
    expect(
      resolveNoCoverageReason({ ...base, courseRagNeeded: false, question: "hi", excerpts: [] }),
    ).toBe(null);
  });

  it("reports empty retrieval on the opening question", () => {
    expect(resolveNoCoverageReason({ ...base, question: "Is there a final?", excerpts: [] })).toBe(
      "no-hits",
    );
  });

  it("lets a follow-up with empty retrieval reach the model (PR #1946 review)", () => {
    for (const question of [
      "Continue the previous response from where it stopped. Do not repeat content already provided.",
      "Can you give an example of that?",
    ]) {
      expect(resolveNoCoverageReason({ ...base, isFollowUp: true, question, excerpts: [] })).toBe(
        null,
      );
    }
  });

  it("reports a named item the excerpts don't cover, even on a follow-up", () => {
    expect(
      resolveNoCoverageReason({
        ...base,
        isFollowUp: true,
        question: "And when is Lab 15 due?",
        excerpts: [hit("Lab 14 is due Nov 20.")],
      }),
    ).toBe("uncovered-item");
  });

  it("is null when the excerpts cover the question", () => {
    expect(
      resolveNoCoverageReason({
        ...base,
        question: "When is Lab 14 due?",
        excerpts: [hit("Lab 14 is due Nov 20.")],
      }),
    ).toBe(null);
  });

  // #2239 (PR review): a general programming/CS question on the opening
  // message was still getting the canned "materials don't cover this" reply
  // before the model ever ran — the carve-out in the system prompt only
  // reaches the model, so the fixed-reply gate needed the same exception.
  it("lets a general programming/CS question on the opening message reach the model", () => {
    expect(resolveNoCoverageReason({ ...base, question: "What are cookies?", excerpts: [] })).toBe(
      null,
    );
  });

  it("still reports no-hits for a question about this course's own materials, even if CS-flavored", () => {
    expect(
      resolveNoCoverageReason({
        ...base,
        question:
          "How did Lecture 5 implement quicksort, and what does A3 require for the partition step?",
        excerpts: [],
      }),
    ).toBe("no-hits");
  });
});

describe("isGeneralProgrammingQuestion", () => {
  // #2239 (PR review, round 4): a real audit of 42 hand-written questions
  // found the first-draft vocabulary (class, object, function, variable,
  // sort, loop, tree, graph, git, syntax) is everyday English in any
  // subject — 5/16 course-logistics and 8/8 non-CS-subject questions wrongly
  // matched. Each case below is one of the audited examples.
  it("matches strong CS vocabulary with no course item or context named", () => {
    expect(isGeneralProgrammingQuestion("What are cookies?")).toBe(true);
    expect(isGeneralProgrammingQuestion("How does a hash map handle collisions?")).toBe(true);
    expect(isGeneralProgrammingQuestion("Why is my for loop not terminating?")).toBe(true);
    expect(isGeneralProgrammingQuestion("How does quicksort work?")).toBe(true);
    expect(isGeneralProgrammingQuestion("What is C++?")).toBe(true);
  });

  it("does not match plain course-logistics questions with no strong CS signal", () => {
    expect(isGeneralProgrammingQuestion("Is there class on Friday?")).toBe(false);
    expect(isGeneralProgrammingQuestion("Which methods are on the midterm?")).toBe(false);
    expect(isGeneralProgrammingQuestion("What objects should I bring to the lab?")).toBe(false);
    expect(isGeneralProgrammingQuestion("I'm sort of confused about the final")).toBe(false);
  });

  it("does not match non-CS-subject questions that happen to share a word", () => {
    expect(isGeneralProgrammingQuestion("Which tree species are on the final?")).toBe(false);
    expect(isGeneralProgrammingQuestion("What are the main functions of the liver?")).toBe(false);
    expect(isGeneralProgrammingQuestion("What variables affect plant growth?")).toBe(false);
  });

  // These must actually hit the GENERAL_CS_TOPIC_RE keyword list first, or
  // the function returns false before ever reaching the exclusion checks —
  // the earlier version of this test used "quicksort", which the old regex
  // (\bsort\b) couldn't match inside the word, so it passed without
  // exercising the exclusion at all.
  it("does not match a question naming this course's own numbered content, even if CS-flavored", () => {
    expect(isGeneralProgrammingQuestion("How does Lecture 5 explain recursion?")).toBe(false);
    expect(isGeneralProgrammingQuestion("What does A3 say about linked lists?")).toBe(false);
    expect(
      isGeneralProgrammingQuestion(
        "How did Lecture 5 implement quicksort, and what does A3 require for the partition step?",
      ),
    ).toBe(false);
  });

  it("does not match a question naming this course's own content without a number", () => {
    expect(isGeneralProgrammingQuestion("When is the sorting assignment due?")).toBe(false);
    expect(
      isGeneralProgrammingQuestion("What does the professor say about recursion in lectures?"),
    ).toBe(false);
    expect(isGeneralProgrammingQuestion("Is Python allowed on the final project?")).toBe(false);
  });

  it("does not match a question with no CS vocabulary", () => {
    expect(isGeneralProgrammingQuestion("What color is the sky?")).toBe(false);
  });
});

describe("ragSourceTitles", () => {
  it("lists each retrieved material once, in retrieval order", () => {
    expect(
      ragSourceTitles([hit("a", "301_1_Intro"), hit("b", "L14"), hit("c", "301_1_Intro")]),
    ).toEqual(["301_1_Intro", "L14"]);
  });

  it("drops blank titles", () => {
    expect(ragSourceTitles([hit("a", "  ")])).toEqual([]);
  });
});

it("no-coverage reply matches the issue's wording", () => {
  expect(COURSE_MATERIALS_NO_COVERAGE_REPLY).toBe(
    "The course materials don't cover this. Check Canvas or ask your instructor.",
  );
});
