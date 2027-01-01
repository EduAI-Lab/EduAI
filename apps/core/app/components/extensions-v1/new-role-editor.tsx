/** Stage role proposals for a new application. Saving uses separate registrar role commands. */
import { useState } from "react";
import type { RegistryPolicy } from "~/lib/extensions-v1/registry/policy";
import { corePermissions, roleIdSchema, type RolePolicy } from "~/lib/extensions-v1/registry/roles";
import { identityPolicies } from "~/lib/extensions-v1/catalog";

export function NewRoleEditor({
  policy,
  onChange,
}: {
  policy: RegistryPolicy;
  onChange: (roles: RegistryPolicy["roles"]) => void;
}) {
  const [id, setId] = useState("");
  const [role, setRole] = useState<RolePolicy>({
    scopes: [],
    resource_ids: [],
    identity_policy: "OPTIONAL",
  });
  const [error, setError] = useState("");
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h3 className="font-semibold">Define roles</h3>
      <p className="text-sm">
        A role limits access within the application policy. Assign accounts after approval.
      </p>
      <label className="grid gap-1">
        Load role
        <select
          value=""
          onChange={(e) => {
            setId(e.target.value);
            setRole(structuredClone(policy.roles[e.target.value]));
          }}
        >
          <option value="">Choose a staged role</option>
          {Object.keys(policy.roles).map((key) => (
            <option key={key}>{key}</option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        Role ID
        <input value={id} placeholder="developer" onChange={(e) => setId(e.target.value)} />
      </label>
      <p className="text-xs">Use a lowercase application-local name, such as developer.</p>
      <fieldset>
        <legend>Role scopes</legend>
        {policy.scopes.map((scope) => (
          <label key={scope} className="block">
            <input
              type="checkbox"
              checked={role.scopes.includes(scope)}
              onChange={(e) =>
                setRole({
                  ...role,
                  scopes: e.target.checked
                    ? [...role.scopes, scope]
                    : role.scopes.filter((s) => s !== scope),
                })
              }
            />{" "}
            {scope}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Role resources</legend>
        {policy.resource_ids.map((resource) => (
          <label key={resource} className="block">
            <input
              type="checkbox"
              checked={role.resource_ids.includes(resource)}
              onChange={(e) =>
                setRole({
                  ...role,
                  resource_ids: e.target.checked
                    ? [...role.resource_ids, resource]
                    : role.resource_ids.filter((r) => r !== resource),
                })
              }
            />{" "}
            {resource}
          </label>
        ))}
      </fieldset>
      {(["identity_policy", "eduai_to_extension", "extension_to_eduai"] as const).map((field) => (
        <label key={field} className="grid gap-1">
          {field.replaceAll("_", " ")}
          <select
            value={role[field] ?? role.identity_policy}
            onChange={(e) => setRole({ ...role, [field]: e.target.value })}
          >
            {identityPolicies.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
      ))}
      <p className="text-xs">
        OPTIONAL permits pseudonymous access and consent for display name. REQUIRED needs verified
        identity and consent.
      </p>
      <label className="block">
        <input
          type="checkbox"
          checked={!!role.privileged}
          onChange={(e) => setRole({ ...role, privileged: e.target.checked })}
        />{" "}
        Privileged role
      </label>
      <fieldset>
        <legend>Required live Core permissions</legend>
        {corePermissions.map((permission) => (
          <label key={permission} className="block">
            <input
              type="checkbox"
              checked={role.core_permissions?.includes(permission) ?? false}
              onChange={(e) =>
                setRole({
                  ...role,
                  core_permissions: e.target.checked
                    ? [...(role.core_permissions ?? []), permission]
                    : (role.core_permissions ?? []).filter((p) => p !== permission),
                })
              }
            />{" "}
            {permission}
          </label>
        ))}
        <p className="text-xs">The linked account must hold each permission at access time.</p>
      </fieldset>
      <button
        type="button"
        className="underline"
        onClick={() => {
          if (!roleIdSchema.safeParse(id).success) {
            setError("Enter a valid role ID.");
            return;
          }
          if (
            (role.privileged || id === "admin") &&
            [
              role.identity_policy,
              role.eduai_to_extension ?? role.identity_policy,
              role.extension_to_eduai ?? role.identity_policy,
            ].some((v) => v !== "REQUIRED")
          ) {
            setError("Privileged roles require identity in both directions.");
            return;
          }
          onChange({ ...policy.roles, [id]: role });
          setError("");
          setId("");
          setRole({ scopes: [], resource_ids: [], identity_policy: "OPTIONAL" });
        }}
      >
        Stage role
      </button>
      {error && <p role="alert">{error}</p>}
      <ul>
        {Object.keys(policy.roles).map((key) => (
          <li key={key}>
            {key}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => {
                const next = { ...policy.roles };
                delete next[key];
                onChange(next);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
