---
name: "source-command-make-pr"
description: "Migrated source command `make-pr`"
---

# source-command-make-pr

Use this skill when the user asks to run the migrated source command `make-pr`.

## Command Template

You are helping the user create a pull request that follows the EduAI project conventions. Run in **checklist mode**: go through each item below one by one, check the current state of the repo, report what you find, then ask the user to confirm before moving to the next item. Do not skip ahead.

## Setup

First, read these to load the current conventions:
- `docs/CONVENTIONS.md` — PR rules and checklist
- `docs/ISSUE-CONVENTIONS.md` — where issue facts live (title, board fields)
- `.github/pull_request_template.md` — the PR body to fill in

Then run these commands to understand the current state:
- `git branch --show-current` — current branch name
- `git status --short` — any uncommitted changes
- `git log --oneline -10` — recent commits
- `gh pr list --state open --head <branch> --repo EduAI-Lab/EduAI --json url,baseRefName` — use the current branch name. For an existing PR, confirm the PR to update and use its `baseRefName`. For a new PR, confirm the target branch now, defaulting to `development`.
- Run `git fetch origin refs/heads/<base>` for the selected branch. After the fetch succeeds, record the commit from `git rev-parse FETCH_HEAD` as `<base-sha>`.
- Run `git rev-list --left-right --count <base-sha>...HEAD` for the counts behind (left) and ahead (right). Use `git diff --name-only <base-sha>...HEAD` for the changed files.

**Before starting the checklist, flag any of these blocking issues and ask the user to resolve them first:**
- **Uncommitted changes exist** — `git status` shows modified or untracked files that should be part of this PR. Ask the user to commit them first. Remind them to commit in **logical groups with meaningful messages** — do not `git add .` and dump everything into one commit. Each commit should represent one coherent change (e.g. "feat: add user auth endpoint" and "test: add auth endpoint tests" as separate commits, not combined). Confirm they are done before continuing.
- **No commits on branch** — if the branch is 0 commits ahead of the base, there is nothing to PR yet. Stop and tell the user.
- **Branch behind base** — if the behind count is positive, advise the user to rebase or merge from the selected base before opening the PR.

Report a brief summary (branch name, commits ahead, files changed, any blocking issues found) before starting the checklist.

## Checklist

Work through each item in order. For each item:
1. Check the current repo state relevant to that item (read files, run git commands)
2. Report what you found (e.g. "I see 3 test files were modified")
3. If something is missing or wrong, help the user fix it before marking it done
4. Ask: "Ready to move on?" before proceeding to the next item

---

