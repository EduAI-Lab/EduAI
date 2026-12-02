import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BugReportsAdminView } from "../bug-reports/bug-reports-admin-view";
import type { AdminBugReportRow } from "../bug-reports/types";

function row(over: Partial<AdminBugReportRow> = {}): AdminBugReportRow {
  return {
    id: "r1",
    description: "Chat does not persist chatId",
    bugType: "FEATURE_NOT_WORKING",
    status: "unhandled",
    isAnonymous: false,
    userId: "u1",
    reporterName: "Alex Patel",
    reporterEmail: "alex@eduai.test",
    createdAt: "2026-05-01T10:00:00.000Z",
    ...over,
  };
}

const ROWS = [
  row(),
  row({
    id: "r2",
    description: "Dropdown renders with no options",
    bugType: "UI_DISPLAY",
    status: "resolved",
    isAnonymous: true,
    reporterName: null,
    reporterEmail: null,
    createdAt: "2026-05-03T10:00:00.000Z",
  }),
];

describe("BugReportsAdminView", () => {
  it("renders every report with the default heading", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);

    expect(screen.getByText("Bug reports")).toBeInTheDocument();
    expect(screen.getByText("Chat does not persist chatId")).toBeInTheDocument();
    expect(screen.getByText("Dropdown renders with no options")).toBeInTheDocument();
  });

  it("leaves the card heading out for a page that has its own header", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} hideHeader />);

    expect(screen.queryByText("Bug reports")).not.toBeInTheDocument();
    expect(screen.getByText("Chat does not persist chatId")).toBeInTheDocument();
  });

  it("shows the count row only once a filter is active", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);
    expect(screen.queryByText(/Showing \d+ of \d+ reports/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "chat" } });
    expect(screen.getByText(/Showing 1 of 2 reports/)).toBeInTheDocument();
  });

  it("filters by free-text search and offers a reset", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "dropdown" } });

    expect(screen.queryByText("Chat does not persist chatId")).not.toBeInTheDocument();
    expect(screen.getByText("Dropdown renders with no options")).toBeInTheDocument();
    expect(screen.getByText(/Showing 1 of 2 reports/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /clear filters/i }));
    expect(screen.getByText("Chat does not persist chatId")).toBeInTheDocument();
  });

  it("shows the empty state when filters match nothing", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "zzzz" } });
    expect(screen.getByText(/No reports match your filters/i)).toBeInTheDocument();
  });

  it("hides the Source column unless asked", () => {
    const { rerender } = render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Source/ })).not.toBeInTheDocument();

    rerender(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} showSourceColumn />);
    expect(screen.getByRole("button", { name: /Source/ })).toBeInTheDocument();
  });

  it("makes the Type column sortable", () => {
    // Regression guard: Type was a plain header here while Core and QM sorted it.
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Type/ })).toBeInTheDocument();
  });

  it("renders the notice and loading slots", () => {
    const { rerender } = render(
      <BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} notice="Showing 200 of 512." />,
    );
    expect(screen.getByText("Showing 200 of 512.")).toBeInTheDocument();

    rerender(<BugReportsAdminView reports={[]} onUpdateStatus={vi.fn()} isLoading />);
    expect(screen.getByText("Loading bug reports…")).toBeInTheDocument();
  });

  it("surfaces an error when the status update rejects", async () => {
    const onUpdateStatus = vi.fn().mockRejectedValue(new Error("nope"));
    render(<BugReportsAdminView reports={[row()]} onUpdateStatus={onUpdateStatus} />);

    const trigger = screen.getByLabelText(/Update status for report r1/i);
    fireEvent.keyDown(trigger, { key: "Enter" });
    const option = await screen.findByRole("option", { name: "Resolved" });
    fireEvent.click(option);

    expect(onUpdateStatus).toHaveBeenCalledWith("r1", "resolved");
    expect(await screen.findByText(/Could not update bug report status/i)).toBeInTheDocument();
  });

  it("sorts oldest first from the Sort select", async () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);
    const descriptions = () =>
      screen
        .getAllByText(/Chat does not persist chatId|Dropdown renders with no options/)
        .map((el) => el.textContent);
    expect(descriptions()).toEqual([
      "Dropdown renders with no options",
      "Chat does not persist chatId",
    ]);

    fireEvent.keyDown(screen.getByLabelText("Sort reports"), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Oldest first" }));

    expect(descriptions()).toEqual([
      "Chat does not persist chatId",
      "Dropdown renders with no options",
    ]);
  });

  it("applies the confirmed status to the row on success", async () => {
    const onUpdateStatus = vi.fn().mockResolvedValue(undefined);
    render(<BugReportsAdminView reports={[row()]} onUpdateStatus={onUpdateStatus} />);

    const trigger = screen.getByLabelText(/Update status for report r1/i);
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Resolved" }));

    expect(onUpdateStatus).toHaveBeenCalledWith("r1", "resolved");
    expect(await within(trigger).findByText("Resolved")).toBeInTheDocument();
  });
});

