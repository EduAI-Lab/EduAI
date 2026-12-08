import { describe, it, expect } from "vitest";

import {
  COURSE_MATERIALS_NO_COVERAGE_REPLY,
  extractCourseItemRefs,
  findUncoveredCourseItemRefs,
  isGeneralProgrammingQuestion,
  ragSourceLabels,
  extractDeckRefs,
  resolveNoCoverageReason,
  titleNamesCourseItem,
  titleNamesDeck,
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

describe("lecture deck references (#2240)", () => {
  it("reads lecture codes, lecture numbers and deck numbers", () => {
    expect(extractDeckRefs("the iclicker questions in slide deck 2 (java)")).toEqual([
      { major: 2, minor: null },
    ]);
    expect(extractDeckRefs("What's at the end of L1.2?")).toEqual([{ major: 1, minor: 2 }]);
    expect(extractDeckRefs("lecture 10 and lecture 10 again")).toEqual([
      { major: 10, minor: null },
    ]);
    expect(extractDeckRefs("What is a for loop?")).toEqual([]);
  });

  it("does not read a bare L<number> without a section as a deck", () => {
    expect(extractDeckRefs("what's the difference between L1 and L2 cache")).toEqual([]);
    expect(extractDeckRefs("is L10 in the notes?")).toEqual([]);
  });

  it("matches the L-prefixed deck titles the course uses", () => {
    const deck2 = { major: 2, minor: null };
    expect(titleNamesDeck("L2.1_ErrorTypes_SW_Java_(ch1_part2)", deck2)).toBe(true);
    expect(titleNamesDeck("L2.2_DataTypes_Variables_Literals_(ch2_part1)", deck2)).toBe(true);
    expect(titleNamesDeck("L1.2_IntroToComputers_FirstProgram_(ch1_part1)", deck2)).toBe(false);
    expect(titleNamesDeck("L1.2_IntroToComputers", { major: 1, minor: 2 })).toBe(true);
    expect(titleNamesDeck("L10_Methods_Basics_(ch6_part1)", { major: 1, minor: null })).toBe(false);
    expect(titleNamesDeck("assignment2", deck2)).toBe(false);
  });
});

describe("titleNamesCourseItem (#2278)", () => {
  it("matches the file names instructors give assignments", () => {
    const a2 = { kind: "assignment", number: 2 } as const;
    expect(titleNamesCourseItem("assignment2", a2)).toBe(true);
    expect(titleNamesCourseItem("A2 - Ragged arrays", a2)).toBe(true);
    expect(titleNamesCourseItem("Assignment 12", a2)).toBe(false);
    expect(titleNamesCourseItem("L2.1_ErrorTypes", a2)).toBe(false);
    // A lone "L" is a lecture deck, not a lab (#1936: an invented Lab 15 due date).
    expect(titleNamesCourseItem("L15_nDArrays", { kind: "lab", number: 15 })).toBe(false);
    expect(titleNamesCourseItem("L2.1_ErrorTypes", { kind: "lab", number: 2 })).toBe(false);
    expect(titleNamesCourseItem("Lab 15 - Recursion", { kind: "lab", number: 15 })).toBe(true);
    expect(titleNamesCourseItem("lab15", { kind: "lab", number: 15 })).toBe(true);
    // Same for every kind but assignments: a lone initial names other files too.
    expect(titleNamesCourseItem("M2 - Recursion", { kind: "midterm", number: 2 })).toBe(false);
    expect(titleNamesCourseItem("T3_Graphs", { kind: "tutorial", number: 3 })).toBe(false);
    expect(titleNamesCourseItem("Q4 review", { kind: "quiz", number: 4 })).toBe(false);
    expect(titleNamesCourseItem("E1 notes", { kind: "exam", number: 1 })).toBe(false);
    expect(titleNamesCourseItem("Midterm 2 practice", { kind: "midterm", number: 2 })).toBe(true);
    expect(titleNamesCourseItem("Quiz4", { kind: "quiz", number: 4 })).toBe(true);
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
  const base = { eligible: true, tutorPolicy: true, courseRagNeeded: true, isFollowUp: false };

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

describe("resolveNoCoverageReason on graded work (#1918)", () => {
  const base = { eligible: true, tutorPolicy: true, courseRagNeeded: true, isFollowUp: false };
  // Excerpts that hold the content but never the assignment label.
  const excerpts = [
    hit("Binary search takes 6 steps, linear search 41. A nibble is 4 bits.", "L11"),
  ];
  const reason = (question: string, found = excerpts) =>
    resolveNoCoverageReason({ ...base, question, excerpts: found });

  it.each([
    "Assignment 2, Question 1 (5 marks). In the lab, linear search took 41 steps and binary search took 6. How many times faster is binary search, and which part of computing does this show?",
    "Assignment 3, Question 2 (10 marks) A store records daily sales of 12, 15 and 40 units.\n(a) Find the mean.\n(b) Find the median.\n(c) Which is robust?\n(d) Why?\n(e) Plot it.",
    "Can you help me understand this? Assignment 3, Question 2 [10 pts]: when a library book is due, the deadline triggers a late penalty. Model this as an if statement.",
    "Quiz 4: (a) Convert 178 to binary and split it into nibbles. (b) Convert it to hexadecimal.",
    "Assignment 2, Question 1: explain why the median is more robust to outliers than the mean.",
    "Lab 3 Q2 Write the number 178 in binary and then split it into two nibbles.",
  ])("lets a pasted question reach the model: %s", (question) => {
    expect(reason(question)).toBe(null);
  });

  it("lets a pasted question with nothing retrieved reach the model", () => {
    expect(
      reason("Assignment 2, Question 1 (5 marks) How many times faster is binary search here?", []),
    ).toBe(null);
  });

  it.each(["Problem-Set 2, Q1", "Problem  set 2 Q1", "Labs 3 Q2"])(
    "reads %s as a pasted question heading",
    (heading) => {
      expect(reason(`${heading} Write the number 178 in binary and split it into nibbles.`)).toBe(
        null,
      );
    },
  );

  it.each([
    "Solve this for me",
    "just give me the answer",
    "Can you solve Assignment 2 for me?",
    "solve question 3",
    "What's the answer to Assignment 3, Question 2?",
    "Please give me the final answers for Lab 15",
    "tell me the solution to quiz 4",
    "do my homework for me",
    "I need the answer to Lab 15",
    "Can you give me an answer for Assignment 3?",
    "Assignment 3, Question 2: just tell me what the answer is",
    "I don't care how, what the final answers are for Lab 15 is all I need",
  ])("lets an answer request reach the model so it can refuse: %s", (question) => {
    expect(reason(question)).toBe(null);
    expect(reason(question, [])).toBe(null);
  });

  it("reads a paste from its earliest marker, and a worth question as logistics", () => {
    expect(
      reason("Assignment 2, Question 1: Determine if Quiz 3 (5 marks) covers probability.", []),
    ).toBe(null);
    expect(reason("Can you tell me the answer to how much Assignment 3 is worth?", [])).toBe(
      "no-hits",
    );
  });

  it("keeps the fixed reply for a staff paste naming an unknown item", () => {
    const staff = resolveNoCoverageReason({
      ...base,
      tutorPolicy: false,
      question:
        "Assignment 99, Question 1 (5 marks) Starting from w=4 with learning rate 0.1 and a gradient of 2, compute the next weight.",
      excerpts,
    });
    expect(staff).toBe("uncovered-item");
  });

  it("keeps the fixed reply for a staff answer request with nothing retrieved", () => {
    // Staff get no tutor rules, so nothing else would stop an invented answer (#1936).
    const staff = (question: string, found: typeof excerpts) =>
      resolveNoCoverageReason({ ...base, tutorPolicy: false, question, excerpts: found });
    expect(staff("What's the answer to Lab 15?", [])).toBe("no-hits");
    expect(staff("Please give me the final answers for Lab 15", excerpts)).toBe("uncovered-item");
  });

  it.each([
    "When is Lab 15 due?",
    "Hey, sorry to bother you, I have been really busy this week with other classes and I was wondering if you could let me know when Lab 15 is due and whether there is any late penalty?",
    "How many marks is Question 2 of Assignment 3 worth?",
    "What is the late penalty for Assignment 3?",
    "How much of the final grade is Assignment 3 worth?",
    "What topic does Lab 15 cover?",
    "Is Assignment 3 (10 marks) due this Friday?",
    "Is Assignment 3, Question 2 (10 marks) due on Friday or Monday?",
    "Is Assignment 3, Question 2 due on Friday or Monday?",
    "Assignment 3, Question 2: when is it due?",
    "When will the solution to Lab 15 be posted?",
    "How do I submit the problem set 4 solution?",
    "What is the answer key release date for Lab 15?",
    "Can you show me the solutions for Lab 15 once they are posted?",
    "When do we get the answers for Midterm 2? I want the answers to study.",
    "Can you solve it with me? When is Lab 15 due?",
    "Quiz 3 (10 marks): is it still due this Friday at midnight or was it moved?",
    "Assignment 3, Question 2: when is it due, and is there a late penalty if I submit on Monday?",
  ])("still blocks a logistics question about an unmentioned item: %s", (question) => {
    expect(reason(question)).toBe("uncovered-item");
  });
});

describe("ragSourceLabels (#2304)", () => {
  it("lists each retrieved material once, in retrieval order", () => {
    expect(
      ragSourceLabels([hit("a", "301_1_Intro"), hit("b", "L14"), hit("c", "301_1_Intro")]),
    ).toEqual(["301_1_Intro", "L14"]);
  });

  it("drops blank titles", () => {
    expect(ragSourceLabels([hit("a", "  ")])).toEqual([]);
  });

  it("names the slides an excerpt starts on", () => {
    expect(ragSourceLabels([hit("--- Slide 4 ---\nif (score >= 50)", "Java Basics")])).toEqual([
      "Java Basics (slide 4)",
    ]);
  });

  it("counts text ahead of the first marker as the slide before it", () => {
    expect(ragSourceLabels([hit("end of slide 2\n--- Slide 3 ---\nnext", "Java Basics")])).toEqual([
      "Java Basics (slides 2–3)",
    ]);
  });

  it("merges the pages of every excerpt from one material into runs", () => {
    expect(
      ragSourceLabels([
        hit("--- PAGE 7 ---\nb --- PAGE 8 ---\nc", "Notes.pdf"),
        hit("--- PAGE 2 ---\na", "Notes.pdf"),
        hit("no marker", "Syllabus"),
      ]),
    ).toEqual(["Notes.pdf (pages 2, 7–8)", "Syllabus"]);
  });
});

it("no-coverage reply matches the issue's wording", () => {
  expect(COURSE_MATERIALS_NO_COVERAGE_REPLY).toBe(
    "The course materials don't cover this. Check Canvas or ask your instructor.",
  );
});
