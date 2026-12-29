# OpenAPI implementation and shared runner configuration

## Current routing

The [PR Tests workflow](../../.github/workflows/pr-tests.yml) defaults to GitHub-hosted runners. The
2026-12-29 GitHub inventory showed that EduAI is public and the shared CI group excludes public
repositories. Leave the repository variable `EDUAI_SHARED_CI` unset until access is approved.

| Event or workload | Runner |
| --- | --- |
| Pull requests, forks and merge groups | GitHub-hosted |
| Protected development pushes after opt-in | Lint & Typecheck, Prisma Client Isolation, Syncpack and OpenAPI Contracts use `eduai-shared-ci` with labels `self-hosted, linux, x64, cmps03, ci` |
| Unit and integration tests, PICT and E2E | GitHub-hosted because they require service containers or Docker |
| Visual tests, coverage, analytics and check aggregation | Existing GitHub-hosted runners |

Preserve the required **Unit & Integration Tests** and **E2E Tests** checks. Keep image publishing
and deployments separate. The OCR builder and privileged deployment runners have no role in these jobs.

## Activation and rollback

1. Ask the organization administrator for isolated access for this public repository. Require a
   trusted workflow restriction for `EduAI-Lab/EduAI/.github/workflows/pr-tests.yml@refs/heads/development`.
   Avoid enabling every public repository on the unrestricted shared group. If a dedicated group is
   provisioned, update the fixed group name in `changes.outputs.node_runner` and review the change first.
2. Check repository visibility, branch protection, allowed repositories and workflow refs, and online
   group members using the queries below. Verify Node 24 support, workspace cleanup, and isolation from
   host secrets, Docker and sudo. Run an administrator-approved smoke test on a trusted ref before
   enabling dependency installation. Check the runner name, SHA and cleanup in the run logs.
3. Set the repository Actions variable `EDUAI_SHARED_CI` to `enabled` after approval. Inspect the next
   protected development push and confirm the opted-in job results, revision, runner names and cleanup.
   Confirm a PR and merge group still use hosted runners. Record the run links in the PR.
4. To revert, remove the variable. Cancel any stranded jobs and start a fresh run that reevaluates
   the changes job. GitHub does not automatically fall back when an opted-in group is unavailable.

```powershell
gh api repos/EduAI-Lab/EduAI --jq .visibility
gh api repos/EduAI-Lab/EduAI/rules/branches/development
gh api orgs/EduAI-Lab/actions/runner-groups --paginate --jq '.runner_groups[] | {id,name,visibility,allows_public_repositories,restricted_to_workflows,selected_workflows}'
gh api orgs/EduAI-Lab/actions/runner-groups/GROUP_ID/repositories --paginate --jq '.repositories[].full_name'
gh api orgs/EduAI-Lab/actions/runner-groups/GROUP_ID/runners --paginate --jq '.runners[] | {name,status,labels}'
gh api repos/EduAI-Lab/EduAI/actions/runs/RUN_ID/jobs --paginate --jq '.jobs[] | {name,runner_name,head_sha,conclusion}'
```

Replace GROUP_ID and RUN_ID with the approved group and run IDs. The repositories query applies
to selected-repository groups.

## OpenAPI checks

The OpenAPI Contracts job runs on code changes using the same opt-in runner
selection and per-attempt isolation as lint. It installs locked dependencies
with Node 24, validates the contracts, runs the contract tests and builds the
static documentation. The required Unit & Integration Tests check propagates
failures from this job.

The workflow fetches the PR base, merge-group base or previous push revision
and supplies it as `OPENAPI_BASE` for the breaking-change comparison. A new
branch without a previous commit has no comparison base. Contracts absent at
the base revision are treated as new. Local comparisons require a locally
available revision.

The static public bundle contains only explicitly approved operations.
Publish `artifacts/openapi/public/api-docs/` at `/api-docs/`. Application and
internal bundles remain under `artifacts/openapi/local/api-docs/` and must
remain outside the public web root. See the [OpenAPI guide](../openapi/README.md)
for validation, preview and contribution instructions.

The shared runner remains disabled until the approval and opt-in steps above
are complete. The job uses GitHub-hosted runners by default.
