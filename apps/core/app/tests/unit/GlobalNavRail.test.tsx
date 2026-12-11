import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, Link, RouterProvider } from "react-router";

import { GlobalNavRail, NavLinkProvider, type NavOpenTray } from "@eduai/ui";
import { useCoreNavModel } from "~/components/layout/core-nav-model";
import { PolicyProvider, type PolicyValues } from "~/components/policy/policy-gate";
import type { User } from "~/lib/auth/types";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          data: [{ id: "c1", code: "BIOL 116", name: "Intro Biology", term: "W1", year: 2026 }],
        }),
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/** The shell's wiring of the rail, reduced to the state the rail itself needs. */
function RailHarness({ user, onReportBug }: { user: User; onReportBug: () => void }) {
  const model = useCoreNavModel(user, onReportBug);
  const [collapsed, setCollapsed] = React.useState(false);
  const [openTray, setOpenTray] = React.useState<NavOpenTray | null>(null);
  return (
    <NavLinkProvider LinkComponent={Link}>
      <GlobalNavRail
        model={model}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        iconOnly={collapsed}
        openTray={openTray}
        onOpenTrayChange={setOpenTray}
        onReportBug={model.onReportBug}
      />
    </NavLinkProvider>
  );
}

function renderRail(
  role: string,
  {
    policies = {},
    path = "/dashboard",
    rootData,
  }: {
    policies?: PolicyValues;
    path?: string;
    rootData?: { canUseCourseAssistant?: boolean };
  } = {},
) {
  const user = {
    id: "user-1",
    name: "Test User",
    email: "test@eduai.test",
    role,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as User;
  const onReportBug = vi.fn();
  // A data router so useCoreNavModel's useRouteLoaderData resolves. There is no
  // "root" route, so it falls back to the SSR-seeded policy gate.
  const router = createMemoryRouter(
    [
      {
        // Named "root" so `rootData` stands in for the root loader's flags.
        id: "root",
        path: "*",
        loader: () => rootData ?? null,
        element: (
          <PolicyProvider policies={policies}>
            <RailHarness user={user} onReportBug={onReportBug} />
          </PolicyProvider>
        ),
      },
    ],
    { initialEntries: [path], hydrationData: { loaderData: { root: rootData ?? null } } },
  );
  render(<RouterProvider router={router} />);
  return { onReportBug, rail: screen.getByRole("navigation", { name: "Global" }) };
}

/** Each rail entry's visible label, ignoring the decorative (aria-hidden) avatar initials. */
function railLabels(rail: HTMLElement): string[] {
  return within(rail)
    .getAllByRole("listitem")
    .map((item) => {
      const copy = item.cloneNode(true) as HTMLElement;
      for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
      return copy.textContent?.trim() ?? "";
    });
}

describe("GlobalNavRail — entries", () => {
  it("lists the student's entries in Canvas order, with no Admin entry", () => {
    const { rail } = renderRail("STUDENT");
    // #2105: Course Chat sits in the learner's rail, extensions after it.
    // Extension entries depend on which VITE_*_URL vars the env sets.
    const labels = railLabels(rail).filter((l) => l !== "AI Tutor");
    expect(labels).toEqual(["Account", "Dashboard", "Courses", "Ask AI", "Help", "Report a bug"]);
  });

  it("adds Admin and Admin Chatbot for ADMIN, in order", () => {
    const { rail } = renderRail("ADMIN");
    expect(railLabels(rail)).toEqual([
      "Account",
      "Dashboard",
      "Courses",
      "Admin",
      "Ask AI",
      "Admin Chatbot",
      "Help",
      "Report a bug",
    ]);
  });

  it.each(["INSTRUCTOR", "TA", "UNIT_ADMIN"])("shows no Admin entry for %s", (role) => {
    renderRail(role);
    expect(screen.queryByRole("link", { name: "Admin" })).not.toBeInTheDocument();
  });

  it("marks the current page's link with aria-current", () => {
    renderRail("STUDENT", { path: "/dashboard" });
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  });

  it("puts Course Chat and Course Assistant in an instructor's rail (#2105)", () => {
    renderRail("INSTRUCTOR", { rootData: { canUseCourseAssistant: true } });
    expect(screen.getByRole("link", { name: "Ask AI" })).toHaveAttribute("href", "/chat");
    // #2305: the dashboard tour points at it.
    expect(screen.getByRole("link", { name: "Ask AI" })).toHaveAttribute("data-tour", "ask-ai");
    expect(screen.getByRole("link", { name: "Course Assistant" })).toHaveAttribute(
      "href",
      "/instructor/chat",
    );
  });

  it.each(["ADMIN", "UNIT_ADMIN"])(
    "shows Ask AI for %s too — it's a normal Core page for every role (#2351)",
    (role) => {
      renderRail(role);
      expect(screen.getByRole("link", { name: "Ask AI" })).toHaveAttribute("href", "/chat");
    },
  );

  it("shows the UNIT_ADMIN Invitations entry as a link when unitAdmins.canInvite is on", () => {
    renderRail("UNIT_ADMIN", { policies: { "unitAdmins.canInvite": true } });
    expect(screen.getByRole("link", { name: "Invitations" })).toHaveAttribute(
      "href",
      "/unit-admin/invitations",
    );
  });

  it("greys out the UNIT_ADMIN Invitations entry when the flag is off (#807)", () => {
    renderRail("UNIT_ADMIN", { policies: { "unitAdmins.canInvite": false } });
    const entry = screen.getByRole("link", { name: "Invitations" });
    expect(entry).toHaveAttribute("aria-disabled", "true");
    expect(entry).not.toHaveAttribute("href");
  });
});

describe("GlobalNavRail — trays", () => {
  it("takes Admin straight to User Management instead of opening a tray", () => {
    renderRail("ADMIN", { path: "/dashboard" });
    const admin = screen.getByRole("link", { name: "Admin" });
    expect(admin).toHaveAttribute("href", "/admin/users");
    expect(admin).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("button", { name: "Admin" })).not.toBeInTheDocument();
  });

  it("keeps Admin active on every admin page", () => {
    renderRail("ADMIN", { path: "/admin/logs" });
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("aria-current", "page");
  });

  it("opens a tray focused, and closes it on Escape with focus back on its trigger", async () => {
    // Courses, not Help (#2351) — Help goes straight to Help & guide now, so
    // it no longer opens a tray; Courses still does and serves this generic
    // open/focus/Escape-close behavior just as well.
    renderRail("STUDENT");
    const trigger = screen.getByRole("button", { name: "Courses" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    const tray = await screen.findByRole("dialog", { name: "Courses" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(tray.contains(document.activeElement)).toBe(true));

    fireEvent.keyDown(tray, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Courses" })).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes from its X button", async () => {
    renderRail("STUDENT");
    fireEvent.click(screen.getByRole("button", { name: "Courses" }));
    const tray = await screen.findByRole("dialog", { name: "Courses" });
    fireEvent.click(within(tray).getByRole("button", { name: "Close Courses menu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("lists the user's courses plus All courses in the Courses tray", async () => {
    renderRail("STUDENT");
    fireEvent.click(screen.getByRole("button", { name: "Courses" }));
    const tray = await screen.findByRole("dialog", { name: "Courses" });

    const course = await within(tray).findByRole("link", { name: /BIOL 116/ });
    expect(course).toHaveAttribute("href", "/courses/c1");
    expect(course).toHaveTextContent("Intro Biology · 2026-27W1");
    expect(within(tray).getByRole("link", { name: "All courses" })).toHaveAttribute(
      "href",
      "/courses",
    );
  });

  it("sends Help straight to Help & guide, and keeps Report a bug as its own tile (#2351)", () => {
    const { onReportBug } = renderRail("STUDENT");
    const rail = screen.getByRole("navigation", { name: "Global" });

    expect(within(rail).getByRole("link", { name: "Help" })).toHaveAttribute("href", "/help");
    expect(screen.queryByRole("dialog", { name: "Help" })).not.toBeInTheDocument();

    fireEvent.click(within(rail).getByRole("button", { name: "Report a bug" }));
    expect(onReportBug).toHaveBeenCalledOnce();
  });

  it("shows the user, settings, theme, and logout in the Account tray; Admin badge for admins only", async () => {
    renderRail("ADMIN");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const tray = await screen.findByRole("dialog", { name: "Account" });

    expect(within(tray).getByText("Test User")).toBeInTheDocument();
    expect(within(tray).getByText("test@eduai.test")).toBeInTheDocument();
    expect(within(tray).getByText("Admin")).toBeInTheDocument();
    expect(within(tray).getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/settings",
    );
    expect(within(tray).getByRole("button", { name: /mode$/ })).toBeInTheDocument();
    expect(within(tray).getByRole("button", { name: "Log out" })).toBeInTheDocument();
  });

  it("does not show a role badge for non-admins", async () => {
    renderRail("INSTRUCTOR");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const tray = await screen.findByRole("dialog", { name: "Account" });
    expect(within(tray).queryByText("Instructor")).not.toBeInTheDocument();
  });
});

describe("GlobalNavRail — collapse", () => {
  it("toggles icon-only mode and keeps labels as accessible names", () => {
    const { rail } = renderRail("STUDENT");
    const toggle = screen.getByRole("button", { name: "Collapse navigation" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(toggle);

    expect(rail).toHaveAttribute("data-collapsed", "true");
    expect(screen.getByRole("button", { name: "Expand navigation" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
  });
});
