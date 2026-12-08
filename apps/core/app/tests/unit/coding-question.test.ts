import { describe, expect, it } from "vitest";
import { isCodingQuestion } from "~/lib/ai/routing/coding-question";

// The beta-test prompt from #2238 (trimmed): its only code signals are the
// array types and the `new int[n][]` line, not a "write a program" request.
const RAGGED_GRID_PROMPT = `Java Challenge: Ragged Grid Analyzer

Rules: Use only Scanner. Put each task in its own static method, and pass the 2D array in as a parameter.
Store the data in a ragged array, int[][] grid = new int[n][];.
Overloading: Write sum(int[] row) and sum(int[][] grid), both returning long. Print the total.

How would I approach this problem?`;

describe("isCodingQuestion", () => {
  it.each([
    ["the #2238 Ragged Grid prompt", RAGGED_GRID_PROMPT],
    ["a request to write a program", "Write a Java program that prints the numbers 1 to 10"],
    ["a request to debug code", "Can you help me debug my code?"],
    ["a request to fix a method", "fix my method so it returns the largest value"],
    ["a request for an example loop", "Give me an example of a while loop"],
    ["inline Java", "Why does int[] a = new int[3]; a[3] = 1; crash?"],
    ["a print statement", 'What does System.out.println("a" + 1 + 2) print?'],
    ["a fenced code block", "```java\nint x = 5;\nx += x++;\n```\nwhat is x?"],
    ["a method signature", "what's wrong with public static void main(String args)"],
  ])("matches %s", (_label, prompt) => {
    expect(isCodingQuestion(prompt)).toBe(true);
  });

  it.each([
    ["a concept question", "What is polymorphism in Java?"],
    ["a definition question", "What is a for loop?"],
    ["a logistics question", "When is Assignment 2 due?"],
    ["a summary request", "Summarize lecture 8 for me"],
    ["a greeting", "hi! thanks for the help earlier"],
    ["an empty message", "   "],
  ])("does not match %s", (_label, prompt) => {
    expect(isCodingQuestion(prompt)).toBe(false);
  });
});

describe("isCodingQuestion: course logistics are not code (#2238 review)", () => {
  it.each([
    "Can you give me the slides from last class?",
    "show me the readings list for next class",
    "Can you give me the solution to the midterm review?",
    "What program is this course part of?",
    "Can you create a class list for the TAs?",
    "fix the class schedule conflict",
    "Can you fix my enrollment in the co-op program",
    "Please help me finish applying to the exchange program",
    "Can you write the methods section of my lab report",
    "Please fix the research methods described in section 3",
    "Can you create a program to study for the midterm",
    "How do I complete the program to apply for co-op",
    "Give me the code of conduct for the course",
    "Can you show me the research methods from lecture 3?",
    "Can you give me the course code for this class?",
    "Show me the join code for the lab section",
    "Can you fix the loophole in my schedule?",
  ])("ignores %s", (prompt) => {
    expect(isCodingQuestion(prompt)).toBe(false);
  });

  it.each([
    "Write a class that stores a grade",
    "show me the code for a while loop",
    "Write a Java program that prints the numbers 1 to 10",
    "can you fix my program?",
    "fix my program, it crashes on line 4",
  ])("still catches %s", (prompt) => {
    expect(isCodingQuestion(prompt)).toBe(true);
  });
});
