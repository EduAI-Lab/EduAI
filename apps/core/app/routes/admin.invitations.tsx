import type { JsonValue } from "~/lib/json-value";
import { useEffect, useState } from "react";
import { Link, useLoaderData, redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { IconPlus, IconCopy, IconMailForward, IconBan } from "@tabler/icons-react";

import {
  INVITE_NETWORK_ERROR,
  inviteEmailNotice,
  type InviteNotice,
} from "~/lib/invitations/email-notice";
import { defaultInviteRoleFor, invitableRolesFor } from "~/lib/invitations/schemas";
import { firstFieldError } from "~/lib/form-errors";
import { useDisciplines } from "~/hooks/api/use-disciplines";
import {
  Button,
  Badge,
  Input,
  MultiSelect,
  Label,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  PageHeading,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@eduai/ui";
import { CoreAppShell } from "~/components/layout/core-app-shell";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { notFound } from "~/lib/not-found.server";
import { asPresentText } from "~/lib/json-value";
import { formatDate, useFormatScope, type FormatScope } from "~/lib/hydration-format";

type InviteRole = "ADMIN" | "UNIT_ADMIN" | "INSTRUCTOR" | "STUDENT";

type Invitation = {
  id: string;
  email: string;
  name: string | null;
  // The admin create form only issues InviteRole, but the shared
  // /api/invitations list (ADMIN sees all) can include STUDENT invites a
  // unit admin created via the unitAdmins.canInvite flow.
  role: InviteRole | "STUDENT";
  authorizedUnits: string[];
  status: "PENDING" | "ACCEPTED" | "REVOKED";
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  isExpired: boolean;
};

const ROLE_OPTIONS: { value: InviteRole; label: string }[] = [
  { value: "STUDENT", label: "Student / TA" },
  { value: "INSTRUCTOR", label: "Professor (Instructor)" },
  { value: "UNIT_ADMIN", label: "Unit Administrator" },
  { value: "ADMIN", label: "Administrator" },
];

const ROLE_LABEL = {
  ADMIN: "Administrator",
  UNIT_ADMIN: "Unit Admin",
  INSTRUCTOR: "Instructor",
  STUDENT: "Student",
} satisfies Record<InviteRole | "STUDENT", string>;

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) return redirect("/auth/login");
  if (!["ADMIN", "UNIT_ADMIN"].includes(session.user.role ?? "")) throw notFound(session.user);
  return {
    user: session.user,
    invitableRoles: invitableRolesFor(session.user.role),
  };
}

const formatInviteDate = (s: string, scope: FormatScope) =>
  formatDate(
    s,
    { ...scope, locale: "en-US" },
    {
      year: "numeric",
      month: "short",
      day: "numeric",
    },
  );

function StatusBadge({ invite }: { invite: Invitation }) {
  if (invite.status === "PENDING" && invite.isExpired) {
    return (
      <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200">
        Expired
      </Badge>
    );
  }
  const map = {
    PENDING: "bg-orange-50 text-orange-700 border-orange-200",
    ACCEPTED: "bg-green-50 text-green-700 border-green-200",
    REVOKED: "bg-gray-50 text-gray-700 border-gray-200",
  } satisfies Record<Invitation["status"], string>;
  return (
    <Badge variant="outline" className={map[invite.status]}>
      {invite.status}
    </Badge>
  );
}

/**
 * The body of `POST /api/invitations`. `name` is omitted when the form leaves
 * it blank, and `authorizedUnits` only accompanies a unit-admin invite.
 */
type InviteRequestBody = {
  email: string;
  role: InviteRole | "STUDENT";
  name?: string;
  authorizedUnits?: string[];
};

