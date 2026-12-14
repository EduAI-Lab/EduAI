/**
 * Unit tests for `QuestionTypeSelector` (#1546): card-styled radio group for
 * multiple choice / written response question type selection.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { QuestionTypeSelector } from "@/components/composer/QuestionTypeSelector";

afterEach(() => cleanup());

describe("QuestionTypeSelector", () => {
  it("offers multiple choice and written response only", () => {
    render(<QuestionTypeSelector value="MCQ" onChange={vi.fn()} />);
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByText("Multiple choice")).toBeInTheDocument();
    expect(screen.getByText("Written response")).toBeInTheDocument();
  });

  it("calls onChange with the selected type when a card is clicked", () => {
    const onChange = vi.fn();
    render(<QuestionTypeSelector value="MCQ" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: /Written response/ }));
    expect(onChange).toHaveBeenCalledWith("SA");
  });

  it("disables the group when disabled is set", () => {
    render(<QuestionTypeSelector value="MCQ" onChange={vi.fn()} disabled />);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toBeDisabled();
    }
  });
});
