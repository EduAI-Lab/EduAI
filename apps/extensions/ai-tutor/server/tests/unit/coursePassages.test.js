/**
 * #2387: the prompt blocks built from course passages, and the search text
 * for each tutoring mode.
 */
import { describe, it, expect } from "vitest";
import {
  buildPassageQuery,
  buildSupervisorMaterialBlock,
  buildTutorMaterialBlock,
  EMPTY_COURSE_PASSAGES,
} from "../../src/services/coursePassages.js";

const passage = (category, content = `${category} text`, materialTitle = `${category}.pdf`) => ({
  content,
  materialTitle,
  materialId: `m-${materialTitle}`,
  category,
});

describe("buildTutorMaterialBlock", () => {
  it("heads each passage with its file title and how to use it", () => {
    const block = buildTutorMaterialBlock([
      passage("LECTURE", "frames are 8 bytes", "Week 3 Notes.pdf"),
      passage("ASSIGNMENT", "Q1: write fact(n)", "A2.pdf"),
    ]);

    expect(block).toMatch(/^Course material/);
    expect(block).toContain("[Week 3 Notes.pdf · Lecture notes]");
    expect(block).toContain("frames are 8 bytes");
    expect(block).toContain("[A2.pdf · Assignment: guide, don't solve]");
    expect(block).toContain("Q1: write fact(n)");
  });

  it("returns an empty string for no passages", () => {
    expect(buildTutorMaterialBlock([])).toBe("");
    expect(buildTutorMaterialBlock(EMPTY_COURSE_PASSAGES.tutor)).toBe("");
  });

  it("stops at the character budget", () => {
    const big = (n) => passage("LECTURE", `${n}`.repeat(2_500), `L${n}.pdf`);

    const block = buildTutorMaterialBlock([big(1), big(2), big(3)]);

    expect(block).toContain("L1.pdf");
    expect(block).toContain("L2.pdf");
    expect(block).not.toContain("L3.pdf");
    expect(block.length).toBeLessThanOrEqual(6_000 + 300);
  });
});

describe("buildSupervisorMaterialBlock", () => {
  it("marks the block supervisor-only and labels solutions and unclassified files", () => {
    const block = buildSupervisorMaterialBlock([
      passage("SOLUTION", "fact(3) = 6", "A2 Solutions.pdf"),
      passage("UNSURE", "misc", "scan.pdf"),
    ]);

    expect(block).toMatch(/^SUPERVISOR ONLY/);
    expect(block).toContain("[A2 Solutions.pdf · Solution]");
    expect(block).toContain("fact(3) = 6");
    expect(block).toContain("[scan.pdf · Unclassified]");
  });

  it("returns an empty string for no passages", () => {
    expect(buildSupervisorMaterialBlock([])).toBe("");
  });

  it("stops at the character budget", () => {
    const big = (n) => passage("SOLUTION", "x".repeat(2_500), `S${n}.pdf`);

    const block = buildSupervisorMaterialBlock([big(1), big(2), big(3)]);

    expect(block).not.toContain("S3.pdf");
  });
});

describe("buildPassageQuery", () => {
  const activity = {
    config: { question: "What does the course's recursive factorial push?" },
    instructionsMd: "Instructions",
  };

  it("uses the topic name for Teach me", () => {
    expect(
      buildPassageQuery({ mode: "teach", activity, topicName: "Recursion", message: "help" }),
    ).toBe("Recursion\nhelp");
  });

  it.each(["guide", "custom"])("uses the activity question for %s", (mode) => {
    expect(buildPassageQuery({ mode, activity, topicName: "Recursion", message: "help" })).toBe(
      "What does the course's recursive factorial push?\nhelp",
    );
  });

  it("falls back to the instructions when there is no question", () => {
    expect(
      buildPassageQuery({
        mode: "guide",
        activity: { config: {}, instructionsMd: "Read chapter 2" },
        message: "hi",
      }),
    ).toBe("Read chapter 2\nhi");
  });

  it("caps the query at 2,000 characters", () => {
    expect(
      buildPassageQuery({ mode: "teach", activity, topicName: "T", message: "m".repeat(3_000) }),
    ).toHaveLength(2_000);
  });
});
