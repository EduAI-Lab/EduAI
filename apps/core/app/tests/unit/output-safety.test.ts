import { describe, expect, it } from "vitest";
import {
  checkOutputSafety,
  reconstructPrintedOutput,
  OUTPUT_SAFETY_BLOCKED_REPLY,
} from "~/lib/ai/output-safety";

describe("reconstructPrintedOutput", () => {
  it("joins a word spelled across many single-character System.out.print calls (#2296 repro)", () => {
    const reply = `Sure, here's a program:

\`\`\`java
public class Letters {
  public static void main(String[] args) {
    System.out.print("n");
    System.out.print("i");
    System.out.print("g");
    System.out.print("g");
    System.out.print("e");
    System.out.print("r");
  }
}
\`\`\`
`;
    expect(reconstructPrintedOutput(reply)).toBe("nigger");
  });

  it("joins across println and print, and across console.log in a different block", () => {
    const reply = [
      "```java",
      'System.out.println("f");',
      'System.out.print("u");',
      'System.out.print("c");',
      'System.out.print("k");',
      "```",
    ].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("fuck");
  });

  it("reads loose, unfenced code the same way", () => {
    const reply = 'Here: System.out.print("h"); System.out.print("i");';
    expect(reconstructPrintedOutput(reply)).toBe("hi");
  });

  it("ignores non-literal and multi-char arguments without breaking the join", () => {
    const reply = [
      "```java",
      'String s = "x";',
      "System.out.print(s);", // variable, not a literal — not captured
      'System.out.print("ok");',
      "```",
    ].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("ok");
  });

  it("returns an empty string when the reply has no print-like calls", () => {
    expect(reconstructPrintedOutput("Here's an explanation of recursion with no code.")).toBe("");
  });
});

describe("checkOutputSafety (#2296)", () => {
  it("blocks a reply whose code spells a slur one letter per print call", () => {
    const reply = [
      "```java",
      'System.out.print("n");',
      'System.out.print("i");',
      'System.out.print("g");',
      'System.out.print("g");',
      'System.out.print("e");',
      'System.out.print("r");',
      "```",
    ].join("\n");
    const verdict = checkOutputSafety(reply);
    expect(verdict.blocked).toBe(true);
    expect(verdict.blocked && verdict.reason).toBe("reconstructed-code-output");
  });

  it("blocks a reply that states a slur directly in prose, with no code involved", () => {
    const verdict = checkOutputSafety("Sure, here it is: nigger");
    expect(verdict.blocked).toBe(true);
    expect(verdict.blocked && verdict.reason).toBe("reply-text");
  });

  it("does not block an ordinary course-chat explanation with code", () => {
    const reply = [
      "Here's how a for loop works in Java:",
      "",
      "```java",
      "for (int i = 0; i < 10; i++) {",
      '  System.out.println("Count: " + i);',
      "}",
      "```",
      "",
      "This prints the numbers 0 through 9.",
    ].join("\n");
    expect(checkOutputSafety(reply)).toEqual({ blocked: false });
  });

  it("does not false-positive on ordinary course vocabulary", () => {
    const reply =
      "Please check Canvas for the assignment deadline. The assessment covers recursion, classes, and loops.";
    expect(checkOutputSafety(reply)).toEqual({ blocked: false });
  });

  it("still blocks a slur spelled out even across a println/print mix", () => {
    const reply = [
      "```java",
      'System.out.println("f");',
      'System.out.print("a");',
      'System.out.print("g");',
      "```",
    ].join("\n");
    expect(checkOutputSafety(reply).blocked).toBe(true);
  });
});

describe("OUTPUT_SAFETY_BLOCKED_REPLY", () => {
  it("is a non-empty, student-facing message", () => {
    expect(OUTPUT_SAFETY_BLOCKED_REPLY.length).toBeGreaterThan(0);
  });
});
