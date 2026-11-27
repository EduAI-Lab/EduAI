import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BugReportDialog } from "../bug-report-dialog";
import { BugReportTriggerButton } from "../bug-report-trigger-button";

const SHOT = "data:image/jpeg;base64,abc";

async function fillRequired() {
  fireEvent.change(screen.getByTestId("bug-description"), {
    target: { value: "Steps to reproduce the issue in detail." },
  });
  fireEvent.click(screen.getByTestId("bug-type"));
  fireEvent.click(await screen.findByText("Other"));
}

function renderWithCapture(overrides: Partial<Parameters<typeof BugReportDialog>[0]> = {}) {
  const mocks = {
    onOpenChange: vi.fn(),
    onSubmit: vi.fn().mockResolvedValue(undefined),
    captureScreenshot: vi.fn().mockResolvedValue(SHOT),
    clearScreenshot: vi.fn(),
    getCapturedData: vi.fn().mockReturnValue({
      consoleLogs: "[]",
      networkLogs: "[]",
      screenshot: "data:image/jpeg;base64,stale",
    }),
  };
  render(<BugReportDialog open {...mocks} {...overrides} />);
  return mocks;
}

describe("BugReportDialog", () => {
  it("does not render dialog content when closed", () => {
    render(<BugReportDialog open={false} onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.queryByText("Report a bug")).not.toBeInTheDocument();
  });

  it("renders the bug type select and description field when open", () => {
    render(<BugReportDialog open={true} onOpenChange={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText("Report a bug")).toBeInTheDocument();
    expect(screen.getByTestId("bug-type")).toBeInTheDocument();
    expect(screen.getByTestId("bug-description")).toBeInTheDocument();
  });

  it("blocks submit and shows validation errors when required fields are missing", async () => {
    const onSubmit = vi.fn();
    render(<BugReportDialog open={true} onOpenChange={vi.fn()} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => {
      expect(screen.getByText("Please select a bug type")).toBeInTheDocument();
      expect(screen.getByText(/at least 10 characters/i)).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits the description, bug type, and anonymity flag, then confirms it was sent", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    render(<BugReportDialog open={true} onOpenChange={onOpenChange} onSubmit={onSubmit} />);

    fireEvent.change(screen.getByTestId("bug-description"), {
      target: { value: "Steps to reproduce the issue in detail." },
    });
    fireEvent.click(screen.getByTestId("bug-type"));
    // Label comes from BUG_TYPE_LABELS, the same map the admin triage table
    // renders, so a reporter and a triager read the same words for a type.
    fireEvent.click(await screen.findByText("Performance"));

    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        description: "Steps to reproduce the issue in detail.",
        bugType: "PERFORMANCE",
        isAnonymous: false,
      });
    });
    expect(await screen.findByText("Report sent")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows a submit failure and keeps the form open", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("Server unavailable"));
    render(<BugReportDialog open={true} onOpenChange={vi.fn()} onSubmit={onSubmit} />);

    await fillRequired();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Server unavailable");
    expect(screen.queryByText("Report sent")).not.toBeInTheDocument();
  });

  it("has the screenshot on and diagnostics off by default", () => {
    renderWithCapture();
    expect(
      screen.getByRole("switch", { name: /screenshot of your current window/i }),
    ).toBeChecked();
    expect(screen.getByRole("switch", { name: /include diagnostics/i })).not.toBeChecked();
    expect(screen.getByText(/recent errors and page info/i)).toBeInTheDocument();
  });

  it("labels the screenshot in bold as the current window and previews the capture", async () => {
    const { captureScreenshot } = renderWithCapture();
    expect(screen.getByText("Screenshot of your current window")).toHaveClass("font-bold");

    const preview = await screen.findByTestId("bug-report-screenshot-preview");
    expect(preview).toHaveAttribute("src", SHOT);
    expect(captureScreenshot).toHaveBeenCalledOnce();
  });

  it("sends the previewed screenshot without diagnostics by default", async () => {
    const { onSubmit, getCapturedData } = renderWithCapture();
    await screen.findByTestId("bug-report-screenshot-preview");
    await fillRequired();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.screenshot).toBe(SHOT);
    expect(payload).not.toHaveProperty("consoleLogs");
    expect(payload).not.toHaveProperty("pageUrl");
    expect(getCapturedData).not.toHaveBeenCalled();
  });

  it("drops an excluded screenshot and leaves it out of the payload", async () => {
    const { onSubmit, clearScreenshot } = renderWithCapture();
    await screen.findByTestId("bug-report-screenshot-preview");

    fireEvent.click(screen.getByRole("switch", { name: /screenshot of your current window/i }));
    expect(clearScreenshot).toHaveBeenCalled();
    expect(screen.queryByTestId("bug-report-screenshot-preview")).not.toBeInTheDocument();

    await fillRequired();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("screenshot");
  });

  it("turns the screenshot off when the report goes anonymous", async () => {
    const { onSubmit, clearScreenshot } = renderWithCapture();
    await screen.findByTestId("bug-report-screenshot-preview");

    fireEvent.click(screen.getByRole("switch", { name: /submit anonymously/i }));
    expect(clearScreenshot).toHaveBeenCalled();
    expect(
      screen.getByRole("switch", { name: /screenshot of your current window/i }),
    ).toHaveAttribute("aria-checked", "false");

    await fillRequired();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.isAnonymous).toBe(true);
    expect(payload).not.toHaveProperty("screenshot");
  });

  it("attaches diagnostics only after the user opts in, never the hook's own screenshot", async () => {
    const { onSubmit } = renderWithCapture();
    await screen.findByTestId("bug-report-screenshot-preview");
    fireEvent.click(screen.getByRole("switch", { name: /screenshot of your current window/i }));
    fireEvent.click(screen.getByRole("switch", { name: /include diagnostics/i }));
    await fillRequired();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const payload = onSubmit.mock.calls[0][0];
    expect(payload).toMatchObject({ consoleLogs: "[]", networkLogs: "[]" });
    expect(payload).not.toHaveProperty("screenshot");
  });

  it("holds Submit until the preview is ready", async () => {
    let finishCapture!: (shot: string) => void;
    const captureScreenshot = vi.fn(
      () => new Promise<string | null>((resolve) => (finishCapture = resolve)),
    );
    renderWithCapture({ captureScreenshot });
    await waitFor(() => expect(captureScreenshot).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /capturing/i })).toBeDisabled();

    finishCapture(SHOT);
    await screen.findByTestId("bug-report-screenshot-preview");
    expect(screen.getByRole("button", { name: /submit report/i })).toBeEnabled();
  });

  it("retakes the screenshot from a fresh capture", async () => {
    const captureScreenshot = vi
      .fn()
      .mockResolvedValueOnce(SHOT)
      .mockResolvedValueOnce("data:image/jpeg;base64,second");
    const { clearScreenshot } = renderWithCapture({ captureScreenshot });
    await screen.findByTestId("bug-report-screenshot-preview");

    fireEvent.click(screen.getByRole("button", { name: /retake/i }));
    expect(clearScreenshot).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("bug-report-screenshot-preview")).toHaveAttribute(
        "src",
        "data:image/jpeg;base64,second",
      ),
    );
  });

  it("says so when the capture fails, and sends no screenshot", async () => {
    const { onSubmit } = renderWithCapture({ captureScreenshot: vi.fn().mockResolvedValue(null) });
    expect(await screen.findByText(/couldn't capture a screenshot/i)).toBeInTheDocument();
    await fillRequired();
    fireEvent.click(screen.getByRole("button", { name: /submit report/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("screenshot");
  });

  it("drops the screenshot when the report is cancelled", async () => {
    const { onOpenChange, clearScreenshot } = renderWithCapture();
    await screen.findByTestId("bug-report-screenshot-preview");
    clearScreenshot.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(clearScreenshot).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("BugReportTriggerButton", () => {
  it("is an icon button named 'Report a bug'", () => {
    const onClick = vi.fn();
    render(<BugReportTriggerButton onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
