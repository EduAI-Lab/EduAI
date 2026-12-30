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
have broad object schemas, across Core and extension contracts. Core has the largest number of broad schemas; review these against the source before relying on field-level guarantees and review them against handler tests when changing them. The breaking comparison is
conservative and does not detect every JSON Schema incompatibility. Database
and cross-service behavior still requires the hosted integration suites.

## Ambiguous template warnings

Redocly reports three overlapping template pairs. Their source dispatch and
identifier roles distinguish the operations. The contract regression test
checks the exact methods and required path parameter names.

- Core: `GET /api/courses/{courseId}/banks/questions/{questionId}` looks up
  bank memberships for an external question. [The router](../../apps/core/app/routes/api/courses.banks.$.ts) checks
  the second segment for `questions` first, then the first segment. An external
  question ID equal to `questions` would select the bank branch.
  `GET/POST /api/courses/{courseId}/banks/{bankId}/questions` lists or adds
  questions in a bank. The router documents bank IDs as CUIDs.
- Question Maker: `GET /api/course/{id}/banks/questions/{questionMetadataId}`
  looks up banks holding a numeric QM question metadata ID.
  `POST /api/course/{id}/banks/{bankId}/questions` adds the numeric
  `questionMetadataId` from the body to the selected bank. See
  [course routes](../../apps/extensions/question-maker/app/backend/src/routes/course.js).
- Question Maker: `POST /api/questions/{id}/topic-check` checks a question's
  proposed primary topic without writing. `PUT/DELETE /api/questions/variants/{variantId}`
  updates or deletes a variant. The literal `variants` segment identifies
  the variant route. See [questions](../../apps/extensions/question-maker/app/backend/src/routes/questions.js)
  and [variants](../../apps/extensions/question-maker/app/backend/src/routes/variants.js).

The warnings remain visible for review. Changing these paths would affect
existing clients.
