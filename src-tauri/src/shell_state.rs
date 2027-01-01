use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::errors::{AppError, ErrorCode};

pub const SHELL_STATE_VERSION: u32 = 1;
pub const SHELL_STATE_FILE_NAME: &str = "shell-state.json";
pub const MIN_WINDOW_WIDTH: u32 = 420;
pub const MIN_WINDOW_HEIGHT: u32 = 560;
pub const DEFAULT_WINDOW_WIDTH: u32 = 960;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 720;
pub const MAX_OPEN_TABS: usize = 8;
const MAX_TEXT_LEN: usize = 512;
const MAX_KIND_LEN: usize = 64;

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Shell-only namespace selection. "all" is never sent to backend namespace commands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NamespaceSelection {
    All,
    Namespace { name: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShellTab {
    pub id: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ShellUiState {
    pub last_context: Option<String>,
    pub namespace_selection: Option<NamespaceSelection>,
    pub open_tabs: Vec<ShellTab>,
    pub active_tab_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: 0,
            y: 0,
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedShellState {
    pub version: u32,
    pub window: WindowState,
    pub ui: ShellUiState,
}

impl Default for PersistedShellState {
    fn default() -> Self {
        Self {
            version: SHELL_STATE_VERSION,
            window: WindowState::default(),
            ui: ShellUiState::default(),
        }
    }
}

/// Injected monitor rectangle for deterministic window-bound tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowMonitor {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: u32,
    pub work_height: u32,
    pub primary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

struct StoreInner {
    ui: ShellUiState,
    window: Option<WindowState>,
    failed: bool,
}

/// Rust-owned, mutex-serialized store for validated shell preferences and window bounds.
pub struct ShellStateStore {
    path: Option<PathBuf>,
    inner: Mutex<StoreInner>,
}

impl ShellStateStore {
    /// Open the store in `dir`. Missing files return defaults; corrupt or unsupported
    /// files are quarantined and defaults are returned. IO failures surface safely.
    pub fn open<P: AsRef<Path>>(dir: P) -> Result<Self, AppError> {
        let dir = dir.as_ref().to_path_buf();
        let path = dir.join(SHELL_STATE_FILE_NAME);
        let mut inner = StoreInner {
            ui: ShellUiState::default(),
            window: None,
            failed: false,
        };

        match fs::read_to_string(&path) {
            Ok(text) => match parse_persisted(&text) {
                Ok(persisted) => {
                    inner.ui = persisted.ui;
                    inner.window = Some(persisted.window);
                }
                Err(_) => {
                    quarantine_invalid_file(&path)?;
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(ErrorCode::StateStorageFailed.into()),
        }

        Ok(Self {
            path: Some(path),
            inner: Mutex::new(inner),
        })
    }

    /// Degraded store used when startup storage access failed. Every read/save returns
    /// the fixed safe storage error; no raw path or IO detail crosses IPC.
    pub(crate) fn degraded(path: Option<PathBuf>) -> Self {
        Self {
            path,
            inner: Mutex::new(StoreInner {
                ui: ShellUiState::default(),
                window: None,
                failed: true,
            }),
        }
    }

    fn lock_inner(&self) -> Result<std::sync::MutexGuard<'_, StoreInner>, AppError> {
        self.inner
            .lock()
            .map_err(|_| AppError::new(ErrorCode::StateStorageFailed))
    }

    pub fn ui_state(&self) -> Result<ShellUiState, AppError> {
        let inner = self.lock_inner()?;
        if inner.failed {
            return Err(ErrorCode::StateStorageFailed.into());
        }
        Ok(inner.ui.clone())
    }

    pub fn window_state(&self) -> Option<WindowState> {
        let inner = self.inner.lock().ok()?;
        if inner.failed {
            return None;
        }
        inner.window
    }

    /// Set the resolved normal bounds in memory after startup restore without writing.
    pub(crate) fn set_initial_window_state(&self, window: WindowState) {
        if let Ok(mut inner) = self.inner.lock() {
            if !inner.failed {
                inner.window = Some(window);
            }
        }
    }

    pub fn save_ui_state(&self, state: ShellUiState) -> Result<ShellUiState, AppError> {
        let validated = validate_ui_state(state)?;
        let path = self
            .path
            .clone()
            .ok_or_else(|| AppError::new(ErrorCode::StateStorageFailed))?;
        let mut inner = self.lock_inner()?;
        if inner.failed {
            return Err(ErrorCode::StateStorageFailed.into());
        }
        let window = inner.window.unwrap_or_default();
        let persisted = PersistedShellState {
            version: SHELL_STATE_VERSION,
            window,
            ui: validated.clone(),
        };
        write_persisted_atomically(&path, &persisted)?;
        inner.ui = validated.clone();
        inner.window = Some(window);
        Ok(validated)
    }

    pub fn save_window_state(&self, window: WindowState) -> Result<(), AppError> {
        let window = validate_window_state(window)?;
        let path = self
            .path
            .clone()
            .ok_or_else(|| AppError::new(ErrorCode::StateStorageFailed))?;
        let mut inner = self.lock_inner()?;
        if inner.failed {
            return Err(ErrorCode::StateStorageFailed.into());
        }
        let persisted = PersistedShellState {
            version: SHELL_STATE_VERSION,
            window,
            ui: inner.ui.clone(),
        };
        write_persisted_atomically(&path, &persisted)?;
        inner.window = Some(window);
        Ok(())
    }
}

fn validate_text(value: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_TEXT_LEN || trimmed.chars().any(char::is_control) {
        return Err(ErrorCode::CommandInvalid.into());
    }
    Ok(trimmed.to_string())
}

fn validate_kind(value: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_KIND_LEN
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(ErrorCode::CommandInvalid.into());
    }
    Ok(trimmed.to_string())
}

fn validate_namespace_name(value: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 63
        || trimmed.starts_with('-')
        || trimmed.ends_with('-')
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(ErrorCode::CommandInvalid.into());
    }
    Ok(trimmed.to_string())
}

pub fn validate_ui_state(state: ShellUiState) -> Result<ShellUiState, AppError> {
    let last_context = match state.last_context {
        Some(value) => Some(validate_text(&value)?),
        None => None,
    };
    let namespace_selection = match state.namespace_selection {
        Some(NamespaceSelection::All) => Some(NamespaceSelection::All),
        Some(NamespaceSelection::Namespace { name }) => Some(NamespaceSelection::Namespace {
            name: validate_namespace_name(&name)?,
        }),
        None => None,
    };

    if state.open_tabs.len() > MAX_OPEN_TABS {
        return Err(ErrorCode::CommandInvalid.into());
    }
    let mut open_tabs = Vec::with_capacity(state.open_tabs.len());
    for tab in state.open_tabs {
        let kind = validate_kind(&tab.kind)?;
        let id = validate_text(&tab.id)?;
        if id != format!("kind:{kind}") {
            return Err(ErrorCode::CommandInvalid.into());
        }
        if open_tabs
            .iter()
            .any(|existing: &ShellTab| existing.id == id)
        {
            return Err(ErrorCode::CommandInvalid.into());
        }
        open_tabs.push(ShellTab { id, kind });
    }

    let active_tab_id = match state.active_tab_id {
        Some(value) => {
            let id = validate_text(&value)?;
            if !open_tabs.iter().any(|tab| tab.id == id) {
                return Err(ErrorCode::CommandInvalid.into());
            }
            Some(id)
        }
        None => None,
    };

    Ok(ShellUiState {
        last_context,
        namespace_selection,
        open_tabs,
        active_tab_id,
    })
}

fn validate_window_state(window: WindowState) -> Result<WindowState, AppError> {
    if window.width == 0 || window.height == 0 {
        return Err(ErrorCode::CommandInvalid.into());
    }
    if window.width > 100_000 || window.height > 100_000 {
        return Err(ErrorCode::CommandInvalid.into());
    }
    Ok(window)
}

fn parse_persisted(text: &str) -> Result<PersistedShellState, AppError> {
    let persisted: PersistedShellState =
        serde_json::from_str(text).map_err(|_| AppError::new(ErrorCode::CommandInvalid))?;
    if persisted.version != SHELL_STATE_VERSION {
        return Err(ErrorCode::CommandInvalid.into());
    }
    let window = validate_window_state(persisted.window)
        .map_err(|_| AppError::new(ErrorCode::CommandInvalid))?;
    let ui = validate_ui_state(persisted.ui)?;
    Ok(PersistedShellState {
        version: persisted.version,
        window,
        ui,
    })
}

fn quarantine_invalid_file(path: &Path) -> Result<PathBuf, AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::StateStorageFailed))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let mut target = parent.join(format!("shell-state.invalid-{stamp}.json"));
    let mut suffix = 1u32;
    while target.exists() {
        target = parent.join(format!("shell-state.invalid-{stamp}-{suffix}.json"));
        suffix = suffix.saturating_add(1);
    }
    fs::rename(path, &target).map_err(|_| AppError::new(ErrorCode::StateStorageFailed))?;
    Ok(target)
}

