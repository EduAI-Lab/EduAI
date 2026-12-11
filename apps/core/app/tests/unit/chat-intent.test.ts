import { describe, it, expect } from "vitest";
import { buildRetrievalQuery, needsCourseRag } from "~/lib/ai/chat-intent";

describe("needsCourseRag", () => {
  it("returns false when no course is selected", () => {
    expect(needsCourseRag("What did chapter 3 say about trees?", false)).toBe(false);
  });

  it("returns false for S1-style generic knowledge (gradient descent)", () => {
    expect(needsCourseRag("What is gradient descent?", true)).toBe(false);
  });

  it("returns false for greetings", () => {
    expect(needsCourseRag("Hello!", true)).toBe(false);
    expect(needsCourseRag("Hi there", true)).toBe(false);
  });

  it("returns false for code requests", () => {
    expect(needsCourseRag("Write a Python function to sort a list", true)).toBe(false);
  });

  it("returns true for C1-style chapter questions", () => {
    expect(needsCourseRag("What did chapter 3 say about binary trees?", true)).toBe(true);
  });

  it("returns true for course material keywords", () => {
    expect(needsCourseRag("Summarize the lecture on recursion", true)).toBe(true);
    expect(needsCourseRag("What does the syllabus say about late assignments?", true)).toBe(true);
  });

  it("returns true for substantive questions when course is selected (borderline escalate)", () => {
    expect(needsCourseRag("Can you help me understand this concept from today?", true)).toBe(true);
  });

  it("returns false for empty messages", () => {
    expect(needsCourseRag("", true)).toBe(false);
    expect(needsCourseRag("   ", true)).toBe(false);
  });

  it("returns true when generic what-is includes course context", () => {
    expect(needsCourseRag("What is the course policy on collaboration?", true)).toBe(true);
  });

  it("returns false for short non-question chat", () => {
    expect(needsCourseRag("thanks", true)).toBe(false);
  });

  it("treats a misspelled generic what-is like the correct spelling (#2243)", () => {
    for (const message of [
      "waht is twenty foor plus twendy foor?",
      "wat is a varyable?",
      "whta is recursion?",
    ]) {
      expect(needsCourseRag(message, true)).toBe(false);
    }
    expect(needsCourseRag("waht is the course policy on late work?", true)).toBe(true);
  });

  it("keeps a misspelled what-is on course RAG when a word near-matches a course keyword (#2243)", () => {
    for (const message of [
      "waht is the cours polisy on late asignments?",
      "wat is on the silabus for this week?",
      "whta is in the lectrue notes?",
    ]) {
      expect(needsCourseRag(message, true)).toBe(true);
    }
  });

  it("does not near-match short or unrelated words to course keywords (#2243)", () => {
    for (const message of [
      "wat is a lap in swimming?",
      "waht is gradient descent?",
      "wut is the capital of france?",
    ]) {
      expect(needsCourseRag(message, true)).toBe(false);
    }
  });
});

describe("buildRetrievalQuery (#2294)", () => {
  it("searches a short follow-up together with the previous user turn", () => {
    expect(buildRetrievalQuery("can i get a practice problem", "what does && mean")).toBe(
      "what does && mean\ncan i get a practice problem",
    );
  });

  it("searches a longer, self-contained question on its own", () => {
    const question = "How does a for loop differ from a while loop when counting in Java?";
    expect(buildRetrievalQuery(question, "what does && mean")).toBe(question);
  });

  it("searches the latest message alone on the first turn", () => {
    expect(buildRetrievalQuery("can i get a practice problem", null)).toBe(
      "can i get a practice problem",
    );
  });

  it("searches a short but self-contained new question on its own, not merged with the old topic", () => {
    for (const question of [
      "what is recursion?",
      "explain big O notation",
      "what's on the midterm?",
    ]) {
      expect(buildRetrievalQuery(question, "what does && mean")).toBe(question);
    }
  });

  it("still merges other pronoun/continuation follow-ups with no topic of their own", () => {
    expect(buildRetrievalQuery("quiz me on that", "what does && mean")).toBe(
      "what does && mean\nquiz me on that",
    );
    expect(buildRetrievalQuery("another one please", "what does && mean")).toBe(
      "what does && mean\nanother one please",
    );
  });
});
