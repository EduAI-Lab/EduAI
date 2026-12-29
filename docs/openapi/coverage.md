# Coverage and contributions

Route inventories are discovered from source without starting databases or HTTP
servers. Core uses React Router declarations and dispatchers. The extensions
resolve literal Express route registrations and mounts, including Question
Maker's progressive generation helper. Coverage compares unique method/path
pairs in both directions and checks operation IDs and audiences.

## Change a route

1. Update the handler, its tests and the matching service's `openapi/openapi.yaml`.
   Describe request and response bodies, parameters, status codes and examples
   using the actual validators, mappers and tests. Mark every operation with
   `x-audience`: `public`, `student`, `application`, `internal` or `test`.
2. Update the inventory when routing uses a new dispatch pattern. Keep service
   credentials out of browser-facing documentation. Public publication requires
   an explicit allowlist change in `scripts/openapi/contracts.mjs` and a review
   of the resulting security schemes.
3. Run `npm run openapi:inventory`, `npm run openapi:validate`,
   `npm run openapi:test` and `npm run openapi:build`. Preview each affected
   audience and inspect the generated files.
4. Compare against the target branch with
   `OPENAPI_BASE=<commit> npm run openapi:breaking` in a POSIX shell. In PowerShell
   set `$env:OPENAPI_BASE` before running the command and remove it afterwards.
   The base must exist locally. Without a base the comparison is skipped.
5. Update the service's Markdown API reference and record new test files in
   [TESTS.md](../../TESTS.md). Review changes to security and public visibility
   explicitly.

## Regenerate

The Core generator and extension builder can refresh the checked-in files.
Run them from the repository root after reviewing the handler changes.

```sh
node apps/core/openapi/generate.mjs
node scripts/openapi/build-extensions.mjs
```

These commands overwrite the corresponding contracts. Inspect the diff and
restore any reviewed refinements that the generators cannot infer, especially
service-returned schemas and examples. Update the generator or its overrides
when a refinement must survive regeneration. Run validation and tests again.

## Limits

Static discovery covers the routing patterns currently used in the repository.
New dynamic registrations require extractor changes and regression tests.
Coverage verifies operation presence, not runtime authorization or every
response field. Some service-returned DTOs and nonliteral response expressions
have broad object schemas, across Core and extension contracts. Core has the largest number of broad schemas; review these against the source before relying on field-level guarantees. Review
these against handler tests when changing them. The breaking comparison is
conservative and does not detect every JSON Schema incompatibility. Database
and cross-service behavior still requires the hosted integration suites.
