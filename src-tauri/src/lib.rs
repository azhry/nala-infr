use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, RunEvent, WebviewWindow,
    WindowEvent,
};

pub mod commands;
pub mod errors;
pub mod kubeconfig;
pub mod manager;
pub mod resource_store;
pub mod shell_state;
pub mod types;
pub mod watcher;

#[cfg(test)]
mod test_support;

use crate::manager::{ClusterManager, ManagerConfig};
use crate::shell_state::{
    capture_window_state, resolve_window_bounds, ResolvedBounds, ShellStateStore, WindowMonitor,
    WindowState,
};
use crate::watcher::WatcherHandle;

const APP_NAME: &str = "Nala Infr";
const MAIN_WINDOW_LABEL: &str = "main";
const WINDOW_CAPTURE_DEBOUNCE: Duration = Duration::from_millis(300);

/// Minimal, non-sensitive application metadata exposed to the renderer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: APP_NAME,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[derive(Default)]
struct WindowCaptureState {
    generation: AtomicU64,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW_LABEL {
                return;
            }
            let handle = window.app_handle().clone();
            match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    schedule_window_capture(&handle);
                }
                WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                    cancel_pending_window_capture(&handle);
                    flush_window_capture(&handle);
                }
                _ => {}
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let sink: crate::manager::EventSink = Arc::new(move |event, payload| {
                let _ = handle.emit(event, payload);
            });
            let manager = ClusterManager::new(ManagerConfig::default(), sink);
            app.manage(manager.clone());
            match start_watcher(manager) {
                Ok(watcher) => {
                    app.manage(watcher);
                }
                Err(_) => {
                    // Watcher start failure must not prevent the app from launching; the
                    // commands still read kubeconfig on demand and return safe errors.
                }
            }

            let store = open_shell_state_store(app);
            let window = app.get_webview_window(MAIN_WINDOW_LABEL);
            if let Some(window) = &window {
                let monitors = collect_monitors(window);
                let saved_window = store.window_state();
                let resolved = resolve_window_bounds(saved_window.as_ref(), &monitors);
                store.set_initial_window_state(WindowState {
                    x: resolved.x,
                    y: resolved.y,
                    width: resolved.width,
                    height: resolved.height,
                    maximized: resolved.maximized,
                });
                apply_resolved_bounds(window, resolved);
            }
            app.manage(store);
            app.manage(WindowCaptureState::default());

            if let Some(window) = &window {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            commands::list_contexts,
            commands::connect_context,
            commands::disconnect_context,
            commands::connection_status,
            commands::list_namespaces,
            commands::switch_namespace,
            commands::get_shell_state,
            commands::save_shell_state,
            commands::get_resource_snapshot
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nala Infr");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            cancel_pending_window_capture(app_handle);
            flush_window_capture(app_handle);
            if let Some(watcher) = app_handle.try_state::<WatcherHandle>() {
                crate::watcher::cancel_watcher(&watcher);
            }
            if let Some(manager) = app_handle.try_state::<ClusterManager>() {
                tauri::async_runtime::block_on(manager.shutdown());
            }
        }
    });
}

fn open_shell_state_store(app: &tauri::App) -> ShellStateStore {
    match app.path().app_config_dir() {
        Ok(dir) => match ShellStateStore::open(&dir) {
            Ok(store) => store,
            Err(_) => {
                ShellStateStore::degraded(Some(dir.join(crate::shell_state::SHELL_STATE_FILE_NAME)))
            }
        },
        Err(_) => ShellStateStore::degraded(None),
    }
}

fn same_monitor(left: &Monitor, right: &Monitor) -> bool {
    left.position() == right.position()
        && left.size() == right.size()
        && left.name() == right.name()
}

fn collect_monitors(window: &WebviewWindow) -> Vec<WindowMonitor> {
    let primary = window.primary_monitor().ok().flatten();
    let mut monitors = window.available_monitors().unwrap_or_default();
    if let Some(primary) = &primary {
        if !monitors
            .iter()
            .any(|monitor| same_monitor(monitor, primary))
        {
            monitors.push(primary.clone());
        }
    }
    monitors
        .iter()
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            let work_area = monitor.work_area();
            let is_primary = primary
                .as_ref()
                .is_some_and(|primary| same_monitor(monitor, primary));
            WindowMonitor {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
                work_x: work_area.position.x,
                work_y: work_area.position.y,
                work_width: work_area.size.width,
                work_height: work_area.size.height,
                primary: is_primary,
            }
        })
        .collect()
}

