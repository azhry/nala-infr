# Nala Infr

A lightweight, fast desktop workspace for inspecting and operating Kubernetes resources. Nala Infr is built with a Tauri v2 shell, a React + TypeScript frontend, and a Rust backend planned around `kube-rs`.

## Current status

This repository is at the **bootstrap** stage. The desktop app currently shows the product name, version, and the developer command summary. It does not yet load kubeconfig, connect to clusters, or include Kubernetes views; those capabilities arrive in later milestones tracked in Linear.

## Prerequisites

- Rust stable 1.97 or newer with Cargo (Windows: MSVC build tools and the `x86_64-pc-windows-msvc` target)
- Node.js 24 or newer with npm
- GNU Make
- Windows: WebView2 runtime (preinstalled on current Windows 10/11)
- Tauri platform prerequisites for non-Windows hosts (see the [Tauri v2 prerequisites](https://tauri.app/start/prerequisites/))

The Tauri CLI is installed locally from the root `package.json` / `package-lock.json`; no global Tauri CLI install is needed. On Linux, compiling and checking the Tauri crate requires the documented Tauri system packages (WebKitGTK 4.1, GTK 3, librsvg, and related development libraries).

## Layout

```text
.
├── .agents/                 agent instructions, workflows, templates, and project knowledge
├── .github/workflows/       CI checks and Windows build artifact
├── frontend/                React + TypeScript + Vite UI
├── src-tauri/               Tauri v2 + Rust application crate
│   ├── capabilities/        allowlisted Tauri permissions
│   ├── icons/               application icons
│   ├── src/main.rs          desktop binary entrypoint
│   ├── src/lib.rs           Tauri builder and `app_info` command
│   ├── Cargo.toml           Rust package manifest
│   └── tauri.conf.json      Tauri v2 project configuration
├── Makefile                 developer commands
├── package.json             root Tauri CLI package
└── README.md
```

## Install

Install both the root Tauri CLI package and the frontend dependencies once per checkout or dependency change:

```bash
npm ci
npm --prefix frontend ci
```

Or run `make install`.

## Development

```bash
make dev
```

`tauri dev` runs the Vite dev server on `http://localhost:5175` and launches the Tauri shell with live frontend reload. For frontend-only UI work, `npm --prefix frontend run dev` serves the React shell in a browser with static fallback metadata until the Tauri binding is present.

## Commands

| Command | Description |
| --- | --- |
| `make install` | Install root and frontend dependencies with `npm ci`. |
| `make dev` | Run the Tauri desktop app with frontend live reload. |
| `make build` | Build the native desktop executable with `tauri build --no-bundle`. |
| `make check` | Run frontend typecheck, lint, and build plus Rust format check, clippy, and tests. |
| `make test` | Run frontend typecheck, lint, and build plus Rust unit tests. |
| `make typecheck` | Run TypeScript type checking with `tsc --noEmit`. |
| `make lint` | Run ESLint over the frontend with zero warnings allowed. |
| `make rust-check` | Run `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`. |
| `make rust-test` | Run `cargo test` for the Tauri crate. |

Direct equivalents are also available:

```bash
npm --prefix frontend run typecheck
npm --prefix frontend run lint
npm --prefix frontend run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run build
```

`make build` / `npm run build` produces `src-tauri/target/release/nala-infr.exe` on Windows.

## Frontend

The frontend is a Vite + React 19 + TypeScript single page. `frontend/src/App.tsx` calls the Tauri command `invoke<AppInfo>('app_info')` when `isTauri()` is true and falls back to static metadata (`Nala Infr`, `0.1.0-dev`) in a plain browser preview. The UI does not import generated bindings or read local files.

## CI and artifacts

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`:

- **rust** (Ubuntu): installs the Tauri system libraries and stable Rust toolchain, then runs `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `cargo test`.
- **frontend** (Ubuntu): `npm ci`, TypeScript typecheck, ESLint, and Vite production build.
- **windows-build** (Windows): installs Node.js, the local Tauri CLI, frontend dependencies, and Rust stable, runs `npm run build` (`tauri build --no-bundle`), and uploads `src-tauri/target/release/nala-infr.exe` as the `nala-infr-windows` artifact.

Build outputs (`src-tauri/target/`, `src-tauri/gen/`), `node_modules/`, `frontend/node_modules/`, `frontend/dist` files other than `.gitkeep`, and local logs are excluded from Git.

## Security

Nala Infr is intended to hold Kubernetes connection material in the Rust process only. Never pass kubeconfig contents, tokens, client certificates, or environment secrets to the renderer, logs, screenshots, issues, or commits. Local secret files (`.agents/config.md`, `.agents/.env`, `.vault-config`) are ignored. See [Security knowledge](.agents/knowledge/security.md).

## Documentation

- [Lens baseline](docs/lens-baseline.md)
- [Architecture](.agents/knowledge/architecture.md)
- [Development](.agents/knowledge/development.md)
- [Security](.agents/knowledge/security.md)
- [Agent guide](AGENTS.md)

## License

MIT — see [LICENSE](LICENSE).
