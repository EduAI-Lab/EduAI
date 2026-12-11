/**
 * Shared AccessibilitySettings panel — router-agnostic, props-driven.
 *
 * All app-specific behaviour (fetching /api/preferences, reading context
 * providers) is lifted to callback props so the component has zero
 * react-router / server / app-specific hook dependencies.
 */
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Label } from "../ui/label";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group";
import { Switch } from "../ui/switch";

// ── Types ──────────────────────────────────────────────────────────────────

export type UiDensity = "comfortable" | "compact";
export type UiTheme = "system" | "light" | "dark";
import { UI_ACCENT_VALUES, type UiAccent } from "./accent";
export { UI_ACCENT_VALUES, type UiAccent };

export interface AccessibilitySettingsProps {
  // Current values
  theme: UiTheme;
  density: UiDensity;
  motionReduced: boolean;
  /** Assistive mode is an optional feature — omit to hide the toggle. */
  assistive?: boolean;
  /** Accent colour (#2303) — omit to hide the picker. */
  accent?: UiAccent;

  // Callbacks
  onThemeChange: (value: UiTheme) => void;
  onDensityChange: (value: UiDensity) => void;
  onMotionReducedChange: (value: boolean) => void;
  /** Required when `assistive` prop is provided. */
  onAssistiveChange?: (value: boolean) => void;
  /** Required when `accent` prop is provided. */
  onAccentChange?: (value: UiAccent) => void;

  /** Override the card description text. */
  description?: string;
  /** Core settings writes this on the page instead of inside a card. */
  plain?: boolean;
}

// ── Styles ─────────────────────────────────────────────────────────────────

const settingsChoiceClass =
  "settings-choice cursor-pointer flex items-center gap-2 rounded-md border border-border p-3 transition-colors has-[[data-state=checked]]:bg-accent has-[[data-state=checked]]:ring-1 has-[[data-state=checked]]:ring-accent dark:has-[[data-state=checked]]:bg-accent dark:has-[[data-state=checked]]:ring-accent";

const settingsSwitchClass =
  "data-[state=checked]:bg-accent dark:data-[state=unchecked]:border-border dark:data-[state=unchecked]:bg-muted cursor-pointer";

type FieldVariant = "plain" | "card";

const fieldChrome = {
  plain: {
    stack: "",
    switchRow: "flex flex-col gap-2 px-4 py-3.5",
    copy: "space-y-0.5",
    title: "",
    control: "flex flex-wrap items-center gap-3",
    status: "cursor-pointer text-sm font-normal text-muted-foreground",
    choice: "cursor-pointer flex items-center gap-2 text-sm font-normal text-foreground",
    densityGroup: "flex flex-wrap items-center gap-3",
    themeGroup: "flex flex-wrap items-center gap-3",
  },
  card: {
    stack: "space-y-8",
    switchRow: "flex items-start justify-between gap-4",
    copy: "space-y-1",
    title: "text-base",
    control: "flex shrink-0 items-center gap-2",
    status: "text-sm font-normal text-muted-foreground whitespace-nowrap cursor-pointer",
    choice: settingsChoiceClass,
    densityGroup: "grid gap-2 sm:grid-cols-2",
    themeGroup: "grid gap-2 sm:grid-cols-3",
  },
} satisfies Record<FieldVariant, Record<string, string>>;

