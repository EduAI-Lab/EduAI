/**
 * @file ModuleHero — the banner atop the student module and lesson views.
 *
 * Composes the shared `@eduai/ui` `HeroShell` — the same solid course-accent
 * surface, white text, `radius-xl`, `p-6`, glow shadow — and its
 * `HERO_GLASS_STYLE` badge treatment, the same shell `CourseHeroCard` uses, so
 * a module reads as the *container* and its lessons (the light `LessonCard`
 * tiles below) as the *children*.
 *
 * What makes it its OWN hero, not a course-hero clone: a ghosted order-number
 * watermark tucked into the bottom-right (the `LessonCard`/`ModuleCard` motif,
 * pulled up to hero scale), and a split meta row — glass stat badges on the
 * left, a progress bar on the right. That combination is unique to the module
 * tier.
 *
 * Each view supplies its own numbers as glass stat badges plus a progress bar
 * (real, derived from each lesson's progress — never fabricated).
 *
 * Data honesty: `order`, `stats`, and `progress` are optional and simply omit
 * their block when not supplied. `order` must be the module's real index among
 * its siblings (1-based) — callers derive it from the ordered module list, NOT
 * from the raw `position` field, which is 1-based from the seed but 0-based via
 * UI create. When it can't be resolved, omit it and the watermark hides.
 */
import { HERO_GLASS_STYLE, HeroShell, type CourseAccentColor } from "@eduai/ui";
import { cn } from "~/lib/utils";
import { titleName } from "~/lib/course-title";

export interface ModuleHeroStat {
  label: string;
  value: number | string;
  /**
   * Accepted for call-site compatibility but no longer honoured — every stat
   * badge shares the hero's white-glass treatment.
   */
  accent?: boolean;
}

export interface ModuleHeroProps {
  /**
   * Real 1-based index among sibling modules — drives the ghost watermark.
   * Derive from the ordered module list, never the raw `position` field (see
   * file header). Omit to hide the watermark.
   */
  order?: number;
  /** The lesson player uses a shorter banner to leave room for the activity and tutor. */
  compact?: boolean;
  /**
   * Authored order label (e.g. "1.1") shown in the eyebrow + watermark instead
   * of the padded numeric `order`. Use for lesson heroes so the number matches
   * the breadcrumb's `splitTitle(title).label` rather than a positional index.
   * Takes precedence over `order` when set.
   */
  orderText?: string;
  title: string;
  description?: string | null;
  /** Course accent — ties the module back to its parent course. */
  accentColor?: CourseAccentColor;
  /** Eyebrow kicker. Defaults to "Module". */
  eyebrow?: string;
  /** Summary counts shown as glass badges. */
  stats?: ModuleHeroStat[];
  /** Overall progress bar (student). Rendered only when total > 0. */
  progress?: { completed: number; total: number; pending?: number } | null;
}

