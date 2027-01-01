# New extension API pilot

## Access

A registrar approves an application, exact callback URLs, login mode, roles, resource IDs, scopes and disclosure policy. A key can only narrow these permissions. The developer must have an active assignment for the selected role and resource. The Core Developer permission used by API Studio does not grant extension access. Existing EduAI account restrictions still apply. Keep credentials, proof tokens and returned personal information out of browser storage, URLs, examples and logs.

The pilot is off by default. An operator must verify the TLS origin matches `BETTER_AUTH_URL`, set `EXTENSION_CONSUMER_ENABLED=1` and provision a private stable `EXTENSION_IDEMPOTENCY_SECRET` of at least 32 characters before enabling execution. HTTP-only deployments return 404 even if a client sets forwarded headers. Do not enable a pilot on a plaintext host. Keep proxies from recording authorization query strings. Revoking a key or role invalidates access on the next call.

## Sign in

Use the approved login mode. For EduAI, start `GET /api/extensions/v1/oauth/authorize` with a registered client, exact redirect URI, state, approved scopes and S256 code challenge. The user authenticates and confirms the requested role and resource in Core. Exchange the resulting single-use code and verifier on the backend at `POST /api/extensions/v1/oauth/token`. Keep the resulting bearer server-side. End the session with `POST /api/extensions/v1/oauth/revoke`.

For extension-managed login, the operator must configure pinned issuer, audience and public keys in `EXTENSION_EXTERNAL_TRUST_JSON`. A backend requests a challenge at `POST /api/extensions/v1/oauth/external` and exchanges the signed assertion for a grant. Never accept an unverified user ID. Link accounts only with proof of both sessions and explicit Core confirmation at `/oauth/link`. The authenticated backend starts a link by sending `{"intent":"link","extension_id":"ext_demo","token":"<external-grant>"}` to `POST /api/extensions/v1/oauth/link`. Display the returned `account_label` in the signed-in extension. Send the browser to Core with the one-time `link_request` only. The Core confirmation displays the approved app, the local account and the same external label. Cancel if the labels differ. A label alone cannot authorize a link.

To change roles, submit the new role and resource with a fresh target-role `proof_token` at `POST /api/extensions/v1/roles/activate`. The server checks both sessions and consumes the proof. Use the new token after switching.

## Fetch a reference for the active role

From the extension backend, request `GET /api/extensions/v1/openapi.json` or `GET /api/extensions/v1/openapi.yaml` with `Authorization: Bearer <actor_token>`. Both formats require `openapi:read`. The response is private and must not be published or cached. To check contract changes locally, run `npm run openapi:consumer-check`. This generates both synthetic views in memory and checks them against the operation inventory and saved baselines. A documentation-only role sees the download operations. Execution alone does not grant a download. Neither format contains registration, approval or administrator operations.

## Run and follow a request

A deployment must explicitly select a Core campus model with `EXTENSION_CAMPUS_MODEL=vllm:<approved-model>` and a positive `EXTENSION_DAILY_REQUEST_LIMIT` per extension. Core validates the model and reserves capacity in the extension lane. Responses are limited to 512 output tokens. Configure both values only after reviewing the budget. Leave both unset for documentation-only testing.

For a role with `completion:execute`, send `POST /api/extensions/v1/completion` with the bearer, `Content-Type: application/json` and an `Idempotency-Key` such as `demo_01`. The body must contain only the resource and prompt.

```json
{"resource_id":"course_demo","prompt":"Explain inertia."}
```

A 200 response includes `transaction_id` and `text`. A 202 returns a status and a Location for `GET /api/extensions/v1/transactions/{transactionId}`. Poll with the same authorized actor and resource. Never redispatch an UNKNOWN result. The new adapter disables SDK retries and forwards the transaction UUID as `x-request-id`. Reconciliation requires trusted evidence of the original provider outcome. Before enabling inference, verify that the approved provider preserves this identifier and that an ambiguous failure causes only one dispatch and one debit. A mocked SDK cannot establish provider-side behavior. Identical retries can retrieve a successful result for five minutes. The API denies expired results immediately. Keep the Core scheduler and its five-minute extension-replay-cleanup job running to delete expired ciphertext even when there are no new requests. Reusing the key with a different request returns 409. Respect Retry-After on 429 responses.

## Troubleshooting

Keep the server-generated `X-Request-ID` when reporting a rejected call. The security event for an unverified attempt includes the operation and status. It omits tokens, request bodies, query values and unverified identities. The shared admission limit is 300 requests per operation in a rolling minute. During throttling, Core records at most one transport rejection per operation per minute in the shared limiter. If Redis fails, each process enforces its own limit. Every response retains a unique request ID. This sampling does not affect the authenticated transaction ledger. Never attach the original request or user profile to a ticket.

## Rollback

Disable the consumer flag and restart Core. Preserve the ledger and encryption secret for reconciliation. The replay migration adds one table with no account or enrollment conversion. Keep existing registration and legacy extension configuration intact.

## Extension workspace

1. Sign in as a registrar and open **Admin → Extensions**. Choose **Register extension**. Enter the owner, URLs, identity mode, resources, quotas and role grants. Save the draft. Check the registration ID and revision before submitting it for review.
2. As the assigned owner, visit `/extensions` and open the registration. Review the candidate policy. A pending revision leaves the approved policy in place until a registrar approves the change. Another owner's registration should be unavailable.
3. As a registrar, open **Credentials** for the approved extension. Use HTTPS to issue a key with a subset of the approved permissions. Save the one-time secret in the extension backend. Use zero seconds of overlap for immediate rotation. Revoke a compromised key immediately.
4. Open reports and select a key, role and resource. For example, a developer granted only `openapi:read` can preview the JSON and YAML download operations. A student granted only `completion:execute` can see whether completions are possible without seeing a private schema. Actual API requests also require a valid actor and authorization. Filtering by transaction ID narrows the transaction list. Quota totals cover the extension across keys and actors.
5. **Admin → API Access → Open development API Studio** opens the [separate application](https://edu-dev1.ok.ubc.ca/eduai-api-studio/). Start with sandbox examples and configure the target server for live tests. No credentials are passed in the link.

The disabled development release keeps private consumer routes closed. Use simulated previews until the HTTPS pilot.
