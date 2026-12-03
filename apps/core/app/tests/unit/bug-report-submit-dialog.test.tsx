/**
 * Unit tests for Core's bug-report modal (#1752).
 *
 * Covers: the screenshot toggle (on by default, previewed, droppable) and the
 * "Include diagnostics" toggle (off by default) (#2020), diagnostics reaching the
 * submit hook only after opt-in, the sent confirmation, the submit hook's readable
 * error surfacing in the dialog, the screenshot being dropped when the dialog
 * closes, and no toggles outside the capture provider.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.hoisted(() => ({
  captureScreenshot: vi.fn(),
  getCapturedData: vi.fn(),
  clearScreenshot: vi.fn(),
}));
const submitBugReport = vi.hoisted(() => vi.fn());

vi.mock("@eduai/ui/bug-report-capture", () => ({
  useBugReportCapture: () => capture,
}));
vi.mock("~/hooks/api/use-submit-bug-report", () => ({
  useSubmitBugReport: () => ({ submitBugReport, isSubmitting: false, error: null }),
}));

import { BugReportSubmitDialog } from "~/components/shared/bug-report-submit-dialog";
import { BugReportCaptureProvider } from "~/contexts/bug-report-capture";

/** The dialog has no trigger of its own; this stands in for the Help tray's "Report a bug" entry. */
function ReportBugHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Report a bug
      </button>
      <BugReportSubmitDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function renderDialog() {
  return render(
    <BugReportCaptureProvider>
      <ReportBugHarness />
    </BugReportCaptureProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  capture.captureScreenshot.mockResolvedValue("data:image/jpeg;base64,abc");
  capture.getCapturedData.mockReturnValue({
    consoleLogs: "[]",
    networkLogs: "[]",
    screenshot: "data:image/jpeg;base64,abc",
  });
  submitBugReport.mockResolvedValue({ ok: true });
});

async function openAndFill() {
  renderDialog();
  fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
  fireEvent.change(await screen.findByTestId("bug-description"), {
    target: { value: "Steps to reproduce it" },
  });
  fireEvent.click(screen.getByTestId("bug-type"));
  fireEvent.click(await screen.findByText("Other"));
}

describe("BugReportSubmitDialog", () => {
  it("previews the screenshot by default and leaves diagnostics off", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    const diagnostics = await screen.findByRole("switch", { name: /include diagnostics/i });
    expect(diagnostics).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("switch", { name: /screenshot of your current window/i }),
    ).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByTestId("bug-report-screenshot-preview")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64,abc",
    );
  });

  it("submits the previewed screenshot without diagnostics, then confirms it was sent", async () => {
    await openAndFill();
    await screen.findByTestId("bug-report-screenshot-preview");
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => expect(submitBugReport).toHaveBeenCalled());
    expect(submitBugReport.mock.calls[0][0]).toEqual({
      description: "Steps to reproduce it",
      bugType: "OTHER",
      isAnonymous: false,
      screenshot: "data:image/jpeg;base64,abc",
    });
    expect(await screen.findByText("Report sent")).toBeInTheDocument();
  });

  it("sends no screenshot once the reporter turns it off", async () => {
    await openAndFill();
    await screen.findByTestId("bug-report-screenshot-preview");
    fireEvent.click(screen.getByRole("switch", { name: /screenshot of your current window/i }));
    expect(capture.clearScreenshot).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => expect(submitBugReport).toHaveBeenCalled());
    expect(submitBugReport.mock.calls[0][0]).toEqual({
      description: "Steps to reproduce it",
      bugType: "OTHER",
      isAnonymous: false,
    });
  });

  it("forwards diagnostics after the reporter opts in", async () => {
    await openAndFill();
    await screen.findByTestId("bug-report-screenshot-preview");
    fireEvent.click(screen.getByRole("switch", { name: /include diagnostics/i }));
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => expect(submitBugReport).toHaveBeenCalled());
    expect(submitBugReport.mock.calls[0][0]).toMatchObject({
      consoleLogs: "[]",
      networkLogs: "[]",
      screenshot: "data:image/jpeg;base64,abc",
      pageUrl: window.location.href,
      userAgent: navigator.userAgent,
    });
  });

  it("shows the submit hook's readable reason when the submit fails", async () => {
    const reason = "Some details were invalid. Please check your description and bug type.";
    submitBugReport.mockResolvedValue({ ok: false, error: reason });
    await openAndFill();
    await screen.findByTestId("bug-report-screenshot-preview");
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.queryByText("Report sent")).not.toBeInTheDocument();
  });

  it("offers no screenshot or diagnostics toggle outside the capture provider", async () => {
    render(<ReportBugHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    await screen.findByTestId("bug-description");
    expect(screen.queryByRole("switch", { name: /include diagnostics/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /screenshot/i })).not.toBeInTheDocument();
  });

  it("drops the captured screenshot when the dialog closes", async () => {
    await openAndFill();
    await screen.findByTestId("bug-report-screenshot-preview");
    capture.clearScreenshot.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(capture.clearScreenshot).toHaveBeenCalled();
  });
});
