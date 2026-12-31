---
name: github-delivery
description: Operates GitHub and local Git for repository delivery: branches, commits, pushes, pull requests, issues, reviews, and checks. Use when a user asks to implement and publish code, create or review a PR, inspect GitHub issues or checks, or manage repository history.
---

# GitHub delivery

Git is the local version-control system for branches and commits. GitHub hosts Git repositories and adds pull requests, issues, reviews, Actions checks, releases, and collaboration controls.

## Capabilities

- Inspect repository state, branches, history, remotes, diffs, and changed files.
- Create focused branches and commits; preserve unrelated work in a dirty checkout.
- Push branches and create/update/inspect/comment on/review pull requests.
- Read and manage GitHub issues, labels, assignees, review threads, and CI checks.
- Compare commits and link PRs to external work trackers.

## Workflow

1. Inspect status, current branch, remote, and repository instructions before editing or staging.
2. Read TOOLING.md, resolve the official GitHub CLI, and run its non-interactive authentication and repository-access checks before source edits. Run them from host PowerShell first without escalation; when that non-escalated host invocation succeeds, use its result and do not request escalation. Request sandbox_permissions: require_escalated only if that first invocation actually fails because the sandbox blocks the host keyring or GitHub API. If the session approval policy rejects escalation (for example approval policy is Never), treat the escalation request as an unrun probe, do not claim the CLI is unavailable from that rejection, and either use the already-successful non-escalated host result or record the exact blocker and stop. Never route around a rejection with another shell or credential source.
3. Derive conventions from the current project; if absent, use a concise topic branch from `main` and a focused conventional commit.
4. Stage only intended files. Run proportional verification and separate pre-existing failures from regressions.
5. Push/create a PR only with explicit user authorization for external publication. Never expose credentials or bypass authorization failure.
6. Report the commit, tests, PR URL, and unresolved risks.

If the official CLI cannot authenticate or access the repository, use a connected GitHub app when it is available. Otherwise stop, record the blocker in the task tracker, and ask for the integration to be fixed. Do not invoke interactive login, set `GH_TOKEN` from a project file, or use a project token with `curl`.

## Pull requests

Default to a draft PR unless the user asks for ready review. Include a concise summary, verification performed, known limitations, and an issue reference when one exists.
