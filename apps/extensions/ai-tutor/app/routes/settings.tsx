import type { ShouldRevalidateFunctionArgs } from "react-router";
import { SettingsView } from "~/components/settings/settings-view";
import { useShellBreadcrumbs } from "~/components/layout/ShellBreadcrumbContext";
import { requireClientUser } from "~/lib/client-auth";
import type { Route } from "./+types/settings";
import { RouteErrorState } from "~/components/common/RouteErrorState";

export async function clientLoader(_: Route.ClientLoaderArgs) {
  // Any authenticated user may reach Settings — every tab is per-user
  // (Account, Accessibility, Providers). Admin-only AI configuration lives
  // on the `/admin` console.
  await requireClientUser();
  return {};
}

/** Switching tab only changes `?tab=`; it must not re-run the auth check. */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (!formMethod && currentUrl.pathname === nextUrl.pathname) return false;
  return defaultShouldRevalidate;
}

export default function SettingsPage() {
  useShellBreadcrumbs([{ label: "Settings" }]);

  return <SettingsView />;
}

/**
 * A missing record, a malformed id, or a route this role may not open all land
 * on the generic 404 inside the shell — see `RouteErrorState`.
 */
export { RouteErrorState as ErrorBoundary };
