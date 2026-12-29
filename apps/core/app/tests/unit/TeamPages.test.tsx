// The team pages: who is listed on each, what a research card shows, and that
// both are public. The lists are the confirmed rosters, so a change to either
// page's membership has to be made here on purpose.
import { createHash } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";

vi.mock("~/lib/auth/request-session.server", () => ({ getRequestSession: vi.fn() }));

import routes from "~/routes";
import * as teamIndex from "~/routes/team";
import * as developmentRoute from "~/routes/team.development";
import * as researchRoute from "~/routes/team.research";
import { teamMembers } from "~/config/team";

// Cards in page order, per group. Someone on two terms has a card in each.
const TERMS = {
  "Winter Term 1 September – December 2026": [
    "Ahab Masud Siddiqui",
    "Soumil Chhabra",
    "Al-Ameen Oludare",
    "Evan Bowness",
    "Hashir Naimat",
    "Carter Jeffries",
    "Mathijs Deelen",
  ],
  "Winter Term 2 January – April 2027": ["Soumil Chhabra", "Ariq Muldi", "Ahab Masud Siddiqui"],
  "Summer Term May – August 2026": [
    "Ariq Muldi",
    "Ahab Masud Siddiqui",
    "Ye Thway Aung",
    "Syed Saad Ali",
    "Al-Ameen Oludare",
    "Evan Bowness",
    "Abdullah Mohsin Naqvi",
    "Stavan Shah",
    "Gwantana Kiboigo",
    "Yibing Wang",
    "Ehsan Babar",
  ],
  "Earlier team members": [
    "Ronit Buti",
    "Necmi Kaan Sapoglu",
    "Ribhav Sharma",
    "Leila Saparbek",
    "Mohamed Gamal Sakr",
    "Kithe Kisia",
  ],
};
const RESEARCH = ["Ahab Masud Siddiqui", "Syed Saad Ali", "Stavan Shah", "Ariq Muldi"];

function renderPage(Page: () => React.ReactNode) {
  return render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>,
  );
}

// Card names are the only level-3 headings on a team page's roster.
function rosterNames() {
  return within(screen.getByRole("main"))
    .getAllByRole("heading", { level: 3 })
    .map((h) => h.textContent);
}

describe("team data", () => {
  it("leaves the 4 faculty and 17 original students' records unchanged apart from agreed position changes", () => {
    const rows = teamMembers
      .filter((m) => m.id <= 21)
      .map((m) => [
        m.id,
        m.role,
        m.name,
        m.position,
        m.title,
        m.image,
        m.biography,
        m.contribution,
        m.techStack,
        m.codeSnippet,
      ]);
    expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe(
      "c53ff881e531d7671776a208648e863b48872b70bc86577ca2d8b7e6be7b0855",
    );
  });

  it("has unique ids and names, and no placeholder text", () => {
    expect(new Set(teamMembers.map((m) => m.id)).size).toBe(teamMembers.length);
    expect(new Set(teamMembers.map((m) => m.name)).size).toBe(teamMembers.length);
    expect(JSON.stringify(teamMembers)).not.toMatch(/\bTBD\b|\bTODO\b|lorem ipsum|coming soon/i);
  });

  it("puts every student on a team, with research details exactly when on research", () => {
    for (const member of teamMembers.filter((m) => m.role === "student")) {
      expect(member.teams?.length, member.name).toBeGreaterThan(0);
      expect(Boolean(member.research), member.name).toBe(member.teams?.includes("research"));
      if (member.research) expect(member.research.supervisors.length).toBeGreaterThan(0);
    }
  });

  it("names the confirmed supervisor for the first three researchers", () => {
    for (const name of ["Stavan Shah", "Ahab Masud Siddiqui", "Syed Saad Ali"]) {
      expect(teamMembers.find((m) => m.name === name)?.research?.supervisors).toEqual([
        "Dr. Abdallah Mohamed",
      ]);
    }
  });
});

