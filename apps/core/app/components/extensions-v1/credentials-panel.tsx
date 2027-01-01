/** Registrar credential controls for the registry detail page. The parent must authorize the loader.
 * Secrets exist only in this mounted view until dismissed; writes use the approved revision.
 */
import { Button, Card, CardContent, CardHeader, CardTitle, Label } from "@eduai/ui";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { registryView } from "~/lib/extensions-v1/registry/service";

const keySchema = z.object({
  key_id: z.string(),
  display_prefix: z.string(),
  status: z.string(),
  revision: z.number(),
  scopes: z.array(z.string()),
  resource_ids: z.array(z.string()),
  allowed_origins: z.array(z.string()),
  callback_urls: z.array(z.string()),
  logout_urls: z.array(z.string()),
  expires_at: z.string(),
  overlap_until: z.string().nullable(),
  previous_key_id: z.string().nullable(),
});
const listSchema = z.object({ items: z.array(keySchema) });
const revealSchema = keySchema.extend({ secret: z.string() });
type Key = z.infer<typeof keySchema>;
const studioIssuer = "https://edu-dev1.ok.ubc.ca";
const studioCallback = studioIssuer + "/eduai-api-studio/oauth/callback";

/** Only the issued key's restrictions can authorize the hosted Studio handoff. */
export function supportsHostedStudio(
  key: Pick<Key, "callback_urls" | "allowed_origins" | "scopes" | "resource_ids">,
) {
  return (
    key.callback_urls.includes(studioCallback) &&
    key.allowed_origins.includes(studioIssuer) &&
    key.scopes.includes("openapi:read") &&
    key.resource_ids.includes("external:api-studio")
  );
}
type KeyWrite =
  | {
      revision: number;
      expires_at: string;
      scopes: string[];
      resource_ids: string[];
      allowed_origins: string[];
      callback_urls: string[];
      logout_urls: string[];
    }
  | { revision: number; overlap_seconds: number }
  | { revision: number; reason: string };

/** Render registrar-only key metadata and lifecycle actions. The API independently checks
 * session authority, same-origin JSON writes and revision preconditions on every request.
 */
