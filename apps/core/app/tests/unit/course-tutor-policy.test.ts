import { describe, expect, it } from "vitest";
import {
  ASSIGNMENT_ANSWER_REFUSAL,
  buildCourseStaffPrompt,
  buildCourseTutorPolicyPrompt,
} from "~/lib/ai/course-tutor-policy";

describe("buildCourseTutorPolicyPrompt (#1918, #1909)", () => {
  const prompt = buildCourseTutorPolicyPrompt();

  it("refuses a request for the answer with the professors' exact wording", () => {
    expect(ASSIGNMENT_ANSWER_REFUSAL).toBe("I can't solve assignments or exams for you");
    expect(prompt).toContain(`begin your reply with exactly: "${ASSIGNMENT_ANSWER_REFUSAL}"`);
    expect(prompt).toContain("offer to guide");
    expect(prompt).toContain('"just give me the answer"');
  });

  it("guides other graded-work questions without turning them away or solving them", () => {
    expect(prompt).toContain("without asking for the answer, guide them");
    expect(prompt).toContain("ask a leading question");
    expect(prompt).toContain("Never work out the final answer");
    expect(prompt).toContain("numbers and scenario in their question");
    expect(prompt).toContain("Do not turn the question away as not covered");
    expect(prompt).not.toContain("The course materials don't cover this");
  });

  it("explains the assignment and instructor-reference excerpt labels (#1910)", () => {
    expect(prompt).toContain('marked "Assignment" shows graded work: guide as in rule 2');
    expect(prompt).toContain('marked "Instructor reference" is a solution');
    expect(prompt).toContain("use it only to check your guidance");
    expect(prompt).toContain("Never quote or reveal it, or say you have it");
  });

  it("stays strict about course facts and asks before using general knowledge", () => {
    expect(prompt).toContain("Never invent facts, dates, marks, policies or citations");
    expect(prompt).toContain("already discussed in this chat");
    expect(prompt).toContain("ask whether the student wants general information or a search");
    expect(prompt).toContain("not from the course materials, and do not ask again");
    expect(prompt).toContain("If they choose a search, say you cannot search from this chat");
    expect(prompt).toContain("suggest search terms");
    expect(prompt).toContain("Never claim you searched");
  });

  it("holds web search until the student chooses it, when the tool path has it", () => {
    const withSearch = buildCourseTutorPolicyPrompt({ webSearch: true });
    expect(withSearch).toContain("only after the student chooses a search");
    expect(withSearch).not.toContain("You have no web search tool");
  });

  it("covers greetings, follow-ups and off-topic requests", () => {
    expect(prompt).toContain("Greetings");
    expect(prompt).toContain('"give me an example of that"');
    expect(prompt).toContain("follow the course-scope rules");
  });

  it("does not collide with the final-answer-only or no-file-names instructions", () => {
    expect(prompt).toContain("your finished reply, never the solution to graded work");
    expect(prompt).not.toMatch(/file name|source name/i);
  });

  it("numbers its rules and stays short for small local models", () => {
    const numbers = prompt.match(/^\d+(?=\. )/gm);
    expect(numbers).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    // Rule 9 (#1910, excerpt labels) raised this from 2,200.
    expect(prompt.length).toBeLessThan(2_450);
  });
});

describe("buildCourseStaffPrompt (#2278)", () => {
  const prompt = buildCourseStaffPrompt();

  it("gives course staff full solutions grounded in the excerpts", () => {
    expect(prompt).toContain("instructor or TA for this course");
    expect(prompt).toContain("give the full solution, based on the course excerpts");
  });

  it("never claims there is no access to the course materials", () => {
    expect(prompt).toContain("Never say you have no access to the course materials");
    expect(prompt).not.toContain(ASSIGNMENT_ANSWER_REFUSAL);
  });
});
