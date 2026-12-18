import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ChatMessage } from "~/components/chat/chat-message";
import { chatVisualPrompt } from "~/lib/ai/chat-visual-prompt";
import { copyVisuals, parseVisual, splitVisuals } from "~/components/chat/visuals/visual";
import { flight, searchSteps, superposition } from "~/components/chat/visuals/lesson-math";
import type { JsonObject } from "~/lib/json-value";

function reply(data: JsonObject) {
  return {
    role: "assistant" as const,
    id: "lesson",
    content: "Check the explanation.\n```eduai-visual\n" + JSON.stringify(data) + "\n```",
  };
}
const launch = { type: "projectile", speed: 20, angle: 45, gravity: 10 };
const search = { type: "binary-search", values: [1, 3, 6, 7, 9, 12, 15], target: 15 };
const button = (name: string) => screen.getByRole("button", { name });
const slider = (name: string) => screen.getByRole("slider", { name });
afterEach(() => vi.unstubAllGlobals());

describe("Interactive chat lessons (#2251)", () => {
  it.each([
    ["Explain binary search", "binary-search"],
    ["Simulate projectile motion", "projectile"],
    ["How does wave interference work?", "waves"],
    ["Animate a transistor", "sequence"],
  ])("accepts the actual model example for %s", (question, type) => {
    const blocks = splitVisuals(chatVisualPrompt(question), false).filter(
      (p) => p.kind === "visual",
    );
    expect(blocks).toMatchObject([{ spec: { type } }]);
  });
  it("leaves other turns alone", () => {
    expect(chatVisualPrompt("How does photosynthesis work?")).toBe("");
    expect(chatVisualPrompt("What is the weather?")).toBe("");
    expect(chatVisualPrompt("Walk me through creating a database step by step")).toBe("");
  });
  it("renders model-named comparison controls and rejects missing or duplicate labels", () => {
    const prompt = chatVisualPrompt("Make an interactive diagram to compare radii");
    const part = splitVisuals(prompt, false).find((p) => p.kind === "visual");
    if (part?.kind !== "visual" || part.spec.type !== "sequence") throw Error("Missing sequence");
    const data = part.spec;
    render(<ChatMessage message={reply(data)} />);
    fireEvent.click(button("Radius 60"));
    expect(button("Radius 60")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("img")).toHaveAccessibleDescription(/quadruples/);
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.click(button("Reset visual"));
    expect(button("Radius 30")).toHaveAttribute("aria-pressed", "true");
    for (const label of ["radius 30", undefined]) {
      const steps = [data.steps[0], { ...data.steps[1], label }];
      expect(parseVisual(JSON.stringify({ ...data, steps }))).toBeNull();
    }
  });
  it("rejects unsafe and incoherent model inputs", () => {
    for (const input of [
      { ...search, values: [5, 2] },
      { ...search, values: [] },
      { ...search, target: "15" },
      { ...launch, gravity: 0 },
      { ...launch, speed: "30" },
      { ...launch, angle: 90 },
      { ...launch, onPlay: "doSomething()" },
      { type: "waves", cycles: 1.5 },
      { type: "waves", phase: 361 },
      { type: "sequence", title: "x", steps: [{ note: "x", shapes: [["html", "x"]] }] },
    ]) {
      expect(parseVisual(JSON.stringify(input))).toBeNull();
    }
    render(<ChatMessage message={reply({ ...launch, angle: 100 })} />);
    expect(screen.getByText("Check the explanation.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("couldn’t be drawn");
  });
  it("computes launch, apex, landing and complementary ranges", () => {
    expect(flight(20, 45, 10, 0).height).toBe(0);
    expect(flight(20, 45, 10, 0.5).height).toBeCloseTo(10);
    expect(flight(20, 45, 10, 1).distance).toBeCloseTo(40);
    expect(flight(20, 45, 10, 1).height).toBe(0);
    expect(flight(20, 30, 10, 1).range).toBeCloseTo(flight(20, 60, 10, 1).range);
    for (const angle of [1, 45, 89])
      for (const f of [0, 0.1, 0.5, 0.9, 1]) {
        expect(Object.values(flight(100, angle, 0.1, f)).every(Number.isFinite)).toBe(true);
      }
  });
  it("computes interference and allows model-selected exploration without autoplay", () => {
    expect(superposition(2, 0, 0).amplitude).toBe(2);
    expect(superposition(3, 180, 0.4).samples.every((p) => Math.abs(p.sum) < 1e-12)).toBe(true);
    render(<ChatMessage message={reply({ type: "waves", mode: "explore" })} />);
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
    fireEvent.change(slider("Phase difference"), { target: { value: "180" } });
    expect(screen.getByText(/cancel at every point/)).toBeInTheDocument();
  });
  it("computes the indices, handles missing values and terminates on duplicates", () => {
    expect(searchSteps(search.values, 15).map((s) => s.mid)).toEqual([3, 5, 6]);
    expect(searchSteps(search.values, 10).at(-1)?.mid).toBe(-1);
    expect(searchSteps([1, 1, 1], 1)).toHaveLength(1);
    for (let n = 2; n <= 12; n++) {
      const values = Array.from({ length: n }, (_, i) => i * 2);
      for (let t = -1; t <= 2 * n; t++) {
        const steps = searchSteps(values, t);
        expect(steps.at(-1)?.mid).toBe(values.indexOf(t));
        expect(steps.length).toBeLessThanOrEqual(5);
      }
    }
  });
  it("steps, switches target, resets and keeps the original copied explanation", () => {
    const message = reply(search);
    render(<ChatMessage message={message} />);
    fireEvent.click(button("Next step"));
    fireEvent.click(button("Next step"));
    expect(screen.getByText("Found 15 at index 6.")).toBeInTheDocument();
    fireEvent.click(button("Find 7 at index 3"));
    expect(screen.getByText("Found 7 at index 3.")).toBeInTheDocument();
    expect(button("Next step")).toBeDisabled();
    fireEvent.click(button("Reset visual"));
    expect(button("Next step")).toBeEnabled();
    expect(copyVisuals(message.content)).toContain("Find 15 in");
  });
  it("pauses and cancels animation on unmount and restores changed messages cleanly", () => {
    const cancel = vi.fn();
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 42),
    );
    vi.stubGlobal("cancelAnimationFrame", cancel);
    const { rerender, unmount } = render(<ChatMessage message={reply(launch)} />);
    fireEvent.click(button("Play"));
    fireEvent.click(button("Pause"));
    expect(cancel).toHaveBeenCalledWith(42);
    fireEvent.change(slider("Time"), { target: { value: "300" } });
    expect(screen.getByText(/Height 10 m/)).toBeInTheDocument();
    rerender(<ChatMessage message={reply({ ...launch, speed: 40 })} />);
    expect(slider("Time")).toHaveValue("0");
    expect(slider("Speed")).toHaveValue("40");
    fireEvent.click(button("Play"));
    cancel.mockClear();
    unmount();
    expect(cancel).toHaveBeenCalledWith(42);
  });
  it("holds a partial scene until complete and lets the learner navigate custom frames", () => {
    const frame = { note: "Start", shapes: [["ellipse", "teal", 25, 25, 10, 10]] };
    const message = reply({
      type: "sequence",
      title: "Pulse",
      steps: [frame, { ...frame, note: "Finish" }],
    });
    const { rerender } = render(
      <ChatMessage message={{ ...message, content: message.content.slice(0, -4) }} isStreaming />,
    );
    expect(screen.queryByRole("figure")).toBeNull();
    rerender(<ChatMessage message={message} />);
    fireEvent.click(button("Next step"));
    expect(screen.getByRole("img")).toHaveAccessibleDescription("Finish");
    fireEvent.click(button("Previous step"));
    expect(screen.getByRole("img")).toHaveAccessibleDescription("Start");
  });
});