export function CredentialsPanel({ record }: { record: ReturnType<typeof registryView> }) {
  const [keys, setKeys] = useState<Key[]>([]);
  const [secure, setSecure] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState<z.infer<typeof revealSchema> | null>(null);
  const [notice, setNotice] = useState("");
  const [expires, setExpires] = useState("");
  const [preset, setPreset] = useState<"generic" | "studio">("generic");
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [action, setAction] = useState<{ kind: "rotate" | "revoke"; id: string } | null>(null);
  const [overlap, setOverlap] = useState(0);
  const [reason, setReason] = useState("retired");
  const lock = useRef(false);
  // The hosted preset has a fixed trusted issuer. An arbitrary callback must never
  // determine where Studio sends credentials or login requests.
  const studioAvailable = !!reveal && supportsHostedStudio(reveal);
  const studioConfig =
    reveal && preset === "studio" && studioAvailable
      ? [
          "STUDIO_OAUTH_ISSUER=" + studioIssuer,
          "STUDIO_OAUTH_CALLBACK=" + studioCallback,
          "STUDIO_EXTENSION_ID=" + record.extension_id,
          "STUDIO_EXTENSION_KEY_ID=" + reveal.key_id,
          "STUDIO_EXTENSION_KEY_SECRET=" + reveal.secret,
          "STUDIO_EXECUTION_ENABLED=false",
        ].join("\n")
      : "";
  const base = `/api/extensions/v1/registry/${encodeURIComponent(record.extension_id)}/keys`;
  const canIssue = secure && record.status === "ACTIVE" && record.approved_revision !== null;
  const fields = [
    "scopes",
    "resource_ids",
    "allowed_origins",
    "callback_urls",
    "logout_urls",
  ] as const;

  async function load() {
    const response = await fetch(base, { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) throw new Error("Unable to load credential metadata.");
    const data = listSchema.parse(await response.json());
    setKeys(data.items);
  }

  useEffect(() => {
    setSecure(window.location.protocol === "https:");
    let live = true;
    fetch(base, { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = listSchema.parse(await response.json());
        if (live) setKeys(data.items);
      })
      .catch(() => {
        if (live) setError("Unable to load credential metadata.");
      });
    return () => {
      live = false;
    };
  }, [base]);

  useEffect(() => {
    // A restored page must not reveal a secret from the browser's back/forward cache.
    const clear = () => setReveal(null);
    window.addEventListener("pagehide", clear);
    window.addEventListener("popstate", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("popstate", clear);
    };
  }, []);

  async function copyValue(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied.");
    } catch {
      setNotice("Copy failed. Select and copy the value manually.");
    }
  }

  async function write(path: string, body: KeyWrite, expectsSecret: boolean) {
    if (lock.current || reveal) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      // Browsers attach Origin for JSON POSTs; the server checks it against its own origin.
      const response = await fetch(base + path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if (!response.ok) {
        setError(
          response.status === 409
            ? "Revision conflict. Refresh the registry and compare the approved revision before retrying."
            : response.status === 403
              ? "Access denied."
              : "Request failed. Check the settings before retrying.",
        );
      } else if (expectsSecret) {
        const data = revealSchema.parse(await response.json());
        setReveal(data);
        setPreset("generic");
        setAction(null);
      } else {
        setNotice("Credential revoked.");
        setAction(null);
      }
    } catch {
      // A lost response may follow a committed issuance. Never automatically repeat it.
      setError(
        expectsSecret
          ? "Outcome uncertain. Inspect the key list, revoke any unexpected key and issue a replacement."
          : "Outcome uncertain. Refresh credential metadata before retrying.",
      );
    } finally {
      try {
        await load();
      } catch {
        setError("Unable to refresh metadata. Check the key list before retrying.");
      }
      lock.current = false;
      setBusy(false);
    }
  }

  function issue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canIssue || !expires || !record.approved_revision) return;
    const date = new Date(expires);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
      setError("Choose a future expiry.");
      return;
    }
    void write(
      "",
      {
        revision: record.approved_revision,
        expires_at: date.toISOString(),
        scopes: selected.scopes ?? [],
        resource_ids: selected.resource_ids ?? [],
        allowed_origins: selected.allowed_origins ?? [],
        callback_urls: selected.callback_urls ?? [],
        logout_urls: selected.logout_urls ?? [],
      },
      true,
    );
  }

  function confirmAction() {
    if (!action || !record.approved_revision || (action.kind === "rotate" && !canIssue)) return;
    if (action.kind === "rotate" && (!Number.isInteger(overlap) || overlap < 0 || overlap > 300)) {
      setError("Overlap must be between 0 and 300 seconds.");
      return;
    }
    if (action.kind === "revoke" && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(reason)) {
      setError("Enter a reason using letters, numbers, dots, underscores, colons or hyphens.");
      return;
    }
    void write(
      `/${encodeURIComponent(action.id)}/${action.kind}`,
      {
        revision: record.approved_revision,
        ...(action.kind === "rotate" ? { overlap_seconds: overlap } : { reason }),
      },
      action.kind === "rotate",
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Credentials</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!secure && (
          <p role="status">
            Issuing and rotating credentials require HTTPS. Listing and revocation remain available.
          </p>
        )}
        <p>Approval alone issues no key. Credentials are restricted to the approved policy.</p>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {reveal && (
          <section aria-label="One-time credential" className="space-y-2">
            <p role="status">Copy the secret now. It will not be shown again.</p>
            <p>Key ID: {reveal.key_id}</p>
            <code className="break-all">{reveal.secret}</code>
            <Button type="button" onClick={() => void copyValue(reveal.key_id)}>
              Copy key ID
            </Button>
            <label className="block">
              Installation
              <select value={preset} onChange={(e) => setPreset(e.target.value as typeof preset)}>
                <option value="generic">Other installation</option>
                {studioAvailable && <option value="studio">Hosted API Studio</option>}
              </select>
            </label>
            {studioConfig && (
              <section className="space-y-2" aria-label="Studio configuration">
                <h3>Studio installation configuration</h3>
                <p>
                  Update the protected /etc/eduai-api-studio.env service environment. Preserve other
                  settings and restart the Studio service. Execution remains disabled.
                </p>
                <pre className="overflow-x-auto whitespace-pre-wrap">{studioConfig}</pre>
                <Button type="button" onClick={() => void copyValue(studioConfig)}>
                  Copy complete configuration
                </Button>
              </section>
            )}
            {!studioConfig && (
              <p>
                Install these values in your integration's protected service environment and restart
                the service. Preserve existing settings.
              </p>
            )}
            <Button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    await navigator.clipboard.writeText(reveal.secret);
                    setNotice("Secret copied.");
                  } catch {
                    setNotice("Copy failed. Select and copy the secret manually.");
                  }
                })();
              }}
            >
              Copy secret
            </Button>
            <Button
              type="button"
              onClick={() => {
                setReveal(null);
                setNotice("Secret dismissed.");
              }}
            >
              Dismiss secret
            </Button>
          </section>
        )}
        {keys.length === 0 && <p>No credentials to display.</p>}
        {keys.map((key) => (
          <section key={key.key_id} className="space-y-2 border rounded p-3">
            <p className="break-all">
              {key.key_id} · {key.status} · {key.display_prefix}
            </p>
            <p>
              Revision {key.revision} · Expires {key.expires_at}
            </p>
            <p className="break-all">Scopes: {key.scopes.join(", ") || "None"}</p>
            <p className="break-all">Resources: {key.resource_ids.join(", ") || "None"}</p>
            <p className="break-all">Origins: {key.allowed_origins.join(", ") || "None"}</p>
            <p className="break-all">Callbacks: {key.callback_urls.join(", ") || "None"}</p>
            <p className="break-all">Logout URLs: {key.logout_urls.join(", ") || "None"}</p>
            {key.previous_key_id && <p>Predecessor: {key.previous_key_id}</p>}
            {key.overlap_until && <p>Predecessor cutoff: {key.overlap_until}</p>}
            {key.status === "ACTIVE" && canIssue && (
              <Button
                type="button"
                disabled={busy || !!reveal}
                onClick={() => {
                  setAction({ kind: "rotate", id: key.key_id });
                  setOverlap(0);
                }}
              >
                Rotate
              </Button>
            )}
            {key.status !== "REVOKED" && record.approved_revision !== null && (
              <Button
                type="button"
                disabled={busy || !!reveal}
                onClick={() => {
                  setAction({ kind: "revoke", id: key.key_id });
                  setReason("retired");
                }}
              >
                Revoke
              </Button>
            )}
          </section>
        ))}
        {action && (
          <section className="space-y-2" aria-label="Confirm credential action">
            <p>
              {action.kind === "rotate" ? "Rotate" : "Revoke"} {action.id}?
            </p>
            {action.kind === "rotate" ? (
              <>
                <Label htmlFor="key-overlap">Overlap seconds (0–300)</Label>
                <input
                  id="key-overlap"
                  type="number"
                  min={0}
                  max={300}
                  value={overlap}
                  onChange={(e) => setOverlap(Number(e.target.value))}
                />
                <p>Use zero for immediate cutoff. Revoke immediately if compromised.</p>
              </>
            ) : (
              <>
                <Label htmlFor="key-reason">Reason</Label>
                <input id="key-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              </>
            )}
            <Button type="button" disabled={busy || !!reveal} onClick={confirmAction}>
              Confirm {action.kind}
            </Button>
            <Button type="button" onClick={() => setAction(null)}>
              Cancel
            </Button>
          </section>
        )}
        {canIssue && record.approved_policy && (
          <form className="space-y-2" onSubmit={issue}>
            <h3>Issue credential</h3>
            <p className="text-sm">Select only the approved permissions needed by this key.</p>
            {fields.map((field) => (
              <fieldset key={field}>
                <legend>{field.replaceAll("_", " ")}</legend>
                {record.approved_policy?.[field].map((value) => (
                  <label key={value} className="block break-all">
                    <input
                      type="checkbox"
                      checked={(selected[field] ?? []).includes(value)}
                      onChange={(e) => {
                        setSelected((old) => ({
                          ...old,
                          [field]: e.target.checked
                            ? [...(old[field] ?? []), value]
                            : (old[field] ?? []).filter((v) => v !== value),
                        }));
                      }}
                    />{" "}
                    {value}
                  </label>
                ))}
              </fieldset>
            ))}
            <Label htmlFor="key-expires">Expiry (local time)</Label>
            <p className="text-xs">
              Choose a future time in your local timezone.
              {expires &&
                Number.isFinite(new Date(expires).getTime()) &&
                " UTC: " + new Date(expires).toISOString()}
            </p>
            <input
              id="key-expires"
              type="datetime-local"
              required
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
            <Button type="submit" disabled={busy || !!reveal}>
              Issue credential
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
