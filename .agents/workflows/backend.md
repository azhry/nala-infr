# Backend workflow

Apply this workflow to changes to the Rust desktop backend, Tauri commands/events, kubeconfig/cluster access, watcher/reflector state, logs/exec/port-forward sessions, local app state, or any future Rust API/CLI surface in Nala Infr.

## Readiness and boundaries

- Before implementation work is created/activated, delegated, or source is edited, read `.agents/skills/tool-readiness/SKILL.md`, refresh current tools/CLIs, and complete/show all four readiness rows from `AGENTS.md`. Keep those execution controls outside the technical Definition of Done.
- Read `.agents/knowledge/architecture.md` and `.agents/knowledge/security.md` before changing the Rust/renderer boundary.
- Keep kubeconfig parsing/loading, `kube-rs` clients, watch/reflector state, mutations, and secret-bearing errors in Rust. Expose only typed, minimal data to the renderer through explicit Tauri commands/events and allowlisted capabilities. Never send raw kubeconfig, tokens, certificates, or arbitrary file paths to the frontend.
- A user-selected connection context is required for cluster operations. Do not add random cluster discovery, local shell execution, hidden retries that mutate, or background actions outside the issue contract.
- Validate inputs at the Tauri command seam; return structured, sanitized errors. Do not leak server URLs with embedded credentials, headers, tokens, or kubeconfig contents in logs/errors.

## Data and persistence

- Persist app preferences only when the issue contract requires durable behavior; store them under the user's config directory with explicit paths, never inside the repository. Do not persist kubeconfig secret material in renderer storage, logs, or demo fixtures.
- Multi-step writes or state transitions must be atomic at the ownership boundary; pass cancellation-aware Tokio tasks through long-running watch/stream/session operations and clean up watchers, streams, port-forwards, and child tasks on cancel, context switch, or shutdown.
- If an issue introduces a database or external service boundary, document the target, credentials path, non-printing access, and cleanup rules in `.agents/knowledge/` and update the readiness skill in the same PR; do not infer that boundary from the Nala Labs parent repo.

## Verification

- Unit tests belong at the Rust seam: parsing/transformation tests, controlled Kubernetes API fakes where appropriate, error/cancellation/cleanup tests. Tests must not require a live cluster unless the issue explicitly designs a live boundary; label fakes as regression evidence only.
- For live Kubernetes behavior, use the documented kubeconfig/context and a safe local/dev/test cluster. Record the actual context and sanitized observable result; never claim live behavior from unit tests alone. Never point tests at production or unknown clusters.
- Run unfiltered `cargo fmt --manifest-path src-tauri/Cargo.toml --check`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`, and `cargo test --manifest-path src-tauri/Cargo.toml`; build with `npm run build` when desktop entrypoints, capabilities, or embedded frontend assets changed. State pre-existing failures separately with exact commands/paths.
- Manual/API verification belongs in the issue and PR description as short, independent Bash steps with expected responses and sanitized observed output. Do not add a helper script or bulk runner to the PR. Use the manual-test-verification skill and preserve no-secrets rules.
- For backend/desktop-backend handoff with executable behavior, publish the step-by-step manual verification record as a GitHub Pull Request Artifact and link it from the PR description; keep generated artifact files out of the branch.
- Before handoff inspect `git status --short` and the diff; never commit generated builds, logs, coverage files, local configs, or unrelated user files.