export default function InvitationsPage() {
  const { user, invitableRoles } = useLoaderData<typeof loader>();
  const { options: departmentOptions } = useDisciplines();
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Invite form
  const defaultRole: InviteRole = defaultInviteRoleFor(user.role) ?? "STUDENT";
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const formatScope = useFormatScope();
  const [role, setRole] = useState<InviteRole>(defaultRole);
  const [selectedUnits, setSelectedUnits] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Banner showing the most recent accept link; a warning when the email didn't go out (#1860)
  const [notice, setNotice] = useState<InviteNotice | null>(null);
  const [copied, setCopied] = useState(false);

  // Invite pending cancellation; drives the confirmation dialog.
  const [cancelTarget, setCancelTarget] = useState<Invitation | null>(null);

  const fetchInvites = async () => {
    const res = await fetch("/api/invitations");
    if (res.ok) setInvites(await res.json());
  };

  useEffect(() => {
    fetchInvites().finally(() => setLoading(false));
  }, []);

  const resetForm = () => {
    setEmail("");
    setName("");
    setRole(defaultRole);
    setSelectedUnits([]);
    setFormError(null);
  };

  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable — link is still visible in the banner */
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    const body: InviteRequestBody = { email, role };
    if (name.trim()) body.name = name.trim();
    if (role === "UNIT_ADMIN") body.authorizedUnits = selectedUnits;

    try {
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(errorMessage(data?.error, res.status, role, data?.fields ?? data?.details));
        return;
      }
      setDialogOpen(false);
      resetForm();
      setNotice(inviteEmailNotice(data.invitation.email, data, "created"));
      await fetchInvites();
    } catch {
      setFormError(INVITE_NETWORK_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async (invite: Invitation) => {
    try {
      const res = await fetch(`/api/invitations/${invite.id}`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({
          message: `Could not resend: ${errorMessage(data?.error, res.status)}`,
          tone: "warning",
        });
        return;
      }
      setNotice(inviteEmailNotice(invite.email, data, "resent"));
      await fetchInvites();
    } catch {
      setNotice({
        message: `Could not resend: ${INVITE_NETWORK_ERROR}`,
        tone: "warning",
      });
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget) return;
    const res = await fetch(`/api/invitations/${cancelTarget.id}`, {
      method: "DELETE",
    });
    if (res.ok) await fetchInvites();
    setCancelTarget(null);
  };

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
              <BreadcrumbPage>Invitations</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      }
    >
      <div className="flex flex-1 flex-col">
        <div className="@container/main flex flex-1 flex-col gap-2">
          <div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
            <div className="px-4 lg:px-6">
              <PageHeading
                heading="Invitations"
                subheading="Invite administrators, unit admins, instructors, and students to the platform"
              />
            </div>

            {notice && (
              <div className="px-4 lg:px-6">
                <div
                  role={notice.tone === "warning" ? "alert" : "status"}
                  className={
                    notice.tone === "warning"
                      ? "rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
                      : "rounded-md border bg-muted/40 p-3 text-sm"
                  }
                >
                  <div className="flex items-center justify-between gap-3">
                    <span>{notice.message}</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          className="text-muted-foreground hover:text-foreground"
                          onClick={() => setNotice(null)}
                          aria-label="Dismiss"
                        >
                          ✕
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>Dismiss</TooltipContent>
                    </Tooltip>
                  </div>
                  {notice.link && (
                    <div className="mt-2 flex items-center gap-2">
                      <code className="flex-1 truncate rounded bg-background px-2 py-1 text-xs">
                        {notice.link}
                      </code>
                      <Button size="sm" variant="outline" onClick={() => copyLink(notice.link!)}>
                        <IconCopy size={14} className="-ms-1" />
                        {copied ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="px-4 lg:px-6">
              <Card>
                <CardHeader className="flex-row flex-wrap items-center justify-between gap-4">
                  <div>
                    <CardTitle>Pending & past invitations</CardTitle>
                    <CardDescription>
                      Resend to issue a fresh link, or cancel to disable a pending invite
                    </CardDescription>
                  </div>
                  <Button
                    onClick={() => {
                      resetForm();
                      setDialogOpen(true);
                    }}
                  >
                    <IconPlus className="-ms-1 opacity-60" size={16} aria-hidden="true" />
                    Invite User
                  </Button>
                </CardHeader>
                <CardContent className="border-t p-0">
                  {loading ? (
                    <p className="px-6 py-4 text-sm text-muted-foreground">Loading…</p>
                  ) : (
                    <div>
                      {/* Fixed columns with wrapping cells keep it inside the card at laptop
                          widths, so there is no horizontal scrollbar. */}
                      <Table className="table-fixed">
                        <colgroup>
                          <col className="w-[28%]" />
                          <col className="w-[14%]" />
                          <col className="w-[12%]" />
                          <col className="w-[12%]" />
                          <col className="w-[12%]" />
                          <col className="w-[22%]" />
                        </colgroup>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="pl-6">Email</TableHead>
                            <TableHead>Role</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Invited</TableHead>
                            <TableHead>Expires</TableHead>
                            <TableHead className="pr-6 text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {invites.length === 0 ? (
                            <TableRow>
                              <TableCell
                                colSpan={6}
                                className="h-24 text-center text-muted-foreground"
                              >
                                No invitations yet.
                              </TableCell>
                            </TableRow>
                          ) : (
                            invites.map((invite) => (
                              <TableRow key={invite.id}>
                                <TableCell className="whitespace-normal break-words pl-6">
                                  <div className="font-medium">{invite.email}</div>
                                  {invite.name && (
                                    <div className="text-sm text-muted-foreground">
                                      {invite.name}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell className="whitespace-normal">
                                  <Badge variant="outline">
                                    {ROLE_LABEL[invite.role] ?? invite.role}
                                  </Badge>
                                  {invite.role === "UNIT_ADMIN" &&
                                    invite.authorizedUnits.length > 0 && (
                                      <div className="mt-1 text-xs text-muted-foreground">
                                        {invite.authorizedUnits.join(", ")}
                                      </div>
                                    )}
                                </TableCell>
                                <TableCell>
                                  <StatusBadge invite={invite} />
                                </TableCell>
                                <TableCell className="text-sm">
                                  {formatInviteDate(invite.createdAt, formatScope)}
                                </TableCell>
                                <TableCell className="text-sm">
                                  {formatInviteDate(invite.expiresAt, formatScope)}
                                </TableCell>
                                <TableCell className="whitespace-normal pr-6 text-right">
                                  {invite.status === "PENDING" && (
                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => handleResend(invite)}
                                      >
                                        <IconMailForward className="h-4 w-4" aria-hidden="true" />
                                        Resend / copy link
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setCancelTarget(invite)}
                                        className="text-destructive hover:text-destructive"
                                      >
                                        <IconBan className="h-4 w-4" aria-hidden="true" />
                                        Cancel invitation
                                      </Button>
                                    </div>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      </div>

      {/* Invite dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Invite a user</DialogTitle>
            <DialogDescription>
              They'll receive a link to set a password and activate their account.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="invite-email">Email</Label>
              <Input
                id="invite-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="person@student.ubc.ca"
              />
              <p className="text-xs text-muted-foreground">
                Must be a UBC address (e.g. person@student.ubc.ca or person@ubc.ca).
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-name">Name (optional)</Label>
              <Input
                id="invite-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Full name"
              />
            </div>
            <div className="space-y-2">
              <Label>Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as InviteRole)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLE_OPTIONS.filter((o) => invitableRoles.includes(o.value)).map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {role === "STUDENT" && (
                <p className="text-xs text-muted-foreground">
                  Students can be promoted to TA inside a course — a TA is a student with extra
                  course access. There is no separate TA invite.
                </p>
              )}
            </div>
            {role === "UNIT_ADMIN" && (
              <div className="space-y-2">
                <Label htmlFor="invite-units">Authorized units</Label>
                <MultiSelect
                  options={departmentOptions.map((dept) => ({
                    value: dept.code,
                    label: dept.label,
                    description: dept.code,
                  }))}
                  value={selectedUnits}
                  onValueChange={setSelectedUnits}
                  placeholder="Select units"
                  searchPlaceholder="Search units..."
                />
                <p className="text-xs text-muted-foreground">
                  Required for a unit administrator — they manage only these subject units.
                </p>
              </div>
            )}
            {formError && <p className="text-sm text-destructive">{formError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Sending…" : "Send invite"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Cancel confirmation */}
      <AlertDialog
        open={!!cancelTarget}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this invitation?</AlertDialogTitle>
            <AlertDialogDescription>
              The invitation for {cancelTarget?.email} will be cancelled and its link will stop
              working. This cannot be undone — you can send a fresh invite later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep invitation</AlertDialogCancel>
            <AlertDialogAction onClick={confirmCancel}>Cancel invitation</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CoreAppShell>
  );
}

function errorMessage(code: JsonValue, status: number, role?: string, details?: JsonValue): string {
  switch (code) {
    case "USER_EXISTS":
      return "A user with that email already exists.";
    case "VALIDATION_ERROR":
    case "Invalid input": {
      // Surface the specific field reason (e.g. the UBC-email gate) when the
      // API returns one, instead of a generic "check the fields" message.
      const fieldMessage = firstFieldError(details);
      if (fieldMessage) return fieldMessage;
      return role === "UNIT_ADMIN"
        ? "Please check the fields and try again — a unit admin invitation must include at least one unit."
        : "Please check the fields and try again.";
    }
    case "NOT_PENDING":
      return "This invitation is no longer pending.";
    case "NOT_FOUND":
      return "Invitation not found.";
    default:
      return asPresentText(code) ?? `Request failed (${status}).`;
  }
}

export { RouteErrorState as ErrorBoundary } from "~/components/shared/route-error-state";