export function ModuleHero({
  order,
  compact = false,
  orderText,
  title,
  description,
  accentColor,
  eyebrow = "Module",
  stats,
  progress,
}: ModuleHeroProps) {
  const accent = (accentColor ?? "var(--primary)") as CourseAccentColor;
  const pct =
    progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;
  const hasProgress = Boolean(progress && progress.total > 0);
  const hasBadges = Boolean(stats?.length);
  // `orderText` (authored, e.g. "1.1") wins; else pad the numeric index.
  const orderLabel =
    orderText ?? (order != null && order > 0 ? String(order).padStart(2, "0") : null);
  const hasOrder = orderLabel != null;
  const progressSummary =
    hasProgress && progress
      ? progress.completed +
        " of " +
        progress.total +
        " activities completed" +
        (progress.pending ? " · " + progress.pending + " awaiting review" : "")
      : null;

  return (
    <HeroShell accentColor={accent} className={compact ? "py-3.5" : undefined}>
      {/* Ghost order watermark — the module-tier signature. */}
      {hasOrder && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute select-none font-black leading-none tabular-nums text-white/10",
            compact ? "-right-3 -bottom-10 text-9xl" : "-right-4 -bottom-12 text-[11rem]",
          )}
        >
          {orderLabel}
        </span>
      )}

      {/* Two columns: identity on the left; badges pinned top-right and the
          progress bar pinned bottom-right (via justify-between). */}
      <div
        className={cn(
          "relative flex",
          compact
            ? "flex-wrap items-center justify-between gap-x-8 gap-y-3"
            : "flex-col gap-6 sm:flex-row sm:items-center sm:justify-between",
        )}
      >
        <div className={cn("flex min-w-0 flex-col", compact && "flex-1 basis-56")}>
          {/* Kicker carries the tier label + order number; the headline is the
              name alone — no "Module 1 — Name" prefix/em dash to repeat it. */}
          <div
            className={cn(
              "mb-1 flex items-baseline gap-x-1.5 text-[11px] font-semibold uppercase tracking-widest opacity-80",
              compact && "flex-wrap gap-y-0.5",
            )}
          >
            <span>{eyebrow}</span>
            {orderLabel && <span className="tabular-nums opacity-90">{orderLabel}</span>}
            {compact && description && (
              <>
                <span aria-hidden="true" className="mx-1 opacity-60">
                  /
                </span>
                <span className="min-w-0 text-xs font-normal tracking-normal normal-case wrap-anywhere">
                  {description}
                </span>
              </>
            )}
          </div>
          <h1
            className={cn(
              "text-xl font-bold leading-snug tracking-tight wrap-anywhere",
              !compact && "mb-2",
            )}
          >
            {titleName(title)}
          </h1>
          {!compact && description && (
            <p className="line-clamp-3 max-w-[560px] whitespace-pre-line text-[13px] leading-relaxed opacity-90">
              {description}
            </p>
          )}
        </div>

        {(hasBadges || hasProgress) && (
          <div
            className={cn(
              "flex flex-col",
              compact ? "w-full min-w-0 max-w-sm gap-1.5" : "shrink-0 gap-4 sm:items-end",
            )}
          >
            {/* Top-right: the stat badges. */}
            {(hasBadges || (compact && hasProgress)) && (
              <div
                className={cn(
                  "flex flex-wrap items-center gap-x-3 gap-y-1",
                  compact ? "justify-between" : "sm:justify-end",
                )}
              >
                {stats?.map((stat) => (
                  <span
                    key={stat.label}
                    className={cn(
                      "rounded-full px-3 text-xs font-medium backdrop-blur-sm",
                      compact ? "py-1" : "py-1.5",
                    )}
                    style={HERO_GLASS_STYLE}
                  >
                    <span className="font-bold tabular-nums">{stat.value}</span> {stat.label}
                  </span>
                ))}
                {compact && progressSummary && (
                  <p className="text-xs text-white/90">{progressSummary}</p>
                )}
              </div>
            )}

            {/* Bottom-right: progress bar. */}
            {hasProgress && progress && (
              <div className={cn("w-full", compact ? "flex items-center gap-2.5" : "sm:w-72")}>
                {!compact && (
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-widest opacity-80">
                    <span>Your progress</span>
                    <span className="tabular-nums">{pct}%</span>
                  </div>
                )}
                <div
                  className={cn("w-full overflow-hidden rounded-full", compact ? "h-1.5" : "h-2")}
                  role={compact ? "progressbar" : undefined}
                  aria-label={compact ? "Lesson progress" : undefined}
                  aria-valuenow={compact ? pct : undefined}
                  style={{ background: "rgba(255,255,255,0.22)" }}
                >
                  <div
                    className="h-full rounded-full bg-white transition-[width] duration-500 ease-out"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                {compact ? (
                  <span
                    aria-hidden="true"
                    className="min-w-[3ch] text-right text-xs font-semibold tabular-nums"
                  >
                    {pct}%
                  </span>
                ) : (
                  <p className="mt-1.5 text-[12px] opacity-80">{progressSummary}</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </HeroShell>
  );
}
