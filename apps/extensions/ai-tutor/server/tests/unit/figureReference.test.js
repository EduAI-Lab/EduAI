import { describe, expect, it } from "vitest";
import { findFigureReference, matchFigureReference } from "@eduai/types";

describe("findFigureReference", () => {
  it.each([
    ["What does the program in Figure 2.1 print when score = 55?", "Figure 2.1"],
    ["Using Fig. 3, name the base case.", "Fig. 3"],
    ["Based on fig 4b, which node is the root?", "fig 4b"],
    ["Look at Table 4 and pick the fastest sort.", "Table 4"],
    ["Trace Listing 2-1 by hand.", "Listing 2-1"],
    ["As covered on Slide 12, what is a loop invariant?", "Slide 12"],
    ["Refer to the diagram above. How many edges are there?", "diagram above"],
    ["Using the table below, compute the average.", "table below"],
    ["Which state comes next in the following diagram?", "following diagram"],
    ["See the figure and identify the bug.", "See the figure"],
    ["As shown on the previous slide, what does sort return?", "on the previous slide"],
    ["What does the accompanying chart suggest?", "accompanying chart"],
  ])("flags %j", (text, expected) => {
    expect(findFigureReference(text)).toBe(expected);
  });

  it.each([
    "What does the program print when score = 55?",
    "Write a function that builds a hash table of word counts.",
    "Explain the sliding window technique.",
    "Draw a diagram of a linked list with three nodes.",
    "What is the time complexity of a graph traversal?",
    "Run Dijkstra on the following graph: A–B (4), B–C (1), A–C (7).",
    "What is stored in the image header of a PNG?",
    "What happens to pixel values in the image after a blur?",
    "A hash table 8 slots wide uses linear probing. Where does key 17 land?",
    "",
  ])("passes self-contained text %j", (text) => {
    expect(findFigureReference(text)).toBeNull();
  });

  it("allows 'the table below' when the table is written inline", () => {
    const text = "Using the table below, which row is sorted?\n| a | b |\n|---|---|\n| 1 | 2 |";
    expect(findFigureReference(text)).toBeNull();
  });

  it("still flags a numbered figure when inline code is present", () => {
    const text = "What does the program in Figure 2.1 print?\n```java\nint x = 1;\n```";
    expect(findFigureReference(text)).toBe("Figure 2.1");
  });

  it.each([
    ["What does the program in Figure 2.1 print?", true],
    ["Refer to the diagram above.", true],
    ["As shown on the previous slide, what does sort return?", true],
    ["See the table 3 results.", true],
    ["Using the table below, compute the average.", false],
    ["What is shown in the image?", false],
    ["What does the accompanying chart suggest?", false],
  ])("grades %j as strong=%s", (text, strong) => {
    expect(matchFigureReference(text)?.strong).toBe(strong);
  });

  it("handles null and undefined", () => {
    expect(findFigureReference(null)).toBeNull();
    expect(findFigureReference(undefined)).toBeNull();
  });
});
