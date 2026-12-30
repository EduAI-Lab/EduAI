/** Offline migration comparisons for trusted, sanitized snapshots. This module has no write or provider access. */
import { extensionScopes, identityPolicies, loginModes } from "../catalog";

export interface MigrationManifest {
  consumer: string;
  mode: "dry_run";
  app_url: string;
  callback_urls: readonly string[];
  login_mode: string;
  identity_policy: string;
  resource_id: string;
  mappings: readonly { source_enrollment: string; role_id: string; scopes: readonly string[] }[];
}

export interface ComparisonCase {
  case: string;
  operation: string;
  before: "allow" | "deny" | "unknown";
  after: "allow" | "deny" | "unknown";
  disclosureChanged?: boolean;
}

/**
 * The caller resolves aliases and evaluates both policies in a read-only snapshot.
 * Unknown evidence blocks approval, and even an accepted loss needs separate review.
 */
export function compareMigration(
  manifest: MigrationManifest,
  snapshot: {
    revision: string;
    resourceId: string;
    complete: boolean;
    cases: readonly ComparisonCase[];
  },
) {
  const blocked = (reason: string) => ({ decision: "blocked" as const, reason });
  if (
    manifest.mode !== "dry_run" ||
    !manifest.consumer ||
    !manifest.resource_id ||
    !loginModes.some((mode) => mode === manifest.login_mode) ||
    !identityPolicies.some((policy) => policy === manifest.identity_policy) ||
    manifest.mappings.some(
      (mapping) =>
        !mapping.role_id ||
        !mapping.source_enrollment ||
        mapping.scopes.some((scope) => !extensionScopes.some((known) => known === scope)),
    )
  ) {
    return blocked("invalid_manifest");
  }
  if (
    !snapshot.complete ||
    !snapshot.revision ||
    snapshot.resourceId !== manifest.resource_id ||
    !snapshot.cases.length ||
    snapshot.cases.some((row) => row.before === "unknown" || row.after === "unknown")
  ) {
    return blocked("unknown_baseline");
  }
  const rows = snapshot.cases.map((row) => ({
    ...row,
    change:
      row.before === row.after
        ? ("unchanged" as const)
        : row.after === "allow"
          ? ("gain" as const)
          : ("loss" as const),
  }));
  const reason = rows.some((row) => row.change === "gain")
    ? "unapproved_gain"
    : rows.some((row) => row.disclosureChanged)
      ? "disclosure_change"
      : rows.some((row) => row.change === "loss")
        ? "review_loss"
        : null;
  return {
    snapshot: snapshot.revision,
    resource_id: snapshot.resourceId,
    rows,
    decision: reason ? ("blocked" as const) : ("reviewable" as const),
    reason,
  };
}
