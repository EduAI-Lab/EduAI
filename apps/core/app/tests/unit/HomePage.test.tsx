import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";

// home.tsx imports its loader's server-only session helper at module scope.
vi.mock("~/lib/auth/request-session.server", () => ({
  getRequestSession: vi.fn(),
}));

import HomePage from "~/routes/home";
import { teamMembers } from "~/config/team";

/**
 * The landing page keeps faculty in its #team section; students live on
 * /team/development and /team/research.
 */
function renderHome() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

describe("HomePage — single-scroll layout", () => {
  it("renders every section of the merged page", () => {
    renderHome();
    expect(screen.getByRole("heading", { name: /What is EduAI\?/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What makes EduAI different" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What we build" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Research at the lab" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Meet our team" })).toBeInTheDocument();
  });

  it("shows faculty inline and links to the two team pages instead of listing students", () => {
    renderHome();
    for (const member of teamMembers) {
      const heading = screen.queryByRole("heading", { name: member.name });
      if (member.role === "professor") expect(heading).toBeInTheDocument();
      else expect(heading).not.toBeInTheDocument();
    }
    const team = within(document.querySelector<HTMLElement>("#team")!);
    expect(team.getByRole("link", { name: /Development team/ })).toHaveAttribute(
      "href",
      "/team/development",
    );
    expect(team.getByRole("link", { name: /Research team/ })).toHaveAttribute(
      "href",
      "/team/research",
    );
  });

  it("pairs a sign-up and a log-in CTA in the hero and the closing band", () => {
    renderHome();
    expect(screen.getAllByRole("link", { name: /Create an account/ })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Log in" }).length).toBeGreaterThanOrEqual(2);
  });

  it("never points a signed-out reader at the auth-gated dashboard", () => {
    renderHome();
    const dashboardLinks = screen
      .getAllByRole("link")
      .filter((el) => el.getAttribute("href") === "/dashboard");
    // The loader redirects anyone with a session, so every reader here is
    // signed out and a /dashboard link would only bounce them through /login.
    expect(dashboardLinks).toHaveLength(0);
  });

  it("carries the anchor targets the header links to", () => {
    const { container } = renderHome();
    expect(container.querySelector("#about")).toBeInTheDocument();
    expect(container.querySelector("#approach")).toBeInTheDocument();
    expect(container.querySelector("#products")).toBeInTheDocument();
    expect(container.querySelector("#research")).toBeInTheDocument();
    expect(container.querySelector("#team")).toBeInTheDocument();
  });
});
