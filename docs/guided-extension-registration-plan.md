# Guided extension registration proposal

## Goal

Simplify Admin → Extensions for registrars and delegated owners. Use a guided, resumable workflow, searchable EduAI account selection, clear field help, and a complete one-time configuration handoff after key issuance. Keep existing extension authentication, authorization and legacy integrations unchanged.

## Findings

- The registration editor asks for an owner user ID and the role-assignment panel asks for an EduAI user ID. Both require operators to find opaque IDs elsewhere.
- The existing API-access dialog already provides a debounced account-search pattern. Its endpoint filters for API grantable roles, so do not assume it covers all extension use cases.
- Registration, role definition, approval, key issuance and user assignment are separate authorized operations. Policy changes create revisions; credentials are shown once. These boundaries must remain enforced.
- The API Studio configuration currently needs an issuer, callback, extension ID, key ID and one-time secret. A registrar needs a complete handoff at the moment the secret is revealed.

## Proposed experience

1. **Choose application details.** Start blank, from an EduAI-provided Studio preset, or upload a versioned extension manifest. Show a preview and highlight missing values. Search for the owner or choose “My account.”
2. **Configure login and privacy.** Explain EduAI, extension-managed and combined login modes. Show issuer fields only when relevant. Explain pseudonymous, optional and required disclosure with examples of the data shared in each direction.
3. **Choose access.** Select application scopes and resources, set quotas, then define roles with their own scopes, resource restrictions and live Core permission requirements. Show the effective permissions and privacy policy for each role. Keep user assignments separate from role definitions.
4. **Review and submit.** Present a readable summary, changes from the approved revision, warnings and exact origins to verify. Save drafts and resume at the last completed step. A registrar explicitly verifies origins and approves the revision.
5. **Issue a key.** Select the approved subset and expiry. Display the key ID and secret once, with a clear warning and an installation-specific configuration panel. Support copy of individual values and the complete configuration only on explicit user action. Record only nonsecret metadata in audit events.
6. **Assign users and verify.** Search for eligible EduAI accounts, select role and resource, then grant access. Show status and a revoke action. Provide a test checklist for login, permitted OpenAPI access, denied access and sign-out.

The wizard should show progress, allow Back and Save draft, preserve entered values on validation errors, and distinguish draft changes from live policy. Existing registrations open at the appropriate step and retain the current approval until a new revision is approved. Avoid automatic approval or issuance.

## Searchable account picker

Build a shared accessible combobox for every EduAI account selector in the extension workspace, including owner and role assignments. Inventory other extension-related admin forms and replace any additional manual Core user ID entry. External subject references remain separate because they belong to the extension's identity system.

- Search by name or email after two characters, debounce requests, cancel stale responses and paginate results. Show name, email and relevant eligibility status to authorized registrars. Submit the selected opaque ID to existing APIs.
- Default the owner to the current registrar. Permit changing or clearing the selection. Show loading, empty, error and selected states, keyboard navigation and accessible labels.
- Use a registrar-only, bounded, no-store search endpoint. Return only necessary fields. Enforce active account and applicable permission requirements on the server at submission; recheck live role eligibility at authorization. Exclude temporary/test accounts from assignment and provide a reason when someone is ineligible.
- Reuse the existing dialog's interaction pattern where helpful. Do not expose the general user directory to extension consumers or delegated owners.

## Field explanations

Every editable field receives a short label, purpose, example and source or selection guidance. Use reusable help text and conditional descriptions for advanced options. Examples include

