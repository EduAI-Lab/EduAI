/** Restricted Phase 1 walkthrough. Every operation rechecks the Core session on the server. */
import { useState } from "react";
import { redirect, type LoaderFunctionArgs } from "react-router";
import { isActiveAdminUser } from "~/lib/api-keys/access.server";
import { getRequestSession } from "~/lib/auth/request-session.server";

/** Keep the rehearsal out of anonymous and non-registrar sessions. */
export async function loader({ request }: LoaderFunctionArgs) {
  const session = await getRequestSession(request);
  if (!session?.user) throw redirect("/auth/login");
  if (!(await isActiveAdminUser(session.user.id))) throw new Response("Forbidden", { status: 403 });
  return null;
}

const demo = {
  name: "Demo Learning",
  app_url: "https://demo.example.org",
  allowed_origins: ["https://demo.example.org"],
  callback_urls: ["https://demo.example.org/callback"],
  logout_urls: ["https://demo.example.org/logout"],
  login_mode: "EDUAI",
  identity_policy: "OPTIONAL",
  scopes: ["completion:execute", "openapi:read"],
  resource_ids: ["course_demo"],
  quota: {
    requests_per_minute: 60,
    requests_per_key_per_minute: 30,
    requests_per_actor_per_minute: 5,
  },
};

/** Exercise preview and duplicate handling without exposing credentials or activating a registration. */
export default function ExtensionRehearsal() {
  const [reference, setReference] = useState("demo-phase1");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  async function run(action: "save" | "policy" | "mapping") {
    const create = action === "save";
    // This deliberately withdrawn synthetic enrollment demonstrates a denial even
    // when every application-side grant permits the operation.
    const grants = ["completion:execute"];
    const sample = {
      kind: "mapping",
      mapping: {
        loginMode: "BOTH",
        provider: "EXTENSION",
        identityPolicy: "OPTIONAL",
        privileged: false,
        verifiedIdentity: false,
        consent: { toEduAI: false, toExtension: false },
        actorRef: "actor_demo",
        extensionId: "ext_demo",
        assignmentExtensionId: "ext_demo",
        revision: 1,
        approvedRevision: 1,
        requestedScope: grants[0],
        application: grants,
        key: grants,
        role: grants,
        resource: grants,
        account: { linked: true, grants: [] },
      },
    };
    setBusy(true);
    try {
      const response = await fetch("/api/extensions/v1/registry" + (create ? "" : "/preview"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          create ? { ...demo, client_reference: reference } : action === "mapping" ? sample : demo,
        ),
      });
      const result = await response.json();
      const message = response.ok
        ? create
          ? [reference, result.status, result.extension_id].join(" / ")
          : action === "mapping"
            ? "Withdrawn student / " + result.result.result + " / " + result.result.reason
            : "Policy validated. No record was saved."
        : (result.error ?? "Request failed");
      setHistory((previous) => [response.status + " · " + message, ...previous].slice(0, 8));
    } catch {
      setHistory((previous) => [
        "Could not read the response. Check your session and retry.",
        ...previous,
      ]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-6 py-12">
      <p className="text-sm font-semibold uppercase tracking-wide">EduAI / Extension registry</p>
      <h1 className="text-3xl font-semibold">Test a registration</h1>
      <p>
        Preview the sample policy, then save a draft twice with the same reference. Both saves
        should point to one draft. This cannot issue a key or grant access.
      </p>
      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">Demo Learning · demo.example.org</summary>
        <pre className="mt-3 overflow-auto text-sm">{JSON.stringify(demo, null, 2)}</pre>
      </details>
      <label className="block">
        Test reference
        <input
          className="mt-2 block w-full rounded-md border bg-transparent px-3 py-2"
          maxLength={64}
          disabled={busy}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <button
          className="rounded-md border px-4 py-2"
          disabled={busy}
          onClick={() => run("policy")}
        >
          Preview policy
        </button>
        <button
          className="rounded-md border px-4 py-2"
          disabled={busy}
          onClick={() => run("mapping")}
        >
          Test withdrawn student
        </button>
        <button
          className="rounded-md bg-blue-700 px-4 py-2 text-white disabled:opacity-50"
          disabled={busy || !reference.trim()}
          onClick={() => run("save")}
        >
          Save test draft
        </button>
      </div>
      <section aria-live="polite">
        <h2 className="font-semibold">Results</h2>
        {busy && <p>Checking registration…</p>}
        <ol className="mt-2 space-y-2 break-words font-mono text-sm">
          {history.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      </section>
    </main>
  );
}
