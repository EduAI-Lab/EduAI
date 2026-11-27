import { Link, useLoaderData, redirect, useSearchParams } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

import { CoreAppShell } from "~/components/layout/core-app-shell";
import { CORE_HELP } from "~/components/help/help-hints";
import { ChatDailyLimitSettingsCard } from "~/components/settings/chat-daily-limit-settings";
import { BedrockOverflowSettingsCard } from "~/components/settings/bedrock-overflow-settings";
import { AssistantToggleCard } from "~/components/settings/assistant-settings-cards";
import { getAssistantSettings } from "~/lib/assistant/assistant-settings.server";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Label,
  Switch,
  PageHeading,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Alert,
  AlertDescription,
  AlertTitle,
  HelpHint,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@eduai/ui";
import { apiFetch } from "~/hooks/api/config";
import { usePolicies } from "~/hooks/api/use-policies";
import { getEnvironmentHealth } from "~/lib/environment-health.server";
import { getRequestSession } from "~/lib/auth/request-session.server";
import { notFound } from "~/lib/not-found.server";
import { getChatDailyLimitSettings } from "~/lib/chat-daily-limits.server";
import type { ChatDailyLimitSettings } from "~/lib/chat-daily-limits";
import { getBedrockOverflowSettings } from "~/lib/ai/routing/bedrock/bedrock-settings.server";
import { isBedrockTokenConfigured } from "~/lib/ai/routing/bedrock/overflow.server";
import type { BedrockOverflowSettings } from "~/lib/ai/routing/bedrock/bedrock-settings";

/**
 * Permission groups for the admin settings UI, in display order. Each policy
 * flag is bucketed by its key prefix (`instructors.*`, `students.*`, …) into the
 * first group whose `match` passes — so `general` (match-all) is the catch-all
 * for non-role-scoped switches like `chat.*` and `auth.*`.
 */
const PERMISSION_GROUPS: {
  id: string;
  title: string;
  description: string;
  match: (prefix: string) => boolean;
}[] = [
  {
    id: "instructors",
    title: "Instructors",
    description: "What users with the INSTRUCTOR role may do.",
    match: (p) => p === "instructors",
  },
  {
    id: "tas",
    title: "Teaching Assistants",
    description: "What users with the TA role may do.",
    match: (p) => p === "tas",
  },
  {
    id: "unitAdmins",
    title: "Unit Admins",
    description: "What users with the UNIT_ADMIN role may do.",
    match: (p) => p === "unitAdmins",
  },
  {
    id: "students",
    title: "Students",
    description: "What users with the STUDENT role may do.",
    match: (p) => p === "students",
  },
  {
    id: "general",
    title: "General",
    description: "Settings that apply to everyone, not just one role.",
    match: () => true,
  },
];

/**
 * The page's tabs, in order. The selected one lives in `?tab=` so a reload or
 * a shared link keeps it; anything else falls back to General.
 */
const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "ai", label: "AI & limits" },
  { id: "roles", label: "Roles" },
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/** Which permission groups each tab shows; the AI tab's cards are its own. */
const TAB_GROUPS = new Map<SettingsTab, string[]>([
  ["general", ["general"]],
  ["ai", []],
  ["roles", ["instructors", "tas", "unitAdmins", "students"]],
]);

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
    environmentHealth: getEnvironmentHealth(),
    // Caps are edited on this page, so they load with the document. Policy
    // toggles stay on usePolicies() because those are live client updates.
    chatDailyLimits: await getChatDailyLimitSettings(),
    bedrockSettings: await getBedrockOverflowSettings(),
    bedrockTokenConfigured: isBedrockTokenConfigured(),
    assistantSettings: await getAssistantSettings(),
  };
}

