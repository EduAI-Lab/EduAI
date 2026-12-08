import type { ReactNode } from "react";

/** Title outside a single bordered list. Same gap from title to list on every section. */
export function SettingsSection({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="space-y-1">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {description ? <div className="text-sm text-muted-foreground">{description}</div> : null}
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
        {children}
      </div>
    </section>
  );
}

/** Label, then the control directly under it. */
export function SettingsRow({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3.5">
      <div className="space-y-0.5">
        <div className="text-sm font-medium">{label}</div>
        {hint ? <div className="text-sm text-muted-foreground">{hint}</div> : null}
      </div>
      {children}
    </div>
  );
}

/** Full-width text inside the list, such as a status line or a code sample. */
export function SettingsNote({ children }: { children: ReactNode }) {
  return <div className="px-4 py-3.5 text-sm">{children}</div>;
}

/** Action sitting under the fields, on the same side as the labels. */
export function SettingsActions({ children }: { children: ReactNode }) {
  return <div className="px-4 py-3">{children}</div>;
}
