/** Management workspace for registrars and delegated owners. The page has
 * no execution actions and never accepts or persists an extension token.
 */
import { data, Link, useLoaderData, useNavigate, type LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
} from "@eduai/ui";
import { CoreAppShell } from "~/components/layout/core-app-shell";
import { ExtensionRehearsalAdminView } from "~/components/admin/extension-rehearsal-admin-view";
import { StudioCard } from "~/components/admin/studio-card";
import { ExtensionGuide } from "~/components/extensions-v1/extension-guide";
import { RegistrationEditor } from "~/components/extensions-v1/registration-editor";
import { AssignmentsPanel } from "~/components/extensions-v1/assignments-panel";
import { CredentialsPanel } from "~/components/extensions-v1/credentials-panel";
import { ExtensionReports } from "~/components/extensions-v1/extension-reports";
import { extensionWorkspace } from "~/lib/extensions-v1/workspace.server";

/** Keep management policies and activity out of shared HTTP caches. */
export const headers = () => ({
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
});

/** Reauthorize the active user and the selected registration with each navigation. */
export async function loader({ request }: LoaderFunctionArgs) {
  return data(await extensionWorkspace(request), { headers: headers() });
}

function view(id: string, tab = "registration") {
  return "/extensions?" + new URLSearchParams({ id, tab }).toString();
}

/** Show the scoped queue or a single versioned application with contextual controls. */
export default function Extensions() {
  const { user, registrar, entries, record, tab, reports } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState("");
  const selected = entries.find((e) => e.id === record?.extension_id);
  const matches = entries.filter(
    (entry) =>
      (!status || entry.status === status || entry.candidate === status) &&
      [entry.name, entry.id, entry.owner].some((v) =>
        v.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  const tabs = [
    ["registration", "Registration"],
    ...(registrar
      ? [
          ["credentials", "Credentials"],
          ["assignments", "Role assignments"],
        ]
      : []),
    ["reports", "Activity & API docs"],
  ];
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
              <BreadcrumbLink asChild>
                <Link to="/extensions">Extensions</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            {(selected || tab === "new") && (
              <>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>{selected?.name ?? "New registration"}</BreadcrumbPage>
                </BreadcrumbItem>
              </>
            )}
          </BreadcrumbList>
        </Breadcrumb>
      }
    >
      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 lg:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold tracking-tight">
              {selected?.name ?? (tab === "new" ? "Register an extension" : "Extensions")}
            </h1>
            <p className="mt-1 break-all text-sm text-muted-foreground">
              {selected
                ? selected.id
                : registrar
                  ? "Review registrations and permissions for new integrations. Approval does not issue a key."
                  : "Manage your extension drafts and review access."}
            </p>
          </div>
          {record || tab === "new" ? (
            <Button asChild variant="outline">
              <Link to="/extensions">All extensions</Link>
            </Button>
          ) : (
            registrar && (
              <Button asChild>
                <Link to="/extensions?tab=new">Register extension</Link>
              </Button>
            )
          )}
        </div>
        <ExtensionGuide page={record ? tab : tab === "registration" ? "list" : tab} />
        {!record && !["new", "rehearsal"].includes(tab) && (
          <>
            <div className="rounded-xl border bg-card shadow-sm">
              <div className="flex flex-wrap gap-3 border-b p-4">
                <input
                  type="search"
                  className="min-w-0 flex-1 basis-60 rounded-md border bg-background px-3 py-2 text-sm"
                  aria-label="Search extensions"
                  placeholder="Search by name, ID or owner"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <select
                  className="rounded-md border bg-background px-3 py-2 text-sm"
                  aria-label="Filter by status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {["DRAFT", "PENDING", "ACTIVE", "SUSPENDED", "REJECTED", "REVOKED"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </div>
              <ul className="divide-y">
                {matches.map((entry) => (
                  <li key={entry.id}>
                    <Link
                      className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-muted focus-visible:outline-primary"
                      to={view(entry.id)}
                    >
                      <div className="min-w-0">
                        <strong className="break-words">{entry.name}</strong>
                        <div className="break-all text-xs text-muted-foreground">
                          Owner {entry.owner} · Revision {entry.revision}
                        </div>
                      </div>
                      <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium">
                        {entry.status}
                        {entry.candidate && entry.candidate !== entry.status
                          ? " · " + entry.candidate + " revision"
                          : ""}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {!matches.length && (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  {entries.length
                    ? "No extensions match these filters."
                    : "No registrations yet. Start by registering an extension."}
                </p>
              )}
            </div>
            {registrar && (
              <>
                <StudioCard />
                <Link className="inline-block text-sm underline" to="/extensions?tab=rehearsal">
                  Open registration rehearsal
                </Link>
              </>
            )}
          </>
        )}
        {record && (
          <div className="rounded-xl border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">Registration overview</span>
              <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium">
                {record.status}
              </span>
            </div>
            <p className="mt-2 break-all text-sm text-muted-foreground">
              Owner {record.owner_id} · Version {record.version}
            </p>
          </div>
        )}
        {record && (
          <nav aria-label="Extension sections" className="flex flex-wrap gap-x-5 border-b">
            {tabs.map(([value, label]) => (
              <Link
                key={value}
                to={view(record.extension_id, value)}
                aria-current={value === tab ? "page" : undefined}
                className={
                  value === tab
                    ? "border-b-2 border-primary py-3 text-sm font-semibold"
                    : "py-3 text-sm text-muted-foreground hover:text-foreground"
                }
              >
                {label}
              </Link>
            ))}
          </nav>
        )}
        {record && (
          <p className="text-sm text-muted-foreground">
            {tab === "registration"
              ? "Review the application policy and submit changes for approval."
              : tab === "credentials"
                ? "Manage backend credentials for the approved revision."
                : tab === "assignments"
                  ? "Manage explicit role access for the approved revision."
                  : "Review redacted activity, quota usage and the role-specific documentation preview."}
          </p>
        )}
        {registrar && tab === "rehearsal" && (
          <>
            <Link className="text-sm underline" to="/extensions">
              Back to extensions
            </Link>
            <ExtensionRehearsalAdminView />
          </>
        )}
        {(tab === "new" || (record && tab === "registration")) && (
          <RegistrationEditor
            key={record ? record.extension_id + ":" + record.version : "new"}
            record={record}
            registrar={registrar}
            onSaved={(id) => navigate(view(id))}
          />
        )}
        {registrar && record && tab === "assignments" && (
          <AssignmentsPanel key={record.extension_id} record={record} />
        )}
        {registrar && record && tab === "credentials" && (
          <CredentialsPanel key={record.extension_id} record={record} />
        )}
        {record && tab === "reports" && reports && (
          <ExtensionReports key={record.extension_id} record={record} reports={reports} />
        )}
      </div>
    </CoreAppShell>
  );
}

export { RouteErrorState as ErrorBoundary } from "~/components/shared/route-error-state";
