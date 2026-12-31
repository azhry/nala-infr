# Project agent instructions

## Required first steps

- Before any task action, load only the immediately required allowlisted key from `.agents/config.md` or `.agents/.env` through a non-printing loader. Never call a generic read tool on these files, render them, print them, commit them, or transmit their contents. Load only a single required `KEY=value` entry into the current process.
- Read `.agents/project.md` and [`index.md`](.agents/knowledge/index.md), then the relevant files under `.agents/knowledge/` before assuming architecture, runtime boundaries, commands, or fixtures. Keep secret values out of transcripts and handoff records.
- Make sure the necessary local tools work before taking task actions: `rustc`, `cargo`, `node`, `npm`, `make`, `git`, `gh`, and the root-local Tauri CLI as applicable.
- Do one task at a time. A task is complete only after implementation, verification, commit, push, PR handoff, and relevant tracker update are complete.
- Preserve unrelated dirty files. Never stage, modify, discard, or overwrite another person's work.
- Write verification scripts and verification command blocks in Bash (`bash`/`sh`) by default, including on Windows. Use Git Bash or WSL when available; use PowerShell only when explicitly requested or when verification cannot run in Bash, and document that exception. Manual verification must not use `set -o pipefail`, `set -e`, `set -Eeuo pipefail`, or another fail-fast wrapper that can terminate the interactive shell. Run steps independently, print each target command's immediate exit status, and leave the terminal open after failures.
- Store verified agent-facing project knowledge under `.agents/knowledge/`. Reserve `docs/` and `README.md` for user- or developer-facing documentation; do not create an agent-knowledge artifact under `docs/`.

## Execution discipline

- Keep implementation within the requested and documented contract. Do not add speculative authentication, token handling, fallback behavior, cluster actions, or compatibility layers; remove code made obsolete by an in-scope contract change.
- Treat the user's requested outcome and scope as the contract. Complete required workflow gates, but do not add unrelated review, refactoring, cleanup, generated artifacts, or product changes. When the user has approved the full task, proceed end-to-end without repeating optional questions; ask only when a missing decision would materially change scope or a safety boundary requires it.
- Keep updates outcome-first, concise, and plain-language. Report only task-relevant progress, blockers, decisions, and evidence.
- Manual verification belongs directly in the issue or PR description as short, independently pasteable Bash steps. For HTTP behavior, use one simple request per step and a concise expected response. Keep setup separate; do not create or hand off a PowerShell/Bash verification script, helper script, or bulk runner, and never present an unrun response as observed. Follow `.agents/skills/manual-test-verification/SKILL.md` and its reference.
- Do not add helper scripts or generated diagnostics to a PR unless the task explicitly requires a maintained artifact. Keep temporary screenshots, logs, traces, and captures outside the repository or in ignored temporary storage, and remove task-owned leftovers.
- **UI implementation and visual evidence:** for every UI implementation or visual-verification task, capture the actual implemented screen by default using computer-use or desktop/browser control where higher-priority policy permits it. Do not ask the user to authorize an in-scope screenshot again. Record the route/window state, branch or commit, viewport, environment, data source (`live`, `demo`, or `fixture`), and the claim the screenshot supports. Never present a supplied reference image, standalone HTML page, demo route, fixture output, or edited/composited synthetic image as a screenshot of the implementation. If actual capture is unavailable or prohibited, mark that check blocked and report the exact reason.
- **Mandatory frontend PR artifact:** before every frontend/UI handoff, publish the genuine implementation screenshot(s), plus separately labeled demo-reference captures when used, as a GitHub Pull Request Artifact on the PR and link the artifact from the PR description's `Visual evidence` section. Publish one self-contained embedded HTML document with inline base64 PNGs and embedded CSS, following `.agents/workflows/frontend.md`. Keep generated screenshots and HTML outside source commits. Use `gh pr-artifact publish` (install the official `github/gh-pr-artifact` extension if missing) or GitHub's documented API/UI flow. Inline chat screenshots, local files, markdown-only lists, or screenshots committed to the branch do not satisfy this requirement. If capture or publication fails, stop handoff and report the exact blocker.
- **Backend/manual verification artifact:** for API, Rust/Tauri desktop-backend, persistence, or other backend handoff, publish the step-by-step manual verification record as a GitHub Pull Request Artifact on the PR and link it from the PR description. Include every reproducible command (setup, authentication when applicable, test requests, cleanup as separate Bash steps), its immediate exit status, and sanitized observed output. Keep credentials, tokens, cookies, and connection strings redacted. Keep generated artifact files out of source commits.
- Treat unit tests, mocks, fakes, stub servers, isolated protocol checks, and local fixtures as regression evidence only. They do not prove live API, authentication, Kubernetes, persistence, or cross-service behavior. For live acceptance, use the actual documented boundary; if unavailable, record the exact blocker and do not call it passed.
- Keep credentials, kubeconfig contents, tokens, environment values, and filesystem secrets out of renderer state, logs, diagnostics, screenshots, commits, and tracker updates. Rust owns sensitive cluster/connection work; see `.agents/knowledge/security.md`.
- Current bootstrap scope is the Tauri shell only. Do not add kubeconfig loading, Kubernetes clients, watchers/reflectors, cluster views, logs, exec, port-forward, or write actions until an issue authorizes them and `.agents/knowledge/architecture.md` is updated.
- Use session-audit or evaluation skills only when the user explicitly requests an audit/evaluation or the issue explicitly requires it. A bug fix, review, or delivery task alone is not an audit request.
- Before any Vault mutation, show the human the exact intended diff, affected path/keys, impact, and reason, then wait for explicit confirmation for that Vault change. Keep credentials out of the diff and records.
- Use project-documented run commands and environment names unchanged in manual verification unless the task explicitly changes them. Verify the actual running URL, port, or desktop executable from authoritative project knowledge or the process before writing a command; do not guess or silently substitute.
- Do not change an existing PR from ready for review back to draft. Use draft only when creating a new PR or when the user explicitly requests draft.

