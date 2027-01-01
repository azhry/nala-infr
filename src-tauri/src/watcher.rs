use std::path::{Path, PathBuf};

use notify::{recommended_watcher, Event, RecursiveMode, Watcher};
use tokio::sync::mpsc;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::manager::ClusterManager;

/// Owns the debounced kubeconfig file watcher task. Call `shutdown` to stop and
/// release the underlying `notify` watcher and its OS resources.
pub struct WatcherHandle {
    token: CancellationToken,
    join: Mutex<Option<JoinHandle<()>>>,
}

impl WatcherHandle {
    pub async fn shutdown(&self) {
        self.token.cancel();
        let handle = self.join.lock().await.take();
        if let Some(handle) = handle {
            let _ = handle.await;
        }
    }
}

/// Start watching existing parent directories of resolved kubeconfig paths.
/// Relevant file-system events are debounced and trigger a safe context reload/event.
pub fn start_watcher(manager: ClusterManager) -> Result<WatcherHandle, notify::Error> {
    let targets = manager.kubeconfig_paths();
    let mut directories: Vec<PathBuf> = Vec::new();
    for target in &targets {
        if let Some(parent) = target.parent() {
            let parent = if parent.as_os_str().is_empty() {
                PathBuf::from(".")
            } else {
                parent.to_path_buf()
            };
            if parent.is_dir() && !directories.contains(&parent) {
                directories.push(parent);
            }
        }
    }

    let (sender, mut receiver) = mpsc::unbounded_channel::<Vec<PathBuf>>();
    let mut watcher = recommended_watcher(move |event: Result<Event, notify::Error>| {
        if let Ok(event) = event {
            let _ = sender.send(event.paths);
        }
    })?;
    for directory in &directories {
        watcher.watch(directory, RecursiveMode::NonRecursive)?;
    }

    let token = CancellationToken::new();
    let task_token = token.clone();
    let debounce = manager.config().reload_debounce;
    let targets_for_task = targets.clone();
    let join = tokio::spawn(async move {
        let _watcher = watcher;
        let mut pending_deadline: Option<tokio::time::Instant> = None;
        loop {
            let sleep = async {
                match pending_deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            };
            tokio::select! {
                _ = task_token.cancelled() => break,
                event = receiver.recv() => match event {
                    Some(paths) => {
                        if paths.iter().any(|path| targets_for_task.iter().any(|target| paths_match(path, target))) {
                            let deadline = tokio::time::Instant::now() + debounce;
                            pending_deadline = match pending_deadline {
                                Some(existing) => Some(existing.max(deadline)),
                                None => Some(deadline),
                            };
                        }
                    }
                    None => break,
                },
                _ = sleep, if pending_deadline.is_some() => {
                    pending_deadline = None;
                    let _ = manager.reload_contexts().await;
                },
            }
        }
    });

    Ok(WatcherHandle {
        token,
        join: Mutex::new(Some(join)),
    })
}

fn paths_match(event_path: &Path, target: &Path) -> bool {
    if event_path == target {
        return true;
    }
    if let (Ok(left), Ok(right)) = (
        std::fs::canonicalize(event_path),
        std::fs::canonicalize(target),
    ) {
        return left == right;
    }
    if event_path.file_name().is_some() && event_path.file_name() == target.file_name() {
        match (event_path.parent(), target.parent()) {
            (Some(left), Some(right)) => {
                if left == right {
                    return true;
                }
                match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
                    (Ok(left), Ok(right)) => left == right,
                    _ => false,
                }
            }
            _ => false,
        }
    } else {
        false
    }
}

