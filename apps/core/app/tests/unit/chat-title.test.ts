import { describe, it, expect } from "vitest";
import { titleFromFirstMessage } from "~/lib/chat/chat-title";

describe("titleFromFirstMessage (#2302)", () => {
  it("returns null for empty or whitespace-only text", () => {
    expect(titleFromFirstMessage("")).toBeNull();
    expect(titleFromFirstMessage("  \n\t ")).toBeNull();
  });

  it("collapses whitespace and keeps a short message whole", () => {
    expect(titleFromFirstMessage("  What is\n\n  recursion? ")).toBe("What is recursion?");
  });

  it("drops markdown markers and code fences", () => {
    expect(titleFromFirstMessage("## Help with **loops**\n```python\nfor i in x:\n```")).toBe(
      "Help with loops for i in x:",
    );
  });

  it("cuts a long message on a word boundary with an ellipsis, at most 60 chars", () => {
    const title = titleFromFirstMessage(
      "Can you explain how the Krebs cycle produces ATP and why oxygen is needed at the end?",
    );
    expect(title).toBe("Can you explain how the Krebs cycle produces ATP and why…");
    expect(Array.from(title ?? "").length).toBeLessThanOrEqual(60);
  });

  it("hard-cuts a single long word", () => {
    const title = titleFromFirstMessage("x".repeat(100));
    expect(title).toBe(`${"x".repeat(59)}…`);
  });

  it("keeps a leading number, since a numbered question isn't a list (#2302 review)", () => {
    expect(titleFromFirstMessage("1. is this a trick question?")).toBe(
      "1. is this a trick question?",
    );
  });
});
