# Extension registration manifests

The Extensions workspace accepts a version 1 JSON manifest as a proposal. Use the
**API Studio** preset, paste JSON, or upload a manifest file. Review the preview
before applying it to a draft. Existing approvals remain active until a new
revision is approved.

## Discover the template

- `GET /api/extensions/v1/manifest` returns the JSON Schema, an example and
  named presets. The response is public and contains no account data.
- `GET /api/extensions/v1/manifest/openapi.json` returns the public OpenAPI 3.1
  description of the metadata endpoint.
- Use the target EduAI HTTPS origin when requesting these paths. For example

```sh
curl -fsS https://edu-dev1.ok.ubc.ca/api/extensions/v1/manifest
```

The manifest itself has a `version` and a `policy`. Start with the
`example` or a `presets[].manifest` object from the response. The schema and
runtime validator reject unknown fields and invalid policy values. The runtime
also checks relationships such as exact approved origins and role ceilings.

## Review and approve

1. Select the owner from the authorized account search. Manifests do not
   assign owners or users.
2. Review URLs, login mode, disclosure, scopes, resources, quotas and each
   role's live Core permission requirements. Verify the application origins.
3. Save and submit the draft. A registrar approves the current revision.
4. Issue a restricted backend credential and select eligible accounts under
   **Role assignments**. A role definition alone grants nobody access.

Imported data never issues a key or grants access. Do not include passwords,
tokens, private keys, user records or other secrets in a manifest. Upload and
paste are local input methods; the workspace does not fetch arbitrary URLs.

## API Studio configuration

When issuing a key for the Studio preset, copy the complete configuration
shown once in the credential panel into the protected
`/etc/eduai-api-studio.env` file on the development host. It includes the
issuer, exact callback, extension ID, key ID and one-time secret. Preserve
existing service settings and restart the Studio service through the approved
deployment procedure. Keep execution disabled for the documentation pilot.

The secret cannot be retrieved from the key list. If it is lost or issuance
is uncertain, inspect the key metadata, revoke the affected key and issue a
replacement. Never paste the secret into chat, source control or logs.