## Task checklist

- Before starting a task, post a checklist of the actions you will take and show it to the user. Do not begin implementation until the checklist is visible in the conversation.
- For a Linear `Definition of Done`, list only authorized implementation outcomes and make each item a concrete technical change with an observable behavior, targeted evidence, and expected result. Derive paths and seams from source inspection; do not guess or force extra items.
- Split a cross-layer change into independently verifiable seams when each seam needs code changes. Keep tracker, branch, PR, checklist-display, checklist-tracking, and command-running steps in execution controls.
- Track each item as pending, in progress, done, or blocked; run its verification and keep status and evidence visible in the checklist and user-facing progress.
- If an item is impossible, blocked, or needs human intervention, stop immediately and report the item, exact reason, and what the user must provide or decide. Do not skip it, substitute an untestable claim, or continue as if it passed.
- Complete every checklist item, run each item's verification, and report each result before declaring the task complete.

## Pre-implementation tool readiness

Read `.agents/skills/tool-readiness/SKILL.md` and `references/probes.md` before the first readiness probe. Use them as the canonical sequence for this repo.

Before creating or activating implementation work, delegating implementation, or editing source, refresh the current session's tools, plugins, repository skills, installed CLIs, and documented access paths. Complete and show all four rows separately from the technical Definition of Done:

```text
- [ ] Git / main sync — Status: <synced with latest origin/main | out of date | unavailable>; evidence: <fresh fetch result, origin/main SHA, current branch, main-only/branch-only counts>.
- [ ] GitHub CLI / access — Status: <authenticated and verified | unavailable | not safely probeable>; evidence: <official gh path/version, auth result without token, repository permission>.
- [ ] Desktop toolchain — Status: <verified available | unavailable | not safely probeable>; evidence: <rustc/cargo/node/npm/make probes, local Tauri CLI availability, plus Windows desktop/WebView2 availability when UI capture or build is required>.
- [ ] Repository hygiene / secrets — Status: <verified clean | blocked>; evidence: <git status summary and confirmation that .agents/config.md/.env/.vault-config are ignored and no secrets are tracked>.
```

Every row is mandatory on every task while applicable. Git passes only when the working branch contains fetched `origin/main` and `main_only=0`; start from a fresh `task/<topic>` branch or isolated worktree when the checkout is stale, dirty, or occupied. GitHub access passes only with the official authenticated `gh` CLI and confirmed repository access. Desktop toolchain passes only when the commands needed by the task are executable in the current session; UI tasks also need a real capture path. Repository hygiene passes only when secret files are ignored and the worktree contains no tracked secret material. If a probe fails or is rejected, stop before implementation, perform only documented safe recovery, rerun the probe, and report the exact blocker if it still fails. Never record a failed or unrun row as passed. You may filter an unneeded tool row only when project knowledge explicitly marks it not applicable; Vault/database probes are not required by this repo until its knowledge documents those boundaries.

