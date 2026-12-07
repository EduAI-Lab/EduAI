import { Form, useFetcher } from "react-router";
import { useEffect, useState } from "react";

import { CanvasIntegrationSettings } from "~/components/canvas/canvas-integration-settings";
import {
  IconAccessible,
  IconAlertTriangle,
  IconCircleCheck,
  IconCopy,
  IconKey,
  IconLink,
  IconPlus,
  IconUser,
  IconWorld,
} from "@tabler/icons-react";
import { AccessibilitySettingsTab } from "~/components/settings/accessibility-settings-tab";
import { ChangePasswordSettings } from "~/components/settings/change-password-settings";
import { StudentNumberSettings } from "~/components/settings/student-number-settings";

import { Badge } from "@eduai/ui";
import { Button } from "@eduai/ui";
import { SignOutCard } from "@eduai/ui";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@eduai/ui";
import { Input } from "@eduai/ui";
import { Label } from "@eduai/ui";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@eduai/ui";
import { SettingsPageScaffold } from "@eduai/ui";
import { ScrollReveal } from "~/components/motion/scroll-reveal";
import { ProviderAccountNotice } from "~/components/settings/provider-account-notice";
import { useApiKeys } from "~/hooks/use-api-keys";
import { DisabledTooltip, usePolicyGate } from "~/components/policy/policy-gate";
import { authClient } from "~/lib/auth/client";
import {
  API_KEY_EXPIRATION_OPTIONS,
  API_KEY_SUPPORTED_ROUTES,
  DEFAULT_API_KEY_EXPIRATION_CHOICE,
  expirationChoiceToSeconds,
  formatExpirationLabel,
  getApiKeyExpirationStatus,
  type ApiKeyExpirationChoice,
} from "~/lib/api-keys/expiration";
import { formatUsage, secondsUntilGrantEnds } from "~/lib/api-keys/api-access";
import { formatDate, useFormatScope, type FormatScope } from "~/lib/hydration-format";

type ServerApiKey = {
  id: string;
  name?: string | null;
  start?: string | null;
  prefix?: string | null;
  enabled: boolean;
  expiresAt?: Date | string | null;
};

const FIXED_PREFIX = "eduai";

/**
 * A non-admin's active API access (#2039), from the settings loader. With it the
 * user gets the API Keys tab, limited to what the grant allows.
 */
export type SettingsApiAccess = {
  expiresAt: string;
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  usageLast24h: { requests: number; tokens: number };
};

/** A grantee's extra lifetime choice: as long as the grant itself. */
const UNTIL_ACCESS_ENDS = "grant-end";
type KeyExpirationChoice = ApiKeyExpirationChoice | typeof UNTIL_ACCESS_ENDS;

/** The grant's end date. Settings is SSR'd, so the zone comes from `useFormatScope` (#1941). */
const formatAccessEnd = (iso: string, scope: FormatScope) =>
  formatDate(iso, { ...scope, locale: "en-CA" }, { dateStyle: "medium" });
const CANVAS_SETTINGS_ROLES = new Set(["INSTRUCTOR", "ADMIN", "UNIT_ADMIN"]);

/**
 * Cloud providers that take a user-supplied key. Ollama is deliberately absent —
 * it is local inference with no key, so it keeps its own enable/disable block
 * below rather than being forced through this shape.
 */
export const SETTINGS_KEY_PROVIDERS = [
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "google", label: "Google AI (Gemini)", placeholder: "AIza-..." },
  { id: "opencode", label: "OpenCode Go", placeholder: "OpenCode Go API key" },
] as const;

interface SettingsViewProps {
  role?: string;
  studentNumber?: string | null;
  passwordExpired?: boolean;
  providerExpiries?: Record<string, string>;
  apiAccess?: SettingsApiAccess | null;
}

