import { useCallback, useEffect, useRef, useState } from "react";
import { IconCircleCheckFilled, IconRefresh } from "@tabler/icons-react";

import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";
import { BUG_TYPE_LABELS } from "./bug-reports/bug-reports-utils";
import { BUG_REPORT_SCREENSHOT_MAX_CHARS } from "./bug-reports/limits";

export type BugReportType =
  | "UI_DISPLAY"
  | "FEATURE_NOT_WORKING"
  | "PERFORMANCE"
  | "CONTENT_ERROR"
  | "ACCESS_PERMISSION"
  | "OTHER";

export type BugReportSubmitData = {
  description: string;
  bugType: BugReportType | null;
  isAnonymous: boolean;
  consoleLogs?: string | null;
  networkLogs?: string | null;
  screenshot?: string | null;
  pageUrl?: string;
  userAgent?: string;
};

// Labels come from the same map the admin triage table renders, so a reporter
// and a triager read the same words for the same type.
const BUG_TYPE_OPTIONS: { value: BugReportType; label: string }[] = (
  Object.keys(BUG_TYPE_LABELS) as BugReportType[]
).map((value) => ({ value, label: BUG_TYPE_LABELS[value] }));

const MIN_DESC = 10;
const MAX_DESC = 2000;
/** Lets a closing tray or drawer finish animating out before the page is captured. */
export const SCREENSHOT_DELAY_MS = 350;
/** After this long a slow capture stops blocking Submit; the report goes without it. */
export const SCREENSHOT_WAIT_MS = 5000;

const SCREENSHOT_LABEL = "Screenshot of your current window";

type ScreenshotStatus = "idle" | "capturing" | "ready" | "failed" | "too-large";

type BugReportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called on submit. Throw to surface an inline error; resolve to show the sent confirmation. */
  onSubmit: (data: BugReportSubmitData) => Promise<void>;
  /** If provided, the page is captured on open and previewed; the reporter can exclude it. */
  captureScreenshot?: () => Promise<string | null>;
  /** Drops the cached shot, so Retake takes a fresh one and an excluded one isn't kept. */
  clearScreenshot?: () => void;
  /** If provided, the user may explicitly opt in to diagnostic attachments. */
  getCapturedData?: () => { consoleLogs: string; networkLogs: string; screenshot: string | null };
};

