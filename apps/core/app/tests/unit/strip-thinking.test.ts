import { describe, expect, it } from "vitest";
import type { TextStreamPart, ToolSet } from "ai";
import {
  createThinkingStripper,
  stripThinking,
  stripThinkingTransform,
} from "~/lib/ai/strip-thinking";
import { withoutModelThinking } from "~/lib/chat/revive-message.server";

describe("stripThinking", () => {
  it("leaves ordinary prose alone, including the word Wait", () => {
    const text = "Wait times at the clinic are listed in the table. Self-check: 3 + 4 = 7.";
    expect(stripThinking(text)).toBe(text);
  });

  it("removes a leading think block", () => {
    expect(stripThinking("<think>\nWait, let me re-check.\n</think>\n\nThe answer is 42.")).toBe(
      "The answer is 42.",
    );
  });

  it("removes everything before an orphan closer", () => {
    expect(
      stripThinking("Self-Correction: it is 41... no, 42.\n</think>\n\nThe answer is 42."),
    ).toBe("The answer is 42.");
  });

  it("hides an unclosed think block", () => {
    expect(stripThinking("<think>Looking at the table logic")).toBe("");
    expect(stripThinking("Answer: 42.\n<think>trailing")).toBe("Answer: 42.\n");
  });

  it("removes several blocks", () => {
    expect(stripThinking("<think>a</think>One <think>b</think>two")).toBe("One two");
  });
});

function run(chunks: string[]): string {
  const stripper = createThinkingStripper();
  return chunks.map((chunk) => stripper.push(chunk)).join("") + stripper.flush();
}

describe("createThinkingStripper", () => {
  it("passes plain text through unchanged", () => {
    expect(run(["Hello ", "world", "."])).toBe("Hello world.");
  });

  it("handles tags split across chunk boundaries", () => {
    const full = "<think>Wait, let me re-check.</think>\n\nThe answer is 42.";
    for (let i = 1; i < full.length; i++) {
      expect(run([full.slice(0, i), full.slice(i)])).toBe("The answer is 42.");
    }
    expect(run([...full])).toBe("The answer is 42.");
  });

  it("keeps a lone '<' and a partial tag that never completes", () => {
    expect(run(["a <", " b"])).toBe("a < b");
    expect(run(["x <thi"])).toBe("x <thi");
  });

  it("drops an unclosed block at flush", () => {
    expect(run(["Answer.", "<think>still going"])).toBe("Answer.");
  });

  it("leaves an orphan closer for stripThinking", () => {
    const streamed = run(["Draft 41", "</thi", "nk>\n\n42"]);
    expect(streamed).toBe("Draft 41</think>\n\n42");
    expect(stripThinking(streamed)).toBe("42");
  });
});

describe("stripThinkingTransform", () => {
  it("strips think blocks from text deltas per step", async () => {
    const parts = [
      { type: "step-start" },
      { type: "text-delta", textDelta: "<thi" },
      { type: "text-delta", textDelta: "nk>reasoning</th" },
      { type: "text-delta", textDelta: "ink>\nThe answer <" },
      { type: "step-finish" },
      { type: "finish" },
    ] as unknown as TextStreamPart<ToolSet>[];
    const input = new ReadableStream<TextStreamPart<ToolSet>>({
      start(controller) {
        parts.forEach((part) => controller.enqueue(part));
        controller.close();
      },
    });
    const transform = stripThinkingTransform<ToolSet>()({ tools: {}, stopStream: () => {} });
    const out: TextStreamPart<ToolSet>[] = [];
    const reader = input.pipeThrough(transform).getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) out.push(r.value);

    const text = out.flatMap((p) => (p.type === "text-delta" ? [p.textDelta] : [])).join("");
    expect(text).toBe("The answer <");
    expect(out.map((p) => p.type)).toEqual([
      "step-start",
      "text-delta",
      "text-delta",
      "step-finish",
      "finish",
    ]);
  });
});

describe("withoutModelThinking", () => {
  it("strips assistant content and text parts, not user turns", () => {
    const assistant = withoutModelThinking({
      role: "assistant",
      content: "<think>x</think>Hi",
      parts: [{ type: "text", text: "draft</think>Hi" }],
    });
    expect(assistant.content).toBe("Hi");
    expect(assistant.parts).toEqual([{ type: "text", text: "Hi" }]);

    const user = { role: "user", content: "<think>keep</think>" };
    expect(withoutModelThinking(user)).toBe(user);
  });
});
