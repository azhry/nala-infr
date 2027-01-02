# Nala Infr architecture

## Current architecture

Nala Infr is a Tauri v2 desktop application with a native OS webview and a Rust backend in one process pair:

```text
Windows/macOS/Linux WebView (WebView2 on Windows)
  └── React + TypeScript frontend (frontend/src)
        │  Tauri IPC: @tauri-apps/api/core invoke for app_info and the shell commands,
        │  @tauri-apps/api/event listen for cluster:contexts-updated / cluster:connection-status
        ▼
Rust backend (src-tauri/src/lib.rs)
  ├── app_info           static non-sensitive metadata command
  ├── commands.rs        list_contexts, connect_context, disconnect_context,
  │                      connection_status, list_namespaces, switch_namespace,
  │                      get_shell_state, save_shell_state
  ├── shell_state.rs     versioned shell-state store (app_config_dir/shell-state.json),
  │                      validation, quarantine, atomic writes, window bounds resolution/capture
  ├── manager.rs         ClusterManager: active kube-rs client, generation tokens,
  │                      request timeouts, reconnect/backoff monitor, resource watch workers, clean shutdown
  ├── resource_store.rs  all-namespace per-kind resource cache, row projections, sequenced snapshots/deltas
  ├── kubeconfig.rs      default/$KUBECONFIG path resolution, multi-file merge,
  │                      safe context summaries, sanitized server URLs, client config
  ├── watcher.rs         notify-based debounced kubeconfig reload -> contexts event
  ├── types.rs           safe IPC payloads, resource snapshot/delta contracts, and tagged ConnectionStatus
  ├── errors.rs          stable ErrorCode/AppError with fixed safe messages
  ├── capabilities/      allowlisted core:default permission for the main window
  └── build.rs           tauri-build configuration
```