fn write_persisted_atomically(
    path: &Path,
    persisted: &PersistedShellState,
) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new(ErrorCode::StateStorageFailed))?;
    fs::create_dir_all(parent).map_err(|_| AppError::new(ErrorCode::StateStorageFailed))?;
    let bytes = serde_json::to_vec_pretty(persisted)
        .map_err(|_| AppError::new(ErrorCode::StateStorageFailed))?;

    let counter = TEMP_FILE_COUNTER.fetch_add(1, Ordering::SeqCst);
    let temp_path = parent.join(format!(
        ".{}.{}.{}.tmp",
        SHELL_STATE_FILE_NAME,
        std::process::id(),
        counter
    ));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp_path, path)
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
        return Err(ErrorCode::StateStorageFailed.into());
    }
    Ok(())
}

fn intersection_area(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64)) -> i128 {
    let left = a.0.max(b.0);
    let top = a.1.max(b.1);
    let right = (a.0 + a.2).min(b.0 + b.2);
    let bottom = (a.1 + a.3).min(b.1 + b.3);
    if right <= left || bottom <= top {
        return 0;
    }
    (right - left) as i128 * (bottom - top) as i128
}

fn monitor_work_rect(monitor: &WindowMonitor) -> (i64, i64, i64, i64) {
    if monitor.work_width > 0 && monitor.work_height > 0 {
        (
            monitor.work_x as i64,
            monitor.work_y as i64,
            monitor.work_width as i64,
            monitor.work_height as i64,
        )
    } else {
        (
            monitor.x as i64,
            monitor.y as i64,
            monitor.width as i64,
            monitor.height as i64,
        )
    }
}

