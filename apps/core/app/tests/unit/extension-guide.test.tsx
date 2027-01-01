/** Protect contextual extension instructions and their accessible structure. */
import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ExtensionGuide } from "~/components/extensions-v1/extension-guide";

it("explains credential handling and displays the relevant steps for each page", () => {
  const { rerender } = render(<ExtensionGuide page="credentials" />);
  expect(screen.getByRole("heading", { name: "Manage backend credentials" })).toBeVisible();
  expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText(/shown only once/)).toBeVisible();
  rerender(<ExtensionGuide page="new" />);
  expect(screen.getByRole("heading", { name: "Register an application" })).toBeVisible();
  rerender(<ExtensionGuide page="unknown" />);
  expect(screen.getByRole("heading", { name: "Manage extensions" })).toBeVisible();
});
