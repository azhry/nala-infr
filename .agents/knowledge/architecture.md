# Nala Infr architecture

## Current architecture

Nala Infr is a Tauri v2 desktop application with a native OS webview and a Rust backend in one process pair:

```text
Windows/macOS/Linux WebView (WebView2 on Windows)
  └── React + TypeScript frontend (frontend/src)
        │  Tauri IPC: invoke('app_info') from @tauri-apps/api/core (UI consumes cluster commands in AZH-638)
        ▼
Rust backend (src-tauri/src/lib.rs)
  ├── app_info           static non-sensitive metadata command
  ├── commands.rs        list_contexts, connect_context, disconnect_context,
  │                      connection_status, list_namespaces, switch_namespace,
  │                      get_shell_state, save_shell_state
  ├── shell_state.rs     versioned shell-state store (app_config_dir/shell-state.json),
  │                      validation, quarantine, atomic writes, window bounds resolution/capture
  ├── manager.rs         ClusterManager: active kube-rs client, generation tokens,
  │                      request timeouts, reconnect/backoff monitor, clean shutdown
  ├── kubeconfig.rs      default/$KUBECONFIG path resolution, multi-file merge,
  │                      safe context summaries, sanitized server URLs, client config
  ├── watcher.rs         notify-based debounced kubeconfig reload -> contexts event
  ├── types.rs           safe IPC payloads and tagged ConnectionStatus
  ├── errors.rs          stable ErrorCode/AppError with fixed safe messages
  ├── capabilities/      allowlisted core:default permission for the main window
  └── build.rs           tauri-build configuration
```

- `src-tauri/tauri.conf.json` names the product `Nala Infr`, identifies it as `com.nalalabs.nalainfr`, serves the production build from `../frontend/dist`, and points development at `http://localhost:5175`.
- The root `package.json` owns the `@tauri-apps/cli` dev dependency and exposes `dev` (`tauri dev`) and `build` (`tauri build --no-bundle`). Tauri compiles the Rust binary and embeds the production frontend from `frontend/dist`.
- `src-tauri/src/lib.rs` registers `app_info`, the six cluster commands, and `get_shell_state`/`save_shell_state`, creates one managed `ClusterManager` with an `AppHandle` event sink, starts the kubeconfig watcher in setup, restores validated window bounds before showing the hidden main window, and triggers bounds flush/cancellation/shutdown on close and `RunEvent::Exit`. Commands return typed safe payloads (`ContextsPayload`, `NamespacesPayload`, `ConnectionStatus`, `ShellUiState`) and emit `cluster:contexts-updated` / `cluster:connection-status`.
- `ShellStateStore` (`src-tauri/src/shell_state.rs`) owns `app_config_dir()/shell-state.json` schema version 1: physical outer `window` bounds (`x`, `y`, `width`, `height`, `maximized`) and renderer-safe `ui` state (`last_context`, shell-only `namespace_selection` including `{kind:"all"}`, `open_tabs` as `kind:<id>` entries capped at 8, `active_tab_id`). It validates payloads, returns `command_invalid` or fixed `state_storage_failed` errors without raw paths, serializes writes under one mutex, uses temp-file + sync + rename replacement, quarantines corrupt/unsupported files as `shell-state.invalid-<ts>.json`, and never stores credentials. Window bounds clamp to at least `420x560`, choose the monitor with the largest intersection (or primary), recover off-screen rectangles by centering `960x720`, restore maximized windows from the normal rectangle, and capture normal bounds with a 300 ms debounce unless minimized/maximized.
- Kubeconfig loading uses kube-rs with default `~/.kube/config` or `KUBECONFIG` path-list merge (first-file-wins entries and `current-context`), and builds per-context kube clients with rustls TLS and bounded connect/read/write timeouts. Context server URLs are reduced to `scheme://host[:port]`; tokens, keys, certificates, and raw errors never cross IPC.
- `ClusterManager` owns at most one active connection, defaults the namespace to the context namespace or `default`, validates namespace switches, cancels in-flight work via per-connection generation tokens, emits reconnect/backoff statuses on health-check failures, and cancels/joins owned monitor tasks on disconnect/shutdown. Test-only `src-tauri/src/test_support.rs` provides local fake HTTP/TLS API servers and temp-fixture helpers; `src-tauri/tests/live_minikube.rs` is ignored by default.
- `frontend/src/App.tsx` calls `invoke<AppInfo>('app_info')` only when `isTauri()` is true. Outside the desktop shell (for example, a plain Vite browser preview), it keeps static fallback metadata so the UI still renders. No frontend cluster UI exists yet.
- `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` pin the Rust dependency graph (Tauri v2, kube/k8s-openapi, Tokio, notify, url). `src-tauri/target/` and generated `src-tauri/gen/` schemas are ignored.

## Planned product architecture (not yet implemented)

Future issues add the Kubernetes resource cache/watchers and product views in React:

- Rust owns the implemented kubeconfig/connection/namespace backend above; later issues add watch-driven resource cache/reflectors, resource mapping, log streams, exec sessions, port-forwarding, and mutation validation.
- The Rust layer will project watch/reflector state into typed snapshots and incremental events for the frontend; React renders virtualized tables and detail surfaces without direct Kubernetes client access.
- A single selected cluster connection drives the shell; context/namespace switching must update the store without leaking stale events from a previous connection.
- Async Kubernetes work runs on Tokio with cancellation-aware tasks; switching context or closing the app must stop watchers, streams, and port-forwards cleanly.
- Security-sensitive data (kubeconfig tokens, client certs, exec streams, port-forward bindings) stays in the Rust process and is never serialized into renderer state, logs, or screenshots.

Do not implement these future features in this issue; see the Nala Infr Linear project for the planned issues and dependency order.
