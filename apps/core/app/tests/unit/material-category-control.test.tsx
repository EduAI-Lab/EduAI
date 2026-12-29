/**
 * #1910: the category picker on a staff material row. Instructors pick a
 * category (which confirms it); TAs only see it. A rules' suggestion that no
 * one confirmed yet is marked as suggested.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MaterialCategoryControl } from "~/components/courses/material-category-control";

describe("MaterialCategoryControl", () => {
  it("shows the current category and marks an unconfirmed one as suggested", () => {
    render(
      <MaterialCategoryControl category="QUIZ" confirmed={false} onChange={vi.fn()} canEdit />,
    );

    expect(screen.getByRole("combobox", { name: "Material category" })).toHaveTextContent("Quiz");
    expect(screen.getByText("Suggested")).toBeInTheDocument();
  });

  it("drops the suggested mark once an instructor confirmed the category", () => {
    render(<MaterialCategoryControl category="QUIZ" confirmed onChange={vi.fn()} canEdit />);

    expect(screen.queryByText("Suggested")).not.toBeInTheDocument();
  });

  it("asks for a category when the rules were unsure", () => {
    render(
      <MaterialCategoryControl category="UNSURE" confirmed={false} onChange={vi.fn()} canEdit />,
    );

    expect(screen.getByRole("combobox", { name: "Material category" })).toHaveTextContent(
      "Choose category",
    );
  });

  it("saves the category an instructor picks", async () => {
    const onChange = vi.fn().mockResolvedValue(undefined);
    render(
      <MaterialCategoryControl category="QUIZ" confirmed={false} onChange={onChange} canEdit />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Material category" }));
    fireEvent.click(await screen.findByRole("option", { name: "Lecture notes" }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("LECTURE"));
  });

  it("offers no 'unsure' option to pick", async () => {
    render(
      <MaterialCategoryControl category="QUIZ" confirmed={false} onChange={vi.fn()} canEdit />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Material category" }));
    const options = await screen.findAllByRole("option");

    expect(options.map((option) => option.textContent)).toEqual([
      "Lecture notes",
      "Assignment",
      "Solution",
      "Quiz",
    ]);
  });

  it("says why a save failed", async () => {
    const onChange = vi.fn().mockRejectedValue(new Error("Forbidden"));
    render(
      <MaterialCategoryControl category="QUIZ" confirmed={false} onChange={onChange} canEdit />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Material category" }));
    fireEvent.click(await screen.findByRole("option", { name: "Solution" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not change the category");
  });

  it("is read-only for a TA", () => {
    render(
      <MaterialCategoryControl
        category="ASSIGNMENT"
        confirmed={false}
        onChange={vi.fn()}
        canEdit={false}
      />,
    );

    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("Assignment")).toBeInTheDocument();
    expect(screen.getByText("Suggested")).toBeInTheDocument();
  });

  // Radix Select fires no change when the already-selected item is picked, so a
  // correct suggestion needs its own way to be confirmed.
  it("confirms a correct suggestion with one click", async () => {
    const onChange = vi.fn().mockResolvedValue(undefined);
    render(
      <MaterialCategoryControl category="QUIZ" confirmed={false} onChange={onChange} canEdit />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Confirm Quiz" }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("QUIZ"));
  });

  it("offers no confirm button once confirmed, while unsure, or to a TA", () => {
    const { rerender } = render(
      <MaterialCategoryControl category="QUIZ" confirmed onChange={vi.fn()} canEdit />,
    );
    expect(screen.queryByRole("button", { name: /confirm/i })).not.toBeInTheDocument();
    rerender(
      <MaterialCategoryControl category="UNSURE" confirmed={false} onChange={vi.fn()} canEdit />,
    );
    expect(screen.queryByRole("button", { name: /confirm/i })).not.toBeInTheDocument();
    rerender(
      <MaterialCategoryControl
        category="QUIZ"
        confirmed={false}
        onChange={vi.fn()}
        canEdit={false}
      />,
    );
    expect(screen.queryByRole("button", { name: /confirm/i })).not.toBeInTheDocument();
  });
});
