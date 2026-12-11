/**
 * Compact UBC-hosted AI status chip for every in-flow AI surface (Add Question,
 * Composer, Upload, Profile, API test bench). Clicking it re-checks. When a question
 * is generating it also shows the Generating/Review phase label. No cloud chip: QM
 * runs on UBC-hosted models (#2275); the header's chip covers cloud when an admin enables it.
 */
import type { AiServiceStatusPair } from "@eduai/ui";
import { Tooltip } from "@/components/ui/tooltip";
import type { QuestionGenerationPhase } from "../../hooks/useEduAIStatus";
import {
  isCampusProvider,
  type AIProvider,
  type CampusProvider,
} from "../../services/apiKeyStorage";

type EduAIStatus = "loading" | "ok" | "error";
type DotState = "online" | "idle" | "error" | "loading";

interface AIServiceIndicatorsProps {
  status: EduAIStatus;
  fleetStatus?: (AiServiceStatusPair & { refresh?: () => void }) | null;
  message?: string;
  provider?: AIProvider | CampusProvider;
  questionGenerationPhase?: QuestionGenerationPhase;
  onRefresh?: () => void;
  className?: string;
}

const DOT_CLASS = {
  online: "bg-emerald-500",
  idle: "bg-muted-foreground/40",
  error: "bg-red-500",
  loading: "bg-amber-400 animate-pulse",
} satisfies Record<DotState, string>;

function Chip({
  label,
  tooltip,
  dot,
  active,
  onClick,
  children,
}: {
  label: string;
  tooltip: string;
  dot: DotState;
  active: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={tooltip} side="bottom">
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className={`relative inline-flex h-6 w-6 items-center justify-center align-middle rounded-md border border-border bg-card shadow-sm transition-colors hover:bg-muted ${
          active ? "text-foreground" : "text-muted-foreground"
        }`}
      >
        {children}
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-card ${DOT_CLASS[dot]}`}
          aria-hidden
        />
      </button>
    </Tooltip>
  );
}

export const AIServiceIndicators = ({
  status,
  fleetStatus,
  message,
  provider,
  questionGenerationPhase,
  onRefresh,
  className,
}: AIServiceIndicatorsProps) => {
  const isOk = status === "ok";
  const ubcOnline = isOk && isCampusProvider(provider);

  const currentFleet = fleetStatus?.stale === false ? fleetStatus.ubc : null;
  const ubcDot: DotState =
    status === "loading" ? "loading" : ubcOnline ? "online" : status === "error" ? "error" : "idle";

  const fleetDot: DotState =
    currentFleet?.state === "operational"
      ? "online"
      : currentFleet?.state === "outage"
        ? "error"
        : currentFleet?.state === "loading"
          ? "loading"
          : "idle";
  const fleetTip =
    currentFleet?.state === "operational"
      ? "UBC-hosted AI · Online"
      : currentFleet?.state === "outage"
        ? "UBC-hosted AI is temporarily unavailable. Try again shortly."
        : "UBC-hosted AI status is not currently confirmed.";

  const ubcTip =
    status === "loading"
      ? "Checking UBC-hosted AI…"
      : ubcOnline
        ? "UBC-hosted AI · Online"
        : status === "error"
          ? message || "AI connection check was unsuccessful. Try again shortly."
          : "UBC-hosted AI · Not in use";

  const phaseLabel =
    questionGenerationPhase === "generating"
      ? "Generating"
      : questionGenerationPhase === "review"
        ? "Review"
        : null;

  return (
    <div className={`inline-flex items-center gap-1 ${className ?? ""}`}>
      <Chip
        label="UBC-hosted AI status"
        tooltip={fleetStatus ? fleetTip : ubcTip}
        dot={fleetStatus ? fleetDot : ubcDot}
        active={fleetStatus ? fleetDot === "online" : ubcOnline}
        onClick={() => {
          fleetStatus?.refresh?.();
          onRefresh?.();
        }}
      >
        {/* Reads "AI" like the shared chip (#2356); the accessible name keeps "UBC-hosted". */}
        <span className="text-[11px] font-bold leading-none tracking-tight">AI</span>
      </Chip>
      {phaseLabel !== null && (
        <span
          className={`ml-1 text-xs font-medium ${
            questionGenerationPhase === "generating" ? "text-amber-700" : "text-primary-text"
          }`}
        >
          {phaseLabel}
        </span>
      )}
    </div>
  );
};

export default AIServiceIndicators;
