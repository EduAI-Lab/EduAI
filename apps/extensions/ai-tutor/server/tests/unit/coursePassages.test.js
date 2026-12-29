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

  it("skips a passage too big for the budget and keeps the smaller ones after it", () => {
    const block = buildTutorMaterialBlock([
      passage("LECTURE", "x".repeat(7_000), "Huge.pdf"),
      passage("LECTURE", "frames are 8 bytes", "Week 3.pdf"),
      passage("ASSIGNMENT", "Q1: write fact(n)", "A2.pdf"),
    ]);

    expect(block).not.toContain("Huge.pdf");
    expect(block).toContain("[Week 3.pdf · Lecture notes]");
    expect(block).toContain("[A2.pdf · Assignment: guide, don't solve]");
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

  // An unclassified file is often just lecture notes, so a draft that covers
  // the same topic must not be rejected for "revealing" it.
  it("gives unclassified files their own header, without the reveal rule", () => {
    const block = buildSupervisorMaterialBlock([
      passage("SOLUTION", "fact(3) = 6", "A2 Solutions.pdf"),
      passage("UNSURE", "misc", "scan.pdf"),
    ]);
    const [solutions, unclassified] = block.split(/\n\n(?=SUPERVISOR ONLY — unclassified)/);

    expect(solutions).toContain("reveals them");
    expect(solutions).toContain("[A2 Solutions.pdf · Solution]");
    expect(solutions).not.toContain("scan.pdf");
    expect(unclassified).toMatch(/^SUPERVISOR ONLY — unclassified/);
    expect(unclassified).toContain("[scan.pdf · Unclassified]");
    expect(unclassified).not.toMatch(/reject[^.]*reveal/i);
  });

  it("uses only the unclassified header when there are no solutions", () => {
    const block = buildSupervisorMaterialBlock([passage("UNSURE", "misc", "scan.pdf")]);

    expect(block).toMatch(/^SUPERVISOR ONLY — unclassified/);
    expect(block).not.toContain("reveals them");
  });

  it("returns an empty string for no passages", () => {
    expect(buildSupervisorMaterialBlock([])).toBe("");
  });

  it("stops at the character budget", () => {
    const big = (n) => passage("SOLUTION", "x".repeat(2_500), `S${n}.pdf`);

    const block = buildSupervisorMaterialBlock([big(1), big(2), big(3)]);

    expect(block).not.toContain("S3.pdf");
  });

  it("shares one budget between solutions and unclassified files", () => {
    const block = buildSupervisorMaterialBlock([
      passage("SOLUTION", "x".repeat(2_500), "S1.pdf"),
      passage("SOLUTION", "x".repeat(2_500), "S2.pdf"),
      passage("UNSURE", "y".repeat(2_500), "U1.pdf"),
    ]);

    expect(block).not.toContain("U1.pdf");
    expect(block.length).toBeLessThanOrEqual(6_000);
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
