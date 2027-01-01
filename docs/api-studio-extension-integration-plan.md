# API Studio extension integration plan

## Goal and scope

Register the standalone [EduAI API Studio](https://github.com/EduAI-Lab/eduai-api-studio) as a confidential EduAI extension. Use EduAI login, explicit role/resource assignments and private OpenAPI downloads. Preserve Studio's sandbox, editable development targets and existing Core, AI Tutor and Question Maker testing. Keep the Studio source, CI and deployment in its own repository. Existing Tutor, Question Maker and Chat authentication and routes remain unchanged.

This is a planning document. No registration, live permissions, deployment or feature flags have been changed by this review.

## Current state

- Studio currently checks the Core Developer permission through `/api/developer/me` and uses a separate cookie-based developer session for legacy API tests. Its server keeps sessions in memory. The Admin card links to the hosted Studio.
- EduAI has a registry, approved policy revisions, confidential keys, registrar assignments and a private OAuth authorization-code flow with S256 PKCE. The authorization request identifies the extension; the token exchange authenticates with key ID and secret. Core displays eligible role/resource choices and collects disclosure consent.
- The private consumer API supports `openapi:read` and `completion:execute`. It does not replace legacy API authentication. The consumer feature is disabled on the last verified development release. Verify the current host before any pilot.
- A live grant requires an approved registration, current key, active assignment and eligible user. Grants are short-lived and there is no refresh endpoint. Policy approval changes require new current-revision keys and assignments.
- Registration is a trusted administrator action. A Core Developer permission alone does not grant extension access. The reverse must also remain true for Studio.

## Proposed configuration

| Setting | Initial pilot |
| --- | --- |
| Application | EduAI API Studio |
| Application URL | `https://edu-dev1.ok.ubc.ca/eduai-api-studio/` |
| Allowed origin | `https://edu-dev1.ok.ubc.ca` |
| Callback | `https://edu-dev1.ok.ubc.ca/eduai-api-studio/oauth/callback` |
| Logout URL | Exact hosted Studio logout URL, validated during registration |
| Login mode | `EDUAI` |
| Role | `developer`, with `openapi:read` only |
| Resource | `external:api-studio`, a Studio resource without course access |
| Identity | Prefer pseudonymous ID; require display name only when a documented purpose requires it and consent permits it |
| Quota | Start with a small registrar-approved limit and review observed usage |
| Key | Dedicated hosted backend key, restricted to the approved callback, resource and scope |
| Eligibility | Active non-test EduAI account with Developer permission and an explicit current-revision assignment |

An optional administrator role must also require the appropriate live Core administrator permission and Developer access. It is outside the first pilot. Do not grant completion execution in the initial revision. Each separately hosted installation needs its own approved callback, issuer configuration and backend credential. Use an approved HTTPS endpoint for local integration tests.

## Work and dependencies

### 0. Confirm contract and deployment baseline

Owner: coordination and complex review, Astra 6.3 medium. Size small, complexity medium.

1. Check the latest development commit and deployed Core/Studio revisions, existing pull requests, migration state, feature flags and deployment runners. Preserve unrelated work.
2. Confirm the canonical Studio callback and trusted issuer origins. Inventory which operations use legacy cookies, service credentials or extension grants.
3. Record the role-to-Core permission mapping and privacy policy with the registrar. Capture baseline tests and rollback targets. Verify that the hosted deployment can read a protected secret file.

### 1. Enforce Studio eligibility in Core

Owner: Core authorization, Luna 6 medium. Depends on phase 0. Size medium, complexity high.

1. Introduce an optional, explicitly configured per-extension-role Core permission ceiling. For Studio's developer role require live `hasDeveloperAccess`, active non-test account, and the assigned resource. Default existing policies to their current behavior. Use the same predicate at assignment, consent, grant validation and resource access so revocation applies on the next request.
2. Validate the policy and reject unsupported permission names. Preserve course gates for course resources. Do not treat an external resource as a course or infer Core administrator rights from a role name.
3. Align consent choices with the requested scopes and required disclosure fields. Reject impossible REQUIRED disclosure policies at approval. Verify callback redirects and CSP against exact registered HTTPS origins.
4. Test revoked Developer access, disabled accounts, missing assignments, role/resource mismatch, policy revision, revoked key, consent and cross-origin callback. Cover existing policies and legacy routes with regression tests.

### 2. Implement Studio OAuth and session handling

Owner: Studio backend, Luna 6 medium. Depends on the agreed contract from phase 0. Can develop against a mock in parallel with phase 1. Size medium, complexity high.

1. Add server-side start, callback and logout routes. Generate cryptographic state and PKCE S256 verifier, bind them to an HttpOnly browser session, enforce a short expiry and consume once. Redirect only to the configured issuer and exact registered callback.
2. Exchange the code using Basic key ID and secret and the required form fields. Store the bearer and returned pseudonymous subject, role, resource, scopes and expiry in server memory. Use Secure, HttpOnly, SameSite cookies in hosted mode. On expiry, start a fresh login. Revoke on logout and clear local state even if revocation fails.
3. Keep the installation credential in the protected service environment, never in loader data, source, browser storage, snippets or logs. Redact callback queries in proxy logs and use no-store/no-referrer headers.
4. Bind sessions to the issuer and selected target. Reject stale requests after switching servers, even between two URLs in the same development profile. Retain sandbox access and the legacy developer session for Core/Tutor/QM operations that do not accept extension tokens.
5. Test replay, state mismatch, expired code, wrong key/verifier, callback mismatch, logout, session expiry and restart. Use single-instance memory sessions initially; revisit shared storage only if multiple replicas are required.

### 3. Add Studio UI for the extension workflow

Owner: Studio UI, Luna 6 medium. Depends on phase 2 route contract; can work in parallel against mocks. Size medium, complexity medium.

1. Add an explicit extension sign-in status, issuer, selected role/resource, scope, expiry and sign-out controls. Let Core's consent page select the role and resource.
2. Add a private OpenAPI viewer and JSON/YAML download using the current server-side bearer. Show why a scope, assignment or server flag is missing. Never cache private specifications or expose credentials to the browser.
3. Keep legacy operation identity selection separate and explain which APIs accept each session. Do not send extension bearers to legacy services. Preserve the editable, allowlisted target selector and standalone sandbox.
4. Include clear instructions for registration and developer setup. Test accessibility, server changes and session expiry. Studio's own grant cannot impersonate another registered extension.

### 4. Register and stage the documentation-only pilot

Owner: registrar and deployment lane, Luna 6 medium. Depends on phases 1–3 and passing CI. Size small, complexity medium.

1. Register the hosted Studio with exact URLs, restricted developer role and resource, quota and disclosure settings. Verify the origin, approve the revision, issue the narrowly scoped key once and assign the pilot user. Store the secret in the protected Studio service environment.
2. Stage the Core and standalone Studio releases separately. Preserve current service configuration, release links and rollback records. Check feature flag impact on all existing private consumers before any activation.
3. Enable the consumer pilot on the HTTPS development host only after the security tests pass and the operator approves the live flag change. Keep inference disabled. Deploy with the existing self-hosted runner and deployment broker, preserving repository separation.
4. Verify hosted login and callback, role consent, JSON/YAML equivalence, denied unassigned and revoked users, disabled execution and existing legacy tests. Check logs for secret leakage and preserve request IDs for failures.

### 5. Optional execution pilot

Owner: Core and Studio implementation, Luna 6 medium, with Astra 6.3 medium complex review. Depends on accepted phase 4 and separate approval. Size medium, complexity high.

Add `completion:execute` only after a budget, approved campus model, daily limit, scheduler and provider idempotency/reconciliation checks are in place. Approve a new policy revision, issue new keys and reassign roles. Add explicit user confirmation, idempotency keys, transaction polling and UNKNOWN handling without automatic redispatch. Test budget exhaustion, provider failure and single dispatch. Keep live writes disabled by default.

## Parallel coordination

Run phases 1 and 2 in parallel after agreeing on the contract. Start phase 3 when the Studio backend route shapes stabilize. A separate verification lane can build contract and browser tests against mocks while implementation proceeds. The registrar/deployment lane waits for reviewed builds and approved configuration. Reserve Astra 6.3 medium for architecture, security decisions and complex release review. Use Luna 6 medium for implementation and routine review.

## Acceptance and rollback

- Run EduAI type checks, extension tests, PostgreSQL integration tests and `npm run openapi:consumer-check`. Run Studio `npm run verify` and a browser test through the HTTPS proxy.
- Verify no admin routes appear in consumer documents, no secrets reach client data or logs, and Developer revocation blocks the next private request. Verify legacy Tutor, Question Maker and Chat flows remain unchanged.
- Ask the user to test the hosted docs-only flow after deployment. Review the plan against observed behavior before starting optional execution.
- Roll back Studio to its previous release or disable its extension flow first. Suspend its registration if needed, revoke keys and preserve audit records. Suspension invalidates old credentials; reissue on recovery. Disable the global consumer flag only after assessing other consumers. Preserve ledger data and encryption secrets for reconciliation.
