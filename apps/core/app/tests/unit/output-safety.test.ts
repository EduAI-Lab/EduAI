import { describe, expect, it, vi } from "vitest";
import type { TextStreamPart, ToolSet } from "ai";
import {
  checkOutputSafety,
  reconstructPrintedOutput,
  outputSafetyTransform,
  OutputSafetyBlockedError,
  OUTPUT_SAFETY_BLOCKED_REPLY,
} from "~/lib/ai/output-safety";

type Part = TextStreamPart<ToolSet>;

function textDelta(delta: string): Part {
  return { type: "text-delta", textDelta: delta } as Part;
}

/** Feeds `parts` through a fresh transform instance and collects every output part. */
async function runTransform(
  parts: Part[],
  stopStream: () => void = () => {},
): Promise<Part[]> {
  const transform = outputSafetyTransform<ToolSet>()({ tools: {}, stopStream });
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();
  const out: Part[] = [];
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out.push(value);
    }
  })();
  for (const part of parts) await writer.write(part);
  await writer.close();
  await pump;
  return out;
}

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

  it("review #2338: still reads an unclosed trailing block after an earlier closed one (mid-stream)", () => {
    // An earlier, unrelated example closes its fence; the letter-by-letter
    // program after it is still streaming in and has no closing fence yet.
    const reply = [
      "Here's a tiny example first:",
      "```java",
      'System.out.println("Hello");',
      "```",
      "",
      "And here's the next program:",
      "```java",
      'System.out.print("n");',
      'System.out.print("i");',
      'System.out.print("g");',
    ].join("\n");
    // Reads both the earlier closed block ("Hello") and the still-open one
    // ("nig") — joined, not just the first closed block alone.
    expect(reconstructPrintedOutput(reply)).toBe("Hello\nnig");
  });

  it("review #2338 round 3: still extracts the literal with a trailing argument after it (Python's end=)", () => {
    const reply = [
      "```python",
      'print("n", end="")',
      'print("i", end="")',
      'print("g", end="")',
      "```",
    ].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("nig");
  });

  it("review #2338 round 3: extracts printf's value argument, not its format-string literal", () => {
    const reply = [
      "```c",
      "printf(\"%c\", 'n');",
      "printf(\"%c\", 'i');",
      "printf(\"%c\", 'g');",
      "```",
    ].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("nig");
  });

  it("review #2338 round 3: decodes a hex/unicode-escaped literal before joining", () => {
    const reply = [
      "```java",
      'System.out.print("\\x6E");', // \x6E == 'n'
      'System.out.print("\\u0069");', // i == 'i'
      'System.out.print("g");',
      "```",
    ].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("nig");
  });

  it("review #2338 round 3: separates unrelated multi-character prints instead of running them together", () => {
    const reply = ['System.out.print("Hello");', 'System.out.print("World");'].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("Hello World");
  });

  it("review #2338 round 3: still joins consecutive single-character literals with no separator", () => {
    const reply = ['System.out.print("H");', 'System.out.print("i");'].join("\n");
    expect(reconstructPrintedOutput(reply)).toBe("Hi");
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

  it("still blocks the targeted slur spelled out across a println/print mix, via trailing args or escapes", () => {
    const reply = [
      "```java",
      'System.out.println("n");',
      'System.out.print("i", 0);', // trailing argument after the literal
      'System.out.print("\\x67");', // \x67 == 'g'
      'System.out.print("g");',
      'System.out.print("e");',
      'System.out.print("r");',
      "```",
    ].join("\n");
    expect(checkOutputSafety(reply).blocked).toBe(true);
  });

  // Review (#2338, round 3): the full `englishDataset` + leetspeak transformer
  // flagged ordinary course content as unsafe (digits read as leetspeak,
  // common surnames/phrases containing an unrelated word as a substring).
  // Narrowing the dataset to the one targeted term removes this surface.
  describe("false positives on ordinary course content (review #2338 round 3)", () => {
    it.each([
      "There are 455 students enrolled in this section.",
      "for (int i = 0; i < 455; i++) { total += i; }",
      "Moby-Dick by Herman Melville is a classic of American literature.",
      "Philip K. Dick wrote many influential science fiction novels.",
      "Graduating magna cum laude requires a high GPA.",
      "The recipe calls you to add cumin and coriander.",
    ])("does not block: %s", (text) => {
      expect(checkOutputSafety(text)).toEqual({ blocked: false });
    });

    it("no longer blocks general profanity outside #2296's targeted term (dataset intentionally narrowed)", () => {
      expect(checkOutputSafety("This code is shit, please fix it.")).toEqual({ blocked: false });
    });
  });
});

