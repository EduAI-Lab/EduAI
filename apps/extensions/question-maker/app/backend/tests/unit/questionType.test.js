import { describe, expect, it } from "vitest";
import { QUESTION_TYPES, toQuestionType } from "../../src/utils/questionType.js";

describe("toQuestionType", () => {
  it("offers multiple choice and written response only", () => {
    expect(QUESTION_TYPES).toEqual(["MCQ", "SA"]);
  });

  it("keeps MCQ and SA as they are", () => {
    expect(toQuestionType("MCQ")).toBe("MCQ");
    expect(toQuestionType("SA")).toBe("SA");
  });

  it("stores a legacy long answer (LA) as a written response (SA)", () => {
    expect(toQuestionType("LA")).toBe("SA");
  });

  it("returns undefined for anything else", () => {
    expect(toQuestionType("ESSAY")).toBeUndefined();
    expect(toQuestionType(undefined)).toBeUndefined();
    expect(toQuestionType("sa")).toBeUndefined();
  });
});