A separate Nala Labs test-account check applies to frontend/UI work only when the app has an account or sign-in flow documented in `.agents/knowledge/`. The bootstrap shell has no authentication; record the account preflight as not applicable until an auth flow exists. Never ask the user for credentials when a documented test account is available; never print credentials or session tokens.

## Branches and publication

- Start new work from a fresh `task/<topic>` branch at the fetched `origin/main` commit. Never start from a stale, behind, or unrelated existing task branch; if the primary checkout is stale, dirty, or on another task's branch, create an isolated worktree at the fetched commit and work there.
- For a fix to an existing PR, branch from that PR's branch and update the existing PR; do not open a duplicate unless asked. Sync that branch with the latest `origin/main` before editing.
- Commit, push, and open a PR without requesting permission when the repository/remote is in scope. Use a draft PR unless asked for ready review.
- After handoff or merge, leave the primary checkout on `main` synced with `origin/main` (the task branch remains on the remote for review) and remove any task worktree once its PR is merged or abandoned. Do not leave the primary checkout on a task branch for the next task.
- For this repository's first bootstrap, `main` may start from an empty-repository initialization commit; still deliver the scaffold on a `task/<topic>` branch and merge through a PR.

## Human reviewability and PR sequencing

- Treat human attention as a finite review budget. Each PR must represent one coherent behavior or independently verifiable delivery unit that a human can understand, test, and manually verify in one focused review.
- Apply a hard split when a change contains multiple independent outcomes, crosses unrelated product areas, or cannot be explained as one focused unit.
- Before implementation, write the PR shape: focused scope, base branch, review position, dependency chain, merge condition, and manual verification boundary.
- Use stacked PRs when a later unit depends on an earlier one; state review/merge order and merge bottom-up. Use parallel PRs when units are independent and do not conflict.
- Every PR description must include a `Review and merge order` section identifying its position, base/dependencies, parallel group, merge conditions, and human-verification focus.
- Use the repository PR templates under `.agents/templates/`. Keep automated checks separate from manual acceptance evidence; every numbered manual step needs a Bash block and expected response. Do not use fail-fast wrappers or bare uninitialized `TOKEN`/`SESSION_ID` variables.

## Routing

- For UI/frontend work, read [frontend workflow](.agents/workflows/frontend.md) in full, then spawn the required frontend implementation subagent. The primary agent must not implement frontend UI itself unless the user explicitly waives delegation.
- For Rust/Tauri desktop-backend, API, authentication, connection, or data work, read [backend workflow](.agents/workflows/backend.md) in full before implementation. For desktop-only Rust code not covered by the HTTP/database rules, keep the same evidence, error-handling, and manual verification discipline.
- For Linear, GitHub, issue, PR, or release work, read [delivery workflow](.agents/workflows/delivery.md) in full.
- For creating or editing an agent skill, read [skill workflow](.agents/workflows/skills.md) in full.
- For every issue or bug found in an existing implementation, search Linear for an existing matching issue before changing the implementation. If no match exists, create a Linear issue in the Bug Tracker project with the canonical `Bug` label and a team-scoped label matching `Nala Infr`; preserve status/relations when moving an existing issue, record observed behavior, and link any fixing PR. Follow the Task-ID protocol for the issue description and agent-facing comment.

## Task-ID protocol

For a request containing a Linear issue ID such as `AZH-635`:

1. Read `./.agents/config.md` without printing it if it exists; otherwise use available authenticated Linear access.
2. Read [the delivery workflow](.agents/workflows/delivery.md) in full before any task-specific repository search, shell command, connector/API call, or implementation. Before implementation, read every routing workflow applicable to the target path; changes under `.agents/skills/` require `.agents/workflows/skills.md`.
3. Use the connected Linear tool such as Linear MCP. If it is not immediately visible, discover available tools first.
4. If the connected Linear tool is genuinely unavailable after discovery, use the documented Linear API fallback. Use the official schema or documentation, load only the required credential without output, and never guess requests or bypass an authorization failure.
5. Read the issue, relations, comments, project, and valid team statuses.
6. If the description is incomplete, analyze it first and update it with the human-readable [Linear issue-description template](.agents/templates/linear-issue-description.md). Keep its top-level structure limited to TL;DR, Process Flow, Before-After, and Implementation Manual Test and Verification. Treat that template as a closed heading schema.
7. Preserve user-supplied reference material verbatim in the appropriate human-description section; never replace, trim, or paraphrase it unless explicitly asked.
8. After saving the human description, inspect relevant code/tests, complete the [Linear agent-comment template](.agents/templates/linear-issue-comment.md), and post it as an agent-facing comment. A mockup, HTML file, or one-line request is reference material, not an implementation contract.
9. The two Linear updates are a hard readiness gate: private reasoning, a todo list, a chat summary, or a code comment does not satisfy it. Verify both mutations succeeded, then re-read saved description and agent comment before creating a branch, editing implementation files, moving the issue active, or delegating implementation.
10. Treat the completed description and agent comment as the implementation contract. For frontend work, follow the frontend workflow and delegation requirement.

