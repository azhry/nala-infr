# ADR 0001: Tauri v2, Rust, and kube-rs

- **Status:** Accepted
- **Decision date:** 2026-12-31
- **Scope:** Nala Infr desktop architecture and performance budgets

## Context

Nala Infr needs a small desktop shell for Kubernetes resource inspection and operation. The implementation is currently a Tauri v2 shell with a React 19, TypeScript, and Vite frontend and a Rust backend. Kubernetes connection and kubeconfig boundaries exist in Rust; the resource catalog, shared watch cache, and resource views are planned work.

The project selected its foundation after comparing Tauri v2 + React/TypeScript + Rust + kube-rs with Wails v2 + Go and Electron. This record makes the decision, boundaries, and measurable targets explicit. Targets below are design budgets, not observed Nala Infr performance.

## Decision

Use **Tauri v2 + React/TypeScript + Rust + kube-rs**.

Rust owns local kubeconfig handling, Kubernetes clients, connection lifecycle, resource watches and cache, validation, and future action and stream services. React renders the UI and receives only typed, minimum-necessary view models and events through explicit Tauri commands and events.

Use the operating system WebView for the frontend. On Windows, that is WebView2. Keep Tauri capabilities allowlisted, avoid a generic filesystem or exec bridge, mask Kubernetes Secret values by default, and make the first visible resource list paint from local cached state before watch updates refresh it.

## Alternatives considered

| Option | Strengths | Tradeoffs and reason not selected |
| --- | --- | --- |
| **Tauri v2 + React/TypeScript + Rust + kube-rs — selected** | Rust provides a compiled backend with explicit ownership and async task lifecycles. Tauri uses the operating system WebView instead of shipping a separate browser runtime. It supports the Windows, macOS, and Linux desktop path, with each host providing its WebView. kube-rs provides Kubernetes client, watcher, reflector, and store building blocks. The stack matches the existing shell and Rust connection boundary. | The WebView version and behavior follow the host platform, so rendering and runtime assumptions need platform checks. Rust adds compile-time and async ownership complexity. kube-rs is a CNCF Sandbox project and has a smaller surrounding ecosystem than Kubernetes' Go client; compatibility and required API coverage need continued review. |
| **Wails v2 + Go** | Wails v2 combines a Go backend with web technologies, reuses the platform's native rendering engine, and supports Windows, macOS, and Linux. Go's client-go ecosystem is the strongest Kubernetes-specific client path among these options. | It would replace the existing Rust/Tauri shell and backend boundary. Its native WebView has the same host-runtime variation as Tauri. A compiled Go backend is not itself a guarantee of lower startup time or memory use; it would need the same measurements. |
| **Electron** | A consistent bundled Chromium and Node.js environment can reduce differences between host WebViews. It has a broad JavaScript desktop ecosystem and established cross-platform packaging. | Shipping Chromium and Node.js increases the package's runtime contents. Electron uses Chromium's multi-process model, which adds process and memory overhead to measure. Reusing the existing Rust boundary would require a separate native bridge; moving the Kubernetes client to JavaScript would give up the existing Rust ownership model and client-go ecosystem. |

Tauri and Wails both reuse an operating system WebView, which can keep shipped application packages smaller than a bundled-browser approach but makes rendering behavior depend on the host runtime. Electron bundles Chromium and Node.js and uses a Chromium-derived multi-process model. These are architectural tradeoffs, not measured Nala Infr performance comparisons. See the upstream framework references below.

For Kubernetes client maturity, Kubernetes maintains client-go in its own repository. kube-rs is hosted by CNCF as a Sandbox project and provides a client plus watcher/reflector/store abstractions. Wails + Go would have the more established Kubernetes-native client ecosystem; kube-rs is selected for Rust ownership across the Tauri backend and because its required client and watch primitives fit this architecture. Performance benchmarks do not establish library maturity; API compatibility and feature coverage need separate review.

## Module boundaries

### Current boundaries