- `src-tauri/tauri.conf.json` names the product `Nala Infr`, identifies it as `com.nalalabs.nalainfr`, serves the production build from `../frontend/dist`, and points development at `http://localhost:5175`.
- The root `package.json` owns the `@tauri-apps/cli` dev dependency and exposes `dev` (`tauri dev`) and `build` (`tauri build --no-bundle`). Tauri compiles the Rust binary and embeds the production frontend from `frontend/dist`.
- `src-tauri/src/lib.rs` registers `app_info`, the six cluster commands, `get_resource_snapshot`, and `get_shell_state`/`save_shell_state`, creates one managed `ClusterManager` with an `AppHandle` event sink, starts the kubeconfig watcher in setup, restores validated window bounds before showing the hidden main window, and triggers bounds flush/cancellation/shutdown on close and `RunEvent::Exit`. Commands return typed safe payloads (`ContextsPayload`, `NamespacesPayload`, `ConnectionStatus`, `ShellUiState`, `ResourceSnapshot`) and emit `cluster:contexts-updated` / `cluster:connection-status` / `resource-cache:delta`.
- `ShellStateStore` (`src-tauri/src/shell_state.rs`) owns `app_config_dir()/shell-state.json` schema version 1: physical outer `window` bounds (`x`, `y`, `width`, `height`, `maximized`) and renderer-safe `ui` state (`last_context`, shell-only `namespace_selection` including `{kind:"all"}`, `open_tabs` as `kind:<id>` entries capped at 8, `active_tab_id`). It validates payloads, returns `command_invalid` or fixed `state_storage_failed` errors without raw paths, serializes writes under one mutex, uses temp-file + sync + rename replacement, quarantines corrupt/unsupported files as `shell-state.invalid-<ts>.json`, and never stores credentials. Window bounds clamp to at least `420x560`, choose the monitor with the largest intersection (or primary), recover off-screen rectangles by centering `960x720`, restore maximized windows from the normal rectangle, and capture normal bounds with a 300 ms debounce unless minimized/maximized.
- Kubeconfig loading uses kube-rs with default `~/.kube/config` or `KUBECONFIG` path-list merge (first-file-wins entries and `current-context`), and builds per-context kube clients with rustls TLS and bounded connect/read/write timeouts. Context server URLs are reduced to `scheme://host[:port]`; tokens, keys, certificates, and raw errors never cross IPC.
- `ClusterManager` owns at most one active connection, defaults the namespace to the context namespace or `default`, validates namespace switches, cancels in-flight work via per-connection generation tokens, emits reconnect/backoff statuses on health-check failures, and cancels/joins owned monitor tasks on disconnect/shutdown. Per-kind watch workers list all namespaces, project safe rows into `resource_store.rs`, reconcile relists without duplicate rows, treat watch `MODIFIED` events with `deletionTimestamp` as row removals, and publish coalesced `resource-cache:delta` batches with `sync_state`, optional safe `error`, generation, cache epoch/sequence, and row changes; cached rows survive list errors. Test-only `src-tauri/src/test_support.rs` provides local fake HTTP/TLS API servers and temp-fixture helpers; `src-tauri/tests/live_minikube.rs` is ignored by default.
- `frontend/src/App.tsx` creates one `ShellController` and renders the dark-first Lens-aligned workbench in `frontend/src/shell/ShellLayout.tsx`. `frontend/src/shell/ipc.ts` is the single typed Tauri boundary: it wraps `invoke` for `app_info`, `list_contexts`, `connect_context`, `disconnect_context`, `connection_status`, `list_namespaces`, `switch_namespace`, `get_resource_snapshot`, `get_shell_state`, and `save_shell_state`, subscribes to `cluster:contexts-updated`, `cluster:connection-status`, and `resource-cache:delta` with `listen`, and normalizes failures to fixed `ErrorCode` messages. Outside Tauri (browser preview/tests) a non-native preview IPC keeps the shell renderable without touching files or clusters.
- `frontend/src/resources/resourceController.ts` owns one all-namespace cached snapshot per workload kind, subscribes before requesting the snapshot, buffers/replays deltas by context/generation/sequence, merges added/modified/deleted rows by UID, ignores stale batches, retains safe cached row fields in `sessionStorage` for immediate reload/revisit paint before background revalidation, and clears restored/controller state on disconnect or context change. `WorkloadPanel.tsx`, `workloadColumns.tsx`, `workloadHealth.ts`, `ResourceDetailDrawer.tsx`, and the shared `resource-table/ResourceTable.tsx` render Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, and CronJobs with local search/filter/sort, shell-authoritative namespace filtering, a scoped Pod health summary, accessible unhealthy emphasis, cached summary drawer, multi-select checkboxes, and visibly disabled Actions with a read-only explanation; no per-row API calls or mutations are added.
- `frontend/src/shell/state.ts` owns renderer shell state and async orchestration: restore validation drops unknown kinds, duplicate/mismatched tab ids, and invalid active tabs, caps tabs at 8, clears `last_context` only when kubeconfig is absent or the saved context is missing, auto-connects a valid saved context once, applies the saved concrete namespace after connect, treats `All` as a shell-only selection that never calls `switch_namespace`, falls back to the backend namespace for not-found/invalid namespace failures, keeps the actual namespace on transient failures, and uses request epochs/sequence guards so stale connect, namespace, context, and namespace-list responses cannot overwrite newer state. Connection events are applied without dropping a live connection when `cluster:contexts-updated` reports that the connected context disappeared (the UI shows a stale-context warning instead).
- `frontend/src/shell/{ShellLayout,CommandPalette}.tsx`, `catalog.ts`, and `palette.ts` implement the workbench: slim top bar (context switcher, connection status, namespace selector, command trigger), grouped kind sidebar (Workloads, Network, Config, Storage, Cluster), restored kind tabs, status bar, honest kind-scope content with no fake resource rows or no-op controls, actionable first-run/disconnected/connecting/reconnecting/error panels, and an accessible Ctrl/Cmd+K command palette (combobox/listbox, `aria-modal`, `aria-activedescendant`, arrow/Home/End/Enter navigation, focus trap/restore, topmost Escape ordering, token-prefix case-insensitive filtering). Kinds, contexts, connected namespaces + All, Refresh contexts, Retry connection, Disconnect, and Close active tab are available; Recent is omitted until real resource views exist.
- `frontend/src/styles/tokens.css` and `frontend/src/shell/shell.css` define the dark-first Nala design tokens, WCAG AA `:focus-visible` rings, `prefers-reduced-motion` overrides, truncation/scrolling rules, and the off-canvas sidebar below 760 px. The renderer never reads kubeconfig files or logs tokens, paths, or raw backend errors; it renders only safe metadata returned by the Rust commands.
- Frontend tests use Vitest + React Testing Library + jsdom (`frontend/src/shell/state.test.tsx`, `ShellLayout.test.tsx`, `frontend/src/test/setup.ts`) and run with `npm --prefix frontend run test`. CSS is not evaluated in jsdom; visual/layout checks happen against the running Tauri window.
- `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` pin the Rust dependency graph (Tauri v2, kube/k8s-openapi, Tokio, notify, url). `src-tauri/target/` and generated `src-tauri/gen/` schemas are ignored.

## Planned product architecture (not yet implemented)

Future issues build on the implemented connection, resource-cache, and workload-view layers:

- Later issues add log streams, exec sessions, port-forwarding, and mutation validation; the current cache is read-only.
- Sibling resource views and detail surfaces reuse the typed snapshot/delta contracts and virtualized shared table without direct Kubernetes client access from React.
- A single selected cluster connection drives the shell; context/namespace switching must update the store without leaking stale events from a previous connection.
- Async Kubernetes work runs on Tokio with cancellation-aware tasks; switching context or closing the app must stop watchers, streams, and port-forwards cleanly.
- Security-sensitive data (kubeconfig tokens, client certs, exec streams, port-forward bindings) stays in the Rust process and is never serialized into renderer state, logs, or screenshots.

Do not implement these future features in the workload-view issue; see the Nala Infr Linear project for the planned issues and dependency order.