- For visual-reference work, UML sequence diagrams are the default for Process Flow, Before, and After. Re-read the saved description through the tracker API and verify each inline asset/source pairing, exact SVG bytes, and UML sequence structure: lifelines, directional messages, and return/activation markers. Only an explicit source request for another diagram type overrides this default.
- Before the readiness gate passes, validate the saved description against every heading and instruction in `.agents/templates/linear-issue-description.md`: exactly the four top-level headings in order, Step 0–4 under Implementation Manual Test and Verification, separate Bash blocks with per-step exit statuses, no bracketed placeholders/fake records/mocks, and explicit limitations for unrun live flows. Repeat validation after inserting the final Definition of Done checklist and confirm it is nested in the final section.

## Credentials and delivery preflight

- Never print, echo, commit, or transmit `.agents/config.md`, `.agents/.env`, `.vault-config`, or any secret value.
- Do not use a generic file-read tool that renders secret files into a transcript. Load only allowlisted `KEY=value` entries needed for the immediate operation through a non-printing secret-loading mechanism; do not recover/copy literals from prior output or memory. Do not dot-source config files.
- Prefer authenticated connectors for Linear and GitHub. Do not manually inject project secrets into `curl` or other direct HTTP commands.
- Before changing code for a task that requires GitHub delivery:
  1. Resolve the intended GitHub CLI executable with a platform-appropriate path-inspection command. Verify it is the official GitHub CLI, not an npm package, shell alias, or wrapper.
  2. Run a non-interactive authentication and repository-access check with that resolved executable without overriding a working stored credential.
  3. Verify the GitHub connector can access the repository if it will be used.
- If authentication or repository access fails, stop before implementation, record the blocker in Linear, and tell the user which credential/integration must be fixed. Never invoke interactive `gh auth login` in an unattended agent workflow.
- Do not write, edit, generate, or stage implementation files until the GitHub delivery preflight succeeds and a `task/<topic>` branch has been created from `main`. If unrelated work makes that unsafe, create an isolated worktree and continue there.
- Never report a check as passed, build as successful, or task as complete unless the recorded command exited successfully. State pre-existing failures separately with the exact command and affected path; do not describe partial compile or filtered output as a successful build.
- Before declaring a runtime dependency unavailable, inspect relevant project knowledge and configuration sources using documented non-printing access. For tasks needing database-backed test records, use documented seed helpers only on an authorized local/development/test database; create unique task-owned fixtures, verify through the application/API/UI, and delete only rows created. Never seed production/customer data, truncate tables, or modify pre-existing/shared rows. Distinguish rejected credentials from unavailable service and undeployed endpoints; if a safe target/cleanup path cannot be established, report the exact blocker.
- Before staging and again before handoff, inspect `git status --short` and preserve unrelated files. Put generated screenshots, traces, lint captures, readiness probes, and diagnostics outside the repo or in ignored temp storage; remove only artifacts created by the current task. Treat cleanup as best-effort: if deletion is rejected by policy before it starts, do not retry via another shell/API; record the leftover path and rejection, and do not fail readiness/handoff solely because cleanup was rejected.

## Log diagnostics

When diagnosing Nala Infr failures, inspect the active application/process output and any documented log location first. Do not add tokens, kubeconfig contents, authorization headers, command arguments, or request bodies to logs. For temporary captures, keep files outside the repository and redact sensitive values before sharing.

## Local service operations

Do not add `nala.yml`, start background desktop processes, or manage unrelated local services as part of this repository's bootstrap. When a task explicitly needs to run the Tauri app or a local service, use the documented command in an agent-owned terminal and stop only processes the agent started.