| Boundary | Current responsibility |
| --- | --- |
| `src-tauri/src/lib.rs` | Registers Tauri commands, creates the managed `ClusterManager`, starts kubeconfig watching, and coordinates application shutdown. |
| `src-tauri/src/manager.rs` | Owns the selected kube-rs client, connection generation, namespace, request timeouts, reconnect/backoff monitoring, cancellation, and clean shutdown. |
| `src-tauri/src/kubeconfig.rs` | Resolves and merges kubeconfig paths, creates safe context summaries and sanitized server URLs, and builds client configuration. |
| `src-tauri/src/watcher.rs` | Debounces local kubeconfig file changes and emits context refresh events. |
| `src-tauri/src/commands.rs` | Exposes explicit context, connection-status, namespace-list, and namespace-switch commands. |
| `src-tauri/src/types.rs` | Defines typed safe IPC payloads, including context and namespace payloads and tagged connection status. |
| `src-tauri/src/errors.rs` | Maps internal failures to stable error codes and fixed safe messages. |
| `src-tauri/capabilities/` | Holds the allowlisted Tauri capability configuration for the main window. |
| `frontend/src/` | Owns React/TypeScript rendering. The renderer calls the explicit Tauri API and does not own Kubernetes clients or kubeconfig data. |

### Planned boundaries

The following are responsibility boundaries for later issues. The names are descriptive proposals, not claims that these modules already exist.

| Planned boundary | Responsibility |
| --- | --- |
| Resource watch and cache store | Own per-resource kube-rs watchers/reflectors and the local snapshot store. Scope cached state to the selected connection and namespace; discard events from older connection generations. |
| Resource catalog and projection | Define supported resource kinds and project Kubernetes objects into safe typed list, detail, and event view models. Keep raw API objects and sensitive fields inside Rust. |
| Action service | Validate explicitly requested actions against the active connection and resource identity; own request lifecycle and safe results. |
| Stream service | Own user-started log, exec, and port-forward streams, including cancellation, bounded buffers, backpressure, and cleanup when the context changes or the app closes. |
| Tauri command and event API | Keep commands explicit and typed. Return snapshots or safe results and publish typed incremental events; do not expose a generic Kubernetes or system API to the renderer. |
| Event batching | Coalesce high-rate watch changes in Rust before sending renderer updates, bound queued work, and preserve the newest state for each affected resource. |

## Cache-first data flow

1. Rust resolves the user-selected kubeconfig context and owns the client and connection generation.
2. Resource watchers update the Rust cache store. The catalog projects stored objects into typed, safe view models.
3. On navigation, the command/event boundary returns the current local cached snapshot so the first non-empty list can paint without waiting for a Kubernetes request.
4. Watch events continue to update the cache. Rust batches and emits typed changes; React refreshes the visible view.
5. A context or namespace switch changes the active generation and store scope so late events from an old connection cannot overwrite current UI state.

The cache is the source for first paint; watch updates make it fresher. Network refresh is not a prerequisite for showing already cached rows. Cached list and view operations, and filter/sort behavior, stay local to the desktop process.

## Security boundary

- Kubeconfig paths and contents, tokens, client certificates, private keys, exec credentials, and Kubernetes clients stay in the Rust process. The renderer never receives kubeconfig contents, raw credentials, environment secrets, or arbitrary filesystem access.
- The renderer receives only safe typed view models and events with the minimum fields needed for the current view. Do not send raw untyped Kubernetes objects across IPC. Rust sanitizes errors before returning them.
- Tauri commands remain explicit and accept validated identifiers and payloads scoped to the currently selected connection. Capabilities remain allowlisted; the current main-window capability is limited to `core:default`. Add a permission only when an issue requires it and the permission has been reviewed.
- Do not add a generic filesystem, shell, HTTP, or exec bridge. Kubernetes exec, if later authorized, is an explicitly scoped Kubernetes API stream owned by Rust; it must not execute a command through the user's local shell.
- Kubernetes Secret values are masked by default in lists, details, YAML, logs, errors, diagnostics, and screenshots. A future reveal flow would need its own explicit security contract.
- Do not write credential or Secret values to logs, events, frontend state, diagnostics, screenshots, crash reports, or tracker records.

