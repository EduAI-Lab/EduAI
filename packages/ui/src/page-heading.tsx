import * as React from "react";

import { cn } from "./utils";

export interface PageHeadingProps {
  heading: string;
  subheading?: React.ReactNode;
  /** Merged with the band; add layout classes here without losing the look. */
  className?: string;
  headingClassName?: string;
  /** Tinted panel behind the heading. Turn off for headings that sit on a page-wide surface. */
  banded?: boolean;
  /** The page's main action(s), right-aligned inside the band on the title row. */
  actions?: React.ReactNode;
}

export function PageHeading({
  heading,
  subheading,
  className,
  headingClassName,
  banded = true,
  actions,
}: PageHeadingProps) {
  return (
    // Actions sit inside the band so its edges line up with the content below it.
    // `flex-wrap` plus the title's `basis-64` drops them under the title once the
    // row gets too narrow, instead of letting them overflow.
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-3",
        banded && "rounded-xl bg-muted/50 px-5 py-3",
        // Without actions the band may sit in a flex row beside other content
        // (e.g. a search box) and takes the space left over.
        banded && !actions && "min-w-0 flex-1",
        className,
      )}
    >
      <div className="min-w-0 flex-1 basis-64">
        <h2 className={headingClassName ?? "text-3xl font-bold tracking-tight"}>{heading}</h2>
        <div
          style={{
            width: 40,
            height: 3,
            background: "var(--gold)",
            borderRadius: 2,
            margin: "6px 0 8px",
          }}
        />
        {subheading && <p className="text-muted-foreground">{subheading}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
