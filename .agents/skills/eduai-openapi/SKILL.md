---
name: eduai-openapi
description: Maintain EduAI Core, AI Tutor and Question Maker OpenAPI contracts, route coverage and audience-specific documentation.
---

# EduAI OpenAPI

Use this skill when changing HTTP routes, validation, authorization or API documentation.

1. Read [the OpenAPI guide](../../../docs/openapi/README.md) and
   [coverage instructions](../../../docs/openapi/coverage.md).
2. Inspect the handler, shared schemas, response mappers and relevant tests.
   Preserve the actual cookie, user key and service key boundaries.
3. Update the service contract and route inventory if the routing pattern changes.
   Mark each operation with its audience. Review the explicit public allowlist
   and keep internal credentials out of public output.
4. Run the inventory, validation, tests and build commands in the guide.
   Compare with the target revision using `OPENAPI_BASE` when available.
5. Review generated output and update Markdown references and the test inventory.
   Publish only `artifacts/openapi/public/api-docs/` at `/api-docs/`.
   Keep local application and internal bundles outside the public web root.

The source contracts are authoritative. Regeneration helpers may produce broad
schemas for service results. Review and refine generated changes against handlers
and tests before committing them.