fn apply_resolved_bounds(window: &WebviewWindow, resolved: ResolvedBounds) {
    let (frame_width, frame_height) = match (window.outer_size(), window.inner_size()) {
        (Ok(outer), Ok(inner)) => (
            outer.width.saturating_sub(inner.width),
            outer.height.saturating_sub(inner.height),
        ),
        _ => (0, 0),
    };
    let inner_width = resolved.width.saturating_sub(frame_width).max(1);
    let inner_height = resolved.height.saturating_sub(frame_height).max(1);
    let _ = window.set_position(PhysicalPosition::new(resolved.x, resolved.y));
    let _ = window.set_size(PhysicalSize::new(inner_width, inner_height));
    if resolved.maximized {
        let _ = window.maximize();
    }
}

fn cancel_pending_window_capture(app: &AppHandle) {
    if let Some(state) = app.try_state::<WindowCaptureState>() {
        state.generation.fetch_add(1, Ordering::SeqCst);
    }
}

fn schedule_window_capture(app: &AppHandle) {
    let generation = match app.try_state::<WindowCaptureState>() {
        Some(state) => state.generation.fetch_add(1, Ordering::SeqCst) + 1,
        None => return,
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(WINDOW_CAPTURE_DEBOUNCE).await;
        let is_current = app
            .try_state::<WindowCaptureState>()
            .is_some_and(|state| state.generation.load(Ordering::SeqCst) == generation);
        if is_current {
            flush_window_capture(&app);
        }
    });
}

fn flush_window_capture(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let Some(store) = app.try_state::<ShellStateStore>() else {
        return;
    };
    let stored = store.window_state();
    let minimized = window.is_minimized().unwrap_or(false);
    let maximized = window.is_maximized().unwrap_or(false);
    let outer = match (window.outer_position(), window.outer_size()) {
        (Ok(position), Ok(size)) => Some((position.x, position.y, size.width, size.height)),
        _ => None,
    };
    if let Some(candidate) = capture_window_state(stored, outer, maximized, minimized) {
        if Some(candidate) != stored {
            let _ = store.save_window_state(candidate);
        }
    }
}

fn start_watcher(manager: ClusterManager) -> Result<WatcherHandle, notify::Error> {
    // Tauri setup hooks run on the main thread outside an entered Tokio context.
    // Enter the app runtime so the watcher task is spawned onto Tauri's runtime.
    let runtime = tauri::async_runtime::handle();
    let _guard = runtime.inner().enter();
    watcher::start_watcher(manager)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{kubeconfig_yaml, temp_dir};

    #[test]
    fn app_info_returns_static_metadata() {
        let info = app_info();
        assert_eq!(info.name, "Nala Infr");
        assert_eq!(info.version, "0.1.0-dev");
    }

    #[test]
    fn start_watcher_enters_tauri_runtime_from_non_tokio_thread() {
        let dir = temp_dir("watcher-runtime");
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx-a",
                &[("ctx-a", "cluster-a", "https://example.test:6443", None)],
                "AZH656_SECRET_TOKEN_MARKER",
            ),
        )
        .unwrap();
        let config = ManagerConfig {
            request_timeout: Duration::from_millis(200),
            health_check_interval: Duration::from_secs(60),
            backoff_base: Duration::from_millis(20),
            backoff_max: Duration::from_millis(80),
            reload_debounce: Duration::from_millis(100),
            kubeconfig_paths: Some(vec![path]),
        };
        let manager = ClusterManager::new(config, Arc::new(|_, _| {}));
        let watcher = std::thread::spawn(move || start_watcher(manager))
            .join()
            .expect("watcher thread")
            .expect("start watcher");
        tauri::async_runtime::block_on(watcher.shutdown());
    }
}
