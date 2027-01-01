# API Studio documentation pilot rollout

This runbook applies to the HTTPS development host only. It does not authorize
a live registration, flag change or deployment. The registrar and deployment
operator must approve the target, owner, pilot account, quota and expiry.

## Deployment handoff

Core release `studio-integration-a728d13a7` is active on edu-dev1. Health passed, the documentation pilot is enabled, and unauthenticated OpenAPI requests return 401. No live extension keys existed when the flag was enabled. Execution remains unconfigured. The previous release and Apache configuration are recorded in `/var/backups/eduai/studio-integration-a728d13a7/rollback.txt`.

The development Apache virtual host excludes OAuth query strings from access logs. The host configuration is Ansible managed, so carry the equivalent change into its configuration source before a future rerun.

Studio commit `4087f75` is on [PR 1](https://github.com/EduAI-Lab/eduai-api-studio/pull/1). Clean install, typecheck, tests, build and smoke passed. Automatic approval review rejected a direct default-branch push. Merge the PR through the normal review workflow after explicit approval, then verify the self-hosted deployment. Do not deploy the feature branch around this gate.

Registration and pilot assignment remain pending. An authenticated registrar must approve the proposed policy, issue the dedicated key, place its secret in the protected Studio environment and assign a selected eligible Developer. Enable Studio OAuth only after that configuration is complete. Do not grant access to all developers. Verify live consent and revocation after activation. Execution requires the separate provider and budget checks below.

## Before staging

- Verify the reviewed Core and standalone Studio commits, passing CI, migration
  status, current release IDs and rollback records. Check the actual deployment
  broker and runner configuration for each repository before invoking them.
  The repositories have independent release lifecycles.
- Run Core type checks, extension unit and PostgreSQL integration tests, and
  `npm run openapi:consumer-check`. Run Studio `npm run verify` and exercise
  the HTTPS proxy. Confirm Developer revocation and legacy flows in tests.
- Verify the public callback is exactly
  `https://edu-dev1.ok.ubc.ca/eduai-api-studio/oauth/callback` and that
  Core's trusted public origin is `https://edu-dev1.ok.ubc.ca`. Redact OAuth
  query strings in proxy logs. Verify the Studio service can read its protected
  credential file and that browser responses never contain the secret.
- Keep `EXTENSION_CAMPUS_MODEL` and `EXTENSION_DAILY_REQUEST_LIMIT` unset.
  Assess all existing private consumers before changing
  `EXTENSION_CONSUMER_ENABLED`. Leave it off until the approved HTTPS pilot.

## Register through the registrar workspace

1. An active Core administrator signs in to **Admin → Extensions**. Search
   existing registrations for EduAI API Studio and compare owner, exact URL
   and policy before creating anything. Reuse the matching record. If several
   match or a previous write had an uncertain outcome, stop and reconcile the
   audit history. Never create a second registration to resolve a conflict.
2. For a new record, select **Register an extension**, set the approved owner
   and enter the fields in [the proposed policy](api-studio-registration.json).
   Quotas are proposed starting values and require registrar approval. An empty
   logout URL list is intentional for local Studio logout and token revocation.
   Add an exact logout URL only if the reviewed flow uses a Core redirect.
3. Define the developer role using [the role proposal](api-studio-developer-role.json).
   Include the current draft revision in the role command. Each role change
   creates a new revision. Refresh after each write and inspect the resulting
   policy. Require live Developer access and keep the role nonprivileged.
   If the editor lacks the Core permissions field, use the registrar's
   authenticated same-origin JSON role endpoint
   `PUT /api/extensions/v1/registry/{extensionId}/roles/developer` with the
   role proposal plus `revision`. The endpoint requires a live registrar
   session. Never copy session cookies into a script or log.
4. Submit the current draft. Independently verify the exact origin and approve
   the pending revision with the current version. Check the active revision and
   ensure only `openapi:read` is present. On conflict refresh and compare.
5. Under **Credentials**, inspect existing active keys first. If none is
   suitable, issue one key with the approved expiry, scope, resource, origin
   and exact callback. Save the one-time secret directly to the protected
   Studio service environment using the approved secret management process.
   Never paste it into a shell command, ticket, browser storage or logs.
   Record the key ID only. If delivery is uncertain, inspect metadata, revoke
   the possibly issued key and issue a replacement. Do not retry issuance
   blindly.
6. Choose the pilot account from the existing authorized Core user management
   view. Verify it is active, non-test, non-temporary and currently has
   Developer access. Obtain its opaque Core user ID through the authorized
   view or approved internal lookup without exporting names or email.
   Under **Assignments**, inspect current-revision assignments and grant
   that user the developer role on `external:api-studio` only if absent.
   Verify the resulting assignment and record its ID. Do not grant access to
   every developer or infer eligibility from a user-supplied identifier.

## Stage and activate

Use the existing repository-specific self-hosted runner and deployment broker
with reviewed release IDs. Preserve current configuration, backups and rollback
records. Capture stdout and stderr in an access-restricted temporary log for
each deployment. For interactive commands use tee with pipeline failure
propagation, report the log location, read the log after exit, verify the
result and delete the temporary log after diagnostics. Do not print secrets.

Stage and verify Core and Studio separately. With operator approval, enable the
consumer flag on the verified HTTPS development origin and restart Core through
the approved deployment process. Keep execution disabled. Verify hosted login,
callback, role consent, JSON/YAML equivalence, denied unassigned and revoked
users, rejected execution, and existing legacy workflows. Check logs for
credential leakage. Record request IDs without recording authorization queries.

## Rollback

Disable Studio's extension flow or restore the previous Studio release first.
Suspend the registration and revoke keys if access must stop immediately.
Suspension invalidates credentials, so issue new credentials after recovery.
Assess other consumers before disabling the global flag and restarting Core.
Retain audit records, ledger data, encryption secrets and rollback records.
Verify health and denial of the retired credential after rollback.

## Optional execution pilot

Separate approval is required after documentation-only acceptance. Select an
approved campus model and budget, set a positive daily limit, and verify the
scheduler and five-minute replay cleanup job. Provision the stable private
idempotency encryption secret. Verify provider request-ID preservation and
single dispatch and debit after ambiguous failures using the actual provider.
Require explicit user confirmation, idempotency keys and transaction polling.
Never redispatch UNKNOWN outcomes. Test budget exhaustion and provider failure.
Approve a new policy revision, issue new restricted keys and reassign the
pilot account for that revision. Keep live writes off until separately approved.
