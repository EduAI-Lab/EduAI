import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { AccessibilitySettingsTab } from "~/components/settings/accessibility-settings-tab";

const setAssistive = vi.fn();
const setMotionReduced = vi.fn();
const setDensity = vi.fn();
const setNextTheme = vi.fn();

vi.mock("~/components/assistive/assistive-ui-provider", () => ({
  useAssistiveUi: () => ({
    assistive: false,
    setAssistive,
  }),
}));

vi.mock("~/components/assistive/ui-preferences-provider", () => ({
  useUiPreferences: () => ({
    motionReduced: false,
    density: "comfortable",
    setMotionReduced,
    setDensity,
  }),
}));

// Theme is owned by next-themes (re-exported from @eduai/ui); mock only useTheme.
vi.mock("@eduai/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@eduai/ui")>();
  return {
    ...actual,
    useTheme: () => ({ theme: "system", setTheme: setNextTheme }),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AccessibilitySettingsTab", () => {
  it("renders de-stigmatized accessibility controls", () => {
    render(<AccessibilitySettingsTab />);

    expect(screen.getByText("Accessibility")).toBeInTheDocument();
    expect(screen.getByLabelText("Assistive Mode")).toBeInTheDocument();
    expect(screen.getByLabelText("Reduce motion")).toBeInTheDocument();
    expect(screen.getByLabelText("Comfortable")).toBeInTheDocument();
    expect(screen.getByLabelText("Compact")).toBeInTheDocument();
    expect(screen.getByLabelText("System")).toBeInTheDocument();
    expect(screen.getByLabelText("Light")).toBeInTheDocument();
    expect(screen.getByLabelText("Dark")).toBeInTheDocument();
    expect(screen.queryByText(/ADHD|disorder|diagnosis/i)).not.toBeInTheDocument();
  });

  it("wires Assistive Mode to the shared provider", () => {
    render(<AccessibilitySettingsTab />);
    fireEvent.click(screen.getByLabelText("Assistive Mode"));
    expect(setAssistive).toHaveBeenCalledWith(true);
  });

  it("wires reduce motion to ui preferences", () => {
    render(<AccessibilitySettingsTab />);
    fireEvent.click(screen.getByLabelText("Reduce motion"));
    expect(setMotionReduced).toHaveBeenCalledWith(true);
  });

  it("applies and persists the chosen accent colour (#2303)", async () => {
    localStorage.setItem("accent", "purple");
    render(<AccessibilitySettingsTab />);
    await waitFor(() => expect(screen.getByLabelText("purple")).toBeChecked());

    fireEvent.click(screen.getByLabelText("green"));
    expect(document.documentElement).toHaveAttribute("data-accent", "green");
    expect(localStorage.getItem("accent")).toBe("green");

    fireEvent.click(screen.getByLabelText("default"));
    expect(document.documentElement).not.toHaveAttribute("data-accent");
    expect(localStorage.getItem("accent")).toBe("default");
  });

  it("shows the saved accent on the first render, with no flash of Default", () => {
    localStorage.setItem("accent", "orange");
    render(<AccessibilitySettingsTab />);
    expect(screen.getByLabelText("orange")).toBeChecked();
  });

  it("still works when site storage is blocked", () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    localStorage.setItem("accent", "orange");
    const get = vi.spyOn(localStorage, "getItem").mockImplementation(blocked);
    const set = vi.spyOn(localStorage, "setItem").mockImplementation(blocked);
    try {
      render(<AccessibilitySettingsTab />);
      expect(screen.getByLabelText("default")).toBeChecked();
      fireEvent.click(screen.getByLabelText("blue"));
      expect(document.documentElement).toHaveAttribute("data-accent", "blue");
    } finally {
      get.mockRestore();
      set.mockRestore();
      document.documentElement.removeAttribute("data-accent");
    }
  });
});
