/**
 * Core wrapper around the shared AccessibilitySettings component.
 *
 * All Core-specific behaviour (context providers, /api/preferences fetch) stays
 * here; the shared component is pure props / callbacks with no app coupling.
 */
import { useAssistiveUi } from "~/components/assistive/assistive-ui-provider";
import { useUiPreferences } from "~/components/assistive/ui-preferences-provider";
import {
  AccessibilitySettings,
  UI_ACCENT_VALUES,
  useTheme,
  type AccessibilityUiAccent,
} from "@eduai/ui";
import { useState } from "react";
import { isBrowser } from "@eduai/ui/runtime-env";
import { DEFAULT_UI_PREFERENCES, type UiTheme } from "~/lib/ui-preferences";

// Read by the no-flash script in root.tsx, which sets <html data-accent> pre-hydration.
// shortcut: device-local like the `theme` key; move to /api/preferences if accent must follow the account (#2303).
const ACCENT_STORAGE_KEY = "accent";

function readStoredAccent(): AccessibilityUiAccent {
  if (!isBrowser()) return "default";
  try {
    const stored = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    return UI_ACCENT_VALUES.find((value) => value === stored) ?? "default";
  } catch {
    return "default";
  }
}

export function AccessibilitySettingsTab() {
  const { assistive, setAssistive } = useAssistiveUi();
  const { motionReduced, density, setMotionReduced, setDensity } = useUiPreferences();
  const { theme: nextTheme, setTheme: setNextTheme } = useTheme();

  // Theme is owned by next-themes (shared `theme` localStorage key carries the
  // choice across Core/AI Tutor/Question Maker). We also mirror it to the
  // account so the preference survives across devices.
  const theme = (nextTheme as UiTheme | undefined) ?? DEFAULT_UI_PREFERENCES.theme;

  // Read on first render so the picker doesn't flash "Default"; storage can be blocked.
  const [accent, setAccent] = useState<AccessibilityUiAccent>(readStoredAccent);

  const handleAccentChange = (value: AccessibilityUiAccent) => {
    setAccent(value);
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, value);
    } catch {
      // Storage blocked: the accent still applies for this page.
    }
    if (value === "default") document.documentElement.removeAttribute("data-accent");
    else document.documentElement.setAttribute("data-accent", value);
  };

  const handleThemeChange = (value: UiTheme) => {
    setNextTheme(value);
    fetch("/api/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ theme: value }),
    }).catch((error) => {
      console.error("Failed to persist theme preference:", error);
    });
  };

  return (
    <AccessibilitySettings
      plain
      theme={theme}
      density={density}
      motionReduced={motionReduced}
      assistive={assistive}
      accent={accent}
      onAccentChange={handleAccentChange}
      onThemeChange={handleThemeChange}
      onDensityChange={setDensity}
      onMotionReducedChange={setMotionReduced}
      onAssistiveChange={(value) => setAssistive(value)}
      description="Personalize how EduAI looks and feels. These settings sync to your account and are optional for everyone."
    />
  );
}
