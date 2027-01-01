/** Human-facing registry editor. The server independently checks ownership and authority. */
import { useState, type FormEvent, type ReactNode } from "react";
import type { registryView } from "~/lib/extensions-v1/registry/service";
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";
import { identityPolicies, loginModes } from "~/lib/extensions-v1/catalog";
import { corePermissions } from "~/lib/extensions-v1/registry/roles";
import {
  emptyPolicy,
  knownScopes,
  lines,
  policyChanges,
  policyPayload,
} from "./registration-policy";
import { registryWrite, type RegistryWriteBody } from "./registration-http";

type RecordView = ReturnType<typeof registryView>;
type Props = { record: RecordView | null; registrar: boolean; onSaved: (id: string) => void };

const inputClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary";
const buttonClass =
  "rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const primaryClass = buttonClass + " bg-primary text-primary-foreground hover:bg-primary/90";

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      <span>{label}</span>
      {children}
      {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}

function LinesField({
  label,
  initial,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  initial: string[];
  onChange: (v: string[]) => void;
  hint?: string;
  disabled: boolean;
}) {
  const [value, setValue] = useState(initial.join("\n"));
  return (
    <Field label={label} hint={hint ?? "One value per line."}>
      <textarea
        className={inputClass}
        rows={3}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          setValue(e.target.value);
          onChange(lines(e.target.value));
        }}
      />
    </Field>
  );
}

/** A new record requires a registrar. Owners can save drafts and submit their own record. */
export function RegistrationEditor(props: Props) {
  const key = props.record ? props.record.extension_id + ":" + props.record.version : "new";
  return <Editor key={key} {...props} />;
}