| Field | Guidance |
| --- | --- |
| Application URL | Public HTTPS base URL, e.g. https://edu-dev1.ok.ubc.ca/eduai-api-studio/ |
| Allowed origins | Scheme and host only, e.g. https://edu-dev1.ok.ubc.ca; copy from the app URL |
| Callback URL | Exact OAuth return URL, e.g. https://edu-dev1.ok.ubc.ca/eduai-api-studio/oauth/callback |
| Logout URLs | Exact post-logout destinations when used; leave empty for local logout |
| Owner | Search for an active account or choose My account |
| Login mode | Choose EDUAI when Core authenticates users; EXTENSION for a verified external issuer; BOTH for either |
| Scopes | openapi:read downloads private documentation; completion:execute permits inference and needs budget controls |
| Resource IDs | App-defined IDs such as external:api-studio; course IDs use Core course access checks |
| Role and Core permissions | developer with Developer access requires a live Core Developer grant; assignment is still required |
| Identity policy and disclosure | Explain pseudonymous ID, optional display name and required consent; show each direction separately |
| Quotas | Explain application, key and actor limits per minute; Studio example 60, 60 and 10 |
| External issuer, audience, verifier | Explain the trusted issuer configuration and where the extension operator obtains it; show no secrets |
| Key expiry | Choose a future date and time in the displayed timezone; show the resulting UTC value |
| Assigned account | Search for an eligible account, then choose an approved role and resource |

## Optional metadata import

Prefer a small versioned JSON manifest and downloadable schema. Publish a public, read-only template and example in the OpenAPI documentation. This endpoint exposes metadata definitions only. It does not expose registry administration, private consumer contracts or account search.

An extension can supply a manifest file or pasted JSON containing its application URL, exact origins and callbacks, login mode, requested scopes, resources, roles, disclosure preferences and suggested quotas. Provide Studio's example as a preset. Never include credentials, users, assignments or approvals. Validate the schema, show a field-by-field preview and require the registrar to review changes.

Defer fetching an arbitrary manifest URL. If added later, use explicit HTTPS host validation, private-address and DNS-rebinding protections, redirect restrictions, size/time limits and an audit trail. Treat every imported permission and URL as an untrusted proposal.

## One-time configuration handoff

After successful key issuance, generate a preview for the selected integration preset using the actual issued values. For Studio, show

```dotenv
STUDIO_OAUTH_ISSUER=https://edu-dev1.ok.ubc.ca
STUDIO_OAUTH_CALLBACK=https://edu-dev1.ok.ubc.ca/eduai-api-studio/oauth/callback
STUDIO_EXTENSION_ID=<actual extension ID>
STUDIO_EXTENSION_KEY_ID=<actual key ID>
STUDIO_EXTENSION_KEY_SECRET=<one-time secret>
STUDIO_EXECUTION_ENABLED=false
```

Explain that the values go into the protected Studio service environment and that the service needs a restart. Preserve existing settings. Show the destination file for the known hosted preset, and instructions for other installations. Do not send the secret to a manifest URL, store it in browser storage, log it, or include it in subsequent responses. Clear it on dismissal or navigation. If the secret is lost or issuance is uncertain, inspect metadata, revoke the uncertain key and issue a replacement. A future secure deployment integration needs separate authorization and review.

## Implementation phases

| Phase | Work | Size | Complexity | Dependency |
| --- | --- | --- | --- | --- |
| 1 | Inventory fields, define help content and manifest schema | Small | Low | None |
| 2 | Registrar-scoped account search and reusable combobox | Medium | Medium | 1 |
| 3 | Wizard, draft persistence, review and role controls | Large | Medium | 1–2 |
| 4 | Manifest import, Studio preset and public schema documentation | Medium | Medium | 1, 3 |
| 5 | One-time key configuration handoff and instructions | Medium | High | 3 |
| 6 | Accessibility, security, integration tests and development deployment | Medium | High | 2–5 |

Phase 4 and 5 can proceed in parallel once wizard contracts stabilize. Review the plan after each phase. Deploy each completed phase to edu-dev1 for user testing before proceeding where the phase changes the UI. Preserve existing approvals and credentials during migration.

## Acceptance

- Registrars select real accounts without entering Core IDs. Unauthorized callers cannot search the directory. Eligibility changes are enforced at write and authorization time.
- Each field has an explanation and example or source. Conditional fields and error messages are accessible.
- Invalid, outdated or overprivileged manifests cannot grant access. Import requires review and does not issue credentials.
- The Studio handoff contains the actual extension ID, key ID and one-time secret alongside the correct issuer and callback. Secrets never enter logs, persistent browser storage or later key listings.
- Test draft resumption, revision conflicts, duplicate submissions, key issuance failures, revoke/rotate and legacy registrations. Verify the full Studio registration with an approved pilot account on edu-dev1.

This proposal changes no application code, live registration or deployment.
