# Nala Infr

## Product direction

Nala Infr is a lightweight, fast desktop client for inspecting and operating Kubernetes resources. It is inspired by the workflow of Lens but is intentionally smaller and faster: a Tauri v2 shell, a virtualized React resource table, and a Rust backend planned around `kube-rs` watchers/reflectors over a single selected cluster connection.

The first release target is a focused operator loop: connect from kubeconfig, switch context/namespace, browse common workload, network, config, storage, and event resources, inspect details and YAML, stream Pod logs, exec into Pods, port-forward services, and perform safe guarded write actions. Kubernetes features beyond the planned MVP remain out of scope unless an issue expands the contract.

## Technology stack

- **Desktop shell:** Tauri v2 (Rust backend + native OS WebView, WebView2 on Windows)
- **UI:** React 19 + TypeScript + Vite
- **Cluster access:** Rust with `kube-rs` clients, watchers, and reflectors (planned)
- **Primary platform:** Windows desktop; Rust/frontend checks must remain cross-platform
- **State:** local desktop process only; no server-side control plane in this repository

## Current scope

This repository currently contains the bootstrap shell only. It has no kubeconfig loading, Kubernetes client, watcher cache, cluster connection, or product authentication. The initial window shows the app name, version, and developer commands so a fresh clone can verify the toolchain and desktop build end to end.

## Boundaries

- The renderer is a UI process: never expose credentials, kubeconfig contents, tokens, or arbitrary filesystem access to it.
- Rust owns kubeconfig reading, Kubernetes API calls, watch streams, exec/log/port-forward sessions, and mutation validation.
- Tauri commands and capabilities stay explicitly allowlisted; do not add generic filesystem/shell/HTTP plugins.
- Write actions must be explicit, validated, and dry-run diffed before applying; do not add hidden or background mutations.
- A cluster connection is user-selected; do not scan unrelated clusters, contexts, or local processes.
- Keep project-specific agent knowledge in `.agents/knowledge/`; keep user/developer documentation in `README.md` and `docs/` when added.

## Reference record

The planned Linear project is **Nala Infr** in the Azhary workspace. The architecture decision record (AZH-634) and Lens baseline (AZH-633) are tracked there; the bootstrap implementation is AZH-635. On 2026-12-31 the stack was pivoted from Wails v2 + Go to Tauri v2 + Rust + `kube-rs`. Do not duplicate those decisions in code comments or local guides.