export function BugReportDialog({
  open,
  onOpenChange,
  onSubmit,
  captureScreenshot,
  clearScreenshot,
  getCapturedData,
}: BugReportDialogProps) {
  const [description, setDescription] = useState("");
  const [bugType, setBugType] = useState<BugReportType | null>(null);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [descError, setDescError] = useState<string | null>(null);
  const [typeError, setTypeError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [includeScreenshot, setIncludeScreenshot] = useState(true);
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [screenshotStatus, setScreenshotStatus] = useState<ScreenshotStatus>("idle");
  const [submitted, setSubmitted] = useState(false);
  const [captureSlow, setCaptureSlow] = useState(false);
  // Read by the delayed first capture, which must not run once the shot was turned off.
  const includeScreenshotRef = useRef(includeScreenshot);
  includeScreenshotRef.current = includeScreenshot;
  // Bumped to discard a capture that resolves after the shot was dropped.
  const captureIdRef = useRef(0);

  const takeScreenshot = useCallback(async () => {
    if (!captureScreenshot) return;
    const id = ++captureIdRef.current;
    setScreenshot(null);
    setScreenshotStatus("capturing");
    const shot = await captureScreenshot().catch(() => null);
    if (captureIdRef.current !== id) return;
    if (shot && shot.length > BUG_REPORT_SCREENSHOT_MAX_CHARS) {
      setScreenshotStatus("too-large");
      return;
    }
    setScreenshot(shot);
    setScreenshotStatus(shot ? "ready" : "failed");
  }, [captureScreenshot]);

  const dropScreenshot = useCallback(() => {
    captureIdRef.current += 1;
    clearScreenshot?.();
    setScreenshot(null);
    setScreenshotStatus("idle");
  }, [clearScreenshot]);

  const reset = useCallback(() => {
    setDescription("");
    setBugType(null);
    setIsAnonymous(false);
    setDescError(null);
    setTypeError(null);
    setSubmitError(null);
    setIncludeDiagnostics(false);
    setIncludeScreenshot(true);
    setSubmitted(false);
    dropScreenshot();
  }, [dropScreenshot]);

  useEffect(() => {
    if (!open) {
      reset();
      return;
    }
    if (!captureScreenshot) return;
    setScreenshotStatus("capturing");
    const timer = window.setTimeout(() => {
      if (includeScreenshotRef.current) void takeScreenshot();
    }, SCREENSHOT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, captureScreenshot, takeScreenshot, reset]);

  const capturing = includeScreenshot && screenshotStatus === "capturing";

  useEffect(() => {
    setCaptureSlow(false);
    if (!capturing) return;
    const timer = window.setTimeout(() => setCaptureSlow(true), SCREENSHOT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [capturing]);

  const handleClose = () => {
    reset();
    onOpenChange(false);
  };

  const handleScreenshotToggle = (next: boolean) => {
    setIncludeScreenshot(next);
    if (next) void takeScreenshot();
    else dropScreenshot();
  };

  // A screenshot can show the reporter's name or avatar, so going anonymous drops it.
  const handleAnonymousToggle = (next: boolean) => {
    setIsAnonymous(next);
    if (next && includeScreenshot) handleScreenshotToggle(false);
  };

  const handleRetake = () => {
    dropScreenshot();
    void takeScreenshot();
  };

  const validate = (): boolean => {
    let valid = true;
    const trimmed = description.trim();
    if (trimmed.length < MIN_DESC) {
      setDescError(`Please provide at least ${MIN_DESC} characters`);
      valid = false;
    } else if (trimmed.length > MAX_DESC) {
      setDescError(`Description must be ${MAX_DESC} characters or fewer`);
      valid = false;
    } else {
      setDescError(null);
    }
    if (!bugType) {
      setTypeError("Please select a bug type");
      valid = false;
    } else {
      setTypeError(null);
    }
    return valid;
  };

  const handleSubmit = async () => {
    if (!validate()) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const data: BugReportSubmitData = {
        description: description.trim(),
        bugType,
        isAnonymous,
      };
      // Only the shot the reporter saw in the preview is sent, and only if Core will keep it.
      if (includeScreenshot && screenshot && screenshot.length <= BUG_REPORT_SCREENSHOT_MAX_CHARS) {
        data.screenshot = screenshot;
      }
      if (includeDiagnostics && getCapturedData) {
        const captured = getCapturedData();
        data.consoleLogs = captured.consoleLogs;
        data.networkLogs = captured.networkLogs;
        data.pageUrl = window.location.href;
        data.userAgent = navigator.userAgent;
      }
      await onSubmit(data);
      dropScreenshot();
      setSubmitted(true);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Could not submit bug report.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitBlocked = capturing && !captureSlow;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
    >
      {/* Marked so the screenshot skips it and base.css drops the header lift. */}
      <DialogContent
        data-bug-report-chrome=""
        overlayProps={{ "data-bug-report-chrome": "" }}
        className="max-h-[90svh] overflow-y-auto sm:max-w-md"
      >
        {submitted ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <IconCircleCheckFilled
                  className="size-5 shrink-0 text-[var(--color-success-500)]"
                  aria-hidden="true"
                />
                Report sent
              </DialogTitle>
              <DialogDescription role="status">
                Thanks for letting us know. Your bug report was sent to the EduAI team.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" onClick={handleClose}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Report a bug</DialogTitle>
              <DialogDescription>
                Describe the issue you encountered. Check any screenshot before you send it.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="bug-report-type">Bug type</Label>
                <Select
                  value={bugType ?? ""}
                  onValueChange={(value) => {
                    setBugType(value as BugReportType);
                    setTypeError(null);
                  }}
                >
                  <SelectTrigger id="bug-report-type" data-testid="bug-type">
                    <SelectValue placeholder="Select a type" />
                  </SelectTrigger>
                  <SelectContent>
                    {BUG_TYPE_OPTIONS.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-destructive">{typeError ?? " "}</p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="bug-report-description">Description</Label>
                <Textarea
                  id="bug-report-description"
                  data-testid="bug-description"
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setDescError(null);
                  }}
                  placeholder="Steps to reproduce, expected vs actual behavior"
                  className="min-h-[140px] resize-y"
                />
                <div className="flex items-center justify-between">
                  <p className="text-xs text-destructive">{descError ?? " "}</p>
                  <p
                    className={`text-xs ${
                      description.length > 1900
                        ? "text-destructive"
                        : description.length > 1500
                          ? "text-amber-500"
                          : "text-muted-foreground"
                    }`}
                  >
                    {description.length}/{MAX_DESC}
                  </p>
                </div>
              </div>

              {captureScreenshot && (
                <div className="space-y-3 rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <Label htmlFor="bug-report-screenshot" className="font-bold">
                        {SCREENSHOT_LABEL}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Check it for anything private, like an exam or student details, before
                        sending. Turn it off to leave it out.
                      </p>
                    </div>
                    <Switch
                      id="bug-report-screenshot"
                      checked={includeScreenshot}
                      onCheckedChange={handleScreenshotToggle}
                      disabled={isAnonymous}
                      aria-describedby={isAnonymous ? "bug-report-anonymous-hint" : undefined}
                    />
                  </div>
                  {includeScreenshot && (
                    <div className="space-y-2">
                      {screenshotStatus === "ready" && screenshot ? (
                        <img
                          src={screenshot}
                          alt={`${SCREENSHOT_LABEL} (preview)`}
                          data-testid="bug-report-screenshot-preview"
                          className="max-h-56 w-full rounded-md border bg-muted object-contain object-top"
                        />
                      ) : (
                        <p
                          role="status"
                          className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground"
                        >
                          {screenshotStatus === "failed"
                            ? "We couldn't capture a screenshot. Try again, or send the report without one."
                            : screenshotStatus === "too-large"
                              ? "This screenshot is too large to attach. Your report will be sent without it."
                              : captureSlow
                                ? "Still capturing a screenshot… You can send the report without it."
                                : "Capturing a screenshot…"}
                        </p>
                      )}
                      {clearScreenshot && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleRetake}
                          disabled={capturing}
                        >
                          <IconRefresh className="size-4" aria-hidden="true" />
                          Retake
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <Label htmlFor="bug-report-anonymous">Submit anonymously</Label>
                  <p id="bug-report-anonymous-hint" className="text-xs text-muted-foreground">
                    Your name is hidden in admin triage views, and the screenshot is turned off.
                  </p>
                </div>
                <Switch
                  id="bug-report-anonymous"
                  checked={isAnonymous}
                  onCheckedChange={handleAnonymousToggle}
                />
              </div>

              {getCapturedData && (
                <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                  <div>
                    <Label htmlFor="bug-report-diagnostics">Include diagnostics</Label>
                    <p className="text-xs text-muted-foreground">
                      Technical details (recent errors and page info) that help us fix the problem.
                    </p>
                  </div>
                  <Switch
                    id="bug-report-diagnostics"
                    checked={includeDiagnostics}
                    onCheckedChange={setIncludeDiagnostics}
                  />
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                  {submitError}
                </div>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleClose}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={isSubmitting || submitBlocked}
              >
                {isSubmitting ? "Submitting…" : submitBlocked ? "Capturing…" : "Submit report"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
