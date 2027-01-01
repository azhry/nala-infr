use tauri::State;

use crate::errors::{AppError, ErrorCode};
use crate::manager::ClusterManager;
use crate::shell_state::{ShellStateStore, ShellUiState};
use crate::types::{ConnectionStatus, ContextsPayload, NamespacesPayload};

#[tauri::command]
pub async fn list_contexts(
    manager: State<'_, ClusterManager>,
) -> Result<ContextsPayload, AppError> {
    manager.list_contexts().await
}

#[tauri::command]
pub async fn connect_context(
    context: String,
    manager: State<'_, ClusterManager>,
) -> Result<ConnectionStatus, AppError> {
    if context.trim().is_empty() {
        return Err(ErrorCode::CommandInvalid.into());
    }
    manager.connect_context(&context).await
}

#[tauri::command]
pub async fn disconnect_context(
    manager: State<'_, ClusterManager>,
) -> Result<ConnectionStatus, AppError> {
    Ok(manager.disconnect_context().await)
}

#[tauri::command]
pub async fn connection_status(
    manager: State<'_, ClusterManager>,
) -> Result<ConnectionStatus, AppError> {
    Ok(manager.connection_status().await)
}

#[tauri::command]
pub async fn list_namespaces(
    manager: State<'_, ClusterManager>,
) -> Result<NamespacesPayload, AppError> {
    manager.list_namespaces().await
}

#[tauri::command]
pub async fn switch_namespace(
    namespace: String,
    manager: State<'_, ClusterManager>,
) -> Result<ConnectionStatus, AppError> {
    if namespace.trim().is_empty() {
        return Err(ErrorCode::CommandInvalid.into());
    }
    manager.switch_namespace(&namespace).await
}

#[tauri::command]
pub fn get_shell_state(store: State<'_, ShellStateStore>) -> Result<ShellUiState, AppError> {
    store.ui_state()
}

#[tauri::command]
pub fn save_shell_state(
    state: ShellUiState,
    store: State<'_, ShellStateStore>,
) -> Result<ShellUiState, AppError> {
    store.save_ui_state(state)
}
