/** Shared, non-dismissible mode marker for the ordinary student layouts in Core and Tutor. */
export function StudentViewNotice({
  courseName,
  exitHref,
}: {
  courseName: string;
  exitHref: string;
}) {
  return (
    <aside
      aria-label="Student preview mode"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 border-b-2 border-amber-600 bg-amber-100 px-4 py-2 text-sm text-amber-950"
    >
      <span>
        <strong>Student view · {courseName}</strong> — You are using the test student. Preview
        activity is temporary.
      </span>
      <a className="font-semibold underline" href={exitHref}>
        Exit preview
      </a>
    </aside>
  );
}
