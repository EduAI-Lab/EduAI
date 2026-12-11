import { describe, expect, it } from "vitest";
import type { TextStreamPart, ToolSet } from "ai";
import {
  createThinkingStripper,
  stripThinking,
  stripThinkingTransform,
  THINK_HOLD_CHARS,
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

  it("hides an unclosed think block and the whitespace before it", () => {
    expect(stripThinking("<think>Looking at the table logic")).toBe("");
    expect(stripThinking("Answer: 42.\n<think>trailing")).toBe("Answer: 42.");
    expect(stripThinking("The answer is 42.\n\n<think>reasoning")).toBe("The answer is 42.");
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

  it("drops an unclosed block and the whitespace before it", () => {
    expect(run(["The answer is 42.", "\n\n<thi", "nk>", "reasoning"])).toBe("The answer is 42.");
  });

  it("keeps the whitespace around a block that closes", () => {
    expect(run(["One\n\n", "<think>b</think>", "two"])).toBe("One\n\ntwo");
    expect(run(["Intro <think>x", "</think> outro"])).toBe("Intro  outro");
  });

  it("drops reasoning before an orphan closer in one chunk", () => {
    expect(run(["Six times seven is 42.</think>\n\nThe answer is 42."])).toBe("The answer is 42.");
  });

  it("streams nothing before an orphan closer split across chunks", () => {
    const stripper = createThinkingStripper();
    const live = ["The student is asking ", "a question. ", "Draft 41", "</thi", "nk>"].map(
      (chunk) => stripper.push(chunk),
    );
    expect(live.join("")).toBe("");
    expect(stripper.push("\n\nThe answer is 42.") + stripper.flush()).toBe("The answer is 42.");
  });

  it("drops an orphan closer split at every point, including inside the tag", () => {
    const full = "Let me check: 6 x 7 = 42.</think>\n\nThe answer is 42.";
    for (let i = 1; i < full.length; i++) {
      expect(run([full.slice(0, i), full.slice(i)])).toBe("The answer is 42.");
    }
    expect(run([...full])).toBe("The answer is 42.");
  });

  it("holds long reasoning that opens like reasoning until its orphan closer", () => {
    const stripper = createThinkingStripper();
    const reasoning = "Okay, the user wants 6 x 7. ".repeat(60);
    const live = (reasoning.match(/.{1,10}/gs) ?? []).map((chunk) => stripper.push(chunk));
    expect(live.join("")).toBe("");
    expect(stripper.push("</think>\n\n42") + stripper.flush()).toBe("42");
  });

  it("starts a plain reply within the hold-back budget and keeps it unchanged", () => {
    const reply = "The mitochondria is the powerhouse of the cell. ".repeat(10);
    const stripper = createThinkingStripper();
    let out = "";
    let sentAtFirstOutput = -1;
    for (let i = 0; i < reply.length; i += 8) {
      out += stripper.push(reply.slice(i, i + 8));
      if (out && sentAtFirstOutput === -1) sentAtFirstOutput = i + 8;
    }
    out += stripper.flush();
    expect(out).toBe(reply);
    expect(sentAtFirstOutput).toBeGreaterThan(0);
    expect(sentAtFirstOutput).toBeLessThanOrEqual(THINK_HOLD_CHARS + 8);
  });

  it.each([
    "Let me break this down step by step so it is easier to follow along. ",
    "Okay, great question! A for loop repeats a block of code a fixed number of times. ",
    "First, I'll explain what a variable is, then we can look at an example. ",
    "I need to check one thing first: are you asking about Python or Java here? ",
    "So let's see what your loop does here. ",
    "Hmm, good question. Let me think about how to explain recursion. ",
    "Wait, before we start: which language are you using? ",
  ])("streams a tutor reply that opens like %j within the normal hold-back", (opening) => {
    const reply = opening.repeat(4);
    const stripper = createThinkingStripper();
    let out = "";
    let sentAtFirstOutput = -1;
    for (let i = 0; i < reply.length; i += 8) {
      out += stripper.push(reply.slice(i, i + 8));
      if (out && sentAtFirstOutput === -1) sentAtFirstOutput = i + 8;
    }
    out += stripper.flush();
    expect(out).toBe(reply);
    expect(sentAtFirstOutput).toBeGreaterThan(0);
    expect(sentAtFirstOutput).toBeLessThanOrEqual(THINK_HOLD_CHARS + 8);
  });

  it.each([
    "Okay, so the user wants 6 x 7. ",
    "The student is asking about loops. ",
    "OK, the user is asking about recursion. ",
    "So the student asked for a hint. ",
  ])("holds reasoning that opens like %j until its orphan closer", (opening) => {
    const stripper = createThinkingStripper();
    const reasoning = opening.repeat(20);
    const live = (reasoning.match(/.{1,10}/gs) ?? []).map((chunk) => stripper.push(chunk));
    expect(live.join("")).toBe("");
    expect(stripper.push("</think>\n\n42") + stripper.flush()).toBe("42");
  });

  it("releases a short plain reply unchanged at the end of the step", () => {
    expect(run(["Hi", " there."])).toBe("Hi there.");
  });

  it("leaves a late orphan closer for stripThinking once the budget has passed", () => {
    const draft = "A plain opening that is not reasoning. ".repeat(6);
    const streamed = run([draft, "</think>\n\n42"]);
    expect(streamed).toBe(`${draft}</think>\n\n42`);
    expect(stripThinking(streamed)).toBe("42");
  });
});

async function transformParts(parts: unknown[]): Promise<TextStreamPart<ToolSet>[]> {
  const input = new ReadableStream<TextStreamPart<ToolSet>>({
    start(controller) {
      (parts as TextStreamPart<ToolSet>[]).forEach((part) => controller.enqueue(part));
      controller.close();
    },
  });
  const transform = stripThinkingTransform<ToolSet>()({ tools: {}, stopStream: () => {} });
  const out: TextStreamPart<ToolSet>[] = [];
  const reader = input.pipeThrough(transform).getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) out.push(r.value);
  return out;
}

