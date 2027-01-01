/** Manifest proposals are validated on the server and previewed before entering the editor. */
import { useState } from "react";
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";

type Manifest = { version: 1; policy: RegistryPolicy };
type Preset = { id: string; label: string; manifest: Manifest };

/** Import local JSON only. No remote URLs are fetched and no credentials are accepted. */
export function ManifestImport({ onApply }: { onApply: (policy: RegistryPolicy) => void }) {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [json, setJson] = useState("");
  const [preview, setPreview] = useState<Manifest | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function loadPresets() {
    try {
      const response = await fetch("/api/extensions/v1/manifest");
      if (!response.ok) throw Error();
      const data = await response.json();
      setPresets(data.presets);
    } catch {
      setError("Unable to load presets. You can still paste a manifest.");
    }
  }
  async function validate() {
    setError("");
    setPreview(null);
    setBusy(true);
    try {
      const manifest: unknown = JSON.parse(json);
      const body = JSON.stringify({ manifest });
      if (new TextEncoder().encode(body).byteLength > 65536) {
        setError("Manifest request exceeds 64 KB.");
        return;
      }
      const response = await fetch("/api/extensions/v1/registry/manifest/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) {
        setError(
          data.issues
            ?.map((issue: { path: string; message: string }) => issue.path + ": " + issue.message)
            .join("; ") || "Manifest validation failed.",
        );
        return;
      }
      setPreview(data.manifest);
    } catch {
      setError("Invalid JSON or validation unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 rounded-lg border border-border p-3">
      <h3 className="font-semibold">Start from a manifest</h3>
      <p className="text-sm">
        Load a preset or provide versioned JSON. Review all proposed settings before applying.
      </p>
      <p className="text-sm">
        <a className="underline" href="/api/extensions/v1/manifest/openapi.json">
          Manifest schema
        </a>
        {" · "}
        <a
          className="underline"
          href="/api/extensions/v1/manifest"
          download="extension-manifest-template.json"
        >
          Download template and examples
        </a>
      </p>
      <button type="button" className="underline text-sm" onClick={() => void loadPresets()}>
        Load presets
      </button>
      {presets.map((preset) => (
        <button
          key={preset.id}
          type="button"
          className="ml-2 underline text-sm"
          onClick={() => {
            setJson(JSON.stringify(preset.manifest, null, 2));
            setPreview(null);
          }}
        >
          {preset.label}
        </button>
      ))}
      <label className="grid gap-1 text-sm">
        Manifest JSON
        <textarea
          className="w-full border rounded p-2"
          rows={5}
          value={json}
          onChange={(e) => {
            setJson(e.target.value);
            setPreview(null);
          }}
        />
      </label>
      <label className="block text-sm">
        Or upload a JSON file
        <input
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 65536) {
              setError("Manifest exceeds 64 KB.");
              return;
            }
            void file
              .text()
              .then((value) => {
                setJson(value);
                setPreview(null);
              })
              .catch(() => setError("Unable to read file."));
          }}
        />
      </label>
      <button
        type="button"
        disabled={busy || !json.trim()}
        onClick={() => void validate()}
        className="underline"
      >
        Validate and preview
      </button>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <section aria-label="Manifest preview" className="space-y-2">
          <h4 className="font-medium">Proposed settings</h4>
          <dl>
            {Object.entries(preview.policy).map(([key, value]) => (
              <div key={key} className="border-t py-1">
                <dt className="font-medium">{key.replaceAll("_", " ")}</dt>
                <dd className="break-all whitespace-pre-wrap text-sm">
                  {JSON.stringify(value, null, 2)}
                </dd>
              </div>
            ))}
          </dl>
          <button
            type="button"
            className="underline"
            onClick={() => {
              onApply(preview.policy);
              setPreview(null);
            }}
          >
            Apply reviewed proposal
          </button>
        </section>
      )}
    </section>
  );
}