export default function AdminSettingsPage() {
  const {
    user,
    environmentHealth,
    chatDailyLimits,
    bedrockSettings,
    bedrockTokenConfigured,
    assistantSettings,
  } = useLoaderData<typeof loader>();
  const { policies, definitions, isLoading, error, setPolicy } = usePolicies();
  const [searchParams] = useSearchParams();
  const tab: SettingsTab =
    SETTINGS_TABS.find((candidate) => candidate.id === searchParams.get("tab"))?.id ?? "general";

  // Bucket each flag into the first group whose `match` passes, preserving the
  // PERMISSION_GROUPS order; drop empty groups so we never render a stray card.
  const groups = PERMISSION_GROUPS.map((group) => ({
    ...group,
    items: definitions.filter(
      (def) => PERMISSION_GROUPS.find((g) => g.match(def.key.split(".")[0]))?.id === group.id,
    ),
  })).filter((group) => group.items.length > 0);
  const tabGroups = (TAB_GROUPS.get(tab) ?? []).flatMap(
    (id) => groups.find((group) => group.id === id) ?? [],
  );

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
              <BreadcrumbPage>Settings</BreadcrumbPage>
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
                heading="Settings"
                subheading={
                  <>
                    Toggle role-based capabilities across the platform. Changes take effect live.{" "}
                    <HelpHint {...CORE_HELP.platformPolicies} LinkComponent={Link} />
                  </>
                }
              />
            </div>

            <div className="px-4 lg:px-6">
              {/* Tabs are links so each one is linkable and survives a reload. */}
              <Tabs value={tab}>
                <TabsList>
                  {SETTINGS_TABS.map(({ id, label }) => (
                    <TabsTrigger key={id} value={id} asChild>
                      <Link to={`?tab=${id}`} preventScrollReset>
                        {label}
                      </Link>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>

            {error ? (
              <div className="px-4 lg:px-6">
                <p className="text-destructive text-sm" role="alert">
                  {error}
                </p>
              </div>
            ) : null}

            <div className="flex flex-col gap-4 px-4 md:gap-6 lg:px-6">
              {environmentHealth.missingKeys.length > 0 ? (
                <Alert variant="destructive">
                  <AlertTitle>Environment configuration is incomplete</AlertTitle>
                  <AlertDescription>
                    Missing: {environmentHealth.missingKeys.join(", ")}. Add the key to this
                    deployment&apos;s environment and restart the service.
                  </AlertDescription>
                </Alert>
              ) : null}
              {tab === "ai" ? (
                <>
                  <ChatDailyLimitSettingsCard
                    initialSettings={chatDailyLimits}
                    onSave={async (settings: ChatDailyLimitSettings) => {
                      await apiFetch("/api/admin/chat-daily-limits", {
                        method: "PATCH",
                        body: JSON.stringify(settings),
                      });
                    }}
                  />
                  <BedrockOverflowSettingsCard
                    initialSettings={bedrockSettings}
                    tokenConfigured={bedrockTokenConfigured}
                    onSave={async (settings: BedrockOverflowSettings) => {
                      await apiFetch("/api/admin/bedrock-settings", {
                        method: "PATCH",
                        body: JSON.stringify(settings),
                      });
                    }}
                  />
                </>
              ) : (
                <>
                  {isLoading ? (
                    <Card>
                      <CardContent className="pt-6">
                        <p className="text-muted-foreground text-sm">Loading…</p>
                      </CardContent>
                    </Card>
                  ) : tabGroups.length === 0 ? (
                    <Card>
                      <CardContent className="pt-6">
                        <p className="text-muted-foreground text-sm">No configurable policies.</p>
                      </CardContent>
                    </Card>
                  ) : (
                    tabGroups.map((group) => (
                      <Card key={group.id}>
                        <CardHeader>
                          <CardTitle>{group.title}</CardTitle>
                          <CardDescription>{group.description}</CardDescription>
                        </CardHeader>
                        <CardContent className="flex flex-col gap-6">
                          {group.items.map((def) => (
                            <div key={def.key} className="flex items-start justify-between gap-4">
                              <div className="space-y-1">
                                <Label htmlFor={def.key} className="text-base">
                                  {def.label}
                                </Label>
                                <p className="text-muted-foreground text-sm">{def.description}</p>
                              </div>
                              <Switch
                                id={def.key}
                                aria-label={def.label}
                                checked={policies[def.key] ?? def.default}
                                onCheckedChange={(value) => setPolicy(def.key, value)}
                              />
                            </div>
                          ))}
                        </CardContent>
                      </Card>
                    ))
                  )}
                  {tab === "general" && <AssistantToggleCard initialSettings={assistantSettings} />}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </CoreAppShell>
  );
}

export { RouteErrorState as ErrorBoundary } from "~/components/shared/route-error-state";
