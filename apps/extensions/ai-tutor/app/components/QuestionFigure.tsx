import { IconAlertTriangle } from "@tabler/icons-react";
import { API_BASE } from "~/lib/api";
import { cn } from "~/lib/utils";
import type { ActivityFigureDraft } from "../lib/types";

/** The image an instructor attached to a question (#2295). */
export function QuestionFigure({
  figure,
  className,
}: {
  figure: ActivityFigureDraft;
  className?: string;
}) {
  // A freshly picked image previews from its data URL; a stored one loads from the API.
  const src = figure.dataUrl ?? `${API_BASE}${figure.url ?? ""}`;
  return (
    <figure className={cn("m-0", className)}>
      <img
        src={src}
        alt={figure.alt}
        loading="lazy"
        className="max-h-[28rem] w-auto max-w-full rounded-[var(--radius-md)] border border-border bg-background object-contain"
      />
    </figure>
  );
}

/** Shown to staff when question text cites a figure/table students can't see. */
export function FigureReferenceWarning({
  reference,
  className,
}: {
  reference: string;
  className?: string;
}) {
  return (
    <p
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-warning-500)]/50 bg-[var(--color-warning-500)]/10 px-3 py-2 text-xs text-foreground",
        className,
      )}
    >
      <IconAlertTriangle
        className="mt-0.5 size-3.5 shrink-0 text-[var(--color-warning-500)]"
        aria-hidden="true"
      />
      <span>
        This question mentions &ldquo;{reference}&rdquo; but no figure is attached, so students
        can&rsquo;t see it. Attach the image in the question editor, or rewrite the question so it
        stands on its own.
      </span>
    </p>
  );
}
