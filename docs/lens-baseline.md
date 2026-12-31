# Lens UI baseline and Nala Infr MVP parity map

- **Issue:** [AZH-633](https://linear.app/azhary/issue/AZH-633/capture-lens-ui-baseline-pain-points-and-nala-infr-mvp-parity-map)
- **Capture date:** 2026-12-31 at 20:08 +07:00
- **Environment:** Windows workstation with the installed Lens desktop app connected to a local minikube cluster
- **Status:** Point-in-time product baseline for Nala Infr planning and later comparison; **not benchmark-grade** measurements

This document is a point-in-time product baseline for Nala Infr. It records what was observed in the running Lens desktop app, maps each inspected Lens surface to Nala Infr MVP, Later, or Out of scope, captures UX opportunities, and lists the decisions needed for the AZH-634 architecture ADR without pre-deciding them. It does not implement product UI, change Lens, or re-run the Lens inspection.

## Baseline snapshot (point-in-time)

The values below are point-in-time observations captured from one running Lens session on this workstation. They are useful as a reference baseline and as an input to later benchmarks, but they were not collected with a controlled benchmark harness and are **not benchmark-grade** results.

| Field | Observed value | Notes |
| --- | --- | --- |
| Lens version | Lens `2025.6.261308-latest` | Product version `2025.6.261308.0` |
| Install path | `C:\Users\Lyrid\AppData\Local\Programs\Lens\Lens.exe` | Installed Windows desktop application |
| Capture timestamp | `2026-12-31 at 20:08 +07:00` | Single point-in-time inspection |
| Cluster | `minikube v1.35.1` | Local cluster connected in Lens |
| Inspected resource scope | 24 Deployments and 40 Services visible | Counts observed in the inspected scope; not a cluster inventory |
| Process footprint | 6 processes (4 Lens + 2 `lens-k8s-proxy`) | Lens app plus Kubernetes proxy processes |
| Total working set | `~6.3 GB` | Across the observed Lens processes |
| Total private memory | `~8.8 GB` | Across the observed Lens processes |
| Main Lens process working set | `~5.1 GB` | Main Lens process alone |
| Navigation model | Left Navigator tree; top tab per opened resource view; Personal license banner in the status bar | Includes Workloads, Network, Storage, Helm, Access Control, and Custom Resources categories |

### Observed responsiveness

These observations are approximate wall-clock readings from the same point-in-time inspection. They indicate perceived latency and intermediate states, not repeatable benchmark results.

| Surface or state | Observation at inspection |
| --- | --- |
| Deployments list initial load | Still blank `~2 s` after navigation; populated by `~5 s` |
| Cluster Overview initial load | Blank at `~1.2 s`; by `~4 s` showed a chart frame plus `Metrics are not available due to missing or invalid configuration` |
| Deployment detail drawer | Metrics loading spinner still visible at `~2.5 s` |

### Reference screenshots

The four supplied Lens screenshots are preserved and readable in the Linear issue [AZH-633](https://linear.app/azhary/issue/AZH-633/capture-lens-ui-baseline-pain-points-and-nala-infr-mvp-parity-map):

1. **Services list** — Lens Services view.
2. **Cluster Overview** — Lens Cluster Overview with the metrics unavailable state.
3. **Deployments list** — Lens Deployments list.
4. **Deployment detail drawer (casdoor)** — Lens Deployment detail drawer with the metrics spinner.

The screenshots remain in the Linear issue as the visual reference baseline rather than being committed as generated image files to this repository.

## MVP parity map

Classification meanings:

- **MVP** — part of the first release operator loop for Nala Infr.
- **Later** — useful after the MVP core loop is established; not required for the first release.
- **Out of scope** — not planned for Nala Infr or not applicable to this product.

| Surface | Observed Lens behavior | Classification | Rationale for Nala Infr |
| --- | --- | --- | --- |
| Navigator | Left tree across Workloads, Network, Storage, Helm, Access Control, and Custom Resources | MVP | Core resource navigation for the first release; keep it lightweight and focused on the documented MVP resource catalog rather than reproducing every Lens category. |
| Tabs | Top tab per opened resource view; tabs accumulate as resources are opened | Later | Avoid reproducing unbounded tab accumulation in the MVP; evaluate command palette and recent-resource navigation first, then revisit multi-view tabs after the navigation model is settled. |
| Services list | Services resource list with the captured columns and row actions | MVP | Services are a core network resource in the first release scope; needs fast virtualized rendering and a non-blank first paint path. |
| Deployments list | Deployments resource list; blank ~2 s after navigation and populated by ~5 s in the inspection | MVP | Deployments are a core workload resource in the first release scope; the observed blank and slow load is a pain point to avoid. |
| Cluster Overview | Summary view with chart cards; blank at ~1.2 s and showed a metrics unavailable message by ~4 s | Later | Not required for the first release core inspection loop; metrics-dependent overview cards can follow once core resource browsing and optional metrics are established. |
| Detail drawer | Side drawer for the selected Deployment; showed a metrics loading spinner at ~2.5 s | MVP | Inspecting resource details and YAML is in the first release scope; the drawer should open quickly and isolate optional metrics states from the core details. |
| Metrics state | Cluster Overview and detail drawer depend on metrics configuration; unavailable state reads `Metrics are not available due to missing or invalid configuration` | Later | Metrics are optional for the MVP; when added, show a clear unavailable state without blocking core resource views or leaving indefinite spinners. |
| License banner | Personal license banner shown in the status bar | Out of scope | Nala Infr is a local desktop client and does not reproduce Lens licensing, account, or branding UI. |

## UX opportunities

These opportunities respond to the observed Lens pain points. They describe product direction for Nala Infr and acceptance intent; they do not select implementation details or numeric budgets.

### Command palette versus accumulating tabs

- **Observed pain point:** Lens opens a top tab for each resource view and tabs accumulate across navigation.
- **Opportunity:** evaluate a keyboard-first command palette plus recent-resource history so operators can jump directly to resources, namespaces, and actions without managing a growing tab strip.
- **Acceptance direction:** primary resources and navigation actions are reachable quickly from the keyboard, and routine inspection does not require closing an ever-growing set of tabs.

### Cached first paint

- **Observed pain point:** Deployments were still blank ~2 s after navigation and populated by ~5 s; Cluster Overview was blank at ~1.2 s.
- **Opportunity:** paint the shell and cached or last-known resource snapshot immediately from local state, then refresh from live watch data with an explicit sync/loading indicator instead of an empty surface.
- **Acceptance direction:** first paint is not blocked on the network or watch refresh, and stale-versus-fresh state is communicated clearly.

### Per-card error isolation

- **Observed pain point:** a metrics error appeared inside Cluster Overview and the detail drawer metrics area while other resource surfaces remained relevant.
- **Opportunity:** isolate failures per card, panel, or section with a local error/retry/unavailable state so one failing data source does not blank or break unrelated details.
- **Acceptance direction:** one failing card or optional data source leaves sibling cards and core resource details usable, and error text never exposes credentials or secret values.

### Optional metrics with a clear unavailable state

- **Observed pain point:** Cluster Overview showed `Metrics are not available due to missing or invalid configuration`; the Deployment detail drawer still showed a metrics loading spinner at ~2.5 s.
- **Opportunity:** treat metrics as an optional capability with a clear unavailable state, no indefinite spinner, and a deliberate path to load metrics when a cluster has them configured.
- **Acceptance direction:** core resource lists and details do not depend on metrics, unavailable metrics are explained plainly, and a loading state cannot hang indefinitely without a fallback.

### Secret redaction

- **Observed pain point:** Lens can display Kubernetes Secret resources, and Secret values are sensitive cluster data.
- **Opportunity:** mask Secret values by default in list, detail, YAML, logs, errors, and screenshots, and keep secret material out of renderer logs and diagnostics.
- **Acceptance direction:** Secret values are not shown by default; any reveal or audit behavior is a security-boundary decision for AZH-634 and must be explicit, scoped, and audited rather than incidental.

## Open decisions for the architecture ADR (AZH-634)

The decisions below are listed as inputs for the AZH-634 architecture ADR. They are **not decided here**: this baseline selects no technology option, module layout, security implementation, or numeric performance budget. AZH-634 owns the decision record, the alternatives considered, and the resulting budgets.

| Decision theme | Decision needed in AZH-634 | Baseline evidence input | Options or considerations to evaluate |
| --- | --- | --- | --- |
| Tech stack | Choose the desktop runtime, UI stack, and Kubernetes client approach, and record rejected alternatives with tradeoffs. | Lens used 6 processes, ~6.3 GB total working set, ~8.8 GB total private memory, and ~5.1 GB main-process working set in this point-in-time snapshot; list and overview surfaces showed blank/slow states. These observations are not benchmark-grade. | AZH-634 already frames candidates including Tauri v2 + React/TypeScript + Rust with `kube-rs`, Wails v2 + Go, and Electron; evaluate shared OS WebView, Rust runtime, packaging, startup, memory, cross-platform path, and Kubernetes client maturity without selecting here. |
| Module boundaries | Define Rust crate and module boundaries and the typed UI-facing command/event boundary. | The inspected workflows span resource lists, detail inspection, optional metrics, logs, and future exec/port-forward sessions; slow initial list states and tab accumulation show navigation, cache, and data-fetch boundaries affect perceived responsiveness. | Consider boundaries for the Kubernetes connection manager, watcher/reflector cache store, resource catalog, action/stream services, Tauri command and event API, and event batching toward the UI; choose ownership and lifecycle rules in AZH-634. |
| Security boundary | Define what stays in Rust, what the renderer may receive, how capabilities are allowlisted, and how Secret values are masked or revealed. | Secret redaction is a required UX opportunity; Lens surfaces include Secret resources, and credentials or kubeconfig contents must not enter renderer state, logs, diagnostics, or screenshots. | Consider separating kubeconfig and credentials in Rust, typed view models to the renderer, allowlisted Tauri capabilities, masked Secret values by default, sanitized errors/logs, and explicit session ownership for logs, exec, and port-forward; do not select implementation details here. |
| Performance budgets | Set measurable budgets on a documented reference machine, including measurement methods and rationale. | Point-in-time Lens observations: Deployments blank ~2 s and populated ~5 s; Cluster Overview blank ~1.2 s and metrics unavailable state by ~4 s; detail metrics spinner at ~2.5 s; ~6.3 GB working set and ~8.8 GB private memory. These are not benchmark-grade. | Cover at least cold launch to interactive, warm launch, idle and loaded memory, installer/portable size, cached list paint, filter/sort latency on 10k objects, detail open latency, and log-stream memory cap; define measurement method and thresholds in AZH-634 rather than here. |

## Usage and limitations

- Use this document as the qualitative and point-in-time reference for the Lens-to-Nala Infr parity map and for later performance comparison planning.
- The measurements came from one observation session on one Windows workstation against `minikube v1.35.1`; they are not controlled or repeatable benchmark results and must not be used as pass/fail performance gates without re-measurement.
- This baseline records no live product behavior for Nala Infr: the repository remains the bootstrap shell, and product UI, Kubernetes connectivity, and metrics support are implemented by later issues.
- The four Lens screenshots remain the visual reference in Linear issue AZH-633; if the issue attachments move, update this reference rather than treating a copied image as a new capture.
