---
name: nala-tool-readiness
description: Run the mandatory Nala Infr tool-readiness checks consistently before task implementation, delegation, tracker activation, or source edits.
---

# Nala Infr tool readiness

Use this skill for every task in the Nala Infr repository. It defines the probe sequence and evidence format for the four mandatory rows in the root `AGENTS.md`. It does not waive a row or change the hard gate.

## Required sequence

1. Refresh the connected tools, plugins, repository skills, installed CLIs, and documented access paths. Read `.agents/project.md`, `.agents/knowledge/index.md`, and the relevant `.agents/knowledge/` files before choosing a target.
2. Fetch `origin` first, before any other readiness probe. Verify the current branch contains the fetched `origin/main` commit (`main_only=0`) before creating a branch, activating a tracker item, delegating, or editing files. If the checkout started behind `origin/main`, reload `AGENTS.md`, this skill, and the probe reference from the fetched commit or isolated task worktree before continuing.
3. Probe all four rows in the current session on every task; do not skip remaining probes after one fails. Record independent status and evidence for each row before applying a blocker.
4. Record statuses in a checklist separate from the technical Definition of Done, for example:

```text
- [ ] Git / main sync — Status: <synced with latest origin/main | out of date | unavailable>; evidence: <fetch result, origin/main SHA, current branch, main-only/branch-only counts>.
- [ ] GitHub CLI / access — Status: <authenticated and verified | unavailable | not safely probeable>; evidence: <official gh path/version, non-token auth result, repository permission>.
- [ ] Desktop toolchain — Status: <verified available | unavailable | not safely probeable>; evidence: <rustc/cargo/node/npm/make and local Tauri CLI probes; Windows WebView2/desktop session evidence when UI capture or Tauri build is required>.
- [ ] Repository hygiene / secrets — Status: <verified clean | blocked>; evidence: <git status summary and ignored secret paths>.
```

## Hard gate

The four rows above are the complete mandatory set for Nala Infr while the project knowledge does not document Vault, database, or Nala Ctrl service boundaries. If a future issue adds such a boundary, update this skill and probe reference in the same PR that documents the new dependency; do not infer a service dependency from the Nala Labs parent repository.

- Git passes only when the working branch contains the freshly fetched `origin/main` commit (`main_only=0`) and is clean or safely isolated in a worktree at that commit.
- GitHub CLI passes only with the official `gh` executable authenticated non-interactively and confirmed access to `azhry/nala-infr`.
- Desktop toolchain passes only when the commands needed by the task execute in the current session (`rustc`, `cargo`, `node`, `npm`, `make`, `git`) and the root-local Tauri CLI resolves from the installed `node_modules` for build/dev tasks. UI tasks additionally require an actual capture path (Windows desktop session with WebView2 or equivalent) before implementation; if capture is impossible, report the blocker for the UI evidence requirement rather than substituting a mock or browser-only page for the Tauri window.
- Repository hygiene passes only when secret files are ignored (`git check-ignore` confirms `.agents/config.md`, `.agents/.env`, `.vault-config`) and `git status` contains no secret material or unintended generated output.

If any probe fails, is unavailable, unsafe, rejected, or unrun, stop before implementation. Perform only documented safe recovery, rerun the failed probe, and resume only after all four rows pass. A failed setup or invocation is not evidence the service is unavailable; diagnose the invocation first. Never record a failed or unrun probe as passed.
