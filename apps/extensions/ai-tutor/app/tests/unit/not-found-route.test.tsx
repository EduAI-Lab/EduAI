/**
 * @file The catch-all (`*`) route renders the shared `@eduai/ui` 404 in its
 * in-shell form (its copy and layout are tested in packages/ui), with the way
 * back routed through react-router rather than a full page load.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import {
  ShellBreadcrumbProvider,
  useShellBreadcrumbState,
} from "~/components/layout/ShellBreadcrumbContext";
import NotFoundRoute from "~/routes/not-found";

/** Shows the trail the route published to the shell header. */
function BreadcrumbProbe() {
  return (
    <p data-testid="crumbs">
      {useShellBreadcrumbState()
        .map((i) => i.label)
        .join("|")}
    </p>
  );
}

describe("not-found route", () => {
  it("renders the shared 404 inside the shell with a way back to the dashboard", () => {
    render(
      <MemoryRouter>
        <ShellBreadcrumbProvider>
          <NotFoundRoute />
          <BreadcrumbProbe />
        </ShellBreadcrumbProvider>
      </MemoryRouter>,
    );

    expect(screen.getByText("404 — Page not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go to dashboard/i })).toHaveAttribute(
      "href",
      "/dashboard",
    );
    expect(screen.queryByRole("main")).toBeNull();
  });

  it("publishes a 'Page not found' crumb so the trail does not end at a bare AI Tutor", () => {
    render(
      <MemoryRouter>
        <ShellBreadcrumbProvider>
          <NotFoundRoute />
          <BreadcrumbProbe />
        </ShellBreadcrumbProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("crumbs")).toHaveTextContent(/^Page not found$/);
  });
});
