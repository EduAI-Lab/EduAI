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
});