## Performance budgets

### Reference hardware

These budgets use the task workstation as the reference environment:

- **OS:** Windows 11 Pro x64, version 10.0.26200
- **CPU:** AMD Ryzen 9 5900HX, 8 cores and 16 logical processors
- **Memory:** 64 GB RAM

### Targets and measurement methods

| Metric | Target | Measurement method and rationale |
| --- | --- | --- |
| Cold launch to interactive | <= 2.0 s p95 | Run 30 launches with the app process stopped between runs; measure process start to the first user-ready window frame. This targets the multi-second blank states observed in the Lens baseline. |
| Warm launch to interactive | <= 1.0 s p95 | Run 30 launches with the OS file cache warm; use the same start and ready events as the cold-launch measurement to set a repeat-launch target. |
| Idle memory | <= 250 MiB after 60 s | Measure total working set of the Tauri process and its WebView children after one cluster connection is synced and no resource detail is open; this sets the connected idle baseline. |
| Loaded memory | <= 320 MiB at 1k objects; <= 512 MiB at 10k; <= 1,024 MiB at 50k | Measure total working set after the resource cache syncs each documented dataset size. These thresholds allow cache growth while staying far below Lens's point-in-time ~6.3 GB working set. |
| Installer or portable package | <= 100 MiB | Record the byte size of each shipped Windows release package and report the package type with the result to bound distribution size. |
| Cached list first paint | <= 100 ms p95 | With 10k cached objects, measure navigation to the first visible non-empty list frame over 30 runs to avoid blank cached views. |
| Cached view switch | <= 100 ms p95 | With the relevant resource kinds already cached, measure switching views over 30 runs to keep local navigation responsive. |
| Filter and sort on 10k objects | <= 50 ms p95 | Measure local filtering and sorting without a Kubernetes request over 30 runs to keep interaction independent of network latency. This aligns with AZH-639. |
| Cached detail open | <= 100 ms p95 | With the object already cached, measure row selection to visible core detail over 30 runs to keep inspection responsive. |
| Log stream memory | <= 64 MiB per active stream | Measure the bounded stream buffer under sustained input. Apply the cap per stream and use backpressure instead of allowing unbounded growth. |

Each latency target uses the 95th percentile of 30 samples. Measure memory after the stated steady-state interval and include the app process tree. The Lens values are point-in-time observations from one inspection, not benchmark-grade results. These thresholds are design targets, not observed Nala Infr performance. AZH-648 owns the scripted harness, pass/fail enforcement, and measured report.

## Consequences

- The existing Rust/Tauri shell remains the desktop foundation, and Kubernetes credentials and client activity have a clear Rust owner.
- The UI can render a cached snapshot before watch refresh completes, while generation-scoped state and cancellation prevent stale connection events from leaking into the active view.
- The host-provided WebView avoids shipping a separate Chromium runtime but means platform and WebView version differences must be covered by compatibility checks.
- Tauri and Rust keep the package and process model aligned with the lightweight goal, but no size, startup, or memory result is asserted until the defined measurements run.
- kube-rs provides the required client and watch/reflector primitives, while its smaller ecosystem than client-go is a compatibility and integration tradeoff to revisit as requirements grow.
- The budgets are enforceable only after AZH-648 implements and validates the measurement harness. This ADR does not add a benchmark harness or CI enforcement.

## References

- [Tauri v2 architecture](https://v2.tauri.app/concept/architecture/) and [Tauri capabilities](https://v2.tauri.app/security/capabilities/)
- [Wails v2 introduction](https://v2.wails.io/docs/introduction/) and [Wails v2 architecture](https://v2.wails.io/docs/howdoesitwork/)
- [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model) and [Electron overview](https://www.electronjs.org/docs/latest)
- [kube-rs project](https://github.com/kube-rs/kube) and [Kubernetes client-go](https://github.com/kubernetes/client-go)
- [Nala Infr Lens baseline](../lens-baseline.md)
