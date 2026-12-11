/**
 * Dual AI-service status chips, shared across Core, QuestionMaker, and AI Tutor
 * (issues #764, #1551). Two independent chips — UBC-hosted and Cloud — each
 * reporting its OWN state; neither depends on the other. A chip reads
 * operational / degraded / outage / checking / unknown from its own probe:
 *   - operational — up and healthy.
 *   - degraded    — up but strained (e.g. the UBC vLLM fleet is under heavy
 *                   load, or only some fleet hosts are reachable). Still usable.
 *   - outage      — down / unreachable.
 *   - loading     — first probe in flight ("Checking…").
 *   - unknown     — status could not be determined.
 * Clicking either chip re-checks (optional).
 *
 * Presentational only: each app fetches status from its own endpoint and maps it
 * onto the `cloud` / `ubc` props, so the look and behaviour are identical
 * everywhere while the data source stays app-specific.
 */
import * as React from "react";
import { IconCloud } from "@tabler/icons-react";

import { SHARED_STATE_CLASS, SHARED_STATE_WORD } from "./lib/service-state-display";
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { cn } from "./utils";

export type ServiceState = "operational" | "degraded" | "outage" | "loading" | "unknown";

/** States where the service is up and usable (chip renders in the active/foreground style). */
const ACTIVE_STATES: ReadonlySet<ServiceState> = new Set<ServiceState>(["operational", "degraded"]);

/** True when the service is up and usable (operational or degraded). */
export function isServiceActive(state: ServiceState): boolean {
  return ACTIVE_STATES.has(state);
}

export interface ServiceStatus {
  state: ServiceState;
  /** Tooltip text; a sensible default per state is used when omitted. */
  detail?: string;
}

export interface AIServiceIndicatorsProps {
  cloud: ServiceStatus;
  ubc: ServiceStatus;
  cloudLabel?: string;
  /** Render the Cloud chip. Defaults to true; pass false to hide it (e.g. no cloud key configured). */
  showCloud?: boolean;
  /**
   * When supplied, clicking the UBC chip opens this in a popover instead of
   * calling onRefresh. onRefresh then applies to the cloud chip only; the panel
   * carries its own refresh control. Omit it to keep the original behaviour.
   */
  ubcHistory?: React.ReactNode;
  /** Called when a chip is clicked — wire to a re-check. Omit for static display. */
  onRefresh?: () => void;
  /**
   * Called when the UBC history popover opens or closes. Only meaningful when
   * `ubcHistory` is supplied — the component stays uncontrolled (no `open`
   * prop); this is a notification of the Radix popover's own state change, not
   * a way to drive it.
   */
  onUbcOpenChange?: (open: boolean) => void;
  className?: string;
}

// Shared with the history bars; only `loading`, which a history bucket can
// never be, is added here. See `lib/service-state-display.ts`.
const DOT_CLASS = {
  ...SHARED_STATE_CLASS,
  loading: "bg-amber-400 animate-pulse",
} satisfies Record<ServiceState, string>;

const STATE_WORD = {
  ...SHARED_STATE_WORD,
  loading: "Checking…",
} satisfies Record<ServiceState, string>;

/**
 * `buttonProps` (and `ref`) land on the real <button>, not on the Tooltip root.
 * That matters when a Chip is used as a `PopoverTrigger asChild` child: Radix
 * clones its ref and ARIA props onto this element, and the local `Tooltip` is a
 * context-only provider that renders no DOM and would silently drop them.
 */
function Chip({
  label,
  status,
  active,
  className,
  children,
  ...buttonProps
}: Omit<React.ComponentProps<"button">, "aria-label"> & {
  label: string;
  status: ServiceStatus;
  active: boolean;
}) {
  const tip = status.detail ?? `${label} · ${STATE_WORD[status.state]}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          {...buttonProps}
          aria-label={`${label}: ${STATE_WORD[status.state]}`}
          className={cn(
            "relative inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-card align-middle shadow-sm transition-colors cursor-pointer hover:bg-muted",
            active ? "text-foreground" : "text-muted-foreground",
            className,
          )}
        >
          {children}
          <span
            className={cn(
              "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-1 ring-card",
              DOT_CLASS[status.state],
            )}
            aria-hidden
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tip}</TooltipContent>
    </Tooltip>
  );
}

export function AIServiceIndicators({
  cloud,
  ubc,
  cloudLabel = "Cloud AI",
  showCloud = true,
  ubcHistory,
  onRefresh,
  onUbcOpenChange,
  className,
}: AIServiceIndicatorsProps) {
  const ubcChip = (
    <Chip
      label="UBC-hosted AI"
      status={ubc}
      active={isServiceActive(ubc.state)}
      onClick={ubcHistory ? undefined : onRefresh}
    >
      {/* Reads "AI" (#2356); the accessible name keeps "UBC-hosted AI", which contains it. */}
      <span className="text-sm font-bold leading-none tracking-tight">AI</span>
    </Chip>
  );

  return (
    <div className={cn("inline-flex items-center gap-1.5", className)}>
      {ubcHistory ? (
        <Popover onOpenChange={onUbcOpenChange}>
          <PopoverTrigger asChild>{ubcChip}</PopoverTrigger>
          <PopoverContent align="end" className="w-auto p-3">
            {ubcHistory}
          </PopoverContent>
        </Popover>
      ) : (
        ubcChip
      )}
      {showCloud && (
        <Chip
          label={cloudLabel}
          status={cloud}
          active={isServiceActive(cloud.state)}
          onClick={onRefresh}
        >
          <IconCloud className="size-[18px]" strokeWidth={1.75} />
        </Chip>
      )}
    </div>
  );
}
