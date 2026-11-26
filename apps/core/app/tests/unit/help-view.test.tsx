/**
 * In-app help guide (#764). The interesting behavior is the role-based topic
 * filter: role-less topics always show, STAFF topics show for
 * ADMIN/UNIT_ADMIN/INSTRUCTOR, and ADMINS topics only for ADMIN/UNIT_ADMIN.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";

const startTour = vi.fn();
vi.mock("@eduai/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@eduai/ui")>()),
  useTour: () => ({ startTour }),
}));

import { HelpView } from "~/components/help/help-view";

function renderHelp(role?: string, extra: { isTA?: boolean } = {}) {
  return render(
    <MemoryRouter>
      <HelpView role={role} {...extra} />
    </MemoryRouter>,
  );
}

describe("HelpView", () => {
  it("shows role-less topics and hides staff/admin topics when no role is given", () => {
    renderHelp(undefined);

    expect(screen.getByRole("heading", { name: "Getting started" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Command palette" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Courses" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Course Chat" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Course materials" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Administration" })).not.toBeInTheDocument();
  });

  it("shows the STAFF-only Course materials topic for an INSTRUCTOR but not Administration", () => {
    renderHelp("INSTRUCTOR");

    expect(screen.getByRole("heading", { name: "Course materials" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Administration" })).not.toBeInTheDocument();
  });

  it("shows both staff and admin topics for ADMIN", () => {
    renderHelp("ADMIN");

    expect(screen.getByRole("heading", { name: "Course materials" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Administration" })).toBeInTheDocument();
  });

  it("hides staff/admin topics for a STUDENT", () => {
    renderHelp("STUDENT");

    expect(screen.queryByRole("heading", { name: "Course materials" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Administration" })).not.toBeInTheDocument();
  });

  it("shows Course materials (but not Administration) for a TA", () => {
    render(
      <MemoryRouter>
        <HelpView role="STUDENT" isTA />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Course materials" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Administration" })).not.toBeInTheDocument();
  });

  it("shows the material status and publishing topics to staff, not students", () => {
    const { unmount } = renderHelp("INSTRUCTOR");
    expect(screen.getByRole("heading", { name: "Material status" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Publishing and visibility" })).toBeInTheDocument();
    unmount();

    renderHelp("STUDENT");
    expect(screen.queryByRole("heading", { name: "Material status" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Publishing and visibility" }),
    ).not.toBeInTheDocument();
  });

  it("shows the chat-scope topic to everyone", () => {
    renderHelp("STUDENT");
    expect(
      screen.getByRole("heading", { name: "Course chat vs. general chat" }),
    ).toBeInTheDocument();
  });

  it("limits AI models and platform policies to platform ADMIN", () => {
    renderHelp("UNIT_ADMIN");
    expect(screen.getByRole("heading", { name: "Administration" })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "AI providers and models" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Platform policies" })).not.toBeInTheDocument();
  });

  it("gives a TA material status but not publishing", () => {
    render(
      <MemoryRouter>
        <HelpView role="STUDENT" isTA />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "Material status" })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Publishing and visibility" }),
    ).not.toBeInTheDocument();
  });

  it("gives a course-level instructor the staff course topics", () => {
    render(
      <MemoryRouter>
        <HelpView role="STUDENT" isCourseInstructor />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "Course materials" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Publishing and visibility" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Administration" })).not.toBeInTheDocument();
  });

  it("renders the jump-link rail with an anchor per visible topic", () => {
    renderHelp("ADMIN");

    const nav = screen.getByRole("navigation", { name: "Guide sections" });
    expect(nav.querySelectorAll("a")).toHaveLength(11);
    expect(screen.getByRole("link", { name: /Administration/ })).toHaveAttribute(
      "href",
      "#administration",
    );
  });

  it("keeps staff-only wording out of the STUDENT guide", () => {
    renderHelp("STUDENT");
    expect(screen.queryByText(/Enrollments/)).toBeNull();
    expect(screen.queryByText(/New chat, History/)).toBeNull();
    expect(screen.queryByText(/Admin goes to the admin pages/)).toBeNull();
    expect(screen.queryByText(/admin chatbot/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Chatbot" })).toBeNull();
    const chatLink = screen
      .getAllByRole("link", { name: "Course Chat" })
      .find((el) => el.getAttribute("href") === "/chat");
    expect(chatLink).toBeDefined();
  });

  it("shows the course menu wording to an INSTRUCTOR and a TA, not the admin nav text", () => {
    const { unmount } = renderHelp("INSTRUCTOR");
    expect(screen.getByText(/Enrollments/)).toBeInTheDocument();
    expect(screen.queryByText(/New chat, History/)).toBeNull();
    unmount();

    renderHelp("STUDENT", { isTA: true });
    expect(screen.getByText(/Enrollments/)).toBeInTheDocument();
  });

  it("shows the admin nav and Admin wording to an ADMIN", () => {
    renderHelp("ADMIN");
    expect(screen.getByText(/New chat, History/)).toBeInTheDocument();
    expect(screen.getByText(/Admin goes to the admin pages/)).toBeInTheDocument();
  });

  it("does not point a UNIT_ADMIN at an Admin tile their navigation bar lacks", () => {
    renderHelp("UNIT_ADMIN");
    expect(screen.getByText(/New chat, History/)).toBeInTheDocument();
    expect(screen.queryByText(/Admin goes to the admin pages/)).toBeNull();
  });

  it("mentions Course Assistant to instructors on the shared navigation bar, not students", () => {
    const { unmount } = renderHelp("INSTRUCTOR");
    expect(screen.getByText(/Course Assistant has its own entry/)).toBeInTheDocument();
    unmount();

    renderHelp("STUDENT");
    expect(screen.queryByText(/Course Assistant has its own entry/)).toBeNull();
  });

  it("replays the dashboard tour from the header button", () => {
    renderHelp("STUDENT");

    fireEvent.click(screen.getByRole("button", { name: /Replay guided tour/ }));
    expect(startTour).toHaveBeenCalledWith("dashboard");
  });

  it("renders nested links inside topic bodies, e.g. the Courses link", () => {
    renderHelp("STUDENT");

    const coursesLinks = screen.getAllByRole("link", { name: "Courses" });
    const bodyLink = coursesLinks.find((el) => el.getAttribute("href") === "/courses");
    expect(bodyLink).toBeDefined();
  });
});
