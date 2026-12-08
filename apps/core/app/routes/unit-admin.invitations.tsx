import type { JsonValue } from "~/lib/json-value";
import { useEffect, useState } from "react";
import { Link, useLoaderData, redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { IconPlus, IconDots, IconCopy, IconMailForward, IconBan } from "@tabler/icons-react";

import { getPolicy } from "~/lib/policy.server";
import { firstFieldError } from "~/lib/form-errors";
import {
  INVITE_NETWORK_ERROR,
  inviteEmailNotice,
  type InviteNotice,
} from "~/lib/invitations/email-notice";
import {
  Button,
  Badge,
  Input,
  Label,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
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
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuWithTooltip,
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

// Unit admins may invite instructors and students only.
type InviteRole = "INSTRUCTOR" | "STUDENT";

type Invitation = {
  id: string;
  email: string;
  name: string | null;
  role: InviteRole;
  authorizedUnits: string[];
  status: "PENDING" | "ACCEPTED" | "REVOKED";
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  isExpired: boolean;
};

// #2162: unit admins mostly invite instructors.
const DEFAULT_INVITE_ROLE: InviteRole = "INSTRUCTOR";

const ROLE_OPTIONS: { value: InviteRole; label: string }[] = [
  { value: "INSTRUCTOR", label: "Professor (Instructor)" },
  { value: "STUDENT", label: "Student" },
];

const ROLE_LABEL = {
  INSTRUCTOR: "Instructor",
  STUDENT: "Student",
} satisfies Record<InviteRole, string>;

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) return redirect("/auth/login");
  if (session.user.role !== "UNIT_ADMIN") throw notFound(session.user);
  // The whole surface is gated by the policy flag — when off, it doesn't exist.
  if (!(await getPolicy("unitAdmins.canInvite"))) throw notFound(session.user);
  return { user: session.user };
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
  role: InviteRole;
  name?: string;
  authorizedUnits?: string[];
};

export default function UnitAdminInvitationsPage() {
  const { user } = useLoaderData<typeof loader>();
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Invite form
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const formatScope = useFormatScope();
  const [role, setRole] = useState<InviteRole>(DEFAULT_INVITE_ROLE);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Banner showing the most recent accept link; a warning when the email didn't go out (#1860)
  const [notice, setNotice] = useState<InviteNotice | null>(null);
  const [copied, setCopied] = useState(false);

  // Invite pending cancellation; drives the confirmation dialog.
  const [cancelTarget, setCancelTarget] = useState<Invitation | null>(null);

  // Error from loading the invitation list (policy turned off mid-session, expired cookie, network failure)
  const [fetchError, setFetchError] = useState<string | null>(null);

  // In-flight guards: prevent double-submit from rapid clicks (resend rotates the link twice and invalidates the first; cancel's second DELETE 409s)
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const fetchInvites = async () => {
    setFetchError(null);
    const res = await fetch("/api/invitations");
    if (res.ok) {
      setInvites(await res.json());
    } else {
      const data = await res.json().catch(() => ({}));
      setFetchError(errorMessage(data?.error, res.status));
    }
  };

  useEffect(() => {
    fetchInvites().finally(() => setLoading(false));
  }, []);

  const resetForm = () => {
    setEmail("");
    setName("");
    setRole(DEFAULT_INVITE_ROLE);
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

    try {
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(errorMessage(data?.error, res.status, data?.fields ?? data?.details));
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
    if (resendingId) return;
    setResendingId(invite.id);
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
    } finally {
      setResendingId(null);
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    try {
      const res = await fetch(`/api/invitations/${cancelTarget.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchInvites();
      } else {
        const data = await res.json().catch(() => ({}));
        setNotice({
          message: `Could not cancel: ${errorMessage(data?.error, res.status)}`,
          tone: "warning",
        });
      }
    } finally {
      setCancelling(false);
      setCancelTarget(null);
    }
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
                subheading="Invite instructors and students to the platform"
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
                <CardContent>
                  {fetchError ? (
                    <p className="text-sm text-destructive">{fetchError}</p>
                  ) : loading ? (
                    <p className="text-sm text-muted-foreground">Loading…</p>
                  ) : (
                    <div className="overflow-hidden rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Email</TableHead>
                            <TableHead>Role</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead>Invited</TableHead>
                            <TableHead>Expires</TableHead>
                            <TableHead className="w-10 text-right sr-only">Actions</TableHead>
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
                                <TableCell>
                                  <div className="font-medium">{invite.email}</div>
                                  {invite.name && (
                                    <div className="text-sm text-muted-foreground">
                                      {invite.name}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline">
                                    {ROLE_LABEL[invite.role] ?? invite.role}
                                  </Badge>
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
                                <TableCell className="text-right">
                                  {invite.status === "PENDING" && (
                                    <DropdownMenuWithTooltip
                                      tooltip="Invitation actions"
                                      trigger={
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          className="h-8 w-8 p-0"
                                          aria-label="Open menu"
                                        >
                                          <IconDots className="h-4 w-4" />
                                        </Button>
                                      }
                                    >
                                      <DropdownMenuContent align="end">
                                        <DropdownMenuItem
                                          onClick={() => handleResend(invite)}
                                          disabled={resendingId === invite.id}
                                        >
                                          <IconMailForward className="mr-2 h-4 w-4" />
                                          Resend / copy link
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          onClick={() => setCancelTarget(invite)}
                                          className="text-destructive focus:text-destructive"
                                        >
                                          <IconBan className="mr-2 h-4 w-4" />
                                          Cancel invitation
                                        </DropdownMenuItem>
                                      </DropdownMenuContent>
                                    </DropdownMenuWithTooltip>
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
                  {ROLE_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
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
            <AlertDialogAction onClick={confirmCancel} disabled={cancelling}>
              Cancel invitation
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CoreAppShell>
  );
}

function errorMessage(code: JsonValue, status: number, details?: JsonValue): string {
  switch (code) {
    case "USER_EXISTS":
      return "A user with that email already exists.";
    case "FORBIDDEN_ROLE":
      return "You can only invite instructors and students.";
    case "VALIDATION_ERROR":
    case "Invalid input":
      // Surface the specific field reason (e.g. the UBC-email gate) when present.
      return firstFieldError(details) ?? "Please check the fields and try again.";
    case "NOT_PENDING":
      return "This invitation is no longer pending.";
    case "NOT_FOUND":
      return "Invitation not found.";
    default:
      return asPresentText(code) ?? `Request failed (${status}).`;
  }
}

export { RouteErrorState as ErrorBoundary } from "~/components/shared/route-error-state";
