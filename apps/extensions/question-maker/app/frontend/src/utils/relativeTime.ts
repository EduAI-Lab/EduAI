/** Shared "N days ago" formatting for QM's dashboards. */

/** Renders an ISO timestamp as "today" / "1 day ago" / "N days ago". */
export function daysAgoLabel(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const days = Math.floor((Date.now() - then) / (24 * 60 * 60 * 1000));
  if (days <= 0) return "today";
  if (days === 1) return "1 day ago";
  return `${days} days ago`;
}
