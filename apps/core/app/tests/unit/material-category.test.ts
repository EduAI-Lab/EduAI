// @vitest-environment node
/**
 * #1910/#1914: a material's category is suggested from its title and filename
 * by keyword rules only. Solution words beat practice words, practice words
 * beat quiz/exam words, and anything unmatched is UNSURE.
 */
import { describe, expect, it } from "vitest";
import {
  resuggestCategoryOnRename,
  suggestMaterialCategory,
} from "~/lib/materials/material-category";

describe("suggestMaterialCategory", () => {
  it.each([
    // Solutions win over every other rule.
    ["Assignment 2 Solutions", "a2-solutions.pdf", "SOLUTION"],
    ["Practice Midterm Solutions", "practice-midterm-sol.pdf", "SOLUTION"],
    ["Quiz 3 Answer Key", "quiz3.pdf", "SOLUTION"],
    ["Lab 4 marking scheme", "lab4.docx", "SOLUTION"],
    ["HW1 soln", "hw1_soln.pdf", "SOLUTION"],
    ["Answers to problem set 2", "ps2.pdf", "SOLUTION"],
    // #2387: answer keys named without "solution" still fail closed.
    ["A2 Key", "a2_key.pdf", "SOLUTION"],
    ["Assignment 2 answer", "a2.pdf", "SOLUTION"],
    ["HW3 worked", "hw3.pdf", "SOLUTION"],
    ["HW4 solved", "hw4.pdf", "SOLUTION"],
    ["Lab 4 completed", "lab4.pdf", "SOLUTION"],
    ["Midterm marked", "midterm.pdf", "SOLUTION"],
    // #1910 review: joined names split at letter/digit and camelCase boundaries.
    ["Untitled", "Assignment1Solutions.pdf", "SOLUTION"],
    ["Untitled", "Quiz2Solutions.pdf", "SOLUTION"],
    ["Untitled", "Lab3sol.pdf", "SOLUTION"],
    ["Untitled", "Lecture6Slides.pptx", "LECTURE"],
    // #1910 review: key, keys and worked yield to a lecture word.
    ["Lecture 6 - Primary and Foreign Keys", "", "LECTURE"],
    ["Week 4 worked examples", "", "LECTURE"],
    ["Week 5 answer key", "", "SOLUTION"],
    ["Worked examples", "", "SOLUTION"],
    // Practice material is guided on, not hidden.
    ["Practice Midterm", "practice_midterm.pdf", "ASSIGNMENT"],
    ["Sample Exam", "sample-exam.pdf", "ASSIGNMENT"],
    ["Test 1 Review", "test1-review.pdf", "ASSIGNMENT"],
    ["Past Final Exam 2023", "final2023.pdf", "ASSIGNMENT"],
    ["Mock Quiz", "mock-quiz.pdf", "ASSIGNMENT"],
    // Quizzes and exams.
    ["Quiz 1", "quiz1.pdf", "QUIZ"],
    ["Midterm 2", "midterm2.pdf", "QUIZ"],
    ["Final Exam", "final-exam.pdf", "QUIZ"],
    ["Test 2", "test2.pdf", "QUIZ"],
    // A bare "test" is a quiz only when it is numbered (review finding).
    ["Week 9 test-driven development", "tdd.pdf", "LECTURE"],
    ["lecture_08_t-test", "lecture_08_t-test.pdf", "LECTURE"],
    ["Lecture 8 - Hypothesis Test", "l8.pdf", "LECTURE"],
    ["Assignment 2 test cases", "a2-tests.zip", "ASSIGNMENT"],
    // Assignments.
    ["Assignment 3", "assignment3.pdf", "ASSIGNMENT"],
    ["Homework 5", "hw5.pdf", "ASSIGNMENT"],
    ["Lab 2", "lab2.pdf", "ASSIGNMENT"],
    ["Problem Set 4", "pset4.pdf", "ASSIGNMENT"],
    ["A2", "a2.pdf", "ASSIGNMENT"],
    ["Worksheet - recursion", "worksheet.docx", "ASSIGNMENT"],
    // Lecture material.
    ["Lecture 4 - Recursion", "lecture4.pdf", "LECTURE"],
    ["Week 3 Slides", "week3.pptx", "LECTURE"],
    ["Chapter 2 notes", "ch2.pdf", "LECTURE"],
    ["L7 Stack frames", "l7.pdf", "LECTURE"],
    ["Course Intro", "intro.pptx", "LECTURE"],
    ["Syllabus", "syllabus.pdf", "LECTURE"],
    ["COSC 211 — Course Overview", "overview.pdf", "LECTURE"],
    ["Course outline", "outline.docx", "LECTURE"],
    // No rule matches.
    ["cosc211_w4", "cosc211_w4.pdf", "UNSURE"],
  ] as const)("%s (%s) -> %s", (title, filename, expected) => {
    expect(suggestMaterialCategory(title, filename)).toBe(expected);
  });

  it("matches test, lab and sol only as whole words", () => {
    expect(suggestMaterialCategory("Programming contest results", "contest.pdf")).toBe("UNSURE");
    expect(suggestMaterialCategory("Labelled diagrams", "labelled.pdf")).toBe("UNSURE");
    expect(suggestMaterialCategory("Solar system", "solar.pdf")).toBe("UNSURE");
  });

  it("reads the filename when the title has no keyword", () => {
    expect(suggestMaterialCategory("Week four handout", "assignment4.pdf")).toBe("ASSIGNMENT");
    expect(suggestMaterialCategory("Untitled", "quiz2-solutions.pdf")).toBe("SOLUTION");
  });

  it("treats underscores, dashes and dots as word breaks", () => {
    expect(suggestMaterialCategory("x", "final_exam.pdf")).toBe("QUIZ");
    expect(suggestMaterialCategory("x", "lecture-01.pdf")).toBe("LECTURE");
  });
});

describe("resuggestCategoryOnRename (#1910 review)", () => {
  it.each([
    ["LECTURE", "Week 3 answer key", "SOLUTION"],
    ["UNSURE", "Lecture 4", "LECTURE"],
    ["LECTURE", "Assignment 3", "ASSIGNMENT"],
    ["SOLUTION", "Quiz 1", "QUIZ"],
    ["SOLUTION", "Assignment 2 (Fall)", "SOLUTION"],
    ["QUIZ", "Week 4 notes", "QUIZ"],
  ] as const)("%s renamed to %s becomes %s", (current, title, expected) => {
    expect(resuggestCategoryOnRename(current, title)).toBe(expected);
  });
});
