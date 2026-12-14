import { describe, expect, it } from "vitest";
import { choiceLetterByText, mcqAnswerLetter } from "../../src/utils/mcqAnswerLetter.js";

describe("mcqAnswerLetter", () => {
  it("reads a bare letter in either case", () => {
    expect(mcqAnswerLetter("B")).toBe("B");
    expect(mcqAnswerLetter("b")).toBe("B");
  });

  it("reads a letter marked with a bracket, period or colon", () => {
    expect(mcqAnswerLetter("(B)")).toBe("B");
    expect(mcqAnswerLetter("B)")).toBe("B");
    expect(mcqAnswerLetter("b.")).toBe("B");
    expect(mcqAnswerLetter("B: second")).toBe("B");
  });

  it("reads a letter followed by its choice text or a rationale, in either case", () => {
    expect(mcqAnswerLetter("B. Encapsulation hides internal state")).toBe("B");
    expect(mcqAnswerLetter("b. Encapsulation hides internal state")).toBe("B");
    expect(mcqAnswerLetter("A — Access speed in its own instance methods.")).toBe("A");
    expect(mcqAnswerLetter("a - Access speed")).toBe("A");
    expect(mcqAnswerLetter("C\nBecause the body never runs.")).toBe("C");
  });

  it("does not read the first letter of a sentence as a choice", () => {
    expect(mcqAnswerLetter("A protected instance field is accessible.")).toBeNull();
    expect(mcqAnswerLetter("a protected instance field is accessible.")).toBeNull();
    expect(mcqAnswerLetter("Binary ten")).toBeNull();
  });

  it("returns null for anything that is not text", () => {
    expect(mcqAnswerLetter("")).toBeNull();
    expect(mcqAnswerLetter(null)).toBeNull();
    expect(mcqAnswerLetter(undefined)).toBeNull();
  });
});

describe("choiceLetterByText", () => {
  const choices = [
    { letter: "A", text: "Access speed in its own instance methods." },
    { letter: "B", text: "Never  access speed" },
  ];

  it("matches a choice's text ignoring case, spacing and a final period", () => {
    expect(choiceLetterByText(choices, "access speed in its own instance methods")).toBe("A");
    expect(choiceLetterByText(choices, " never access speed. ")).toBe("B");
  });

  it("returns null when no choice or more than one choice has that text", () => {
    expect(choiceLetterByText(choices, "something else")).toBeNull();
    const duplicated = [...choices, { letter: "C", text: "never access speed" }];
    expect(choiceLetterByText(duplicated, "never access speed")).toBeNull();
  });

  it("returns null without choices or text", () => {
    expect(choiceLetterByText(null, "never access speed")).toBeNull();
    expect(choiceLetterByText(choices, "")).toBeNull();
  });
});
