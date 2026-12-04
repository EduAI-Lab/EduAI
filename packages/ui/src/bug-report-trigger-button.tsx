import { IconBug } from "@tabler/icons-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { cn } from "./utils";

/** The header's bug-report icon button across Core, AI Tutor and QM, beside page help (#2020). */
export function BugReportTriggerButton({
  onClick,
  className,
}: {
  onClick: () => void;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label="Report a bug"
          aria-haspopup="dialog"
          data-bug-report-trigger=""
          className={cn(
            "flex size-9 min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            className,
          )}
        >
          <IconBug size={18} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">Report a bug</TooltipContent>
    </Tooltip>
  );
}