export function SettingsView({
  role,
  studentNumber = null,
  passwordExpired = false,
  providerExpiries = {},
  apiAccess = null,
}: SettingsViewProps) {
  const { isEnabled } = usePolicyGate();
  const formatScope = useFormatScope();
  const roleHasCanvas = CANVAS_SETTINGS_ROLES.has(role ?? "");
  const canvasEnabled =
    role === "ADMIN" ||
    role === "UNIT_ADMIN" ||
    isEnabled("instructors.canManageCanvasIntegration");
  const showCanvasSettings = roleHasCanvas && canvasEnabled;
  const showStudentNumberSettings = role === "STUDENT";
  const isAdmin = role === "ADMIN";
  // #2275: hide cloud key inputs while an admin has cloud providers off.
  const cloudProvidersEnabled = isEnabled("ai.cloudProvidersEnabled");
  const visibleKeyProviders = cloudProvidersEnabled ? SETTINGS_KEY_PROVIDERS : [];
  // #2039: a non-admin sees API keys only while an admin's grant is active.
  const grantee = isAdmin ? null : apiAccess;
  const showApiKeySettings = isAdmin || grantee !== null;
  const grantSecondsLeft = grantee ? secondsUntilGrantEnds(grantee.expiresAt) : 0;
  const expirationOptions = grantee
    ? [
        ...API_KEY_EXPIRATION_OPTIONS.filter((option) => option.seconds <= grantSecondsLeft),
        {
          value: UNTIL_ACCESS_ENDS,
          label: `Until access ends (${formatAccessEnd(grantee.expiresAt, formatScope)})`,
        },
      ]
    : API_KEY_EXPIRATION_OPTIONS;
  const { updateProviderSettings, removeProviderSettings, isProviderConfigured } = useApiKeys();
  const [serverKeys, setServerKeys] = useState<ServerApiKey[]>([]);
  const [creating, setCreating] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [expirationChoice, setExpirationChoice] = useState<KeyExpirationChoice>(
    grantee ? UNTIL_ACCESS_ENDS : DEFAULT_API_KEY_EXPIRATION_CHOICE,
  );
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdKeyPlain, setCreatedKeyPlain] = useState<string | null>(null);
  const [copyOk, setCopyOk] = useState(false);

  const loadServerKeys = async () => {
    try {
      const res = await authClient.apiKey.list();
      if (res.error) throw new Error(res.error.message);
      setServerKeys(res.data?.apiKeys ?? []);
    } catch (e) {
      console.error("Failed to list API keys", e);
    }
  };

  useEffect(() => {
    if (!showApiKeySettings) return;
    void loadServerKeys();
  }, [showApiKeySettings]);

  const createServerKey = async () => {
    try {
      setCreating(true);
      setCreatedKeyPlain(null);
      setCreateError(null);
      const expiresIn =
        expirationChoice === UNTIL_ACCESS_ENDS
          ? grantSecondsLeft
          : expirationChoiceToSeconds(expirationChoice);
      const { data, error } = await authClient.apiKey.create({
        name: newKeyName || undefined,
        prefix: FIXED_PREFIX,
        // "Never expires" sends no lifetime at all.
        expiresIn: expiresIn || undefined,
      });
      if (error) throw new Error(error.message);
      if (data?.key) {
        setCreatedKeyPlain(data.key);
      }
      await loadServerKeys();
      setNewKeyName("");
    } catch (e) {
      console.error("Failed to create key", e);
      setCreateError(e instanceof Error ? e.message : "Could not create the key");
    } finally {
      setCreating(false);
    }
  };

  const deleteServerKey = async (keyId: string) => {
    try {
      await authClient.apiKey.delete({ keyId });
      await loadServerKeys();
    } catch (e) {
      console.error("Failed to delete key", e);
    }
  };

  const copyCreatedKey = async () => {
    if (!createdKeyPlain) return;
    try {
      await navigator.clipboard.writeText(createdKeyPlain);
      setCopyOk(true);
      setTimeout(() => setCopyOk(false), 1500);
    } catch {
      // clipboard unavailable in test env
    }
  };

  // Local state for expiry date inputs, seeded from loader data.
  const [localExpiries, setLocalExpiries] = useState<Record<string, string>>(providerExpiries);

  // Local drafts for unconfigured provider key inputs. Kept separate from the
  // hook's optimistic state so the field doesn't unmount mid-keystroke when
  // isProviderConfigured flips true after the first character.
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});

  function commitProviderKey(providerName: string) {
    const draft = keyDrafts[providerName];
    if (!draft) return;
    updateProviderSettings(providerName, { apiKey: draft, isEnabled: true });
    setKeyDrafts((prev) => {
      const next = { ...prev };
      delete next[providerName];
      return next;
    });
  }

  const expiryFetcher = useFetcher();

  function handleExpiryChange(providerName: string, value: string) {
    setLocalExpiries((prev) => ({ ...prev, [providerName]: value }));
    expiryFetcher.submit(
      { _action: "setExpiry", providerName, apiKeyExpiresAt: value },
      { method: "post", action: "/settings" },
    );
  }

  function handleRemoveProvider(providerName: string) {
    removeProviderSettings(providerName);
    expiryFetcher.submit(
      { _action: "setExpiry", providerName, apiKeyExpiresAt: "" },
      { method: "post", action: "/settings" },
    );
    setLocalExpiries((prev) => {
      const next = { ...prev };
      delete next[providerName];
      return next;
    });
  }

  const today = new Date().toISOString().split("T")[0];
  return (
    <SettingsPageScaffold
      padding="app"
      subheading="Manage your account, API keys, accessibility preferences, and model provider configuration."
      beforeTabs={
        passwordExpired ? (
          <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <IconAlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
            <div className="text-sm">
              <p className="font-medium">Your password has expired</p>
              <p className="mt-0.5 text-amber-800 dark:text-amber-300">
                UBC policy requires passwords to be changed annually. Please update your password
                below before continuing.
              </p>
            </div>
          </div>
        ) : null
      }
      renderTabBody={(content) => (
        <ScrollReveal index={0} parallax={false}>
          {content}
        </ScrollReveal>
      )}
      footer={
        <ScrollReveal index={1} parallax={false}>
          <SignOutCard
            action={
              <Form method="post" action="/auth/logout" replace>
                <Button type="submit" variant="outline">
                  Log out
                </Button>
              </Form>
            }
          />
        </ScrollReveal>
      }
      tabs={[
        {
          value: "account",
          label: "Account",
          icon: <IconUser className="h-4 w-4" />,
          content: (
            <>
              <ChangePasswordSettings />
              {showStudentNumberSettings && (
                <StudentNumberSettings initialStudentNumber={studentNumber} />
              )}
            </>
          ),
        },
        {
          value: "accessibility",
          label: "Accessibility",
          icon: <IconAccessible className="h-4 w-4" />,
          content: <AccessibilitySettingsTab />,
        },
        ...(showApiKeySettings
          ? [
              {
                value: "api-keys",
                label: "API Keys",
                icon: <IconKey className="h-4 w-4" />,
                content: (
                  <>
                    {grantee && <ApiAccessSummaryCard access={grantee} />}
                    <Card>
                      <CardHeader>
                        <CardTitle>Server API Keys</CardTitle>
                        <CardDescription>
                          Create and manage API keys used to call EduAI endpoints. Keys are verified
                          via Better Auth.
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-5">
                        <div className="space-y-2">
                          <Label htmlFor="key-name" className="mb-1">
                            Name
                          </Label>
                          <div className="flex flex-col gap-3 sm:flex-row">
                            <Input
                              id="key-name"
                              placeholder="My Integration"
                              value={newKeyName}
                              onChange={(e) => setNewKeyName(e.target.value)}
                              className="flex-1"
                            />
                            <div className="sm:w-44">
                              <Label htmlFor="key-expiration" className="sr-only">
                                Expiration
                              </Label>
                              <Select
                                value={expirationChoice}
                                onValueChange={(value) =>
                                  // SAFETY: the Select only offers `expirationOptions` values.
                                  setExpirationChoice(value as KeyExpirationChoice)
                                }
                              >
                                <SelectTrigger id="key-expiration">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {expirationOptions.map((option) => (
                                    <SelectItem key={option.value} value={option.value}>
                                      {option.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <Button
                              onClick={createServerKey}
                              disabled={creating}
                              className="sm:self-end"
                            >
                              <IconPlus className="h-4 w-4 mr-1" /> Create
                            </Button>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Keys are created with prefix{" "}
                            <span className="font-mono">{FIXED_PREFIX}-</span> followed by a random
                            string.
                          </p>
                        </div>

                        {createError && (
                          <p className="text-sm text-destructive" role="alert">
                            {createError}
                          </p>
                        )}

                        {createdKeyPlain && (
                          <div className="p-3 border rounded-md bg-muted/30 flex items-center justify-between">
                            <div className="text-sm">
                              <span className="font-medium">Copy and store your new key now:</span>
                              <div className="mt-1 font-mono break-all">{createdKeyPlain}</div>
                            </div>
                            <Button size="sm" variant="outline" onClick={copyCreatedKey}>
                              {copyOk ? (
                                <IconCircleCheck className="h-4 w-4" />
                              ) : (
                                <IconCopy className="h-4 w-4" />
                              )}
                            </Button>
                          </div>
                        )}

                        <div className="flex flex-col rounded-lg border border-border overflow-hidden">
                          {serverKeys.length === 0 ? (
                            <p className="text-sm text-muted-foreground px-5 py-4">
                              No API keys yet.
                            </p>
                          ) : (
                            serverKeys.map((k) => (
                              <div
                                key={k.id}
                                className="flex items-center gap-3.5 px-5 py-3.5 bg-card border-b border-border last:border-b-0"
                              >
                                <div
                                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                                  style={{
                                    background:
                                      "color-mix(in oklch, var(--primary) 8%, var(--background))",
                                  }}
                                >
                                  <IconKey
                                    className="h-4 w-4"
                                    style={{ color: "var(--primary)" }}
                                  />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="text-sm font-medium text-foreground">
                                    {k.name || "Unnamed Key"}
                                  </div>
                                  <div className="text-xs text-muted-foreground font-mono mt-0.5">
                                    {k.prefix}-
                                    {k.start ? `${k.start.substring(0, 8)}…` : "••••••••"}
                                  </div>
                                </div>
                                {k.expiresAt && (
                                  <div className="text-xs text-right shrink-0">
                                    <div
                                      className={
                                        getApiKeyExpirationStatus(k.expiresAt) === "expired"
                                          ? "text-destructive"
                                          : getApiKeyExpirationStatus(k.expiresAt) ===
                                              "expiring-soon"
                                            ? "text-amber-600 dark:text-amber-400"
                                            : "text-muted-foreground"
                                      }
                                    >
                                      {formatExpirationLabel(k.expiresAt, Date.now(), formatScope)}
                                    </div>
                                  </div>
                                )}
                                {!k.enabled && (
                                  <Badge variant="outline" className="shrink-0">
                                    Disabled
                                  </Badge>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => deleteServerKey(k.id)}
                                  className="shrink-0 text-destructive hover:text-destructive border-border"
                                >
                                  Revoke
                                </Button>
                              </div>
                            ))
                          )}
                        </div>
                      </CardContent>
                    </Card>

                    {grantee ? (
                      <GranteeApiKeyUsageCard />
                    ) : (
                      <Card>
                        <CardHeader>
                          <CardTitle>How to use API Keys</CardTitle>
                          <CardDescription>
                            Send your key in the <span className="font-mono">x-api-key</span> header
                            when calling supported API endpoints (
                            {API_KEY_SUPPORTED_ROUTES.map((route, index) => (
                              <span key={route}>
                                {index > 0 ? ", " : ""}
                                <span className="font-mono">{route}</span>
                              </span>
                            ))}
                            ). Note: x-api-key usage is restricted to active ADMIN users; students
                            should use the web UI.
                          </CardDescription>
                        </CardHeader>
                        <CardContent>
                          <pre className="text-xs bg-muted p-3 rounded-md overflow-auto whitespace-pre-wrap break-words">{`curl -N -X POST "http://localhost:5173/api/chat" \\
                    -H "Content-Type: application/json" \\
                    -H "x-api-key: YOUR_API_KEY" \\
                    -d '{"messages":[{"role":"user","content":"hello"}],"chatMode":"admin","model":"google:gemini-2.0-flash","apiKeys":{"google":{"apiKey":"AIza-***","isEnabled":true}}}'`}</pre>
                        </CardContent>
                      </Card>
                    )}
                  </>
                ),
              },
            ]
          : []),
        {
          value: "providers",
          label: "Providers",
          icon: <IconWorld className="h-4 w-4" />,
          content: (
            <Card>
              <CardHeader>
                <CardTitle>Model Providers</CardTitle>
                <CardDescription>
                  Keys are saved to your EduAI account and used server-side when calling models, so
                  they follow you across devices.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {cloudProvidersEnabled ? (
                  <ProviderAccountNotice />
                ) : (
                  <p className="text-sm text-muted-foreground" data-testid="cloud-providers-off">
                    {isAdmin
                      ? "Cloud providers are turned off. Turn them on in Admin → Settings → AI & limits."
                      : "Cloud providers are turned off by your administrator."}
                  </p>
                )}
                {visibleKeyProviders.map((provider) => (
                  <div key={provider.id} className="space-y-2">
                    <Label className="mb-1">{provider.label}</Label>
                    {isProviderConfigured(provider.id) ? (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Badge variant="secondary">Configured</Badge>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleRemoveProvider(provider.id)}
                            className="text-red-600 hover:text-red-700"
                          >
                            Remove
                          </Button>
                        </div>
                        <div className="flex items-center gap-2">
                          <Label className="text-sm text-muted-foreground shrink-0 w-16">
                            Expires
                          </Label>
                          <Input
                            type="date"
                            className="w-44"
                            min={today}
                            value={localExpiries[provider.id] ?? ""}
                            onChange={(e) => handleExpiryChange(provider.id, e.target.value)}
                            aria-label={`${provider.label} key expiry date`}
                          />
                          {localExpiries[provider.id] && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleExpiryChange(provider.id, "")}
                              className="text-muted-foreground"
                            >
                              Clear
                            </Button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <Input
                        type="password"
                        autoComplete="off"
                        placeholder={provider.placeholder}
                        value={keyDrafts[provider.id] ?? ""}
                        onChange={(e) =>
                          setKeyDrafts((prev) => ({ ...prev, [provider.id]: e.target.value }))
                        }
                        onBlur={() => commitProviderKey(provider.id)}
                        aria-label={`${provider.label} API key`}
                      />
                    )}
                  </div>
                ))}

                <div className="space-y-2">
                  <Label className="mb-1">Ollama (Local)</Label>
                  {isProviderConfigured("ollama") ? (
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">Enabled</Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => removeProviderSettings("ollama")}
                        className="text-red-600 hover:text-red-700"
                      >
                        Disable
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => updateProviderSettings("ollama", { isEnabled: true })}
                    >
                      Enable Ollama
                    </Button>
                  )}
                </div>

                {/* #2205: server setup notes are for admins, not every user. */}
                {isAdmin && (
                  <div className="rounded-lg border bg-muted/30 p-4">
                    <p className="text-sm text-muted-foreground">
                      Local inference managed on the server via{" "}
                      <code className="text-xs">OLLAMA_BASE_URL</code> and{" "}
                      <code className="text-xs">VLLM_BASE_URL</code> in{" "}
                      <code className="text-xs">apps/core/.env</code>. No browser toggle — pick{" "}
                      <code className="text-xs">ollama:</code> or{" "}
                      <code className="text-xs">vllm:</code> models in chat when configured.
                    </p>
                    <p className="text-sm text-muted-foreground mt-2">
                      See repo docs: <code className="text-xs">docs/rag-ai/VLLM.md</code>,{" "}
                      <code className="text-xs">docs/rag-ai/HOW_TO_USE_DEV_SERVER.md</code>
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          ),
        },
        ...(roleHasCanvas && showCanvasSettings
          ? [
              {
                value: "canvas",
                label: "Canvas",
                icon: <IconLink className="h-4 w-4" />,
                wrapTrigger: (trigger: React.ReactElement) => (
                  <DisabledTooltip disabled={!canvasEnabled}>{trigger}</DisabledTooltip>
                ),
                content: <CanvasIntegrationSettings />,
              },
            ]
          : []),
      ]}
    />
  );
}

/** What a grantee's access allows and how much of today's allowance is left (#2039). */
function ApiAccessSummaryCard({ access }: { access: SettingsApiAccess }) {
  const formatScope = useFormatScope();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your API access</CardTitle>
        <CardDescription>
          An admin gave you access until {formatAccessEnd(access.expiresAt, formatScope)}. After
          that your keys stop working.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-md border px-3 py-2">
            <div className="text-xs text-muted-foreground">Requests, last 24 hours</div>
            <div className="font-medium tabular-nums">
              {formatUsage(access.usageLast24h.requests, access.dailyRequestLimit)}
            </div>
          </div>
          <div className="rounded-md border px-3 py-2">
            <div className="text-xs text-muted-foreground">Tokens, last 24 hours</div>
            <div className="font-medium tabular-nums">
              {formatUsage(access.usageLast24h.tokens, access.dailyTokenLimit)}
            </div>
          </div>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>Keep your key private. Don't commit it to a repository or share it.</li>
          <li>Don't send participant or personal data unless your ethics approval covers it.</li>
          <li>Every request is logged against your account (not its content).</li>
        </ul>
      </CardContent>
    </Card>
  );
}

/** How a grantee calls the API: completion only, campus models only. */
function GranteeApiKeyUsageCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>How to use your key</CardTitle>
        <CardDescription>
          Send your key in the <span className="font-mono">x-api-key</span> header to{" "}
          <span className="font-mono">POST /api/completion</span>. Only the campus models (
          <span className="font-mono">vllm:…</span>) are available.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <pre className="text-xs bg-muted p-3 rounded-md overflow-auto whitespace-pre-wrap break-words">{`curl -X POST "https://my.eduai.ok.ubc.ca/api/completion" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: YOUR_API_KEY" \\
  -d '{"model":"vllm:qwen3.5-2b-instruct","apiKeys":{},"systemPrompt":"You are helpful.","messages":[{"role":"user","content":"hello"}],"maxTokens":256}'`}</pre>
      </CardContent>
    </Card>
  );
}
