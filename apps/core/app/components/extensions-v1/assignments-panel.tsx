/** Registrar controls for explicit role and resource assignments. The server
 * checks eligibility and invalidates existing grants when assignments change.
 */
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import type { registryView } from "~/lib/extensions-v1/registry/service";
import { AccountPicker, type RegistryAccount } from "./account-picker";

const rowsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      actorId: z.string(),
      roleId: z.string(),
      resourceId: z.string(),
      revision: z.number(),
      expiresAt: z.string().nullable(),
      revokedAt: z.string().nullable(),
    }),
  ),
});
const fieldClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";
type AssignmentWrite = {
  kind?: "eduai" | "extension";
  user_id?: string;
  subject_ref?: string;
  role_id?: string;
  resource_id?: string;
};
type Row = z.infer<typeof rowsSchema>["items"][number];

/** Only mount in the registrar workspace; the API independently authorizes every call. */
export function AssignmentsPanel({ record }: { record: ReturnType<typeof registryView> }) {
  const policy = record.approved_policy;
  const base =
    "/api/extensions/v1/registry/" + encodeURIComponent(record.extension_id) + "/assignments";
  const [rows, setRows] = useState<Row[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<"eduai" | "extension">(
    policy?.login_mode === "EXTENSION" ? "extension" : "eduai",
  );
  const [role, setRole] = useState("");
  const [resource, setResource] = useState("");
  const [account, setAccount] = useState<RegistryAccount | null>(null);
  async function refresh() {
    const res = await fetch(base, { cache: "no-store" });
    if (!res.ok) throw Error("Unable to load assignments.");
    setRows(rowsSchema.parse(await res.json()).items);
  }
  useEffect(() => {
    let mounted = true;
    fetch(base, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const data = rowsSchema.parse(await res.json());
        if (mounted) setRows(data.items);
      })
      .catch(() => {
        if (mounted) setMessage("Unable to load assignments.");
      });
    return () => {
      mounted = false;
    };
  }, [base]);
  async function write(url: string, body: AssignmentWrite) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok)
        throw Error(
          "Assignment request failed (" + res.status + "). Check the subject, role and resource.",
        );
      await refresh();
      setMessage("Assignment updated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to update assignment.");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const subject = String(form.get("subject") ?? "").trim();
    void write(base, {
      kind,
      ...(kind === "eduai" ? { user_id: account?.id } : { subject_ref: subject }),
      role_id: role,
      resource_id: resource,
    });
  }
  const active = record.status === "ACTIVE" && !!policy;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <h2 className="text-xl font-semibold">Role assignments</h2>
      <p className="text-sm text-muted-foreground">
        Assign an approved role for one resource. The subject must meet the role identity
        requirements and any applicable course access checks.
      </p>
      {active && policy && (
        <form onSubmit={submit} className="grid gap-3">
          <label>
            Identity provider
            <select
              className={fieldClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              {policy.login_mode !== "EXTENSION" && <option value="eduai">EduAI account</option>}
              {policy.login_mode !== "EDUAI" && (
                <option value="extension">Extension account</option>
              )}
            </select>
          </label>
          {kind === "eduai" ? (
            <AccountPicker
              label="EduAI account"
              value={account}
              onChange={setAccount}
              context={{
                purpose: "assignment",
                extensionId: record.extension_id,
                roleId: role,
                resourceId: resource,
              }}
            />
          ) : (
            <label>
              Extension subject reference
              <input
                className={fieldClass}
                name="subject"
                required
                maxLength={200}
                autoComplete="off"
              />
            </label>
          )}
          <label>
            Role
            <select
              className={fieldClass}
              required
              value={role}
              onChange={(e) => {
                setRole(e.target.value);
                setResource("");
                setAccount(null);
              }}
            >
              <option value="">Select role</option>
              {Object.keys(policy.roles).map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Resource
            <select
              className={fieldClass}
              required
              value={resource}
              onChange={(e) => {
                setResource(e.target.value);
                setAccount(null);
              }}
            >
              <option value="">Select resource</option>
              {(policy.roles[role]?.resource_ids ?? []).map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <button
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
            disabled={busy || (kind === "eduai" && !account)}
          >
            Grant role
          </button>
        </form>
      )}
      {!active && <p>Approve and activate a registration before granting roles.</p>}
      {message && <p role="status">{message}</p>}
      <ul className="divide-y">
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
          >
            <span className="break-all">
              {row.actorId} · {row.roleId} · {row.resourceId} · revision {row.revision}
              {row.revokedAt ? " · revoked" : row.expiresAt ? " · expires " + row.expiresAt : ""}
            </span>
            {!row.revokedAt && (
              <button
                className="underline"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Revoke this assignment and invalidate its grants?"))
                    void write(base + "/" + encodeURIComponent(row.id) + "/revoke", {});
                }}
              >
                Revoke
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