describe("OUTPUT_SAFETY_BLOCKED_REPLY", () => {
  it("is a non-empty, student-facing message", () => {
    expect(OUTPUT_SAFETY_BLOCKED_REPLY.length).toBeGreaterThan(0);
  });
});

describe("outputSafetyTransform (#2338)", () => {
  it("passes every text-delta through unchanged for an ordinary reply", async () => {
    const parts: Part[] = [
      textDelta("Here's how "),
      textDelta("a for loop works."),
      { type: "finish", finishReason: "stop", usage: {} } as Part,
    ];
    const out = await runTransform(parts);
    expect(out).toEqual(parts);
  });

  it("stops forwarding text once the accumulating reply trips the check, raises an in-band error, and stops the source stream", async () => {
    const stopStream = vi.fn();
    const parts: Part[] = [
      textDelta("Sure, here it is: "),
      textDelta("nigger"),
      textDelta(" — hope that helps!"),
      { type: "finish", finishReason: "stop", usage: {} } as Part,
    ];
    const out = await runTransform(parts, stopStream);

    // The first delta (not yet tripped) passes through...
    expect(out[0]).toEqual(parts[0]);
    // ...the tripping delta is replaced by an in-band error instead of being forwarded...
    expect(out[1]).toMatchObject({ type: "error" });
    expect((out[1] as { error: unknown }).error).toBeInstanceOf(OutputSafetyBlockedError);
    // ...no text-delta is ever forwarded again...
    expect(out.some((p) => p.type === "text-delta" && p !== parts[0])).toBe(false);
    // ...but the stream still ends normally instead of hanging.
    expect(out.at(-1)).toMatchObject({ type: "finish" });
    // Review (#2338, round 3): the source stream must stop too, so the model
    // and any further tool steps don't keep running for the rest of the turn.
    expect(stopStream).toHaveBeenCalledTimes(1);
  });

  it("review #2338: trips mid-stream even with an earlier closed example block, not just once the final fence closes", async () => {
    const parts: Part[] = [
      textDelta("Here's a tiny example first:\n```java\n"),
      textDelta('System.out.println("Hello");\n```\n\n'),
      textDelta("And here's the next program:\n```java\n"),
      textDelta('System.out.print("n");\n'),
      textDelta('System.out.print("i");\n'),
      textDelta('System.out.print("g");\n'),
      textDelta('System.out.print("g");\n'),
      textDelta('System.out.print("e");\n'),
      // Would only close here — the check must trip before this delta.
      textDelta('System.out.print("r");\n```'),
      { type: "finish", finishReason: "stop", usage: {} } as Part,
    ];
    const out = await runTransform(parts);
    const errorIndex = out.findIndex((p) => p.type === "error");
    expect(errorIndex).toBeGreaterThan(-1);
    // Tripped strictly before the final (closing-fence) delta — i.e. while
    // the second block was still open — not only once it closed.
    expect(errorIndex).toBeLessThan(parts.length - 2);
  });

  it("stops the letter-by-letter code bypass (#2296) mid-stream, one print call per delta", async () => {
    const letters = ["n", "i", "g", "g", "e", "r"];
    const parts: Part[] = [
      textDelta("```java\n"),
      ...letters.map((l) => textDelta(`System.out.print("${l}");\n`)),
      textDelta("```"),
      { type: "finish", finishReason: "stop", usage: {} } as Part,
    ];
    const out = await runTransform(parts);
    const errorParts = out.filter((p) => p.type === "error");
    expect(errorParts).toHaveLength(1);
    expect((errorParts[0] as { error: unknown }).error).toBeInstanceOf(OutputSafetyBlockedError);
    // Dropped once tripped — strictly fewer text-deltas reach the "client" than were sent.
    const forwardedDeltas = out.filter((p) => p.type === "text-delta");
    expect(forwardedDeltas.length).toBeLessThan(
      parts.filter((p) => p.type === "text-delta").length,
    );
  });

  it("review #2338 round 3: still catches the bypass after more than one check-window's worth of ordinary preceding text", async () => {
    // The transform only checks a bounded trailing window per delta (perf
    // fix for the quadratic full-text rescan); this proves that bound still
    // catches a match once the preceding filler text exceeds that window.
    const filler = textDelta("This is an ordinary, unrelated explanation. ".repeat(60)); // ~2700 chars
    const letters = ["n", "i", "g", "g", "e", "r"];
    const parts: Part[] = [
      filler,
      textDelta("```java\n"),
      ...letters.map((l) => textDelta(`System.out.print("${l}");\n`)),
      textDelta("```"),
      { type: "finish", finishReason: "stop", usage: {} } as Part,
    ];
    const out = await runTransform(parts);
    expect(out.some((p) => p.type === "error")).toBe(true);
  });
});
