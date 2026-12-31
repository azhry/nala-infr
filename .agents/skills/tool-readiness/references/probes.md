# Nala Infr readiness probes

Use these procedures with the checklist and hard gate in the root `AGENTS.md` and `.agents/skills/tool-readiness/SKILL.md`.

## Tool and CLI refresh

Inspect connected tool metadata and installed executables with the shell appropriate to the host. On Windows, `Get-Command` can distinguish an unavailable executable from one that is installed. Do not install a tool, alter `PATH`, or assume a connector is configured because its name appears in a tool list. Record versions without printing credentials.

## Git and main sync

Run `git fetch origin` before any other readiness probe, branch creation, or edits. On Windows, run this readiness fetch from host PowerShell with `git.exe`, not from WSL/Git Bash when credentials are only configured for Windows; a credential mismatch is not an unavailable origin. Use a bounded non-interactive fetch (`GIT_TERMINAL_PROMPT=0`) and confirm with host PowerShell `gh auth status --hostname github.com`.

Evidence required:

```text
fetch_exit=0
branch=<current branch>
head=<HEAD SHA>
origin_main=<origin/main SHA>
main_only=<commits in origin/main..HEAD range: `git rev-list --count HEAD..origin/main`>
branch_only=<commits only on branch>
status_short=<git status --short>
```

Mark Git / main sync passed only when `fetch_exit=0`, `main_only=0`, and no unintended dirty files are present. If the checkout is behind `origin/main`, fast-forward only clean, unoccupied `main`; otherwise create an isolated worktree at the fetched commit and work there. Never start work from a stale or unrelated task branch.

## GitHub CLI and repository access

Resolve the official `gh` executable with a platform-appropriate path-inspection command and verify it is the official GitHub CLI, not an npm package, shell alias, or wrapper. Then run non-interactive checks without overriding stored credentials:

```powershell
gh --version
gh auth status
gh repo view azhry/nala-infr --json nameWithOwner,viewerPermission,isEmpty,defaultBranchRef
```

Record the executable path, version, account login/permission, and repository visibility/branch state; never print tokens or full auth output containing token prefixes. Authentication or repository-access failure blocks implementation.

## Desktop toolchain

Check the tools required by the repository/task:

```powershell
foreach ($cmd in 'rustc','cargo','node','npm','make','git') {
  $c = Get-Command $cmd -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { "$cmd=$($c.Source)" } else { "$cmd=MISSING" }
}
rustc --version
cargo --version
node --version
npm --version
make --version
if (Test-Path node_modules\.bin\tauri.cmd) { & node_modules\.bin\tauri.cmd --version } else { 'tauri-cli=not-installed-run-npm-ci' }
```

Also verify the Rust linker for the host target (on Windows: MSVC build tools and `x86_64-pc-windows-msvc`) and, for UI/frontend tasks or Windows builds, an actual Windows desktop session with WebView2 available for launching `src-tauri/target/release/nala-infr.exe` and capturing the genuine window. A headless session, missing WebView2 runtime, or unavailable capture path is a blocker for visual evidence or Windows build verification; report it instead of substituting a demo route, mock, standalone HTML file, or browser preview screenshot.

## Repository hygiene and secrets

Confirm local secret files are ignored and no secret material is tracked:

```powershell
git status --short
git check-ignore .agents/config.md .agents/.env .vault-config
git ls-files | Select-String -Pattern '^\.agents/(config\.md|\.env)$|^\.vault-config$|^src-tauri/target/|^src-tauri/gen/|^frontend/dist/(?!\.gitkeep)'
```

Mark hygiene passed only when `git status --short` shows no secret material and no unintended generated output, `git check-ignore` confirms the local secret paths are ignored (even if the files do not exist, use `git check-ignore -v --no-index` with representative paths if needed), and `git ls-files` shows no tracked secrets or generated build outputs.

Do not print `.agents/config.md`, `.agents/.env`, or `.vault-config` contents. Do not read unrelated secret paths. If a task later requires a documented external service, prepare a dedicated non-printing probe and update this reference before implementation.
