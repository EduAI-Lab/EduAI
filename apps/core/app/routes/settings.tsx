import { redirect, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { isPasswordExpired, getPasswordChangedAt } from "~/lib/auth/password-expiry.server";

import { readStoredStudentId } from "~/lib/canvas/student-id.server";
import prisma from "~/lib/prisma.server";
import { CoreAppShell } from "~/components/layout/core-app-shell";
import { SettingsView, type SettingsApiAccess } from "~/components/settings/settings-view";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { previewAccountDenied } from "~/lib/auth/student-preview-restrictions.server";
import {
  API_ACCESS_USAGE_WINDOW_MS,
  getActiveApiAccessGrant,
  getApiUsageSince,
} from "~/lib/api-keys/access-grants.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) {
    return redirect("/auth/login");
  }

  let studentNumber: string | null = null;
  if (session.user.role === "STUDENT") {
    const row = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { studentId: true },
    });
    studentNumber = readStoredStudentId(row?.studentId);
  }

  const url = new URL(request.url);
  const passwordExpired =
    url.searchParams.get("expired") === "1" ||
    isPasswordExpired(await getPasswordChangedAt(session.user.id));

  const providerSettingsRows = await prisma.userProviderSettings.findMany({
    where: { userId: session.user.id, apiKeyExpiresAt: { not: null } },
    select: {
      apiKeyExpiresAt: true,
      provider: { select: { name: true } },
    },
  });

  // Keyed by provider name (e.g. "openai") → "YYYY-MM-DD"
  const providerExpiries: Record<string, string> = {};
  for (const row of providerSettingsRows) {
    if (row.apiKeyExpiresAt) {
      providerExpiries[row.provider.name] = row.apiKeyExpiresAt.toISOString().split("T")[0];
    }
  }

  // #2039: a non-admin with an active grant manages their own keys here.
  let apiAccess: SettingsApiAccess | null = null;
  if (session.user.role !== "ADMIN") {
    const grant = await getActiveApiAccessGrant(session.user.id);
    if (grant) {
      const since = new Date(Date.now() - API_ACCESS_USAGE_WINDOW_MS);
      apiAccess = {
        expiresAt: grant.expiresAt.toISOString(),
        dailyRequestLimit: grant.dailyRequestLimit,
        dailyTokenLimit: grant.dailyTokenLimit,
        usageLast24h: await getApiUsageSince(session.user.id, since),
      };
    }
  }

  return { user: session.user, studentNumber, passwordExpired, providerExpiries, apiAccess };
}

export async function action({ request }: ActionFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) return redirect("/auth/login");
  if (session.user.isTestStudent) throw previewAccountDenied();

  const formData = await request.formData();
  const _action = formData.get("_action");

  if (_action === "setExpiry") {
    const providerName = String(formData.get("providerName") || "");
    const rawDate = String(formData.get("apiKeyExpiresAt") || "");

    if (!providerName) return { ok: false };

    const provider = await prisma.aIProvider.findUnique({ where: { name: providerName } });
    if (!provider) return { ok: false };

    const expiresAt = rawDate ? new Date(rawDate) : null;
    if (expiresAt && isNaN(expiresAt.getTime())) return { ok: false };

    await prisma.userProviderSettings.upsert({
      where: { userId_providerId: { userId: session.user.id, providerId: provider.id } },
      create: { userId: session.user.id, providerId: provider.id, apiKeyExpiresAt: expiresAt },
      update: { apiKeyExpiresAt: expiresAt },
    });

    return { ok: true };
  }

  return null;
}

export default function SettingsPage() {
  const { user, studentNumber, passwordExpired, providerExpiries, apiAccess } =
    useLoaderData<typeof loader>();

  return (
    <CoreAppShell user={user}>
      <SettingsView
        role={user.role ?? undefined}
        studentNumber={studentNumber}
        passwordExpired={passwordExpired}
        providerExpiries={providerExpiries}
        apiAccess={apiAccess}
      />
    </CoreAppShell>
  );
}