function AccessibilityFields({
  variant,
  theme,
  density,
  motionReduced,
  assistive,
  accent,
  onThemeChange,
  onDensityChange,
  onMotionReducedChange,
  onAssistiveChange,
  onAccentChange,
}: AccessibilitySettingsProps & { variant: FieldVariant }) {
  const chrome = fieldChrome[variant];
  const radioSection = variant === "plain" ? chrome.switchRow : "space-y-3";
  const rows = (
    <>
      {assistive !== undefined && onAssistiveChange && (
        <div className={chrome.switchRow}>
          <div className={chrome.copy}>
            <Label htmlFor="assistive-mode" className={chrome.title || undefined}>
              Assistive Mode
            </Label>
            <p className="text-sm text-muted-foreground">
              Optional reading and focus enhancements across EduAI.
            </p>
          </div>
          <div className={chrome.control}>
            <Switch
              id="assistive-mode"
              checked={assistive}
              onCheckedChange={(checked) => onAssistiveChange(Boolean(checked))}
              aria-label="Assistive Mode"
              className={settingsSwitchClass}
            />
            <Label htmlFor="assistive-mode" className={chrome.status}>
              {assistive ? "On" : "Off"}
            </Label>
          </div>
        </div>
      )}

      <div className={chrome.switchRow}>
        <div className={chrome.copy}>
          <Label htmlFor="reduce-motion" className={chrome.title || undefined}>
            Reduce motion
          </Label>
          <p className="text-sm text-muted-foreground">Minimize animations and transitions.</p>
        </div>
        <div className={chrome.control}>
          <Switch
            id="reduce-motion"
            checked={motionReduced}
            onCheckedChange={(checked) => onMotionReducedChange(Boolean(checked))}
            aria-label="Reduce motion"
            className={settingsSwitchClass}
          />
          <Label htmlFor="reduce-motion" className={chrome.status}>
            {motionReduced ? "On" : "Off"}
          </Label>
        </div>
      </div>

      <div className={radioSection}>
        <div className={chrome.copy}>
          <Label className={chrome.title || undefined}>Density</Label>
          <p className="text-sm text-muted-foreground">
            Choose a more compact or comfortable layout spacing.
          </p>
        </div>
        <RadioGroup
          value={density}
          onValueChange={(value) => onDensityChange(value as UiDensity)}
          className={chrome.densityGroup}
        >
          <Label htmlFor="density-comfortable" className={chrome.choice}>
            <RadioGroupItem value="comfortable" id="density-comfortable" />
            <span className="font-normal">Comfortable</span>
          </Label>
          <Label htmlFor="density-compact" className={chrome.choice}>
            <RadioGroupItem value="compact" id="density-compact" />
            <span className="font-normal">Compact</span>
          </Label>
        </RadioGroup>
      </div>

      <div className={radioSection}>
        <div className={chrome.copy}>
          <Label className={chrome.title || undefined}>Theme</Label>
          <p className="text-sm text-muted-foreground">
            Match your device or choose light or dark.
          </p>
        </div>
        <RadioGroup
          value={theme}
          onValueChange={(value) => onThemeChange(value as UiTheme)}
          className={chrome.themeGroup}
        >
          <Label htmlFor="theme-system" className={chrome.choice}>
            <RadioGroupItem value="system" id="theme-system" />
            <span className="font-normal">System</span>
          </Label>
          <Label htmlFor="theme-light" className={chrome.choice}>
            <RadioGroupItem value="light" id="theme-light" />
            <span className="font-normal">Light</span>
          </Label>
          <Label htmlFor="theme-dark" className={chrome.choice}>
            <RadioGroupItem value="dark" id="theme-dark" />
            <span className="font-normal">Dark</span>
          </Label>
        </RadioGroup>
      </div>

      {/* Accent colour (#2303) — swatches pick up the base.css [data-accent] tokens */}
      {accent !== undefined && onAccentChange && (
        <div className={radioSection}>
          <div className={chrome.copy}>
            <Label className={chrome.title || undefined}>Accent colour</Label>
            <p className="text-sm text-muted-foreground">
              Choose the colour used for buttons and highlights.
            </p>
          </div>
          <RadioGroup
            value={accent}
            onValueChange={(value) =>
              onAccentChange(UI_ACCENT_VALUES.find((v) => v === value) ?? "default")
            }
            aria-label="Accent colour"
            className={chrome.themeGroup}
          >
            {UI_ACCENT_VALUES.map((value) => (
              <Label key={value} htmlFor={`accent-${value}`} className={chrome.choice}>
                <RadioGroupItem value={value} id={`accent-${value}`} />
                <span
                  aria-hidden
                  data-accent={value}
                  className="size-4 shrink-0 rounded-full bg-primary ring-1 ring-border"
                />
                <span className="font-normal capitalize">{value}</span>
              </Label>
            ))}
          </RadioGroup>
        </div>
      )}
    </>
  );

  if (variant === "card") return <div className={chrome.stack}>{rows}</div>;
  return rows;
}

// ── Component ──────────────────────────────────────────────────────────────

export function AccessibilitySettings({
  theme,
  density,
  motionReduced,
  assistive,
  accent,
  onThemeChange,
  onDensityChange,
  onMotionReducedChange,
  onAssistiveChange,
  onAccentChange,
  description = "Personalize how EduAI looks and feels. These settings are optional for everyone.",
  plain = false,
}: AccessibilitySettingsProps) {
  const fields = (
    <AccessibilityFields
      variant={plain ? "plain" : "card"}
      theme={theme}
      density={density}
      motionReduced={motionReduced}
      assistive={assistive}
      accent={accent}
      onThemeChange={onThemeChange}
      onDensityChange={onDensityChange}
      onMotionReducedChange={onMotionReducedChange}
      onAssistiveChange={onAssistiveChange}
      onAccentChange={onAccentChange}
    />
  );

  if (plain) {
    return (
      <section className="flex flex-col gap-3">
        <div className="space-y-1">
          <h2 className="text-sm font-medium text-foreground">Accessibility</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
          {fields}
        </div>
      </section>
    );
  }

  return (
    <div className="mt-6 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Accessibility</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>{fields}</CardContent>
      </Card>
    </div>
  );
}
