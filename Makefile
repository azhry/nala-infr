.PHONY: install dev build check test typecheck lint rust-check rust-test

install:
	npm ci
	npm --prefix frontend ci

dev:
	npm run dev

build:
	npm run build

typecheck:
	npm --prefix frontend run typecheck

lint:
	npm --prefix frontend run lint

rust-check:
	cargo fmt --manifest-path src-tauri/Cargo.toml --check
	cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

rust-test:
	cargo test --manifest-path src-tauri/Cargo.toml

test:
	npm --prefix frontend run typecheck
	npm --prefix frontend run lint
	npm --prefix frontend run test
	npm --prefix frontend run build
	cargo test --manifest-path src-tauri/Cargo.toml

check:
	npm --prefix frontend run typecheck
	npm --prefix frontend run lint
	npm --prefix frontend run test
	npm --prefix frontend run build
	cargo fmt --manifest-path src-tauri/Cargo.toml --check
	cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
	cargo test --manifest-path src-tauri/Cargo.toml
