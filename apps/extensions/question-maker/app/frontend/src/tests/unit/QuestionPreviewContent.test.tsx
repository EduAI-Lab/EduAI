import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QuestionPreviewContent } from "@/components/questions/QuestionPreviewContent";

afterEach(cleanup);

describe("formatted question preview", () => {
  it("renders paragraphs, emphasis, task lists, code indentation and a structured answer", async () => {
    const content =
      "Explain **this loop**.\n\n1. Trace the values.\n2. State the output.\n\n```python\nfor n in range(2):\n    print(n)\n```";
    const answer =
      "The output is:\n\n```text\n0\n1\n```\n\n### Reasoning\n\n- `range(2)` starts at zero.\n- Each value is printed on its own line.";
    render(
      <QuestionPreviewContent
        questionType="SA"
        questionText={content}
        answer={answer}
        choices={[]}
      />,
    );
    const question = screen.getByRole("region", { name: "Question" });
    const solution = screen.getByRole("region", { name: "Model answer" });
    // The first preview loads the shared Markdown renderer lazily.
    expect(await within(question).findByText("this loop", {}, { timeout: 5000 })).toHaveClass(
      "font-semibold",
    );
    expect(within(question).getByRole("list")).toHaveTextContent("Trace the values.");
    await waitFor(() => expect(question.querySelector("pre")).toHaveTextContent("print(n)"));
    expect(question.querySelector("pre")?.textContent).toContain("    print(n)");
    expect(await within(solution).findByRole("heading", { name: "Reasoning" })).toBeInTheDocument();
    expect(within(solution).getByRole("list")).toHaveTextContent("Each value is printed");
  });

  it("formats MCQ choices while retaining every correct-answer marker", async () => {
    render(
      <QuestionPreviewContent
        questionType="MCQ"
        questionText="Select **all** correct expressions."
        answer=""
        selectAllThatApply
        correctAnswers={["A", "C"]}
        choices={[
          { letter: "A", text: "`1 + 1` is **2**" },
          { letter: "B", text: "`1 + 1` is 3" },
          { letter: "C", text: "`2 + 2` is **4**" },
        ]}
      />,
    );
    const choices = within(screen.getByRole("list", { name: "Answer choices" })).getAllByRole(
      "listitem",
    );
    await waitFor(() => expect(choices[0].querySelector("code")).toHaveTextContent("1 + 1"));
    expect(choices[0]).toHaveTextContent("Correct");
    expect(choices[1]).not.toHaveTextContent("Correct");
    expect(choices[2]).toHaveTextContent("Correct");
  });

  it("does not inject HTML scripts or executable links from model text", async () => {
    const { container } = render(
      <QuestionPreviewContent
        questionType="SA"
        questionText={
          "**Safe text**\n\n<script>window.bad = true</script>\n\n[unsafe](javascript:alert(1))"
        }
        answer="A plain answer."
        choices={[]}
      />,
    );
    expect(await screen.findByText("Safe text")).toHaveClass("font-semibold");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it("typesets display equations in question and answer text", async () => {
    const { container } = render(
      <QuestionPreviewContent
        questionType="SA"
        questionText="Solve:\n\n$$x^2=4$$"
        answer="$$x=\\pm 2$$"
        choices={[]}
      />,
    );
    await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(2), {
      timeout: 5000,
    });
  });
});
