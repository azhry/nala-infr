# Nala Infr development

## Prerequisites

- Rust stable 1.97 or newer with Cargo (Windows: MSVC build tools and the `x86_64-pc-windows-msvc` target)
- Node.js 24 or newer with npm
- GNU Make
- Windows: WebView2 runtime for launching the built desktop window
- Linux: Tauri v2 system libraries (WebKitGTK 4.1, GTK 3, librsvg, and related development packages) for compiling the Tauri crate
- The Tauri CLI is installed locally by `npm ci` from the root `package-lock.json`; no global install is required.

## Layout

```text
.
├── .agents/                  agent instructions, workflows, templates, project knowledge
├── .github/workflows/        CI checks and Windows artifact upload
├── frontend/                 React + TypeScript + Vite UI
│   ├── src/App.tsx           root component that owns the ShellController
│   ├── src/shell/            shell IPC types/controller, workbench layout, command palette, tests
│   ├── src/styles/           dark-first Nala design tokens
│   ├── src/test/             Vitest/jsdom setup
│   └── vite.config.ts        Vite + Vitest configuration
├── src-tauri/                Tauri v2 + Rust application crate
│   ├── capabilities/         allowlisted main-window permissions
│   ├── icons/                application icons
│   ├── src/main.rs           desktop binary entrypoint
│   ├── src/lib.rs            Tauri builder, managed ClusterManager, watcher lifecycle, commands
│   ├── src/commands.rs       typed Tauri command wrappers
│   ├── src/manager.rs        ClusterManager connection/namespace/reconnect lifecycle
│   ├── src/kubeconfig.rs     kubeconfig discovery/merge and safe context extraction
│   ├── src/watcher.rs        notify kubeconfig file watcher and debounced reload
│   ├── src/types.rs          renderer-safe IPC payloads and ConnectionStatus
│   ├── src/errors.rs         stable ErrorCode/AppError mapping
│   ├── src/test_support.rs   test-only temp fixtures and fake HTTP/TLS API servers
│   ├── tests/live_minikube.rs ignored workstation minikube acceptance test
│   ├── tests/fixtures/       local TLS test certificate fixtures
│   ├── Cargo.toml            Rust package manifest
│   ├── Cargo.lock            locked Rust dependency graph
│   └── tauri.conf.json       Tauri v2 project configuration
├── Makefile                  developer commands
├── package.json              root Tauri CLI package
└── README.md
```

## Commands

Install both dependency sets once per checkout or dependency change:

```bash
npm ci
npm --prefix frontend ci
```

Or run `make install`. Then use the Make targets:

```bash
make dev        # tauri dev: live desktop development
make build      # tauri build --no-bundle: native desktop executable
make check      # frontend typecheck/lint/test/build + Rust fmt/clippy/test
make test       # frontend typecheck/lint/test/build + Rust unit tests
make typecheck  # npm --prefix frontend run typecheck
make lint       # npm --prefix frontend run lint
make rust-check # cargo fmt --check + cargo clippy -D warnings
make rust-test  # cargo test
npm --prefix frontend run test        # Vitest unit/component tests (single run)
npm --prefix frontend run test -- --run
```

- Frontend tests live under `frontend/src/shell/*.test.tsx` and use Vitest, React Testing Library, `@testing-library/user-event`, and jsdom. `frontend/vite.config.ts` sets `test.environment: 'jsdom'` and loads `frontend/src/test/setup.ts`; `css: false` keeps jsdom queries independent of desktop media queries. They cover shell-state restore validation, auto-connect and persistence, All-vs-concrete namespace behavior, stale async response guards, actionable connection states, palette keyboard/filtering/Escape ordering, and the no-fake-rows kind scope.
- Layout, overflow, focus-ring, reduced-motion, and responsive acceptance (minimum window `420x560`, default `960x720`) must be checked against the running Tauri desktop window, not jsdom.

- Default `cargo test` runs the Rust unit tests with temp kubeconfig fixtures and local fake API/TLS servers; it needs no Kubernetes cluster. The live acceptance test is ignored by default and runs only on a workstation with local `minikube` (`kubectl config current-context` = `minikube`):
  `cargo test --manifest-path src-tauri/Cargo.toml --test live_minikube minikube_contexts_connect_and_namespaces -- --ignored --nocapture`.

A Tauri build writes the platform executable under `src-tauri/target/` (on Windows: `src-tauri/target/release/nala-infr.exe`). `src-tauri/target/`, `src-tauri/gen/`, `node_modules/`, `frontend/node_modules/`, `frontend/dist/*` except `.gitkeep`, and local logs are ignored.

## CI

`.github/workflows/ci.yml` runs on every pull request and push to `main`:

- `rust` (Ubuntu): installs Tauri system libraries and stable Rust, then runs `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `cargo test`.
- `frontend` (Ubuntu): `npm ci`, TypeScript typecheck, ESLint, Vitest component tests, and Vite production build.
- `windows-build` (Windows): installs Node.js, root and frontend dependencies, and Rust stable, runs `npm run build` (`tauri build --no-bundle`), and uploads `src-tauri/target/release/nala-infr.exe` as artifact `nala-infr-windows`.

## Verification rules

- Run Rust format/clippy/test and frontend typecheck/lint/test/build before committing changes that touch either layer.
- UI changes require a genuine capture of the running Tauri window and the PR visual evidence artifact described in `AGENTS.md`.
- Do not commit generated build output, `src-tauri/target/`, `src-tauri/gen/`, `frontend/dist` files other than `.gitkeep`, logs, or local secrets. `.agents/config.md` and `.agents/.env` are local-only and ignored by Git.
