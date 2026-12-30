/** Admin shell for the extension rehearsal. API operations independently enforce access. */
import { Link, redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@eduai/ui";
import { ExtensionRehearsalAdminView } from "~/components/admin/extension-rehearsal-admin-view";
import { CoreAppShell } from "~/components/layout/core-app-shell";
import { isActiveAdminUser } from "~/lib/api-keys/access.server";
import { getRequestSession } from "~/lib/auth/request-session.server";

/** Require an active admin before rendering the rehearsal or its controls. */
export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) throw redirect("/auth/login");
  if (!(await isActiveAdminUser(session.user.id))) throw new Response("Forbidden", { status: 403 });
  return { user: session.user };
}

export default function ExtensionRehearsal() {
  const { user } = useLoaderData<typeof loader>();
  return (
    <CoreAppShell
      user={user}
      breadcrumbs={
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink asChild>
                <Link to="/dashboard">EduAI</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>Admin</BreadcrumbPage>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>Extension Registration</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      }
    >
      <ExtensionRehearsalAdminView />
    </CoreAppShell>
  );
}

export { RouteErrorState as ErrorBoundary } from "~/components/shared/route-error-state";