### Item 1 — Linked Issue
- Ask the user: what GitHub issue number(s) does this PR close? (A PR can close more than one issue — ask if there are multiple.)
- If they don't have one, draft the issue for them using the **EduAI Task** issue form (`.github/ISSUE_TEMPLATE/task.yml`):
  - **Title** — a plain description of the work. Do **not** put a size or week in the title (no `M: Week 4 - …` prefix); see `docs/ISSUE-CONVENTIONS.md`
  - **Size** (S/M/L), **Week** and **Description**
  - **Hours to complete** — one `Hours to complete (Week N): X hours [github-handle]` line per contributor per week
  - **Epic link** — `EPIC: <parent epic URL>`
  - Print the fields clearly so the user can paste them into https://github.com/EduAI-Lab/EduAI/issues/new/choose
  - Review the **Required setup** checkboxes in the form with the user. Assign all contributors and set Size and Priority on the **Edu AI Core** board (https://github.com/orgs/EduAI-Lab/projects/8). Use the Week field in the form until the board provides Iteration.
  - Wait for them to create the issue and give you the issue number(s) before continuing
- If they have one, confirm each issue exists using `gh issue view <number> --repo EduAI-Lab/EduAI` and check:
  - The issue is **open** (not closed — if it's closed, flag it and ask the user to confirm this is the right issue)
  - The issue has assignees set (if none, remind the user to assign everyone working on it)
- Remind the user: every issue must be on the Edu AI Core board with Size and Priority set

### Item 2 — Tests (most important)
- Look at the changed files and identify what logic was added or modified
- Determine whether the changes warrant unit tests, integration tests, end-to-end tests (Playwright), mutation tests, or none — and explain your reasoning
- Check if corresponding test files exist for each applicable test type
- Ask the user to confirm: "Have you run the full test suite (unit, integration, end-to-end, and mutation tests where applicable) and all tests pass with no skipped tests that shouldn't be skipped?"
- If there are untested changes across any test type, flag them explicitly

### Item 3 — TESTS.md
- Read `TESTS.md`
- Check if any test files added or changed in this PR are documented in TESTS.md
- If TESTS.md is missing entries, identify exactly which rows need to be added (filename linked to path, plain-English description of what it tests)
- Help the user add the missing rows if needed

### Item 4 — README.md
- Read `README.md`
- Check if any changes in this PR require README updates (new features, changed setup steps, new env vars, new commands, etc.)
- Report what you find and ask the user to confirm the README is up to date

### Item 5 — MEMORY.md
- `MEMORY.md` at the repo root is git-tracked working memory for AI agents
- Ask: "Is there anything non-obvious about this implementation that should be added to MEMORY.md to help AI agents in future sessions?" If so, help add it as part of this PR

### Item 6 — Code quality
- Review every file in the full PR diff against the intended base branch. In each added or modified hand-written code file, add or update comments alongside the changed code following the [code comment standard](../../../docs/CONVENTIONS.md#code-comments). Explain the contract, decision, or constraint a maintainer needs to preserve. In tests, describe the behavior under test. Include schemas and hand-written migrations in this pass.
- Before creating or updating the PR, fetch the selected base again as in Setup and check the final `git diff <base-sha>...HEAD`. Commit any comment edits and repeat the review if the base or file list changes.
- Before pushing code, run `npm run check:prepush` from the repository root. It runs the same Oxlint, Oxfmt, onboarding, and TypeScript commands as GitHub. Use Node 24 and prepare dependencies and Prisma clients as described in [Prepare to push](../../../docs/CONVENTIONS.md#prepare-to-push).
- Report failing or unrun checks before treating the branch as ready.
- Ask the user to confirm:
  - New files are grouped with related files, not dumped in the root
  - The implementation follows modularity and separation of concerns

---

## Create the PR

Once all 6 items are confirmed, do the following:

1. **Draft PR** — ask the user: "Is this PR ready for review, or should it be created as a draft (work still in progress)?"

2. **Draft a PR title** — clear and descriptive, explaining what was implemented (not just what files changed). Show it to the user and ask for approval.

3. **Draft the PR description** by filling in `.github/pull_request_template.md` — Summary, Changes, Testing, Issue Linkage (`Closes #<number>`, one line per issue), Checklist (tick only what was actually confirmed above), Reviewer Notes, and Screenshots for UI changes (remove that section if not applicable). Show the draft to the user and ask for approval before creating.

4. **Use the reviewed base branch** — pass the branch selected in Setup as `--base <base>` when creating the PR. If the target changes, repeat Setup and review the diff against the new base before proceeding.

5. **Verify issue linking before creating** — confirm the PR description contains a `Closes #<number>` line for every issue identified in Item 1. If any issue number is missing, ask the user for it before proceeding. Do not create the PR without at least one linked issue. As a last resort, if the user cannot provide one, remind them they must manually link the issue on GitHub after creation — a PR cannot be merged without a linked issue.

6. **Create the PR** using `gh pr create --repo EduAI-Lab/EduAI` with the approved title, body, and base branch (write the body to a file and pass `--body-file` so the Markdown survives). Add `--draft` if the user chose draft mode. Do not add a `Co-Authored-By` line or a "Generated with Codex" line anywhere in the commit messages or PR body.

7. After creation, remind the user:
   - **Assign yourself (and anyone else working on it) as the PR assignee** — everyone contributing to the PR should be assigned to it.
   - **Assign a reviewer** — one approving review is required before the PR can be merged.
