import { describe, expect, it } from "vitest";

import { splitQuestionText } from "~/lib/question-text";

describe("splitQuestionText (#2367)", () => {
  it("keeps a prompt separated by a blank line apart from its code", () => {
    expect(
      splitQuestionText("What does this print?\n\nint x = 5;\nSystem.out.println(x);"),
    ).toEqual(["What does this print?", "int x = 5;\nSystem.out.println(x);"]);
  });

  it("splits a prompt written directly above its code into its own chunk", () => {
    expect(splitQuestionText("What does this print?\nif (x) {\n    y();\n}")).toEqual([
      "What does this print?",
      "if (x) {\n    y();\n}",
    ]);
  });

  it("splits trailing prose written directly below the code", () => {
    expect(splitQuestionText("int x = 1;\nWhat is x?")).toEqual(["int x = 1;", "What is x?"]);
  });

  it("drops blank edge lines but keeps the first code line's indentation", () => {
    expect(splitQuestionText("\n\n\n    x = 1;\n}\n\n\n")).toEqual(["    x = 1;\n}"]);
  });

  it("does not eat the indentation of a line that follows a blank line", () => {
    expect(splitQuestionText("Trace it.\n\n    a();\n    b();")).toEqual([
      "Trace it.",
      "    a();\n    b();",
    ]);
  });

  it("keeps comments and block headers inside the code chunk", () => {
    const code = "// in main:\nfor (int v : ar)\n    v = v * 10;";
    expect(splitQuestionText(code)).toEqual([code]);
  });

  it("leaves prose-only questions as one chunk per paragraph", () => {
    expect(splitQuestionText("Pick one.\nThink first.\n\nThen answer.")).toEqual([
      "Pick one.\nThink first.",
      "Then answer.",
    ]);
  });

  it("keeps a prompt above an indented first code line out of the code", () => {
    expect(
      splitQuestionText("What does this print?\n    int x = 5;\n    System.out.println(x);"),
    ).toEqual(["What does this print?", "    int x = 5;\n    System.out.println(x);"]);
    expect(splitQuestionText("Which are true?\n  a) x is 5\n  b) x is 6")).toEqual([
      "Which are true?",
      "  a) x is 5\n  b) x is 6",
    ]);
  });

  it("keeps Allman braces, annotations and wrapped statements in the code", () => {
    const allman = "public static void foo()\n{\n    x();\n}";
    expect(splitQuestionText(`What prints?\n${allman}`)).toEqual(["What prints?", allman]);
    const annotated = "@Override\npublic String toString() {\n    return s;\n}";
    expect(splitQuestionText(`Explain.\n${annotated}`)).toEqual(["Explain.", annotated]);
    expect(splitQuestionText('What is s?\nString s = "a" +\n"b";')).toEqual([
      "What is s?",
      'String s = "a" +\n"b";',
    ]);
  });

  it("treats CRLF like LF", () => {
    expect(
      splitQuestionText("What does this print?\r\n\r\nint x = 5;\r\nSystem.out.println(x);"),
    ).toEqual(["What does this print?", "int x = 5;\nSystem.out.println(x);"]);
  });

  it("keeps a prompt directly above an Allman block as prose", () => {
    expect(splitQuestionText("What is printed?\n{\n    int x = 1;\n}")).toEqual([
      "What is printed?",
      "{\n    int x = 1;\n}",
    ]);
    expect(splitQuestionText("Given the array:\n{1, 2, 3}\nWhat is a[1]?")).toEqual([
      "Given the array:",
      "{1, 2, 3}",
      "What is a[1]?",
    ]);
  });

  it("does not treat a prompt ending in ) as a block header", () => {
    expect(splitQuestionText("Which of these is true (choose one)\n  a) x\n  b) y")).toEqual([
      "Which of these is true (choose one)",
      "  a) x\n  b) y",
    ]);
  });

  it("keeps a brace-less for with an unindented body in the code", () => {
    const code = "for (int i = 0; i < n; i++)\nsum += i;";
    expect(splitQuestionText(`What is sum?\n${code}`)).toEqual(["What is sum?", code]);
  });
});
