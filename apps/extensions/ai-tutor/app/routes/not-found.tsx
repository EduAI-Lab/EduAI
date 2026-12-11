/** Catch-all route (`*`). Inside the `_app.tsx` layout, so it keeps the shell. */
import { Link } from "react-router";
import { NotFoundState } from "@eduai/ui";

import { NOT_FOUND_CRUMBS } from "~/components/common/RouteErrorState";
import { useShellBreadcrumbs } from "~/components/layout/ShellBreadcrumbContext";

export default function NotFoundRoute() {
  useShellBreadcrumbs(NOT_FOUND_CRUMBS);
  return <NotFoundState LinkComponent={Link} />;
}
