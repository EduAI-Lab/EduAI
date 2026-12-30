/** Admin-only synthetic extension walkthrough, rendered by the guarded rehearsal route. */
import { useState } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  PageHeading,
} from "@eduai/ui";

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
export function ExtensionRehearsalAdminView() {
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
    <div className="space-y-6 px-4 py-4 md:py-6 lg:px-6">
      <PageHeading
        heading="Extension Registration"
        subheading="Test extension registration and access decisions with synthetic data."
      />
      <Card>
        <CardHeader>
          <CardTitle>Test a registration</CardTitle>
          <CardDescription>
            Preview the sample policy, then save a draft twice with the same reference. Both saves
            should point to one draft. This cannot issue a key or grant access.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <details className="rounded-lg border p-4">
            <summary className="cursor-pointer font-medium">
              Demo Learning · demo.example.org
            </summary>
            <pre className="mt-3 overflow-auto text-sm">{JSON.stringify(demo, null, 2)}</pre>
          </details>
          <div className="space-y-2">
            <Label htmlFor="test-reference">Test reference</Label>
            <Input
              id="test-reference"
              maxLength={64}
              disabled={busy}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" disabled={busy} onClick={() => run("policy")}>
              Preview policy
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => run("mapping")}>
              Test withdrawn student
            </Button>
            <Button disabled={busy || !reference.trim()} onClick={() => run("save")}>
              Save test draft
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card aria-live="polite">
        <CardHeader>
          <CardTitle>Results</CardTitle>
        </CardHeader>
        <CardContent>
          {busy && <p>Checking registration…</p>}
          <ol className="space-y-2 break-words font-mono text-sm">
            {history.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
