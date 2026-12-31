/** Read-only activity and simulated consumer documentation for the management route. */
import { Form, useSearchParams } from "react-router";
import type { loadExtensionReports } from "../../lib/extensions-v1/reports.server";
import type { registryView } from "../../lib/extensions-v1/registry/service";

/** Render only the server's redacted report. The preview cannot grant or execute operations. */
export function ExtensionReports({
  record,
  reports,
}: {
  record: ReturnType<typeof registryView>;
  reports: Awaited<ReturnType<typeof loadExtensionReports>>;
}) {
  const [params] = useSearchParams();
  const fields = ["txn", "key", "role", "resource"];
  return (
    <section aria-label="Activity and developer documentation" className="space-y-4">
      <h2 className="text-xl font-semibold">Activity and developer documentation</h2>
      <Form method="get" className="flex flex-wrap items-end gap-3">
        {Array.from(params.entries())
          .filter(([name]) => !fields.includes(name))
          .map(([name, value], index) => (
            <input key={index} type="hidden" name={name} value={value} />
          ))}
        <label className="flex flex-col">
          Transaction ID
          <input
            name="txn"
            defaultValue={reports.selection.txn}
            maxLength={100}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          />
        </label>
        <label className="flex flex-col">
          Key
          <select
            name="key"
            defaultValue={reports.selection.key}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            <option value="">Select key</option>
            {reports.choices.keys.map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          Role
          <select
            name="role"
            defaultValue={reports.selection.role}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            <option value="">Select role</option>
            {reports.choices.roles.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          Resource
          <select
            name="resource"
            defaultValue={reports.selection.resource}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            <option value="">Select resource</option>
            {reports.choices.resources.map((resource) => (
              <option key={resource} value={resource}>
                {resource}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
        >
          Update report
        </button>
      </Form>
      <h3 className="font-semibold">Redacted transactions</h3>
      <p>
        {reports.total} transactions for {record.extension_id}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              <th>Transaction</th>
              <th>Key</th>
              <th>Role</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {reports.transactions.map((row) => (
              <tr key={row.transaction_id}>
                <td>{row.transaction_id}</td>
                <td>{row.key_id}</td>
                <td>{row.role_id}</td>
                <td>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!reports.transactions.length && <p>No matching transactions.</p>}
      <h3 className="font-semibold">Current UTC minute quota</h3>
      <p>Resets at {reports.quota.reset_at}</p>
      {reports.quota.limits && (
        <p>
          Configured per minute · Application {reports.quota.limits.requests_per_minute}, key{" "}
          {reports.quota.limits.requests_per_key_per_minute}, actor{" "}
          {reports.quota.limits.requests_per_actor_per_minute}
        </p>
      )}
      <p>Usage totals across all keys and actors for this extension</p>
      <ul>
        {reports.quota.counts.map((row) => (
          <li key={row.dimension}>
            {row.dimension}: {row.count}
          </li>
        ))}
      </ul>
      <h3 className="font-semibold">Documentation preview (simulation)</h3>
      <p>
        This policy simulation does not verify an actor assignment or change grants. Actual access
        is checked at request time.
      </p>
      {reports.preview.canExecute && !reports.preview.docs && (
        <p>This combination may run completions without access to the OpenAPI document.</p>
      )}
      {reports.preview.docs ? (
        <>
          <ul>
            {reports.preview.operations.map((operation) => (
              <li key={operation}>{operation}</li>
            ))}
          </ul>
          <details>
            <summary>Projected OpenAPI document</summary>
            <pre className="overflow-x-auto">
              {JSON.stringify(reports.preview.document, null, 2)}
            </pre>
          </details>
          <p>
            Download is available in this simulation. Use the backend request template with your own
            authorized token.
          </p>
          <pre className="overflow-x-auto">
            GET /api/extensions/v1/openapi.json{"\n"}Authorization: Bearer &lt;ACCESS_TOKEN&gt;
          </pre>
        </>
      ) : (
        <p>Download disabled. Select an active key, role and resource with openapi:read.</p>
      )}
    </section>
  );
}