fn choose_monitor(
    rect: (i64, i64, i64, i64),
    monitors: &[WindowMonitor],
) -> Option<&WindowMonitor> {
    let mut best: Option<(i128, &WindowMonitor)> = None;
    for monitor in monitors {
        let area = intersection_area(rect, monitor_work_rect(monitor));
        if area == 0 {
            continue;
        }
        let replace = match best {
            None => true,
            Some((best_area, best_monitor)) => {
                area > best_area || (area == best_area && monitor.primary && !best_monitor.primary)
            }
        };
        if replace {
            best = Some((area, monitor));
        }
    }
    if let Some((_, monitor)) = best {
        return Some(monitor);
    }
    monitors
        .iter()
        .find(|monitor| monitor.primary)
        .or_else(|| monitors.first())
}

fn centered_default(monitor: &WindowMonitor, maximized: bool) -> ResolvedBounds {
    let (work_x, work_y, work_w, work_h) = monitor_work_rect(monitor);
    let max_width = work_w.max(MIN_WINDOW_WIDTH as i64) as u32;
    let max_height = work_h.max(MIN_WINDOW_HEIGHT as i64) as u32;
    let width = DEFAULT_WINDOW_WIDTH.min(max_width).max(MIN_WINDOW_WIDTH);
    let height = DEFAULT_WINDOW_HEIGHT.min(max_height).max(MIN_WINDOW_HEIGHT);
    let x = work_x + ((work_w - width as i64).max(0) / 2);
    let y = work_y + ((work_h - height as i64).max(0) / 2);
    ResolvedBounds {
        x: x as i32,
        y: y as i32,
        width,
        height,
        maximized,
    }
}

