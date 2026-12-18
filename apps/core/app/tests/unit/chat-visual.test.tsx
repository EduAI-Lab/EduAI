import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatMessage } from "~/components/chat/chat-message";
import {
  chartFromTable,
  copyVisuals,
  parseVisual,
  splitVisuals,
} from "~/components/chat/visuals/visual";
import { chatVisualPrompt } from "~/lib/ai/chat-visual-prompt";

const line = {
  type: "line",
  title: "Position",
  x: "Time (s)",
  y: "Height (m)",
  data: [
    [0, 0],
    [1, 4],
    [4, 2],
  ],
};
const block = (spec: import("~/lib/json-value").JsonObject) =>
  "```eduai-visual\n" + JSON.stringify(spec) + "\n```";
const reply = (content: string) => ({ id: "a", role: "assistant" as const, content });

describe("Core chat visuals (#2251)", () => {
  it("recovers a complete plain table only when a graph was requested", () => {
    const text = "| Day | Rain (mm) |\n| --- | ---: |\n| 1 | 8 |\n| 3 | 0 |";
    const precedingQuestion = "Draw a line graph";
    expect(chartFromTable(precedingQuestion, text)).toMatchObject({
      type: "line",
      data: [
        [1, 8],
        [3, 0],
      ],
    });
    for (const request of [
      "Explain this graph",
      "List the data",
      "Do not draw a graph",
      "Plot this in code",
    ])
      expect(chartFromTable(request, text)).toBeNull();
    for (const malformed of [
      text + "\n| 4 | |",
      text.replace("8", "8 mm"),
      text + "\n" + text,
      "```\n" + text + "\n```",
    ])
      expect(chartFromTable(precedingQuestion, malformed)).toBeNull();
    const { rerender } = render(
      <ChatMessage message={reply(text)} precedingQuestion={precedingQuestion} isStreaming />,
    );
    expect(screen.queryByRole("figure")).toBeNull();
    rerender(<ChatMessage message={reply(text)} precedingQuestion={precedingQuestion} />);
    expect(screen.getByRole("figure")).toBeInTheDocument();
  });
  it("renders both examples from the model instructions", () => {
    const prompt = chatVisualPrompt("Please sketch this");
    const parts = splitVisuals(prompt, false);
    expect(parts.filter((p) => p.kind === "visual")).toHaveLength(2);
    expect(chatVisualPrompt("What is a loop?")).toBe("");
  });
  it("keeps ordinary code examples and user input literal", () => {
    const code = "````md\n" + block(line) + "\n````";
    expect(splitVisuals(code, false)).toEqual([{ kind: "markdown", text: code }]);
    render(<ChatMessage message={{ ...reply(block(line)), role: "user" }} />);
    expect(screen.queryByRole("figure")).toBeNull();
    expect(screen.getByText(/eduai-visual/)).toBeInTheDocument();
  });
  it("defers unfinished JSON and restores the same visual from a saved message", () => {
    const content = "Look here\n" + block(line);
    const { rerender } = render(<ChatMessage message={reply(content.slice(0, -3))} isStreaming />);
    expect(screen.getByRole("status")).toHaveTextContent("Drawing");
    expect(screen.queryByText(/"data"/)).toBeNull();
    rerender(<ChatMessage message={reply(content)} isStreaming />);
    expect(screen.getByRole("slider")).toBeInTheDocument();
    rerender(<ChatMessage message={{ ...reply(""), parts: [{ type: "text", text: content }] }} />);
    const plot = screen.getByRole("slider");
    const dots = plot.querySelectorAll("circle");
    const xs = Array.from(dots, (d) => Number(d.getAttribute("cx")));
    expect((xs[1] - xs[0]) / (xs[2] - xs[0])).toBeCloseTo(0.25);
    expect(plot).toHaveTextContent("Max 4");
    fireEvent.keyDown(plot, { key: "Home" });
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(plot).toHaveAttribute("aria-valuetext", "Time (s) 1 · Height (m) 4");
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    expect(screen.getByRole("table")).toHaveAccessibleName("Position");
    expect(screen.getAllByRole("row")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Chart" }));
    expect(screen.getByRole("slider")).toBeInTheDocument();
    expect(copyVisuals(content)).toBe(
      "Look here\nPosition\nTime (s)\tHeight (m)\n0\t0\n1\t4\n4\t2",
    );
  });
  it("draws signed bars from a shared zero and handles flat scatter data", () => {
    const bars = {
      ...line,
      type: "bar",
      data: [
        ["A", -2],
        ["B", 4],
        ["C", 0],
      ],
    };
    const { container } = render(
      <ChatMessage
        message={reply(
          block(bars) +
            "\n" +
            block({
              ...line,
              type: "scatter",
              data: [
                [2, 1],
                [2, 1],
              ],
            }),
        )}
      />,
    );
    const rects = screen.getByRole("img").querySelectorAll("rect");
    expect(Number(rects[1].getAttribute("width")) * 2).toBeCloseTo(
      Number(rects[3].getAttribute("width")),
    );
    expect(rects[5]).toHaveAttribute("width", "0");
    expect(screen.getByRole("slider").querySelector("polyline")).toBeNull();
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });
  it("escapes labels as text and describes the illustration", () => {
    const spec = {
      type: "drawing",
      title: "Ray",
      description: "A ray travels right.",
      shapes: [
        ["arrow", "blue", 40, 50, 210, 50],
        ["label", 120, 25, "<script>alert(1)</script>"],
      ],
    };
    const { container } = render(<ChatMessage message={reply(block(spec))} />);
    expect(screen.getByRole("img", { name: "Ray" }).querySelector("line")).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(copyVisuals(block(spec))).toBe("Ray\nA ray travels right.");
  });
  it("rejects malformed, oversized or misleading inputs without dropping nearby prose", () => {
    for (const bad of [
      {
        ...line,
        data: [
          [2, 1],
          [1, 4],
        ],
      },
      {
        ...line,
        data: [
          [1, "2"],
          [2, 5],
        ],
      },
      { ...line, data: Array.from({ length: 101 }, () => [1, 2]) },
      {
        ...line,
        type: "bar",
        data: [
          ["A", 1],
          ["A", 2],
        ],
      },
      { ...line, html: "<img>" },
      { type: "drawing", title: "x", description: "x", shapes: [["image", "https://example.org"]] },
    ]) {
      expect(parseVisual(JSON.stringify(bad))).toBeNull();
    }
    expect(parseVisual(" ".repeat(12001) + JSON.stringify(line))).toBeNull();
    const { container } = render(
      <ChatMessage message={reply("Before\n```eduai-visual\n{broken\n```\nAfter")} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("couldn’t be drawn");
    expect(container).toHaveTextContent(/Before.*After/);
    expect(splitVisuals(block(line).slice(0, -3), false)).toEqual([{ kind: "invalid" }]);
  });
});
