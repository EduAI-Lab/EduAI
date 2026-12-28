/** Layout shared by /team/development and /team/research. */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { IconArrowRight } from "@tabler/icons-react";
import { SiteFooter } from "~/components/site-footer";
import { SiteNavigation } from "~/components/site-navigation";

export function TeamPage({
  heading,
  intro,
  otherPage,
  filter,
  children,
}: {
  heading: string;
  intro: string;
  otherPage: { to: string; label: string };
  filter?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background">
      <SiteNavigation />

      <main className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        {/* Not PageHeading: it renders an h2, and this is the page's h1. */}
        <h1 className="text-3xl lg:text-4xl font-bold text-foreground">{heading}</h1>
        <div aria-hidden="true" className="my-3 h-[3px] w-10 rounded-[2px] bg-[var(--gold)]" />
        <p className="mb-4 max-w-3xl text-lg text-muted-foreground">{intro}</p>
        <Link
          to={otherPage.to}
          className="mb-10 inline-flex items-center gap-1.5 font-medium text-primary-text underline underline-offset-4"
        >
          {otherPage.label}
          <IconArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link>

        {filter ? <div className="mb-8">{filter}</div> : null}

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
      </main>

      <SiteFooter />
    </div>
  );
}