fn clamp_saved_size(saved: u32, work: i64, min: u32) -> u32 {
    let max_size = work.max(min as i64) as u32;
    saved.max(min).min(max_size)
}

/// Resolve persisted physical window bounds against current monitor work areas.
/// Missing/off-screen bounds center the default 960x720 window; saved maximized state
/// restores from the normal rectangle and then maximizes.
pub fn resolve_window_bounds(
    saved: Option<&WindowState>,
    monitors: &[WindowMonitor],
) -> ResolvedBounds {
    let Some(saved) = saved else {
        return match monitors
            .iter()
            .find(|monitor| monitor.primary)
            .or_else(|| monitors.first())
        {
            Some(monitor) => centered_default(monitor, false),
            None => ResolvedBounds {
                x: 0,
                y: 0,
                width: DEFAULT_WINDOW_WIDTH,
                height: DEFAULT_WINDOW_HEIGHT,
                maximized: false,
            },
        };
    };

    let saved_rect = (
        saved.x as i64,
        saved.y as i64,
        saved.width.max(1) as i64,
        saved.height.max(1) as i64,
    );
    let Some(monitor) = choose_monitor(saved_rect, monitors) else {
        let width = saved.width.max(MIN_WINDOW_WIDTH);
        let height = saved.height.max(MIN_WINDOW_HEIGHT);
        return ResolvedBounds {
            x: 0,
            y: 0,
            width,
            height,
            maximized: saved.maximized,
        };
    };

    if intersection_area(saved_rect, monitor_work_rect(monitor)) == 0 {
        return centered_default(monitor, saved.maximized);
    }

    let (work_x, work_y, work_w, work_h) = monitor_work_rect(monitor);
    let width = clamp_saved_size(saved.width, work_w, MIN_WINDOW_WIDTH);
    let height = clamp_saved_size(saved.height, work_h, MIN_WINDOW_HEIGHT);
    let max_x = work_x + (work_w - width as i64).max(0);
    let max_y = work_y + (work_h - height as i64).max(0);
    let x = (saved.x as i64).clamp(work_x, max_x);
    let y = (saved.y as i64).clamp(work_y, max_y);

    ResolvedBounds {
        x: x as i32,
        y: y as i32,
        width,
        height,
        maximized: saved.maximized,
    }
}

