# OpenAPI contracts

EduAI maintains OpenAPI 3.1 contracts for Core, AI Tutor and Question Maker.
The checked-in files describe HTTP routes and their authorization boundaries.

| Service | Contract | Unique operations |
| --- | --- | ---: |
| Core | [OpenAPI](../../apps/core/openapi/openapi.yaml) | 191 |
| Extension management | [OpenAPI](../../apps/core/openapi/extensions-v1.yaml) | 16 |
| AI Tutor | [OpenAPI](../../apps/extensions/ai-tutor/openapi/openapi.yaml) | 99 |
| Question Maker | [OpenAPI](../../apps/extensions/question-maker/openapi/openapi.yaml) | 99 |

Counts reflect the current route inventory. Question Maker has two registrations
for generation, selected by request options, and one OpenAPI operation.

## Validate and preview

Use Node 24 and install the locked dependencies with `npm ci`.

```sh
npm run openapi:inventory
npm run openapi:check-generated
npm run openapi:validate
npm run openapi:test
npm run openapi:build
npm run openapi:preview
```

After changing routes or contract definitions, run `npm run openapi:generate`
and review the resulting changes to all three contracts. The validation command
also runs `openapi:check-generated`, which generates twice in temporary
directories and checks both reproducibility and agreement with the checked-in
files. It leaves the working contracts untouched. Windows CRLF checkouts are
compared with LF output after normalizing line endings.

The preview listens on loopback at http://127.0.0.1:4173/api-docs/. To preview
application or internal documentation, run `npm run openapi:preview -- application`
or `npm run openapi:preview -- internal` after building. Set `OPENAPI_PORT` to
change the port. Public files are under `artifacts/openapi/public/api-docs/`;
local application and internal files are under `artifacts/openapi/local/api-docs/`.
Developer identity, temporary test-user creation and developer-access management
are internal Core operations requiring a session. Test-user creation also checks
the application origin and returns credentials once.
Only publish the public directory at `/api-docs/`. The local views are intended
for authorized developer use and the preview does not implement authentication.

The public view uses an explicit allowlist. It currently exposes Core health and
completion and Tutor health. Question Maker has no public operations. Core
completion retains its user API key requirement. Application views include
student and application operations. Internal views contain service operations.
See [coverage and contributions](coverage.md) and [CI configuration](../implementations/openapi-ci.md).

The build produces separate static bundles. Serving a bundle on a deployed origin
requires the deployment's static hosting configuration. Verify the public bundle
before publishing and keep the local bundles out of the web root.