function Editor({ record, registrar, onSaved }: Props) {
  const [policy, setPolicy] = useState<RegistryPolicy>(() =>
    structuredClone(record?.policy ?? record?.approved_policy ?? emptyPolicy()),
  );
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [verified, setVerified] = useState<string[]>([]);
  const [confirm, setConfirm] = useState("");
  const [dirty, setDirty] = useState(false);
  const [roleId, setRoleId] = useState("student");
  const [roleScopes, setRoleScopes] = useState<string[]>([]);
  const [roleResources, setRoleResources] = useState("");
  const [roleIdentity, setRoleIdentity] = useState<RegistryPolicy["identity_policy"]>("OPTIONAL");
  const [rolePrivileged, setRolePrivileged] = useState(false);
  const [roleCorePermissions, setRoleCorePermissions] = useState<string[]>([]);
  const [roleOutbound, setRoleOutbound] = useState<RegistryPolicy["identity_policy"]>("OPTIONAL");
  const [roleInbound, setRoleInbound] = useState<RegistryPolicy["identity_policy"]>("OPTIONAL");
  const editable = (!record && registrar) || !!(record && record.status !== "REVOKED");
  const base = record ? "/" + encodeURIComponent(record.extension_id) : "";
  const update = <K extends keyof RegistryPolicy>(field: K, value: RegistryPolicy[K]) => {
    setPolicy((p) => ({ ...p, [field]: value }));
    setDirty(true);
  };
  async function send(path: string, method: string, body: RegistryWriteBody) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await registryWrite(path, method, body);
      onSaved(result.extension_id ?? record!.extension_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    if (!policy.name.trim() || !policy.app_url || !policy.allowed_origins.length) {
      setError("Enter an application name, URL and at least one allowed origin.");
      return;
    }
    void send(base, record ? "PATCH" : "POST", {
      ...policyPayload(policy),
      ...(record ? { revision: record.revision } : owner.trim() ? { owner_id: owner.trim() } : {}),
    });
  }
  function action(name: string) {
    if (!record) return;
    const candidate = ["submit", "approve", "reject"].includes(name);
    const revision = candidate ? record.revision : record.approved_revision;
    if (!revision) return;
    if (name === "revoke" && confirm !== record.extension_id) {
      setError("Enter the application ID to confirm revocation.");
      return;
    }
    if (
      ["reject", "suspend", "revoke"].includes(name) &&
      !/^[a-zA-Z0-9_.:-]{1,100}$/.test(reason)
    ) {
      setError("Enter a reason code using letters, numbers, dots, underscores, colons or hyphens.");
      return;
    }
    const body: RegistryWriteBody = { revision, version: record.version };
    if (name === "approve") body.verified_origins = verified;
    if (["reject", "suspend", "revoke"].includes(name)) body.reason = reason;
    void send(base + "/" + name, "POST", body);
  }
  const changes = policyChanges(record?.approved_policy ?? null, policy);
  if (!record && !registrar) return <p>Only a registrar can create an application.</p>;
  return (
    <section className="space-y-5 text-foreground">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold">{record ? policy.name : "Register an extension"}</h2>
        {record && (
          <p className="text-sm text-muted-foreground">
            {record.extension_id} · Owner {record.owner_id} · {record.status} · Revision{" "}
            {record.revision ?? "none"} · Approved {record.approved_revision ?? "none"}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Approval establishes a policy ceiling. It issues no credential.
        </p>
      </header>
      {error && (
        <div
          role="alert"
          tabIndex={-1}
          className="rounded-md border border-destructive p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      <form onSubmit={save} className="space-y-4 rounded-lg border border-border p-4">
        <h3 className="font-semibold">Application policy</h3>
        <fieldset disabled={!editable || busy} className="grid gap-4 md:grid-cols-2">
          <Field label="Application name">
            <input
              className={inputClass}
              required
              value={policy.name}
              onChange={(e) => update("name", e.target.value)}
            />
          </Field>
          <Field label="Application URL">
            <input
              className={inputClass}
              type="url"
              required
              value={policy.app_url}
              onChange={(e) => update("app_url", e.target.value)}
            />
          </Field>
          {!record && (
            <Field label="Owner user ID" hint="Leave blank to use your own account.">
              <input
                className={inputClass}
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
              />
            </Field>
          )}
          <LinesField
            label="Allowed origins"
            initial={policy.allowed_origins}
            disabled={!editable || busy}
            onChange={(v) => update("allowed_origins", v)}
            hint="Exact HTTPS origins, one per line."
          />
          <LinesField
            label="Callback URLs"
            initial={policy.callback_urls}
            disabled={!editable || busy}
            onChange={(v) => update("callback_urls", v)}
          />
          <LinesField
            label="Logout URLs"
            initial={policy.logout_urls}
            disabled={!editable || busy}
            onChange={(v) => update("logout_urls", v)}
          />
          <Field label="Login mode">
            <select
              className={inputClass}
              value={policy.login_mode}
              onChange={(e) => update("login_mode", e.target.value as RegistryPolicy["login_mode"])}
            >
              {loginModes.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="Identity policy" hint="Required identity needs verified proof and consent.">
            <select
              className={inputClass}
              value={policy.identity_policy}
              onChange={(e) =>
                update("identity_policy", e.target.value as RegistryPolicy["identity_policy"])
              }
            >
              {identityPolicies.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          {policy.login_mode !== "EDUAI" && (
            <>
              {(["issuer", "audience", "verifier"] as const).map((field) => (
                <Field key={field} label={field}>
                  <input
                    className={inputClass}
                    required
                    value={policy[field] ?? ""}
                    onChange={(e) => update(field, e.target.value)}
                  />
                </Field>
              ))}
              <p className="text-sm text-muted-foreground">
                {policy.login_mode === "BOTH"
                  ? "Account linking requires fresh proof from both systems."
                  : "External login requires reviewed issuer configuration."}
              </p>
            </>
          )}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Application scopes</legend>
            {knownScopes.map((scope) => (
              <label key={scope} className="flex gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={policy.scopes.includes(scope)}
                  onChange={(e) =>
                    update(
                      "scopes",
                      e.target.checked
                        ? [...policy.scopes, scope]
                        : policy.scopes.filter((s) => s !== scope),
                    )
                  }
                />
                {scope}
              </label>
            ))}
          </fieldset>
          <LinesField
            label="Resource IDs"
            initial={policy.resource_ids}
            disabled={!editable || busy}
            onChange={(v) => update("resource_ids", v)}
            hint="One exact ID per line. Empty grants allow no resources."
          />
          <LinesField
            label="Core → extension fields"
            initial={policy.disclosure.core_to_extension}
            disabled={!editable || busy}
            onChange={(v) => update("disclosure", { ...policy.disclosure, core_to_extension: v })}
          />
          <LinesField
            label="Extension → Core fields"
            initial={policy.disclosure.extension_to_core}
            disabled={!editable || busy}
            onChange={(v) => update("disclosure", { ...policy.disclosure, extension_to_core: v })}
          />
          {(
            [
              "requests_per_minute",
              "requests_per_key_per_minute",
              "requests_per_actor_per_minute",
            ] as const
          ).map((field, i) => (
            <Field
              key={field}
              label={
                [
                  "Application requests / minute",
                  "Key requests / minute",
                  "Actor requests / minute",
                ][i]
              }
            >
              <input
                className={inputClass}
                type="number"
                min={1}
                max={100000}
                required
                value={policy.quota[field]}
                onChange={(e) =>
                  update("quota", { ...policy.quota, [field]: Number(e.target.value) })
                }
              />
            </Field>
          ))}
        </fieldset>
        {editable && (
          <button className={primaryClass} disabled={busy || (!!record && !dirty)} type="submit">
            {record ? "Save draft" : "Create draft"}
          </button>
        )}
      </form>
      {record && (
        <>
          <section className="space-y-2 rounded-lg border border-border p-4">
            <h3 className="font-semibold">Proposed changes</h3>
            <p className="text-sm text-muted-foreground">
              Compare the saved approval with the proposed settings. Potential risk increases
              require review.
            </p>
            {changes.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr>
                      <th>Setting</th>
                      <th>Approved</th>
                      <th>Proposed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {changes.map((c) => (
                      <tr key={c.field} className="border-t border-border align-top">
                        <th className="p-2">
                          {c.field}
                          {c.increased && (
                            <span className="block text-xs text-muted-foreground">Review risk</span>
                          )}
                        </th>
                        <td className="p-2 break-all">{JSON.stringify(c.before ?? null)}</td>
                        <td className="p-2 break-all">{JSON.stringify(c.after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>No changes.</p>
            )}
          </section>
          <section className="space-y-3 rounded-lg border border-border p-4">
            <h3 className="font-semibold">Review and lifecycle</h3>
            {dirty && (
              <p className="text-sm">
                Save or refresh your changes before taking a lifecycle action.
              </p>
            )}
            <fieldset disabled={busy || dirty} className="space-y-3">
              {record.candidate_status === "DRAFT" && (
                <button className={primaryClass} type="button" onClick={() => action("submit")}>
                  Submit for review
                </button>
              )}
              {registrar && record.candidate_status === "PENDING" && (
                <>
                  <p className="text-sm">Verify each origin independently before approving.</p>
                  {policy.allowed_origins.map((origin) => (
                    <label className="flex gap-2 text-sm" key={origin}>
                      <input
                        type="checkbox"
                        checked={verified.includes(origin)}
                        onChange={(e) =>
                          setVerified(
                            e.target.checked
                              ? [...verified, origin]
                              : verified.filter((o) => o !== origin),
                          )
                        }
                      />
                      Verified {origin}
                    </label>
                  ))}
                  <button
                    className={primaryClass}
                    disabled={verified.length !== policy.allowed_origins.length}
                    type="button"
                    onClick={() => action("approve")}
                  >
                    Approve
                  </button>{" "}
                  <button className={buttonClass} type="button" onClick={() => action("reject")}>
                    Return for edits
                  </button>
                </>
              )}
              {registrar && record.status === "ACTIVE" && (
                <button className={buttonClass} type="button" onClick={() => action("suspend")}>
                  Suspend
                </button>
              )}
              {registrar && record.status === "SUSPENDED" && (
                <button className={buttonClass} type="button" onClick={() => action("resume")}>
                  Resume
                </button>
              )}
              {registrar && ["ACTIVE", "SUSPENDED"].includes(record.status) && (
                <>
                  <p className="text-sm">Revocation permanently blocks all credentials.</p>
                  <Field label="Confirm application ID">
                    <input
                      className={inputClass}
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                    />
                  </Field>
                  <button className={buttonClass} type="button" onClick={() => action("revoke")}>
                    Revoke application
                  </button>
                </>
              )}
              {registrar && (
                <Field label="Reason code for rejection, suspension or revocation">
                  <input
                    className={inputClass}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
              )}
            </fieldset>
          </section>
          {registrar && record.status !== "REVOKED" && (
            <section className="space-y-3 rounded-lg border border-border p-4">
              <h3 className="font-semibold">Role grants</h3>
              <p className="text-sm text-muted-foreground">
                Defining a role creates a draft. It assigns no users.
              </p>
              <fieldset disabled={busy || dirty} className="grid gap-3 md:grid-cols-2">
                {Object.keys(policy.roles).length > 0 && (
                  <Field label="Load existing role">
                    <select
                      className={inputClass}
                      value=""
                      onChange={(e) => {
                        const id = e.target.value;
                        const role = policy.roles[id];
                        if (!role) return;
                        setRoleId(id);
                        setRoleScopes(role.scopes);
                        setRoleResources(role.resource_ids.join("\n"));
                        setRoleIdentity(role.identity_policy);
                        setRolePrivileged(role.privileged ?? id === "admin");
                        setRoleCorePermissions(role.core_permissions ?? []);
                        setRoleOutbound(role.eduai_to_extension ?? role.identity_policy);
                        setRoleInbound(role.extension_to_eduai ?? role.identity_policy);
                      }}
                    >
                      <option value="">Choose a role</option>
                      {Object.keys(policy.roles).map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field label="Role ID">
                  <input
                    className={inputClass}
                    value={roleId}
                    onChange={(e) => setRoleId(e.target.value)}
                  />
                </Field>
                <Field label="Resource IDs (one per line)">
                  <textarea
                    className={inputClass}
                    value={roleResources}
                    onChange={(e) => setRoleResources(e.target.value)}
                  />
                </Field>
                <fieldset>
                  <legend>Role scopes</legend>
                  {policy.scopes.map((scope) => (
                    <label key={scope} className="flex gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={roleScopes.includes(scope)}
                        onChange={(e) =>
                          setRoleScopes(
                            e.target.checked
                              ? [...roleScopes, scope]
                              : roleScopes.filter((s) => s !== scope),
                          )
                        }
                      />
                      {scope}
                    </label>
                  ))}
                </fieldset>
                {(
                  [
                    ["Identity policy", roleIdentity, setRoleIdentity],
                    ["Core → extension identity", roleOutbound, setRoleOutbound],
                    ["Extension → Core identity", roleInbound, setRoleInbound],
                  ] as const
                ).map(([label, value, set]) => (
                  <Field key={label} label={label}>
                    <select
                      className={inputClass}
                      value={value}
                      onChange={(e) => set(e.target.value as RegistryPolicy["identity_policy"])}
                    >
                      {identityPolicies.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </Field>
                ))}
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={rolePrivileged}
                    onChange={(e) => setRolePrivileged(e.target.checked)}
                  />
                  Privileged role
                </label>
                <fieldset>
                  <legend>Required live Core permissions</legend>
                  <p className="text-xs text-muted-foreground">
                    All selected permissions must be held by the linked Core account.
                  </p>
                  {corePermissions.map((permission) => (
                    <label key={permission} className="flex gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={roleCorePermissions.includes(permission)}
                        onChange={(e) =>
                          setRoleCorePermissions(
                            e.target.checked
                              ? [...roleCorePermissions, permission]
                              : roleCorePermissions.filter((p) => p !== permission),
                          )
                        }
                      />
                      {permission === "developer" ? "Developer access" : "Core administrator"}
                    </label>
                  ))}
                </fieldset>
                <button
                  className={buttonClass}
                  type="button"
                  onClick={() =>
                    void send(base + "/roles/" + encodeURIComponent(roleId), "PUT", {
                      revision: record.revision,
                      scopes: roleScopes,
                      resource_ids: lines(roleResources),
                      identity_policy: roleIdentity,
                      privileged: rolePrivileged,
                      core_permissions: roleCorePermissions,
                      eduai_to_extension: roleOutbound,
                      extension_to_eduai: roleInbound,
                    })
                  }
                >
                  Save role draft
                </button>
              </fieldset>
            </section>
          )}
        </>
      )}
    </section>
  );
}
