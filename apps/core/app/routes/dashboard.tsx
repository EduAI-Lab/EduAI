import { redirect, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, PageHeading } from "@eduai/ui";

import { CoreAppShell } from "~/components/layout/core-app-shell";
import { useTourQueryParam } from "~/components/tour/use-tour-query-param";
import { CanvasDashboardCard } from "~/components/canvas/canvas-dashboard-card";
import {
  DASHBOARD_CONFIG,
  DashboardBody,
  type EffectiveRole,
} from "~/components/dashboard/dashboard-view-config";
import { redirectToStudentIdOnboardingIfNeeded } from "~/lib/canvas/onboarding.server";
import { getDashboardCanvasIntegration } from "~/lib/canvas/integration.server";
import type { CanvasIntegrationPublic } from "~/lib/canvas/schemas";
import prisma from "~/lib/prisma.server";
import { loadDashboardData, type DashboardData } from "~/lib/dashboard/dashboard-data.server";
import { loadAdminDashboardData } from "~/lib/dashboard/admin-dashboard-data.server";
import { ADMIN_HERO_COPY, AdminDashboard } from "~/components/dashboard/admin-dashboard";
import type { AdminDashboardData } from "~/types/admin-dashboard";
import { usePolicyGate } from "~/components/policy/policy-gate";
import type { User } from "~/lib/auth/types";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { useFormatScope } from "~/lib/hydration-format";

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);

  if (!session?.user) {
    return redirect("/auth/login");
  }

  const onboardingRedirect = await redirectToStudentIdOnboardingIfNeeded(
    session.user.id,
    session.user.role,
    request,
  );
  if (onboardingRedirect) {
    return onboardingRedirect;
  }

  // A TA is a STUDENT-platform user holding an Enrollment(role=TA); that only
  // picks the display config, not which data is read (a TA issues the same
  // STUDENT course queries), so the enrollment lookup and the full dashboard
  // batch are independent — run them concurrently (#1220).
  // ADMIN has its own dashboard (attention list, system health, usage chart)
  // and never renders the per-role `DashboardData`, so it loads only its own.
  const isAdmin = session.user.role === "ADMIN";
  const [isTA, dashboard, adminDashboard, canvasIntegration] = await Promise.all([
    session.user.role === "STUDENT"
      ? prisma.enrollment
          .count({ where: { userId: session.user.id, role: "TA", isActive: true } })
          .then((n) => n > 0)
      : Promise.resolve(false),
    isAdmin ? Promise.resolve(null) : loadDashboardData(session.user),
    isAdmin ? loadAdminDashboardData(session.user) : Promise.resolve(null),
    // The Canvas card is the dashboard's one remaining client fetch; resolving
    // it here means it paints connected/not-connected instead of a spinner
    // (#1220). Returns null for roles/policies that can't manage Canvas, which
    // is also what the greyed-out card renders.
    getDashboardCanvasIntegration(session.user),
  ]);

  return {
    user: session.user,
    isTA,
    dashboard,
    adminDashboard,
    canvasIntegration,
  };
}

const CANVAS_SYNC_ROLES = new Set(["INSTRUCTOR", "ADMIN"]);

/**
 * `user.role` is `better-auth`'s loosely-typed `string | undefined` — narrow
 * it to a `DASHBOARD_CONFIG` key, falling back to "STUDENT" (its historical
 * default) for anything unrecognized, then swap in "TA" when the enrollment
 * lookup says so.
 */
function resolveEffectiveRole(user: User, isTA: boolean): EffectiveRole {
  if (isTA) return "TA";
  switch (user.role) {
    case "ADMIN":
    case "UNIT_ADMIN":
    case "INSTRUCTOR":
      return user.role;
    default:
      return "STUDENT";
  }
}

function DashboardHero({ user, effectiveRole }: { user: User; effectiveRole: EffectiveRole }) {
  // #1941: the greeting and date are read in a pinned zone until hydration, so
  // the UTC server and the user's browser render the same hero.
  const { timeZone } = useFormatScope();
  const now = new Date();
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone }).format(now),
  );
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const name = (user.name ?? "").split(" ");
  const firstName = name.length == 3 && name[0].endsWith(".") ? name[1] : name[0];
  const { heading, subheading } =
    effectiveRole === "ADMIN"
      ? ADMIN_HERO_COPY
      : DASHBOARD_CONFIG[effectiveRole].heroCopy(firstName, greeting);
  const dateStr = now.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone,
  });

  return (
    <div className="px-4 lg:px-6 pt-4 pb-3">
      <div data-tour="dashboard-hero">
        <PageHeading banded={false} heading={heading} subheading={`${dateStr} · ${subheading}`} />
      </div>
    </div>
  );
}

function DashboardContent({
  user,
  isTA,
  dashboard,
  adminDashboard,
  canvasIntegration,
}: {
  user: User;
  isTA: boolean;
  dashboard: DashboardData | null;
  adminDashboard: AdminDashboardData | null;
  canvasIntegration: CanvasIntegrationPublic | null;
}) {
  const { isEnabled } = usePolicyGate();
  // §807: roles that qualify for Canvas keep the sync card visible but greyed
  // when the policy is off, instead of the card vanishing. ADMIN is unaffected.
  // Mirrors the `instructors.canManageCanvasIntegration` gate on the Canvas API
  // (canvas.$.ts) and the Settings Canvas tab.
  const canvasPolicyOk =
    user.role === "ADMIN" || isEnabled("instructors.canManageCanvasIntegration");
  const showCanvasSync = CANVAS_SYNC_ROLES.has(user.role ?? "");

  // STUDENT-platform users who hold a TA enrollment get the TA dashboard.
  const effectiveRole = resolveEffectiveRole(user, isTA);

  return (
    <>
      <DashboardHero user={user} effectiveRole={effectiveRole} />
      {effectiveRole === "ADMIN" && adminDashboard ? (
        <AdminDashboard data={adminDashboard} userId={user.id} />
      ) : (
        effectiveRole !== "ADMIN" &&
        dashboard && (
          <DashboardBody effectiveRole={effectiveRole} data={dashboard} userRole={user.role} />
        )
      )}
      {showCanvasSync && (
        <div className="px-4 lg:px-6 pb-6 w-auto">
          <CanvasDashboardCard disabled={!canvasPolicyOk} initialIntegration={canvasIntegration} />
        </div>
      )}
    </>
  );
}

export default function Page() {
  const { user, isTA, dashboard, adminDashboard, canvasIntegration } =
    useLoaderData<typeof loader>();
  useTourQueryParam("dashboard");

  return (
    <CoreAppShell
      user={user}
      breadcrumbs={
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbPage>EduAI</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      }
    >
      <DashboardContent
        user={user}
        isTA={isTA}
        dashboard={dashboard}
        adminDashboard={adminDashboard}
        canvasIntegration={canvasIntegration}
      />
    </CoreAppShell>
  );
}
