# Nala Infr security and secret handling

Nala Infr is a local desktop client that will eventually hold high-value cluster credentials. Treat every boundary as sensitive even in the bootstrap shell.

## Renderer and backend boundary

- The renderer (React/WebView) must never receive kubeconfig file contents, bearer tokens, client certificates, key material, exec credentials, environment values, or arbitrary filesystem access.
- Rust owns kubeconfig reading and Kubernetes API access. Expose only the minimum typed data needed for a view through explicit Tauri commands/events and allowlisted capabilities.
- Keep Tauri capabilities minimal: the bootstrap grants only `core:default` to the main window. Do not add filesystem, shell, HTTP, or opener plugins without an issue contract and security review.
- Do not log or emit secrets through Rust logs, frontend console output, errors, events, diagnostics, screenshots, or crash reports.
- Tauri commands accept only validated identifiers/payloads for the current user-selected connection; never accept raw kubeconfig or raw GCP/AWS/OIDC credential material from the renderer.

## Local configuration and Git

- `.agents/config.md`, `.agents/.env`, and `.vault-config` are local-only and ignored. Never render, print, commit, or transmit their contents; load only the needed allowlisted key through a non-printing loader.
- Never add credentials, tokens, kubeconfig fixtures, or connection strings to source, tests, issues, PRs, logs, or screenshots.
- Keep generated files (`src-tauri/target/`, `src-tauri/gen/`, `frontend/dist/*` except `.gitkeep`, `node_modules/`, logs) out of commits.

## Cluster operations (planned)

- Read operations stay scoped to the active kubeconfig context/namespace filters selected in the UI.
- Mutations (scale, restart, delete, YAML apply/edit) require explicit confirmation, RBAC-aware error handling, and a dry-run server diff where applicable before applying.
- Log/exec/port-forward sessions are user-initiated, scoped to the selected Pod/Service, and cleaned up on close, context switch, or app exit.
- Never execute shell commands through a user's local shell; use Kubernetes API exec streams only when that feature is implemented.
- Do not add hidden telemetry, remote calls, or cluster discovery outside the documented feature scope.

## Reporting

If a secret or generated credential is accidentally committed or printed, stop, do not repeat the secret in further output, notify the user, and follow repository secret-rotation/remediation instructions from the owning service. Do not invent or silently rotate credentials.