describe("stripThinkingTransform", () => {
  it("strips think blocks from text deltas per step", async () => {
    const out = await transformParts([
      { type: "step-start" },
      { type: "text-delta", textDelta: "<thi" },
      { type: "text-delta", textDelta: "nk>reasoning</th" },
      { type: "text-delta", textDelta: "ink>\nThe answer <" },
      { type: "step-finish" },
      { type: "finish" },
    ]);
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

  it("never streams reasoning or the orphan closer", async () => {
    const deltas = ["The student is asking. ", "Six sevens: 42. </th", "ink>\n\nThe answer", " is"];
    const out = await transformParts([
      ...deltas.map((textDelta) => ({ type: "text-delta", textDelta })),
      { type: "step-finish" },
      { type: "finish" },
    ]);
    expect(out.map((p) => (p.type === "text-delta" ? p.textDelta : p.type))).toEqual([
      "The answer",
      " is",
      "step-finish",
      "finish",
    ]);
  });

  it("releases held text before a tool call", async () => {
    const out = await transformParts([
      { type: "text-delta", textDelta: "Checking." },
      { type: "tool-call", toolName: "x" },
      { type: "step-finish" },
    ]);
    expect(out.map((p) => (p.type === "text-delta" ? p.textDelta : p.type))).toEqual([
      "Checking.",
      "tool-call",
      "step-finish",
    ]);
  });

  it("releases held text before a streamed tool call starts", async () => {
    const out = await transformParts([
      { type: "text-delta", textDelta: "Let me look that up." },
      { type: "tool-call-streaming-start", toolCallId: "1", toolName: "x" },
      { type: "tool-call-delta", toolCallId: "1", toolName: "x", argsTextDelta: "{}" },
      { type: "tool-call", toolCallId: "1", toolName: "x", args: {} },
      { type: "step-finish" },
    ]);
    expect(out.map((p) => (p.type === "text-delta" ? p.textDelta : p.type))).toEqual([
      "Let me look that up.",
      "tool-call-streaming-start",
      "tool-call-delta",
      "tool-call",
      "step-finish",
    ]);
  });

  it("releases held text before an error", async () => {
    const out = await transformParts([
      { type: "text-delta", textDelta: "Partial answer." },
      { type: "error", error: new Error("boom") },
      { type: "finish" },
    ]);
    expect(out.map((p) => (p.type === "text-delta" ? p.textDelta : p.type))).toEqual([
      "Partial answer.",
      "error",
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