/// Pure capture decision for window events: minimized windows keep prior state,
/// maximized windows keep the normal rectangle and set the maximized flag, and normal
/// windows capture physical outer bounds clamped to the minimum size.
pub fn capture_window_state(
    stored: Option<WindowState>,
    outer: Option<(i32, i32, u32, u32)>,
    maximized: bool,
    minimized: bool,
) -> Option<WindowState> {
    if minimized {
        return None;
    }
    if maximized {
        let base = stored.unwrap_or_default();
        return Some(WindowState {
            maximized: true,
            ..base
        });
    }
    let (x, y, width, height) = outer?;
    Some(WindowState {
        x,
        y,
        width: width.max(MIN_WINDOW_WIDTH),
        height: height.max(MIN_WINDOW_HEIGHT),
        maximized: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_dir;

    fn sample_ui() -> ShellUiState {
        ShellUiState {
            last_context: Some("minikube".to_string()),
            namespace_selection: Some(NamespaceSelection::Namespace {
                name: "kube-system".to_string(),
            }),
            open_tabs: vec![
                ShellTab {
                    id: "kind:pods".to_string(),
                    kind: "pods".to_string(),
                },
                ShellTab {
                    id: "kind:services".to_string(),
                    kind: "services".to_string(),
                },
            ],
            active_tab_id: Some("kind:pods".to_string()),
        }
    }

    #[test]
    fn defaults_round_trip_and_serialized_shape() {
        let dir = temp_dir("shell-state-defaults");
        let store = ShellStateStore::open(dir.path()).expect("open missing store");
        assert_eq!(store.ui_state().unwrap(), ShellUiState::default());
        assert_eq!(store.window_state(), None);

        let saved = store.save_ui_state(sample_ui()).expect("save ui");
        assert_eq!(saved, sample_ui());

        let reopened = ShellStateStore::open(dir.path()).expect("reopen store");
        assert_eq!(reopened.ui_state().unwrap(), sample_ui());

        let text = fs::read_to_string(dir.path().join(SHELL_STATE_FILE_NAME)).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["window"]["width"], DEFAULT_WINDOW_WIDTH);
        assert_eq!(json["window"]["height"], DEFAULT_WINDOW_HEIGHT);
        assert_eq!(json["window"]["maximized"], false);
        assert_eq!(json["ui"]["last_context"], "minikube");
        assert_eq!(json["ui"]["namespace_selection"]["kind"], "namespace");
        assert_eq!(json["ui"]["namespace_selection"]["name"], "kube-system");
        assert_eq!(json["ui"]["open_tabs"][0]["id"], "kind:pods");
        assert_eq!(json["ui"]["open_tabs"][0]["kind"], "pods");
        assert_eq!(json["ui"]["active_tab_id"], "kind:pods");
        assert!(!text.to_ascii_lowercase().contains("token"));
        assert!(!text.to_ascii_lowercase().contains("kubeconfig"));
        assert!(!text.contains("password"));
    }

    #[test]
    fn all_namespaces_serializes_shell_only_union() {
        let json = serde_json::to_value(NamespaceSelection::All).unwrap();
        assert_eq!(json, serde_json::json!({"kind": "all"}));
        let json = serde_json::to_value(NamespaceSelection::Namespace {
            name: "default".to_string(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind": "namespace", "name": "default"})
        );
    }

    #[test]
    fn corrupt_and_unsupported_files_are_quarantined() {
        let dir = temp_dir("shell-state-corrupt");
        let path = dir.path().join(SHELL_STATE_FILE_NAME);
        fs::write(&path, b"{ not valid json").unwrap();
        let store = ShellStateStore::open(dir.path()).expect("open corrupt");
        assert_eq!(store.ui_state().unwrap(), ShellUiState::default());
        assert!(!path.exists());
        let entries: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            entries
                .iter()
                .any(|name| name.starts_with("shell-state.invalid-") && name.ends_with(".json")),
            "quarantine file missing: {entries:?}"
        );

        let dir2 = temp_dir("shell-state-version");
        let path2 = dir2.path().join(SHELL_STATE_FILE_NAME);
        let unsupported = serde_json::json!({
            "version": 2,
            "window": {"x": 0, "y": 0, "width": 960, "height": 720, "maximized": false},
            "ui": {"last_context": null, "namespace_selection": null, "open_tabs": [], "active_tab_id": null}
        });
        fs::write(&path2, serde_json::to_vec(&unsupported).unwrap()).unwrap();
        let store2 = ShellStateStore::open(dir2.path()).expect("open unsupported");
        assert_eq!(store2.ui_state().unwrap(), ShellUiState::default());
        assert!(!path2.exists());
        let invalid_files = fs::read_dir(dir2.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("shell-state.invalid-")
            })
            .count();
        assert_eq!(invalid_files, 1);
    }

    #[test]
    fn validation_rejects_bad_tabs_namespaces_and_payloads() {
        let dir = temp_dir("shell-state-validation");
        let store = ShellStateStore::open(dir.path()).unwrap();
        let path = dir.path().join(SHELL_STATE_FILE_NAME);

        let mut nine_tabs = Vec::new();
        for index in 0..9 {
            let kind = format!("kind{index}");
            nine_tabs.push(ShellTab {
                id: format!("kind:{kind}"),
                kind,
            });
        }
        let err = store
            .save_ui_state(ShellUiState {
                open_tabs: nine_tabs,
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::CommandInvalid);
        assert!(!path.exists());

        let duplicate = ShellUiState {
            open_tabs: vec![
                ShellTab {
                    id: "kind:pods".to_string(),
                    kind: "pods".to_string(),
                },
                ShellTab {
                    id: "kind:pods".to_string(),
                    kind: "pods".to_string(),
                },
            ],
            ..Default::default()
        };
        assert_eq!(
            store.save_ui_state(duplicate).unwrap_err().code,
            ErrorCode::CommandInvalid
        );

        let wrong_id = ShellUiState {
            open_tabs: vec![ShellTab {
                id: "pod-tab".to_string(),
                kind: "pods".to_string(),
            }],
            ..Default::default()
        };
        assert_eq!(
            store.save_ui_state(wrong_id).unwrap_err().code,
            ErrorCode::CommandInvalid
        );

        let bad_active = ShellUiState {
            open_tabs: vec![ShellTab {
                id: "kind:pods".to_string(),
                kind: "pods".to_string(),
            }],
            active_tab_id: Some("kind:services".to_string()),
            ..Default::default()
        };
        assert_eq!(
            store.save_ui_state(bad_active).unwrap_err().code,
            ErrorCode::CommandInvalid
        );

        let bad_namespace = ShellUiState {
            namespace_selection: Some(NamespaceSelection::Namespace {
                name: "Not A Namespace".to_string(),
            }),
            ..Default::default()
        };
        assert_eq!(
            store.save_ui_state(bad_namespace).unwrap_err().code,
            ErrorCode::CommandInvalid
        );

        let empty_context = ShellUiState {
            last_context: Some("   ".to_string()),
            ..Default::default()
        };
        assert_eq!(
            store.save_ui_state(empty_context).unwrap_err().code,
            ErrorCode::CommandInvalid
        );
    }

    #[test]
    fn atomic_replacement_preserves_previous_file_on_validation_failure_and_io_errors() {
        let dir = temp_dir("shell-state-atomic");
        let store = ShellStateStore::open(dir.path()).unwrap();
        let first = sample_ui();
        store.save_ui_state(first.clone()).unwrap();
        let path = dir.path().join(SHELL_STATE_FILE_NAME);
        let before = fs::read(&path).unwrap();

        let invalid = ShellUiState {
            open_tabs: vec![ShellTab {
                id: "bad".to_string(),
                kind: "pods".to_string(),
            }],
            ..Default::default()
        };
        assert_eq!(
            store.save_ui_state(invalid).unwrap_err().code,
            ErrorCode::CommandInvalid
        );
        assert_eq!(fs::read(&path).unwrap(), before);

        let mut second = first;
        second.active_tab_id = Some("kind:services".to_string());
        store.save_ui_state(second.clone()).unwrap();
        let after: PersistedShellState = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(after.ui, second);
        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());

        let blocked_dir = temp_dir("shell-state-blocked");
        let blocker = blocked_dir.path().join("not-a-directory");
        fs::write(&blocker, b"x").unwrap();
        let blocked_store = match ShellStateStore::open(&blocker) {
            Ok(store) => store,
            Err(error) => {
                assert_eq!(error.code, ErrorCode::StateStorageFailed);
                ShellStateStore::degraded(Some(
                    blocker.join(crate::shell_state::SHELL_STATE_FILE_NAME),
                ))
            }
        };
        let err = blocked_store
            .save_ui_state(ShellUiState::default())
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::StateStorageFailed);
        let message = serde_json::to_string(&err).unwrap();
        assert_eq!(err.message, ErrorCode::StateStorageFailed.message());
        assert!(!message.contains("not-a-directory"));
    }

    #[test]
    fn window_bounds_clamp_offscreen_multimonitor_and_maximized() {
        // Test names under this prefix are the documented window-bounds evidence seam.
        let primary = WindowMonitor {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            work_x: 0,
            work_y: 0,
            work_width: 1920,
            work_height: 1040,
            primary: true,
        };
        let secondary = WindowMonitor {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1440,
            work_x: 1920,
            work_y: 0,
            work_width: 2560,
            work_height: 1400,
            primary: false,
        };
        let monitors = [primary, secondary];

        let missing = resolve_window_bounds(None, &monitors);
        assert_eq!(
            missing,
            ResolvedBounds {
                x: 480,
                y: 160,
                width: 960,
                height: 720,
                maximized: false,
            }
        );

        let tiny = WindowState {
            x: 100,
            y: 100,
            width: 200,
            height: 200,
            maximized: false,
        };
        let resolved = resolve_window_bounds(Some(&tiny), &monitors);
        assert_eq!(resolved.width, MIN_WINDOW_WIDTH);
        assert_eq!(resolved.height, MIN_WINDOW_HEIGHT);
        assert_eq!((resolved.x, resolved.y), (100, 100));
        assert!(!resolved.maximized);

        let offscreen = WindowState {
            x: -3000,
            y: -3000,
            width: 800,
            height: 600,
            maximized: false,
        };
        assert_eq!(
            resolve_window_bounds(Some(&offscreen), &monitors),
            ResolvedBounds {
                x: 480,
                y: 160,
                width: 960,
                height: 720,
                maximized: false,
            }
        );

        let on_secondary = WindowState {
            x: 2400,
            y: 120,
            width: 1200,
            height: 800,
            maximized: false,
        };
        let resolved = resolve_window_bounds(Some(&on_secondary), &monitors);
        assert_eq!(
            resolved,
            ResolvedBounds {
                x: 2400,
                y: 120,
                width: 1200,
                height: 800,
                maximized: false,
            }
        );

        let oversized = WindowState {
            x: 3000,
            y: 900,
            width: 4000,
            height: 3000,
            maximized: false,
        };
        let resolved = resolve_window_bounds(Some(&oversized), &monitors);
        assert_eq!(resolved.width, 2560);
        assert_eq!(resolved.height, 1400);
        assert_eq!((resolved.x, resolved.y), (1920, 0));

        let maximized = WindowState {
            x: 200,
            y: 120,
            width: 1000,
            height: 700,
            maximized: true,
        };
        let resolved = resolve_window_bounds(Some(&maximized), &monitors);
        assert_eq!(
            resolved,
            ResolvedBounds {
                x: 200,
                y: 120,
                width: 1000,
                height: 700,
                maximized: true,
            }
        );

        let maximized_offscreen = WindowState {
            x: 9000,
            y: 9000,
            width: 1000,
            height: 700,
            maximized: true,
        };
        assert_eq!(
            resolve_window_bounds(Some(&maximized_offscreen), &monitors),
            ResolvedBounds {
                x: 480,
                y: 160,
                width: 960,
                height: 720,
                maximized: true,
            }
        );

        assert_eq!(
            capture_window_state(Some(maximized), Some((20, 30, 500, 400)), true, false),
            Some(WindowState {
                x: 200,
                y: 120,
                width: 1000,
                height: 700,
                maximized: true,
            })
        );
        assert_eq!(
            capture_window_state(Some(maximized), Some((20, 30, 500, 400)), false, true),
            None
        );
        assert_eq!(
            capture_window_state(Some(maximized), Some((20, 30, 400, 500)), false, false),
            Some(WindowState {
                x: 20,
                y: 30,
                width: MIN_WINDOW_WIDTH,
                height: MIN_WINDOW_HEIGHT,
                maximized: false,
            })
        );
    }
}