/// Synchronous wrapper used by shutdown paths that cannot await inside drop.
pub fn cancel_watcher(watcher: &WatcherHandle) {
    watcher.token.cancel();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manager::ManagerConfig;
    use crate::test_support::{event_log, kubeconfig_yaml, temp_dir, SECRET_SERVER_MARKER};
    use crate::types::{ContextsPayload, CONTEXTS_UPDATED_EVENT};
    use std::time::Duration;

    const SECRET_TOKEN: &str = "AZH636_SECRET_TOKEN_MARKER";
    const SECRET_KEY: &str = "AZH636_SECRET_CLIENT_KEY_MARKER";

    #[tokio::test]
    async fn watches_kubeconfig_directory_debounces_and_emits_safe_update() {
        let dir = temp_dir("watcher");
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx-a",
                &[("ctx-a", "cluster-a", "https://first.example:6443", None)],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let config = ManagerConfig {
            request_timeout: Duration::from_millis(300),
            health_check_interval: Duration::from_secs(60),
            backoff_base: Duration::from_millis(20),
            backoff_max: Duration::from_millis(80),
            reload_debounce: Duration::from_millis(120),
            kubeconfig_paths: Some(vec![path.clone()]),
        };
        let manager = ClusterManager::new(config, sink);
        let watcher = start_watcher(manager.clone()).expect("start watcher");

        // Write twice quickly; debounce should coalesce into a single reload with the final content.
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx-b",
                &[
                    ("ctx-a", "cluster-a", "https://first.example:6443", None),
                    (
                        "ctx-b",
                        "cluster-b",
                        "https://second.example:6443",
                        Some("team-b"),
                    ),
                ],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx-b",
                &[
                    ("ctx-a", "cluster-a", "https://first.example:6443", None),
                    (
                        "ctx-b",
                        "cluster-b",
                        "https://third.example:6443",
                        Some("team-b"),
                    ),
                ],
                SECRET_TOKEN,
            ),
        )
        .unwrap();

        let (event_name, payload) = log
            .wait_for_event(Duration::from_secs(5), |name, value| {
                name == CONTEXTS_UPDATED_EVENT
                    && value["contexts"].as_array().is_some_and(|contexts| {
                        contexts.iter().any(|context| {
                            context["name"] == "ctx-b"
                                && context["server"] == "https://third.example:6443"
                        })
                    })
            })
            .await;
        assert_eq!(event_name, CONTEXTS_UPDATED_EVENT);
        let contexts: ContextsPayload = serde_json::from_value(payload.clone()).unwrap();
        assert_eq!(contexts.current_context.as_deref(), Some("ctx-b"));
        assert_eq!(contexts.contexts.len(), 2);
        let contexts_json = serde_json::to_string(&contexts).unwrap();
        assert!(!contexts_json.contains(SECRET_TOKEN));
        assert!(!contexts_json.contains(SECRET_KEY));
        assert!(!contexts_json.contains(SECRET_SERVER_MARKER));

        // Invalid kubeconfig reload must not emit updated context data or leak its content.
        let events_before = log
            .snapshot()
            .iter()
            .filter(|(name, _)| name == CONTEXTS_UPDATED_EVENT)
            .count();
        std::fs::write(
            &path,
            format!("apiVersion: v1\nkind: Config\nclusters: [{SECRET_TOKEN}\n"),
        )
        .unwrap();
        tokio::time::sleep(Duration::from_millis(350)).await;
        let events_after = log
            .snapshot()
            .iter()
            .filter(|(name, _)| name == CONTEXTS_UPDATED_EVENT)
            .count();
        assert_eq!(events_before, events_after);
        let events_json = serde_json::to_string(&log.snapshot()).unwrap();
        assert!(!events_json.contains(SECRET_TOKEN));

        watcher.shutdown().await;
        manager.shutdown().await;
        assert_eq!(manager.live_task_count(), 0);

        // After shutdown, further file changes must not emit watcher events.
        let events_after_shutdown = log
            .snapshot()
            .iter()
            .filter(|(name, _)| name == CONTEXTS_UPDATED_EVENT)
            .count();
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx-c",
                &[("ctx-c", "cluster-c", "https://after.example:6443", None)],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let final_count = log
            .snapshot()
            .iter()
            .filter(|(name, _)| name == CONTEXTS_UPDATED_EVENT)
            .count();
        assert_eq!(events_after_shutdown, final_count);
    }
}
