/** Explain the standalone developer workbench on authenticated admin pages. */
import { IconExternalLink, IconCode } from "@tabler/icons-react";

/** Leave the Core router for the separately deployed workbench. No token travels in the URL. */
export function StudioCard() {
  return (
    <section
      id="api-studio"
      aria-labelledby="studio-heading"
      className="flex flex-wrap items-center gap-4 rounded-xl border bg-card p-5 shadow-sm"
    >
      <IconCode className="size-6 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 basis-64">
        <h2 id="studio-heading" className="font-semibold">
          API Studio
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Explore Core, AI Tutor and Question Maker requests with guided examples. Start in the
          sandbox, then select an approved development server for live tests. Live access requires a
          developer grant.
        </p>
      </div>
      <a
        className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
        href="https://edu-dev1.ok.ubc.ca/eduai-api-studio/"
        target="_blank"
        rel="noopener noreferrer"
      >
        Open development API Studio <IconExternalLink className="size-4" aria-hidden />
      </a>
    </section>
  );
}
