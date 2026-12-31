# Nala Infr architecture

## Current bootstrap architecture

Nala Infr is a Tauri v2 desktop application with a native OS webview and a Rust backend in one process pair:

```text
Windows/macOS/Linux WebView (WebView2 on Windows)
  └── React + TypeScript frontend (frontend/src)
        │  Tauri IPC: invoke('app_info') from @tauri-apps/api/core
        ▼
Rust backend (src-tauri/src/lib.rs)
  ├── app_info           static non-sensitive metadata command
  ├── capabilities/      allowlisted core:default permission for the main window
  └── build.rs           tauri-build configuration
```

- `src-tauri/tauri.conf.json` names the product `Nala Infr`, identifies it as `com.nalalabs.nalainfr`, serves the production build from `../frontend/dist`, and points development at `http://localhost:5175`.
- The root `package.json` owns the `@tauri-apps/cli` dev dependency and exposes `dev` (`tauri dev`) and `build` (`tauri build --no-bundle`). Tauri compiles the Rust binary and embeds the production frontend from `frontend/dist`.
- `src-tauri/src/lib.rs` registers only the `app_info` command and returns `{ name, version }` from static constants/Cargo metadata. No plugins, filesystem APIs, or arbitrary command bridges are exposed.
- `frontend/src/App.tsx` calls `invoke<AppInfo>('app_info')` only when `isTauri()` is true. Outside the desktop shell (for example, a plain Vite browser preview), it keeps static fallback metadata so the UI still renders.
- `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` pin the Rust dependency graph. `src-tauri/target/` and generated `src-tauri/gen/` schemas are ignored.

## Planned product architecture (not yet implemented)

Future issues add the Kubernetes data plane in Rust and product views in React:

- Rust owns kubeconfig discovery/parsing, context selection, `kube-rs` clients, watchers/reflectors, reconnect handling, resource mapping, log streams, exec sessions, port-forwarding, and mutation validation.
- The Rust layer projects watch/reflector state into typed snapshots and incremental events for the frontend; React renders virtualized tables and detail surfaces without direct Kubernetes client access.
- A single selected cluster connection drives the shell; context/namespace switching must update the store without leaking stale events from a previous connection.
- Async Kubernetes work runs on Tokio with cancellation-aware tasks; switching context or closing the app must stop watchers, streams, and port-forwards cleanly.
- Security-sensitive data (kubeconfig tokens, client certs, exec streams, port-forward bindings) stays in the Rust process and is never serialized into renderer state, logs, or screenshots.

Do not implement these future features in the bootstrap shell; see the Nala Infr Linear project for the planned issues and dependency order.