describe("/team/development", () => {
  it("lists each term's lead first, then its developers, and nobody is dropped", () => {
    renderPage(developmentRoute.default);
    expect(screen.getByRole("heading", { level: 1, name: "Development team" })).toBeInTheDocument();
    const groups = screen.getAllByRole("heading", { level: 2 }).map((h) => [
      h.textContent?.trim(),
      within(h.parentElement!)
        .getAllByRole("heading", { level: 3 })
        .map((n) => n.textContent),
    ]);
    expect(groups).toEqual(Object.entries(TERMS));
    expect(screen.getByRole("link", { name: /Meet the research team/ })).toHaveAttribute(
      "href",
      "/team/research",
    );
  });

  it("gives everyone with a written profile a hover line, and nobody else", () => {
    for (const m of teamMembers.filter((member) => member.role === "student")) {
      expect(Boolean(m.highlight), m.name).toBe(Boolean(m.contribution));
    }
    renderPage(developmentRoute.default);
    expect(screen.getByText(/^Built Assistive Mode/)).toBeInTheDocument();
  });

  it("shows every dated role in a profile and links to the research page", () => {
    renderPage(developmentRoute.default);
    fireEvent.click(
      screen.getAllByRole("button", { name: "View profile: Ahab Masud Siddiqui" })[0],
    );
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Co-Project Manager, September – December 2026")).toBeInTheDocument();
    expect(dialog.getByText("Developer, May – August 2026")).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "See their research profile" })).toHaveAttribute(
      "href",
      "/team/research",
    );
  });

  it("leaves empty sections off a profile that has not been written yet", () => {
    renderPage(developmentRoute.default);
    fireEvent.click(screen.getByRole("button", { name: "View profile: Mathijs Deelen" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Volunteer Developer, September – December 2026")).toBeInTheDocument();
    for (const title of ["Contribution", "Tech stack", "Signature line"]) {
      expect(dialog.queryByText(title)).not.toBeInTheDocument();
    }
  });
});

describe("/team/research", () => {
  it("lists exactly the research team, each with a visible supervisor", () => {
    renderPage(researchRoute.default);
    expect(screen.getByRole("heading", { level: 1, name: "Research team" })).toBeInTheDocument();
    expect(rosterNames()).toEqual(RESEARCH);
    expect(screen.getAllByText(/^Supervised by /)).toHaveLength(RESEARCH.length);
    expect(screen.getByRole("link", { name: /Meet the development team/ })).toHaveAttribute(
      "href",
      "/team/development",
    );
  });

  it("shows both of Saad's programs", () => {
    renderPage(researchRoute.default);
    fireEvent.click(screen.getByRole("button", { name: "View profile: Syed Saad Ali" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Undergraduate Research Award (URA)")).toBeInTheDocument();
    expect(dialog.getByText("Honours")).toBeInTheDocument();
  });

  it("shows a summary but no topic title for a researcher without one", () => {
    renderPage(researchRoute.default);
    fireEvent.click(screen.getByRole("button", { name: "View profile: Ariq Muldi" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Honours")).toBeInTheDocument();
    expect(dialog.getByText("Dr. Abdallah Mohamed")).toBeInTheDocument();
    expect(dialog.queryByText("Research topic")).not.toBeInTheDocument();
    expect(dialog.getByText(/^My honours thesis tests whether/)).toBeInTheDocument();
  });

  it("opens a research profile with topic, program, summary and the cross link", () => {
    renderPage(researchRoute.default);
    fireEvent.click(screen.getByRole("button", { name: "View profile: Stavan Shah" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Supervisory AI")).toBeInTheDocument();
    expect(dialog.getByText("Honours")).toBeInTheDocument();
    expect(dialog.getByText(/Designing multi-agent systems where a second/)).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "See their development profile" })).toHaveAttribute(
      "href",
      "/team/development",
    );
  });
});

describe("team routes", () => {
  it("registers all three paths", () => {
    const paths = routes.map((r) => r.path);
    expect(paths).toEqual(expect.arrayContaining(["/team", "/team/development", "/team/research"]));
  });

  it("redirects /team to the development page", () => {
    const res = teamIndex.loader();
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/team/development");
  });

  // No loader means the session is never read, so signed-in and signed-out
  // visitors get the same page.
  it("does not gate either page on the session", () => {
    expect("loader" in developmentRoute).toBe(false);
    expect("loader" in researchRoute).toBe(false);
  });
});