describe("BugReportsAdminView archive (#2210)", () => {
  const ARCHIVED = row({
    id: "r3",
    description: "Old export bug",
    status: "resolved",
    archivedAt: "2026-04-01T00:00:00.000Z",
  });
  const showSection = (name: RegExp) => fireEvent.mouseDown(screen.getByRole("tab", { name }));

  it("has no sections when the owner can't archive and nothing is archived", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} />);
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Archive resolved/ })).not.toBeInTheDocument();
  });

  it("splits archived reports into their own section", () => {
    render(
      <BugReportsAdminView
        reports={[...ROWS, ARCHIVED]}
        onUpdateStatus={vi.fn()}
        onSetArchived={vi.fn()}
      />,
    );
    expect(screen.getByRole("tab", { name: "Active (2)" })).toBeInTheDocument();
    expect(screen.queryByText("Old export bug")).not.toBeInTheDocument();

    showSection(/Archived/);
    expect(screen.getByText("Old export bug")).toBeInTheDocument();
    expect(screen.queryByText("Chat does not persist chatId")).not.toBeInTheDocument();
  });

  it("archives every resolved report into the Archived section", async () => {
    const onArchiveResolved = vi
      .fn()
      .mockResolvedValue({ ids: ["r2"], archivedAt: "2026-11-30T00:00:00.000Z" });
    render(
      <BugReportsAdminView
        reports={ROWS}
        onUpdateStatus={vi.fn()}
        onArchiveResolved={onArchiveResolved}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Archive resolved (1)" }));

    expect(onArchiveResolved).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("tab", { name: "Archived (1)" })).toBeInTheDocument();
    expect(screen.queryByText("Dropdown renders with no options")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive resolved (0)" })).toBeDisabled();

    showSection(/Archived/);
    expect(screen.getByText("Dropdown renders with no options")).toBeInTheDocument();
  });

  it("shows an error and keeps the reports when archiving fails", async () => {
    render(
      <BugReportsAdminView
        reports={ROWS}
        onUpdateStatus={vi.fn()}
        onArchiveResolved={vi.fn().mockRejectedValue(new Error("nope"))}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Archive resolved (1)" }));
    expect(await screen.findByText(/Could not archive resolved reports/)).toBeInTheDocument();
    expect(screen.getByText("Dropdown renders with no options")).toBeInTheDocument();
  });

  it("unarchives a report back into Active", async () => {
    const onSetArchived = vi.fn().mockResolvedValue({ archivedAt: null });
    render(
      <BugReportsAdminView
        reports={[...ROWS, ARCHIVED]}
        onUpdateStatus={vi.fn()}
        onSetArchived={onSetArchived}
      />,
    );
    showSection(/Archived/);
    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));

    expect(onSetArchived).toHaveBeenCalledWith("r3", false);
    expect(await screen.findByText("No archived reports.")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Active (3)" })).toBeInTheDocument();
  });

  it("moves an archived report back to Active when it is reopened", async () => {
    const onUpdateStatus = vi.fn().mockResolvedValue({});
    render(
      <BugReportsAdminView
        reports={[...ROWS, ARCHIVED]}
        onUpdateStatus={onUpdateStatus}
        onSetArchived={vi.fn()}
      />,
    );
    showSection(/Archived/);
    const trigger = screen.getByLabelText(/Update status for report r3/i);
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Unhandled" }));

    expect(onUpdateStatus).toHaveBeenCalledWith("r3", "unhandled");
    expect(await screen.findByText("No archived reports.")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Active (3)" })).toBeInTheDocument();
  });

  it("offers Archive only on resolved active reports", () => {
    render(<BugReportsAdminView reports={ROWS} onUpdateStatus={vi.fn()} onSetArchived={vi.fn()} />);
    // Only r2 is resolved.
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
  });

  it("filters by status and type within a section", async () => {
    render(
      <BugReportsAdminView
        reports={[...ROWS, ARCHIVED]}
        onUpdateStatus={vi.fn()}
        onSetArchived={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByText("All statuses").closest("button")!, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Resolved" }));

    // The archived resolved report stays out of the Active section.
    expect(screen.getByText(/Showing 1 of 2 reports/)).toBeInTheDocument();
    expect(screen.getByText("Dropdown renders with no options")).toBeInTheDocument();
    expect(screen.queryByText("Old export bug")).not.toBeInTheDocument();
  });
});
