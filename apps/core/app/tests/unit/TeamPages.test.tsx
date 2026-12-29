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

// Display order: lead, assistant project manager, developers, volunteers.
const DEVELOPMENT = [
  "Ahab Masud Siddiqui",
  "Ariq Muldi",
  "Ribhav Sharma",
  "Stavan Shah",
  "Mohamed Gamal Sakr",
  "Ye Thway Aung",
  "Syed Saad Ali",
  "Abdullah Mohsin Naqvi",
  "Evan Bowness",
  "Al-Ameen Oludare",
  "Ronit Buti",
  "Necmi Kaan Sapoglu",
  "Leila Saparbek",
  "Gwantana Kiboigo",
  "Yibing Wang",
  "Ehsan Babar",
  "Kithe Kisia",
  "Hashir Naimat",
  "Carter Jeffries",
];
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
      "d992517edf22bee0054bf62a1721d0e838a3bcad064d21365934b6a094eb6c80",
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
  it("lists exactly the development team", () => {
    renderPage(developmentRoute.default);
    expect(screen.getByRole("heading", { level: 1, name: "Development team" })).toBeInTheDocument();
    expect(rosterNames()).toEqual(DEVELOPMENT);
    expect(screen.getByRole("link", { name: /Meet the research team/ })).toHaveAttribute(
      "href",
      "/team/research",
    );
  });

  it("filters the roster to one level and back", () => {
    renderPage(developmentRoute.default);
    fireEvent.click(screen.getByRole("radio", { name: "Project Leads" }));
    expect(rosterNames()).toEqual(["Ahab Masud Siddiqui", "Ariq Muldi", "Ribhav Sharma"]);
    fireEvent.click(screen.getByRole("radio", { name: "Assistant Project Managers" }));
    expect(rosterNames()).toEqual(["Stavan Shah", "Mohamed Gamal Sakr"]);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(rosterNames()).toEqual(DEVELOPMENT);
  });

  it("links a dual member's profile to their research page", () => {
    renderPage(developmentRoute.default);
    fireEvent.click(screen.getByRole("button", { name: "View profile: Syed Saad Ali" }));
    expect(
      within(screen.getByRole("dialog")).getByRole("link", { name: "See their research profile" }),
    ).toHaveAttribute("href", "/team/research");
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
