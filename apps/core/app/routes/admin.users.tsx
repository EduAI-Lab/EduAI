import { Link, useLoaderData, redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

import { UsersAdminView } from "~/components/admin/users-admin-view";
import { CoreAppShell } from "~/components/layout/core-app-shell";
import { useUsers } from "~/hooks/api/use-users";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@eduai/ui";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { notFound } from "~/lib/not-found.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);

  if (!session?.user) {
    return redirect("/auth/login");
  }

  if (session.user.role !== "ADMIN") {
    throw notFound(session.user);
  }

  return {
    user: session.user,
  };
}

export default function UsersPage() {
  const { user } = useLoaderData<typeof loader>();
  const {
    users,
    total,
    stats,
    setQuery,
    isLoading,
    error,
    createUser,
    updateUser,
    deleteUser,
    deleteUsers,
    toggleUserActive,
  } = useUsers();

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
              <BreadcrumbPage>Users</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      }
    >
      <UsersAdminView
        users={users}
        total={total}
        stats={stats}
        onQueryChange={setQuery}
        isLoading={isLoading}
        error={error}
        currentUserId={user.id}
        onCreateUser={createUser}
        onUpdateUser={updateUser}
        onDeleteUser={deleteUser}
        onDeleteUsers={deleteUsers}
        onToggleUserActive={toggleUserActive}
      />
    </CoreAppShell>
  );
}

export { RouteErrorState as ErrorBoundary } from "~/components/shared/route-error-state";
