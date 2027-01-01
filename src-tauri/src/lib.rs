use std::sync::Arc;

use serde::Serialize;
use tauri::{Emitter, Manager, RunEvent};

pub mod commands;
pub mod errors;
pub mod kubeconfig;
pub mod manager;
pub mod resource_store;
pub mod types;
pub mod watcher;

#[cfg(test)]
mod test_support;

use crate::manager::{ClusterManager, ManagerConfig};
use crate::watcher::WatcherHandle;

const APP_NAME: &str = "Nala Infr";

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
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
            commands::get_resource_snapshot
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nala Infr");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(watcher) = app_handle.try_state::<WatcherHandle>() {
                crate::watcher::cancel_watcher(&watcher);
            }
            if let Some(manager) = app_handle.try_state::<ClusterManager>() {
                tauri::async_runtime::block_on(manager.shutdown());
            }
        }
    });
}

fn start_watcher(manager: ClusterManager) -> Result<WatcherHandle, notify::Error> {
    watcher::start_watcher(manager)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_returns_static_metadata() {
        let info = app_info();
        assert_eq!(info.name, "Nala Infr");
        assert_eq!(info.version, "0.1.0-dev");
    }
}
