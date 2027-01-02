use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use k8s_openapi::api::core::v1::Namespace;
use kube::api::{Api, DynamicObject, ListParams, WatchEvent, WatchParams};
use kube::Client;
use tokio::sync::{mpsc, watch, Mutex};
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;

use crate::errors::{classify_kube_error, AppError, ErrorCode};
use crate::kubeconfig::{build_client, kubeconfig_paths, list_contexts as load_contexts};
use crate::resource_store::{
    resource_catalog, DeltaBatchBuffer, PendingDelta, ResourceStore, RESOURCE_DELTA_BATCH_WINDOW,
};
use crate::types::{
    ConnectionStatus, ContextsPayload, NamespaceSummary, NamespacesPayload, ResourceDeltaBatch,
    ResourceDeltaOperation, ResourceKind, ResourceSnapshot, ResourceSyncState,
    CONNECTION_STATUS_EVENT, CONTEXTS_UPDATED_EVENT, RESOURCE_CACHE_DELTA_EVENT,
};

/// Injected event sink. Production wires this to `AppHandle::emit`; tests capture JSON values.
pub type EventSink = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

#[derive(Clone, Debug)]
pub struct ManagerConfig {
    pub request_timeout: Duration,
    pub health_check_interval: Duration,
    pub backoff_base: Duration,
    pub backoff_max: Duration,
    pub reload_debounce: Duration,
    pub kubeconfig_paths: Option<Vec<PathBuf>>,
}

impl Default for ManagerConfig {
    fn default() -> Self {
        Self {
            request_timeout: Duration::from_secs(5),
            health_check_interval: Duration::from_secs(15),
            backoff_base: Duration::from_millis(250),
            backoff_max: Duration::from_secs(5),
            reload_debounce: Duration::from_millis(200),
            kubeconfig_paths: None,
        }
    }
}

struct ActiveConnection {
    generation: u64,
    context: String,
    namespace: String,
    client: Client,
    cancel: CancellationToken,
}

struct ManagerState {
    status: ConnectionStatus,
    connection: Option<ActiveConnection>,
    pending_token: Option<CancellationToken>,
    monitor: Option<JoinHandle<()>>,
    resource_cache: Option<JoinHandle<()>>,
}

struct ManagerInner {
    config: ManagerConfig,
    events: EventSink,
    resource_store: Arc<ResourceStore>,
    state: Mutex<ManagerState>,
    generation: AtomicU64,
    live_tasks: AtomicUsize,
    shutting_down: AtomicBool,
}

struct LiveTaskGuard {
    inner: Arc<ManagerInner>,
}

#[derive(Clone, Copy)]
struct CacheKindScope {
    generation: u64,
    cache_epoch: u64,
    kind: ResourceKind,
}

impl LiveTaskGuard {
    fn new(inner: Arc<ManagerInner>) -> Self {
        inner.live_tasks.fetch_add(1, Ordering::SeqCst);
        Self { inner }
    }
}

impl Drop for LiveTaskGuard {
    fn drop(&mut self) {
        self.inner.live_tasks.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Owns the single active cluster connection, its namespace, cancellation token, and
/// reconnect monitor. All renderer payloads are safe typed values with no credentials.
#[derive(Clone)]
pub struct ClusterManager {
    inner: Arc<ManagerInner>,
}

fn watch_modified_operation(object: &DynamicObject) -> ResourceDeltaOperation {
    if object.metadata.deletion_timestamp.is_some() {
        ResourceDeltaOperation::Deleted
    } else {
        ResourceDeltaOperation::Modified
    }
}

impl ClusterManager {
    pub fn new(config: ManagerConfig, events: EventSink) -> Self {
        Self {
            inner: Arc::new(ManagerInner {
                config,
                events,
                state: Mutex::new(ManagerState {
                    status: ConnectionStatus::Disconnected,
                    connection: None,
                    pending_token: None,
                    monitor: None,
                    resource_cache: None,
                }),
                resource_store: Arc::new(ResourceStore::new()),
                generation: AtomicU64::new(0),
                live_tasks: AtomicUsize::new(0),
                shutting_down: AtomicBool::new(false),
            }),
        }
    }

    pub fn config(&self) -> &ManagerConfig {
        &self.inner.config
    }

    pub fn kubeconfig_paths(&self) -> Vec<PathBuf> {
        kubeconfig_paths(self.inner.config.kubeconfig_paths.as_deref())
    }

    pub fn live_task_count(&self) -> usize {
        self.inner.live_tasks.load(Ordering::SeqCst)
    }

    fn generation(&self) -> u64 {
        self.inner.generation.load(Ordering::SeqCst)
    }

    fn next_generation(&self) -> u64 {
        self.inner.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn emit(&self, event: &str, payload: serde_json::Value) {
        (self.inner.events)(event, payload);
    }

    fn emit_status(&self, status: &ConnectionStatus) {
        if let Ok(payload) = serde_json::to_value(status) {
            self.emit(CONNECTION_STATUS_EVENT, payload);
        }
    }

    pub async fn connection_status(&self) -> ConnectionStatus {
        self.inner.state.lock().await.status.clone()
    }

    pub async fn list_contexts(&self) -> Result<ContextsPayload, AppError> {
        let paths = self.kubeconfig_paths();
        load_contexts(&paths)
    }

    /// Reload contexts and emit `cluster:contexts-updated` on a valid read. Invalid reloads
    /// return a safe error and do not emit raw kubeconfig content.
    pub async fn reload_contexts(&self) -> Result<ContextsPayload, AppError> {
        let payload = self.list_contexts().await?;
        if let Ok(value) = serde_json::to_value(&payload) {
            self.emit(CONTEXTS_UPDATED_EVENT, value);
        }
        Ok(payload)
    }

    pub async fn connect_context(&self, context: &str) -> Result<ConnectionStatus, AppError> {
        let context = context.trim();
        if context.is_empty() {
            return Err(ErrorCode::CommandInvalid.into());
        }
        if self.inner.shutting_down.load(Ordering::SeqCst) {
            return Err(ErrorCode::Cancelled.into());
        }

        let generation = self.next_generation();
        let token = CancellationToken::new();
        let previous_monitor;
        let previous_resource_cache;
        {
            let mut state = self.inner.state.lock().await;
            if let Some(previous) = state.connection.take() {
                previous.cancel.cancel();
            }
            if let Some(previous) = state.pending_token.take() {
                previous.cancel();
            }
            previous_monitor = state.monitor.take();
            previous_resource_cache = state.resource_cache.take();
            state.pending_token = Some(token.clone());
            state.status = ConnectionStatus::Connecting {
                context: context.to_string(),
            };
        }
        self.emit_status(&ConnectionStatus::Connecting {
            context: context.to_string(),
        });
        if let Some(handle) = previous_monitor {
            let _ = handle.await;
        }
        if let Some(handle) = previous_resource_cache {
            let _ = handle.await;
        }
        self.inner.resource_store.clear_generation(generation).await;

        let result = self.perform_connect(context, generation, &token).await;
        let is_current =
            || self.generation() == generation && !self.inner.shutting_down.load(Ordering::SeqCst);

        match result {
            Ok(connection) => {
                if !is_current() {
                    return Err(ErrorCode::Cancelled.into());
                }
                let status = ConnectionStatus::Connected {
                    context: context.to_string(),
                    namespace: connection.namespace.clone(),
                };
                self.inner
                    .resource_store
                    .begin_generation(generation, context.to_string())
                    .await;
                let monitor_handle;
                let resource_cache_handle;
                {
                    let mut state = self.inner.state.lock().await;
                    if self.generation() != generation {
                        return Err(ErrorCode::Cancelled.into());
                    }
                    state.pending_token = None;
                    let (client_updates, client_receiver) =
                        watch::channel(connection.client.clone());
                    state.connection = Some(ActiveConnection {
                        generation,
                        context: context.to_string(),
                        namespace: connection.namespace.clone(),
                        client: connection.client.clone(),
                        cancel: token.clone(),
                    });
                    state.status = status.clone();
                    let manager = self.clone();
                    let monitor_context = context.to_string();
                    let monitor_namespace = connection.namespace.clone();
                    let monitor_token = token.clone();
                    let monitor_client = connection.client.clone();
                    let guard = LiveTaskGuard::new(self.inner.clone());
                    monitor_handle = tokio::spawn(async move {
                        let _guard = guard;
                        manager
                            .monitor_connection(
                                monitor_context,
                                monitor_namespace,
                                generation,
                                monitor_client,
                                monitor_token,
                                client_updates,
                            )
                            .await;
                    });
                    let cache_manager = self.clone();
                    let guard = LiveTaskGuard::new(self.inner.clone());
                    resource_cache_handle = tokio::spawn(async move {
                        let _guard = guard;
                        cache_manager
                            .run_resource_cache(generation, token, client_receiver)
                            .await;
                    });
                    state.monitor = Some(monitor_handle);
                    state.resource_cache = Some(resource_cache_handle);
                }
                self.emit_status(&status);
                Ok(status)
            }
            Err(error) => {
                if error.code == ErrorCode::Cancelled || !is_current() {
                    return Err(ErrorCode::Cancelled.into());
                }
                let status = ConnectionStatus::Error {
                    context: Some(context.to_string()),
                    error: error.clone(),
                };
                {
                    let mut state = self.inner.state.lock().await;
                    if self.generation() != generation {
                        return Err(ErrorCode::Cancelled.into());
                    }
                    state.pending_token = None;
                    state.connection = None;
                    state.status = status.clone();
                }
                self.emit_status(&status);
                Err(error)
            }
        }
    }

    async fn perform_connect(
        &self,
        context: &str,
        _generation: u64,
        token: &CancellationToken,
    ) -> Result<crate::kubeconfig::ClientConnection, AppError> {
        let paths = self.kubeconfig_paths();
        let timeout = self.inner.config.request_timeout;
        let operation = async {
            let connection = build_client(&paths, context, timeout).await?;
            connection
                .client
                .apiserver_version()
                .await
                .map_err(|error| classify_kube_error(&error))?;
            Ok(connection)
        };
        tokio::select! {
            _ = token.cancelled() => Err(ErrorCode::Cancelled.into()),
            result = tokio::time::timeout(timeout, operation) => match result {
                Err(_) => Err(ErrorCode::OperationTimeout.into()),
                Ok(inner) => inner,
            },
        }
    }

    async fn monitor_connection(
        &self,
        context: String,
        namespace: String,
        generation: u64,
        initial_client: Client,
        token: CancellationToken,
        client_updates: watch::Sender<Client>,
    ) {
        let mut client = initial_client;
        let interval = self.inner.config.health_check_interval;
        let timeout = self.inner.config.request_timeout;
        loop {
            tokio::select! {
                _ = token.cancelled() => return,
                _ = tokio::time::sleep(interval) => {}
            }
            if token.is_cancelled() || self.generation() != generation {
                return;
            }
            let health = tokio::select! {
                _ = token.cancelled() => return,
                result = tokio::time::timeout(timeout, client.apiserver_version()) => result,
            };
            if let Ok(Ok(_)) = health {
                continue;
            }

            // Established connection failed: enter exponential backoff/reconnect loop.
            let mut attempt: u32 = 0;
            loop {
                if token.is_cancelled() || self.generation() != generation {
                    return;
                }
                attempt = attempt.saturating_add(1);
                if !self
                    .set_status_if_current(
                        generation,
                        ConnectionStatus::Reconnecting {
                            context: context.clone(),
                            namespace: namespace.clone(),
                            attempt,
                        },
                    )
                    .await
                {
                    return;
                }
                let delay = self.backoff_delay(attempt);
                tokio::select! {
                    _ = token.cancelled() => return,
                    _ = tokio::time::sleep(delay) => {}
                }
                if token.is_cancelled() || self.generation() != generation {
                    return;
                }
                let paths = self.kubeconfig_paths();
                let reconnect = async {
                    let connection = build_client(&paths, &context, timeout).await?;
                    connection
                        .client
                        .apiserver_version()
                        .await
                        .map_err(|error| classify_kube_error(&error))?;
                    Ok::<_, AppError>(connection)
                };
                let outcome = tokio::select! {
                    _ = token.cancelled() => return,
                    result = tokio::time::timeout(timeout, reconnect) => match result {
                        Err(_) => Err(ErrorCode::OperationTimeout.into()),
                        Ok(inner) => inner,
                    },
                };
                match outcome {
                    Ok(connection) => {
                        if token.is_cancelled() || self.generation() != generation {
                            return;
                        }
                        client = connection.client.clone();
                        let updated_client = connection.client.clone();
                        let status = ConnectionStatus::Connected {
                            context: context.clone(),
                            namespace: namespace.clone(),
                        };
                        let updated;
                        {
                            let mut state = self.inner.state.lock().await;
                            updated = self.generation() == generation
                                && state
                                    .connection
                                    .as_ref()
                                    .is_some_and(|conn| conn.generation == generation);
                            if updated {
                                if let Some(conn) = state.connection.as_mut() {
                                    conn.client = connection.client;
                                }
                                state.status = status.clone();
                            }
                        }
                        if !updated {
                            return;
                        }
                        client_updates.send_replace(updated_client);
                        self.emit_status(&status);
                        break;
                    }
                    Err(_) => continue,
                }
            }
        }
    }

    fn backoff_delay(&self, attempt: u32) -> Duration {
        let base_ms = self.inner.config.backoff_base.as_millis() as u64;
        let max_ms = self.inner.config.backoff_max.as_millis() as u64;
        let exponent = attempt.saturating_sub(1).min(31);
        let multiplier = 1u64.checked_shl(exponent).unwrap_or(u64::MAX);
        let delay_ms = base_ms.saturating_mul(multiplier).min(max_ms);
        Duration::from_millis(delay_ms)
    }

    async fn set_status_if_current(&self, generation: u64, status: ConnectionStatus) -> bool {
        {
            let mut state = self.inner.state.lock().await;
            if self.generation() != generation
                || !state
                    .connection
                    .as_ref()
                    .is_some_and(|conn| conn.generation == generation)
            {
                return false;
            }
            state.status = status.clone();
        }
        self.emit_status(&status);
        true
    }

    pub async fn disconnect_context(&self) -> ConnectionStatus {
        let generation = self.inner.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let (connection, pending, monitor, resource_cache) = {
            let mut state = self.inner.state.lock().await;
            let connection = state.connection.take();
            let pending = state.pending_token.take();
            let monitor = state.monitor.take();
            let resource_cache = state.resource_cache.take();
            state.status = ConnectionStatus::Disconnected;
            (connection, pending, monitor, resource_cache)
        };
        if let Some(connection) = connection {
            connection.cancel.cancel();
            drop(connection);
        }
        if let Some(pending) = pending {
            pending.cancel();
        }
        if let Some(handle) = monitor {
            let _ = handle.await;
        }
        if let Some(handle) = resource_cache {
            let _ = handle.await;
        }
        self.inner.resource_store.clear_generation(generation).await;
        self.emit_status(&ConnectionStatus::Disconnected);
        self.wait_for_idle().await;
        ConnectionStatus::Disconnected
    }

    pub async fn list_namespaces(&self) -> Result<NamespacesPayload, AppError> {
        let (client, context, namespace, token, generation) = {
            let state = self.inner.state.lock().await;
            let connection = state.connection.as_ref().ok_or(ErrorCode::NotConnected)?;
            (
                connection.client.clone(),
                connection.context.clone(),
                connection.namespace.clone(),
                connection.cancel.clone(),
                connection.generation,
            )
        };
        if token.is_cancelled() || self.generation() != generation {
            return Err(ErrorCode::Cancelled.into());
        }
        let api: Api<Namespace> = Api::all(client);
        let timeout = self.inner.config.request_timeout;
        let params = ListParams::default();
        let result = tokio::select! {
            _ = token.cancelled() => return Err(ErrorCode::Cancelled.into()),
            result = tokio::time::timeout(timeout, api.list(&params)) => match result {
                Err(_) => Err(ErrorCode::OperationTimeout.into()),
                Ok(Ok(list)) => Ok(list),
                Ok(Err(error)) => Err(classify_kube_error(&error)),
            },
        };
        if token.is_cancelled() || self.generation() != generation {
            return Err(ErrorCode::Cancelled.into());
        }
        let list = result?;
        let mut namespaces: Vec<NamespaceSummary> = list
            .items
            .into_iter()
            .filter_map(|namespace| {
                let name = namespace.metadata.name?;
                let status = namespace
                    .status
                    .and_then(|status| status.phase)
                    .filter(|phase| !phase.is_empty());
                Some(NamespaceSummary { name, status })
            })
            .collect();
        namespaces.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(NamespacesPayload {
            context,
            namespace,
            namespaces,
        })
    }

    pub async fn get_resource_snapshot(
        &self,
        kind: ResourceKind,
        namespace: Option<&str>,
    ) -> Result<ResourceSnapshot, AppError> {
        let namespace = namespace.map(validate_namespace).transpose()?;
        let (generation, token) = {
            let state = self.inner.state.lock().await;
            let connection = state.connection.as_ref().ok_or(ErrorCode::NotConnected)?;
            (connection.generation, connection.cancel.clone())
        };
        if token.is_cancelled() || self.generation() != generation {
            return Err(ErrorCode::Cancelled.into());
        }
        let snapshot = self
            .inner
            .resource_store
            .snapshot(generation, kind, namespace)
            .await
            .ok_or_else(|| AppError::from(ErrorCode::Cancelled))?;
        if token.is_cancelled() || self.generation() != generation {
            return Err(ErrorCode::Cancelled.into());
        }
        Ok(snapshot)
    }

    pub async fn switch_namespace(&self, namespace: &str) -> Result<ConnectionStatus, AppError> {
        let namespace = validate_namespace(namespace)?;
        let (client, context, token, generation) = {
            let state = self.inner.state.lock().await;
            let connection = state.connection.as_ref().ok_or(ErrorCode::NotConnected)?;
            (
                connection.client.clone(),
                connection.context.clone(),
                connection.cancel.clone(),
                connection.generation,
            )
        };
        if token.is_cancelled() || self.generation() != generation {
            return Err(ErrorCode::Cancelled.into());
        }
        let api: Api<Namespace> = Api::all(client);
        let timeout = self.inner.config.request_timeout;
        let lookup = api.get(&namespace);
        let result = tokio::select! {
            _ = token.cancelled() => return Err(ErrorCode::Cancelled.into()),
            result = tokio::time::timeout(timeout, lookup) => match result {
                Err(_) => Err(ErrorCode::OperationTimeout.into()),
                Ok(Ok(_)) => Ok(()),
                Ok(Err(error)) => Err(match &error {
                    kube::Error::Api(status) if status.code == 404 => ErrorCode::NamespaceNotFound.into(),
                    _ => classify_kube_error(&error),
                }),
            },
        };
        if token.is_cancelled() || self.generation() != generation {
            return Err(ErrorCode::Cancelled.into());
        }
        result?;
        let status = ConnectionStatus::Connected {
            context: context.clone(),
            namespace: namespace.clone(),
        };
        let updated = {
            let mut state = self.inner.state.lock().await;
            let updated = self.generation() == generation
                && state
                    .connection
                    .as_ref()
                    .is_some_and(|conn| conn.generation == generation);
            if updated {
                if let Some(connection) = state.connection.as_mut() {
                    connection.namespace = namespace;
                }
                state.status = status.clone();
            }
            updated
        };
        if !updated {
            return Err(ErrorCode::Cancelled.into());
        }
        self.emit_status(&status);
        Ok(status)
    }

    async fn run_resource_cache(
        &self,
        generation: u64,
        token: CancellationToken,
        mut client_updates: watch::Receiver<Client>,
    ) {
        let (delta_sender, mut delta_receiver) = mpsc::channel::<PendingDelta>(4096);
        let mut workers = JoinSet::new();
        let mut cache_epoch = 0;
        let mut epoch_token = token.child_token();
        self.spawn_resource_workers(
            &mut workers,
            client_updates.borrow_and_update().clone(),
            generation,
            cache_epoch,
            epoch_token.clone(),
            delta_sender.clone(),
        );
        let first_flush = tokio::time::Instant::now() + RESOURCE_DELTA_BATCH_WINDOW;
        let mut flush_interval = tokio::time::interval_at(first_flush, RESOURCE_DELTA_BATCH_WINDOW);
        flush_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut pending = DeltaBatchBuffer::default();

        loop {
            tokio::select! {
                _ = token.cancelled() => break,
                changed = client_updates.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    epoch_token.cancel();
                    workers.abort_all();
                    while workers.join_next().await.is_some() {}
                    cache_epoch = cache_epoch.wrapping_add(1);
                    if !self.inner.resource_store.begin_cache_epoch(generation, cache_epoch).await {
                        break;
                    }
                    pending.clear();
                    epoch_token = token.child_token();
                    self.spawn_resource_workers(
                        &mut workers,
                        client_updates.borrow_and_update().clone(),
                        generation,
                        cache_epoch,
                        epoch_token.clone(),
                        delta_sender.clone(),
                    );
                }
                delta = delta_receiver.recv() => {
                    match delta {
                        Some(delta) => pending.push(delta),
                        None => break,
                    }
                }
                _ = flush_interval.tick() => {
                    let batches = self.inner.resource_store.publish_batches(pending.drain()).await;
                    if self.generation() != generation || token.is_cancelled() {
                        continue;
                    }
                    for batch in batches {
                        self.emit_resource_delta(batch);
                    }
                }
                Some(_) = workers.join_next() => {}
            }
        }

        epoch_token.cancel();
        workers.abort_all();
        while workers.join_next().await.is_some() {}
    }

    fn spawn_resource_workers(
        &self,
        workers: &mut JoinSet<()>,
        client: Client,
        generation: u64,
        cache_epoch: u64,
        token: CancellationToken,
        delta_sender: mpsc::Sender<PendingDelta>,
    ) {
        for entry in resource_catalog().iter().copied() {
            let manager = self.clone();
            let worker_token = token.clone();
            let worker_client = client.clone();
            let worker_sender = delta_sender.clone();
            let guard = LiveTaskGuard::new(self.inner.clone());
            workers.spawn(async move {
                let _guard = guard;
                manager
                    .watch_resource_kind(
                        worker_client,
                        entry,
                        generation,
                        cache_epoch,
                        worker_token,
                        worker_sender,
                    )
                    .await;
            });
        }
    }

    async fn watch_resource_kind(
        &self,
        client: Client,
        entry: crate::resource_store::CatalogEntry,
        generation: u64,
        cache_epoch: u64,
        token: CancellationToken,
        delta_sender: mpsc::Sender<PendingDelta>,
    ) {
        let api: Api<DynamicObject> = Api::all_with(client, &entry.api_resource());
        let store = self.inner.resource_store.clone();
        let timeout = self.inner.config.request_timeout;
        let scope = CacheKindScope {
            generation,
            cache_epoch,
            kind: entry.kind,
        };
        let mut attempt = 0_u32;

        loop {
            if token.is_cancelled() || self.generation() != generation {
                return;
            }
            store
                .set_sync_state(
                    generation,
                    cache_epoch,
                    entry.kind,
                    ResourceSyncState::Syncing,
                )
                .await;

            let list_params = ListParams::default();
            let listed = tokio::select! {
                _ = token.cancelled() => return,
                result = tokio::time::timeout(timeout, api.list(&list_params)) => result,
            };
            let list = match listed {
                Ok(Ok(list)) => list,
                Ok(Err(error)) => {
                    store
                        .set_sync_error(
                            generation,
                            cache_epoch,
                            entry.kind,
                            classify_kube_error(&error),
                        )
                        .await;
                    if !self.wait_for_cache_retry(&token, &mut attempt).await {
                        return;
                    }
                    continue;
                }
                Err(_) => {
                    store
                        .set_sync_error(
                            generation,
                            cache_epoch,
                            entry.kind,
                            ErrorCode::OperationTimeout.into(),
                        )
                        .await;
                    if !self.wait_for_cache_retry(&token, &mut attempt).await {
                        return;
                    }
                    continue;
                }
            };
            let resource_version = list
                .metadata
                .resource_version
                .clone()
                .filter(|version| !version.is_empty())
                .unwrap_or_else(|| "0".to_string());
            let raw_objects = list
                .items
                .into_iter()
                .filter_map(|object| serde_json::to_value(object).ok())
                .collect();
            let changes = store
                .reconcile_list(generation, cache_epoch, entry.kind, raw_objects)
                .await;
            if !self.send_cache_deltas(&token, &delta_sender, changes).await {
                return;
            }

            let params = WatchParams::default().timeout(290);
            let watched = tokio::select! {
                _ = token.cancelled() => return,
                result = tokio::time::timeout(timeout, api.watch(&params, &resource_version)) => result,
            };
            let stream = match watched {
                Ok(Ok(stream)) => stream,
                Ok(Err(_)) | Err(_) => {
                    if !self.wait_for_cache_retry(&token, &mut attempt).await {
                        return;
                    }
                    continue;
                }
            };
            tokio::pin!(stream);

            loop {
                let next = tokio::select! {
                    _ = token.cancelled() => return,
                    next = stream.next() => next,
                };
                match next {
                    Some(Ok(WatchEvent::Added(object))) => {
                        attempt = 0;
                        if !self
                            .apply_watch_object(
                                scope,
                                ResourceDeltaOperation::Added,
                                object,
                                &token,
                                &delta_sender,
                            )
                            .await
                        {
                            return;
                        }
                    }
                    Some(Ok(WatchEvent::Modified(object))) => {
                        attempt = 0;
                        if !self
                            .apply_watch_object(
                                scope,
                                watch_modified_operation(&object),
                                object,
                                &token,
                                &delta_sender,
                            )
                            .await
                        {
                            return;
                        }
                    }
                    Some(Ok(WatchEvent::Deleted(object))) => {
                        attempt = 0;
                        if !self
                            .apply_watch_object(
                                scope,
                                ResourceDeltaOperation::Deleted,
                                object,
                                &token,
                                &delta_sender,
                            )
                            .await
                        {
                            return;
                        }
                    }
                    Some(Ok(WatchEvent::Bookmark(_))) => {}
                    Some(Ok(WatchEvent::Error(_))) | Some(Err(_)) | None => {
                        break;
                    }
                }
            }

            if !self.wait_for_cache_retry(&token, &mut attempt).await {
                return;
            }
        }
    }

    async fn apply_watch_object(
        &self,
        scope: CacheKindScope,
        operation: ResourceDeltaOperation,
        object: DynamicObject,
        token: &CancellationToken,
        delta_sender: &mpsc::Sender<PendingDelta>,
    ) -> bool {
        if token.is_cancelled() || self.generation() != scope.generation {
            return false;
        }
        let raw = match serde_json::to_value(object) {
            Ok(raw) => raw,
            Err(_) => return true,
        };
        let delta = self
            .inner
            .resource_store
            .apply_watch_object(
                scope.generation,
                scope.cache_epoch,
                scope.kind,
                operation,
                raw,
            )
            .await;
        match delta {
            Some(delta) => {
                tokio::select! {
                    _ = token.cancelled() => false,
                    result = delta_sender.send(delta) => result.is_ok(),
                }
            }
            None => true,
        }
    }

    async fn send_cache_deltas(
        &self,
        token: &CancellationToken,
        delta_sender: &mpsc::Sender<PendingDelta>,
        changes: Vec<PendingDelta>,
    ) -> bool {
        for change in changes {
            let sent = tokio::select! {
                _ = token.cancelled() => return false,
                result = delta_sender.send(change) => result.is_ok(),
            };
            if !sent {
                return false;
            }
        }
        true
    }

    async fn wait_for_cache_retry(&self, token: &CancellationToken, attempt: &mut u32) -> bool {
        *attempt = attempt.saturating_add(1);
        tokio::select! {
            _ = token.cancelled() => false,
            _ = tokio::time::sleep(self.backoff_delay(*attempt)) => !token.is_cancelled(),
        }
    }

    fn emit_resource_delta(&self, batch: ResourceDeltaBatch) {
        if let Ok(payload) = serde_json::to_value(batch) {
            self.emit(RESOURCE_CACHE_DELTA_EVENT, payload);
        }
    }

    /// Cancel all owned work, drop clients, and wait for spawned tasks to exit.
    pub async fn shutdown(&self) {
        self.inner.shutting_down.store(true, Ordering::SeqCst);
        self.disconnect_context().await;
    }

    async fn wait_for_idle(&self) {
        for _ in 0..500 {
            if self.live_task_count() == 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

pub fn validate_namespace(input: &str) -> Result<String, AppError> {
    let namespace = input.trim();
    if namespace.is_empty() || namespace.len() > 63 {
        return Err(ErrorCode::CommandInvalid.into());
    }
    let bytes = namespace.as_bytes();
    let valid_start_end = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let valid_middle = |byte: u8| valid_start_end(byte) || byte == b'-';
    if !valid_start_end(bytes[0])
        || !valid_start_end(bytes[bytes.len() - 1])
        || !bytes.iter().all(|byte| valid_middle(*byte))
    {
        return Err(ErrorCode::CommandInvalid.into());
    }
    Ok(namespace.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        event_log, kubeconfig_yaml, start_fake_api, temp_dir, FakeApiState, SECRET_SERVER_MARKER,
    };
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex as StdMutex};

    const SECRET_TOKEN: &str = "AZH636_SECRET_TOKEN_MARKER";
    const SECRET_KEY: &str = "AZH636_SECRET_CLIENT_KEY_MARKER";
    static MANAGER_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn test_config(paths: Vec<PathBuf>) -> ManagerConfig {
        ManagerConfig {
            request_timeout: Duration::from_secs(3),
            health_check_interval: Duration::from_secs(60),
            backoff_base: Duration::from_millis(20),
            backoff_max: Duration::from_millis(80),
            reload_debounce: Duration::from_millis(50),
            kubeconfig_paths: Some(paths),
        }
    }

    struct Fixture {
        _dir: crate::test_support::TempDir,
        path: PathBuf,
        _server_a: crate::test_support::FakeApi,
        _server_b: crate::test_support::FakeApi,
    }

    async fn fixture() -> Fixture {
        let dir = temp_dir("manager");
        let server_a = start_fake_api(Arc::new(StdMutex::new(FakeApiState::default()))).await;
        let server_b = start_fake_api(Arc::new(StdMutex::new(FakeApiState {
            namespaces: vec![
                ("alpha".to_string(), Some("Active".to_string())),
                ("beta".to_string(), Some("Active".to_string())),
            ],
            ..Default::default()
        })))
        .await;
        let path = dir.path().join("config.yaml");
        let yaml = kubeconfig_yaml(
            "ctx-a",
            &[
                (
                    "ctx-a",
                    "cluster-a",
                    &format!("http://{}", server_a.addr),
                    Some("team-a"),
                ),
                (
                    "ctx-b",
                    "cluster-b",
                    &format!("https://user:pass@{}", server_b.addr),
                    None,
                ),
            ],
            SECRET_TOKEN,
        );
        std::fs::write(&path, yaml).unwrap();
        Fixture {
            _dir: dir,
            path,
            _server_a: server_a,
            _server_b: server_b,
        }
    }

    fn assert_safe_json(log: &crate::test_support::EventLog) {
        let text = serde_json::to_string(&log.snapshot()).unwrap();
        assert!(!text.contains(SECRET_TOKEN));
        assert!(!text.contains(SECRET_KEY));
        assert!(!text.contains("AZH636_SECRET_CERT_MARKER"));
        assert!(!text.contains(SECRET_SERVER_MARKER));
        assert!(!text.contains("password"));
    }

    #[tokio::test]
    async fn lists_contexts_with_safe_metadata_and_sorted_order() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let f = fixture().await;
        let yaml = std::fs::read_to_string(&f.path).unwrap()
            + "    client-key-data: AZH636_SECRET_CLIENT_KEY_MARKER\n    client-certificate-data: AZH636_SECRET_CERT_MARKER\n";
        std::fs::write(&f.path, yaml).unwrap();
        let (log, sink) = event_log();
        let manager = ClusterManager::new(test_config(vec![f.path.clone()]), sink);

        let payload = manager.list_contexts().await.unwrap();
        assert_eq!(payload.current_context.as_deref(), Some("ctx-a"));
        assert_eq!(payload.contexts.len(), 2);
        assert_eq!(payload.contexts[0].name, "ctx-a");
        assert_eq!(payload.contexts[1].name, "ctx-b");
        assert_eq!(payload.contexts[0].namespace.as_deref(), Some("team-a"));
        assert!(payload.contexts[0].is_current);
        assert_eq!(payload.contexts[1].namespace, None);
        assert!(!payload.contexts[1].is_current);
        assert!(!payload.contexts[0].server.contains("secret"));
        assert!(!payload.contexts[0].server.contains('#'));
        assert!(!payload.contexts[1].server.contains("user"));
        assert!(!payload.contexts[1].server.contains("pass"));
        let json = serde_json::to_string(&payload).unwrap();
        assert!(!json.contains(SECRET_TOKEN));
        assert!(!json.contains(SECRET_KEY));
        assert!(!json.contains("user"));
        assert_safe_json(&log);
    }

    #[tokio::test]
    async fn connects_lists_namespaces_switches_and_disconnects() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let f = fixture().await;
        let (log, sink) = event_log();
        let manager = ClusterManager::new(test_config(vec![f.path.clone()]), sink);

        let connected = manager.connect_context("ctx-a").await.unwrap();
        assert_eq!(
            connected,
            ConnectionStatus::Connected {
                context: "ctx-a".to_string(),
                namespace: "team-a".to_string(),
            }
        );
        assert_eq!(manager.connection_status().await, connected);
        let statuses = log.statuses();
        assert!(matches!(
            statuses.first(),
            Some(ConnectionStatus::Connecting { context }) if context == "ctx-a"
        ));
        assert_eq!(statuses.last(), Some(&connected));

        let namespaces = manager.list_namespaces().await.unwrap();
        assert_eq!(namespaces.context, "ctx-a");
        assert_eq!(namespaces.namespace, "team-a");
        let names: Vec<_> = namespaces
            .namespaces
            .iter()
            .map(|ns| ns.name.as_str())
            .collect();
        assert_eq!(names, vec!["default", "kube-system", "team-a", "team-b"]);
        assert_eq!(namespaces.namespaces[0].status.as_deref(), Some("Active"));
        assert_eq!(
            namespaces.namespaces[3].status.as_deref(),
            Some("Terminating")
        );

        let switched = manager.switch_namespace("team-b").await.unwrap();
        assert_eq!(
            switched,
            ConnectionStatus::Connected {
                context: "ctx-a".to_string(),
                namespace: "team-b".to_string(),
            }
        );
        assert_eq!(manager.list_namespaces().await.unwrap().namespace, "team-b");
        assert_eq!(log.statuses().last(), Some(&switched));

        let missing = manager
            .switch_namespace("does-not-exist")
            .await
            .unwrap_err();
        assert_eq!(missing.code, ErrorCode::NamespaceNotFound);
        assert_eq!(manager.list_namespaces().await.unwrap().namespace, "team-b");

        for invalid in [
            "",
            "   ",
            "Bad_Name",
            "-bad",
            "bad-",
            "a.b",
            &"a".repeat(64),
        ] {
            let error = manager.switch_namespace(invalid).await.unwrap_err();
            assert_eq!(error.code, ErrorCode::CommandInvalid, "input {invalid:?}");
        }
        let blank_context = manager.connect_context("   ").await.unwrap_err();
        assert_eq!(blank_context.code, ErrorCode::CommandInvalid);

        let disconnected = manager.disconnect_context().await;
        assert_eq!(disconnected, ConnectionStatus::Disconnected);
        assert_eq!(manager.live_task_count(), 0);
        assert_eq!(
            manager.list_namespaces().await.unwrap_err().code,
            ErrorCode::NotConnected
        );
        assert_eq!(
            manager.switch_namespace("default").await.unwrap_err().code,
            ErrorCode::NotConnected
        );
        assert_eq!(log.statuses().last(), Some(&ConnectionStatus::Disconnected));
        // Idempotent when already disconnected.
        assert_eq!(
            manager.disconnect_context().await,
            ConnectionStatus::Disconnected
        );

        let unknown = manager
            .connect_context("no-such-context")
            .await
            .unwrap_err();
        assert_eq!(unknown.code, ErrorCode::ContextNotFound);
        assert!(matches!(
            manager.connection_status().await,
            ConnectionStatus::Error {
                context: Some(_),
                ..
            }
        ));
        assert_eq!(manager.live_task_count(), 0);
        assert_safe_json(&log);
    }

    #[tokio::test]
    async fn failed_connect_maps_auth_and_timeout_without_leaking_server_errors() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let dir = temp_dir("manager-errors");
        let auth_state = Arc::new(StdMutex::new(FakeApiState {
            version_status: 401,
            ..Default::default()
        }));
        let auth_server = start_fake_api(auth_state).await;
        let slow_state = Arc::new(StdMutex::new(FakeApiState {
            version_delay_ms: 1000,
            ..Default::default()
        }));
        let slow_server = start_fake_api(slow_state).await;
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "auth",
                &[
                    (
                        "auth",
                        "cluster-auth",
                        &format!("http://{}", auth_server.addr),
                        None,
                    ),
                    (
                        "slow",
                        "cluster-slow",
                        &format!("http://{}", slow_server.addr),
                        None,
                    ),
                ],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let mut config = test_config(vec![path]);
        config.request_timeout = Duration::from_millis(500);
        let manager = ClusterManager::new(config, sink);

        let error = manager.connect_context("auth").await.unwrap_err();
        assert_eq!(error.code, ErrorCode::AuthExpired);
        assert!(matches!(
            manager.connection_status().await,
            ConnectionStatus::Error {
                context: Some(ref context),
                ref error,
            } if context == "auth" && error.code == ErrorCode::AuthExpired
        ));

        let error = manager.connect_context("slow").await.unwrap_err();
        assert!(matches!(
            error.code,
            ErrorCode::OperationTimeout | ErrorCode::ApiUnreachable
        ));
        assert_eq!(manager.live_task_count(), 0);
        assert!(!LogContains(&log).contains(SECRET_SERVER_MARKER));
        assert_safe_json(&log);
    }

    struct LogContains<'a>(&'a crate::test_support::EventLog);
    impl LogContains<'_> {
        fn contains(&self, marker: &str) -> bool {
            serde_json::to_string(&self.0.snapshot())
                .unwrap()
                .contains(marker)
        }
    }

    #[tokio::test]
    async fn switching_context_cancels_inflight_namespace_list() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let f = fixture().await;
        let slow_state = Arc::new(StdMutex::new(FakeApiState {
            namespaces_delay_ms: 800,
            ..Default::default()
        }));
        let slow_server = start_fake_api(slow_state.clone()).await;
        let dir = temp_dir("manager-cancel");
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx-a",
                &[
                    (
                        "ctx-a",
                        "cluster-a",
                        &format!("http://{}", slow_server.addr),
                        Some("team-a"),
                    ),
                    (
                        "ctx-b",
                        "cluster-b",
                        &format!("http://{}", f._server_b.addr),
                        None,
                    ),
                ],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let mut config = test_config(vec![path]);
        config.request_timeout = Duration::from_secs(3);
        let manager = ClusterManager::new(config, sink);
        manager.connect_context("ctx-a").await.unwrap();

        let manager_clone = manager.clone();
        let in_flight = tokio::spawn(async move { manager_clone.list_namespaces().await });
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while slow_state.lock().unwrap().namespaces_hits == 0 {
            assert!(
                tokio::time::Instant::now() < deadline,
                "list request never started"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        let connected = manager.connect_context("ctx-b").await.unwrap();
        assert_eq!(
            connected,
            ConnectionStatus::Connected {
                context: "ctx-b".to_string(),
                namespace: "default".to_string(),
            }
        );
        let stale = in_flight.await.unwrap();
        assert_eq!(stale.unwrap_err().code, ErrorCode::Cancelled);

        let namespaces = manager.list_namespaces().await.unwrap();
        assert_eq!(namespaces.context, "ctx-b");
        assert_eq!(namespaces.namespace, "default");
        let names: Vec<_> = namespaces
            .namespaces
            .iter()
            .map(|ns| ns.name.as_str())
            .collect();
        assert_eq!(names, vec!["alpha", "beta"]);
        assert_eq!(log.statuses().last(), Some(&connected));
        assert_safe_json(&log);
        manager.disconnect_context().await;
        assert_eq!(manager.live_task_count(), 0);
    }

    #[tokio::test]
    async fn reconnects_with_backoff_after_established_connection_failure() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let dir = temp_dir("manager-reconnect");
        let state = Arc::new(StdMutex::new(FakeApiState::default()));
        let server = start_fake_api(state.clone()).await;
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx",
                &[("ctx", "cluster", &format!("http://{}", server.addr), None)],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let mut config = test_config(vec![path]);
        config.request_timeout = Duration::from_secs(2);
        config.health_check_interval = Duration::from_millis(40);
        config.backoff_base = Duration::from_millis(30);
        config.backoff_max = Duration::from_millis(90);
        let manager = ClusterManager::new(config, sink);
        manager.connect_context("ctx").await.unwrap();
        assert!(manager.live_task_count() >= 2);
        let initial_status_count = log.statuses().len();

        state.lock().unwrap().version_status = 503;
        let reconnecting = log
            .wait_for_statuses(Duration::from_secs(2), |statuses| {
                statuses[initial_status_count..]
                    .iter()
                    .any(|status| matches!(status, ConnectionStatus::Reconnecting { .. }))
            })
            .await;
        assert!(matches!(
            reconnecting,
            ConnectionStatus::Reconnecting { ref context, ref namespace, attempt: 1 }
                if context == "ctx" && namespace == "default"
        ));
        let second = log
            .wait_for_statuses(Duration::from_secs(2), |statuses| {
                statuses[initial_status_count..].iter().any(|status| {
                    matches!(status, ConnectionStatus::Reconnecting { attempt: 2, .. })
                })
            })
            .await;
        assert!(matches!(
            second,
            ConnectionStatus::Reconnecting { attempt: 2, .. }
        ));
        assert!(manager.live_task_count() >= 2);

        state.lock().unwrap().version_status = 200;
        let recovered = log
            .wait_for_statuses(Duration::from_secs(3), |statuses| {
                let tail = &statuses[initial_status_count..];
                let last_reconnecting = tail
                    .iter()
                    .rposition(|status| matches!(status, ConnectionStatus::Reconnecting { .. }));
                match last_reconnecting {
                    Some(index) => tail[index + 1..]
                        .iter()
                        .any(|status| matches!(status, ConnectionStatus::Connected { .. })),
                    None => false,
                }
            })
            .await;
        assert!(matches!(
            recovered,
            ConnectionStatus::Connected { ref context, ref namespace }
                if context == "ctx" && namespace == "default"
        ));
        assert_eq!(manager.connection_status().await, recovered);
        assert_eq!(manager.list_namespaces().await.unwrap().context, "ctx");

        manager.shutdown().await;
        assert_eq!(manager.live_task_count(), 0);
        assert_eq!(log.statuses().last(), Some(&ConnectionStatus::Disconnected));
        assert_safe_json(&log);
    }

    #[test]
    fn watch_modified_operation_removes_objects_with_deletion_timestamp() {
        let running: DynamicObject = serde_json::from_value(serde_json::json!({
            "apiVersion": "v1",
            "kind": "Pod",
            "metadata": {
                "name": "running-pod",
                "namespace": "team-a",
                "uid": "running-pod-uid"
            }
        }))
        .unwrap();
        assert!(matches!(
            watch_modified_operation(&running),
            ResourceDeltaOperation::Modified
        ));

        let terminating: DynamicObject = serde_json::from_value(serde_json::json!({
            "apiVersion": "v1",
            "kind": "Pod",
            "metadata": {
                "name": "terminating-pod",
                "namespace": "team-a",
                "uid": "terminating-pod-uid",
                "deletionTimestamp": "2025-01-01T00:00:00Z"
            }
        }))
        .unwrap();
        assert!(matches!(
            watch_modified_operation(&terminating),
            ResourceDeltaOperation::Deleted
        ));
    }

    #[tokio::test]
    async fn resource_watch_recovers_by_relisting_without_duplicate_rows() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let pods_path = "/api/v1/pods";
        let state = Arc::new(StdMutex::new(FakeApiState {
            resource_lists: HashMap::from([(
                pods_path.to_string(),
                vec![serde_json::json!({
                    "apiVersion": "v1",
                    "kind": "Pod",
                    "metadata": {
                        "name": "single-pod",
                        "namespace": "team-a",
                        "uid": "single-pod-uid"
                    },
                    "spec": {"containers": [{"name": "main"}]},
                    "status": {"phase": "Running", "containerStatuses": []}
                })],
            )]),
            resource_watch_failures: HashMap::from([(pods_path.to_string(), 1)]),
            ..Default::default()
        }));
        let server = start_fake_api(state.clone()).await;
        let dir = temp_dir("resource-watch-recovery");
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx",
                &[("ctx", "cluster", &format!("http://{}", server.addr), None)],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let manager = ClusterManager::new(test_config(vec![path]), sink);
        manager.connect_context("ctx").await.unwrap();

        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let recovered = {
                let state = state.lock().unwrap();
                state
                    .resource_list_hits
                    .get(pods_path)
                    .copied()
                    .unwrap_or(0)
                    >= 2
                    && state
                        .resource_watch_hits
                        .get(pods_path)
                        .copied()
                        .unwrap_or(0)
                        >= 2
            };
            if recovered {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "pod watch did not recover through a fresh list"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }

        let snapshot = manager
            .get_resource_snapshot(ResourceKind::Pods, Some("team-a"))
            .await
            .unwrap();
        assert_eq!(snapshot.sync_state, ResourceSyncState::Synced);
        assert_eq!(snapshot.rows.len(), 1);
        assert_eq!(snapshot.rows[0].name, "single-pod");
        log.wait_for_event(Duration::from_secs(2), |name, payload| {
            name == RESOURCE_CACHE_DELTA_EVENT
                && payload["kind"] == "pods"
                && payload["changes"][0]["operation"] == "added"
        })
        .await;
        let pod_additions = log
            .snapshot()
            .into_iter()
            .filter(|(name, payload)| {
                name == RESOURCE_CACHE_DELTA_EVENT
                    && payload["kind"] == "pods"
                    && payload["changes"].as_array().is_some_and(|changes| {
                        changes.iter().any(|change| change["operation"] == "added")
                    })
            })
            .count();
        assert_eq!(pod_additions, 1, "resync emitted a duplicate add");

        manager.disconnect_context().await;
        assert_eq!(manager.live_task_count(), 0);
    }

    #[tokio::test]
    async fn resource_list_error_is_classified_broadcast_and_cleared_after_recovery() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let pods_path = "/api/v1/pods";
        let pod = serde_json::json!({
            "apiVersion": "v1",
            "kind": "Pod",
            "metadata": {
                "name": "kept-pod",
                "namespace": "team-a",
                "uid": "kept-pod-uid"
            },
            "spec": {"containers": [{"name": "main"}]},
            "status": {"phase": "Running", "containerStatuses": []}
        });
        let state = Arc::new(StdMutex::new(FakeApiState {
            resource_lists: HashMap::from([(pods_path.to_string(), vec![pod])]),
            // First list succeeds; relists after a watch failure stay denied until the test clears them.
            resource_list_failures: HashMap::from([(
                pods_path.to_string(),
                std::iter::once(0)
                    .chain(std::iter::repeat_n(403, 100))
                    .collect(),
            )]),
            resource_watch_failures: HashMap::from([(pods_path.to_string(), 1)]),
            ..Default::default()
        }));
        let server = start_fake_api(state.clone()).await;
        let dir = temp_dir("resource-list-error");
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx",
                &[("ctx", "cluster", &format!("http://{}", server.addr), None)],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let manager = ClusterManager::new(test_config(vec![path]), sink);
        manager.connect_context("ctx").await.unwrap();

        log.wait_for_event(Duration::from_secs(2), |name, payload| {
            name == RESOURCE_CACHE_DELTA_EVENT
                && payload["kind"] == "pods"
                && payload["sync_state"] == "error"
                && payload["namespace"].is_null()
                && payload["changes"] == serde_json::json!([])
        })
        .await;
        let error_event = log
            .snapshot()
            .into_iter()
            .find(|(name, payload)| {
                name == RESOURCE_CACHE_DELTA_EVENT
                    && payload["kind"] == "pods"
                    && payload["sync_state"] == "error"
                    && payload["namespace"].is_null()
                    && payload["changes"] == serde_json::json!([])
            })
            .expect("pods error event");
        assert_eq!(error_event.1["error"]["code"], "rbac_forbidden");
        assert_eq!(error_event.1["namespace"], serde_json::Value::Null);
        assert_eq!(error_event.1["changes"], serde_json::json!([]));
        assert!(error_event.1["error"]["message"]
            .as_str()
            .is_some_and(|message| !message.is_empty()));
        let error_snapshot = manager
            .get_resource_snapshot(ResourceKind::Pods, Some("team-a"))
            .await
            .unwrap();
        assert_eq!(error_snapshot.sync_state, ResourceSyncState::Error);
        assert_eq!(
            error_snapshot.error.as_ref().map(|error| error.code),
            Some(ErrorCode::RbacForbidden)
        );
        assert_eq!(error_snapshot.rows.len(), 1);
        assert_eq!(error_snapshot.rows[0].name, "kept-pod");
        let error_sequence = error_event.1["sequence"].as_u64().unwrap_or(0);
        assert_safe_json(&log);
        state
            .lock()
            .unwrap()
            .resource_list_failures
            .remove(pods_path);

        log.wait_for_event(Duration::from_secs(3), |name, payload| {
            name == RESOURCE_CACHE_DELTA_EVENT
                && payload["kind"] == "pods"
                && payload["sync_state"] == "synced"
                && payload["sequence"].as_u64().unwrap_or(0) > error_sequence
        })
        .await;
        let synced_snapshot = manager
            .get_resource_snapshot(ResourceKind::Pods, Some("team-a"))
            .await
            .unwrap();
        assert_eq!(synced_snapshot.sync_state, ResourceSyncState::Synced);
        assert!(synced_snapshot.error.is_none());
        assert_eq!(synced_snapshot.rows.len(), 1);
        assert_eq!(synced_snapshot.rows[0].name, "kept-pod");
        assert_safe_json(&log);

        manager.disconnect_context().await;
        assert_eq!(manager.live_task_count(), 0);
    }

    #[tokio::test]
    async fn resource_list_timeout_reports_safe_timeout_error() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let pods_path = "/api/v1/pods";
        let state = Arc::new(StdMutex::new(FakeApiState {
            resource_list_delay_ms: HashMap::from([(pods_path.to_string(), 400)]),
            ..Default::default()
        }));
        let server = start_fake_api(state.clone()).await;
        let dir = temp_dir("resource-list-timeout");
        let path = dir.path().join("config.yaml");
        std::fs::write(
            &path,
            kubeconfig_yaml(
                "ctx",
                &[("ctx", "cluster", &format!("http://{}", server.addr), None)],
                SECRET_TOKEN,
            ),
        )
        .unwrap();
        let (log, sink) = event_log();
        let mut config = test_config(vec![path]);
        config.request_timeout = Duration::from_millis(120);
        let manager = ClusterManager::new(config, sink);
        manager.connect_context("ctx").await.unwrap();

        log.wait_for_event(Duration::from_secs(2), |name, payload| {
            name == RESOURCE_CACHE_DELTA_EVENT
                && payload["kind"] == "pods"
                && payload["sync_state"] == "error"
        })
        .await;
        let error_event = log
            .snapshot()
            .into_iter()
            .find(|(name, payload)| {
                name == RESOURCE_CACHE_DELTA_EVENT
                    && payload["kind"] == "pods"
                    && payload["sync_state"] == "error"
            })
            .expect("pods timeout event");
        assert_eq!(error_event.1["error"]["code"], "operation_timeout");
        assert_eq!(
            error_event.1["error"]["message"],
            "The Kubernetes operation timed out."
        );
        assert_safe_json(&log);

        {
            let mut state = state.lock().unwrap();
            state.resource_list_delay_ms.clear();
            state.resource_lists.insert(
                pods_path.to_string(),
                vec![serde_json::json!({
                    "apiVersion": "v1",
                    "kind": "Pod",
                    "metadata": {
                        "name": "after-timeout",
                        "namespace": "team-a",
                        "uid": "after-timeout-uid"
                    },
                    "spec": {"containers": [{"name": "main"}]},
                    "status": {"phase": "Running", "containerStatuses": []}
                })],
            );
        }
        log.wait_for_event(Duration::from_secs(3), |name, payload| {
            name == RESOURCE_CACHE_DELTA_EVENT
                && payload["kind"] == "pods"
                && payload["sync_state"] == "synced"
                && payload["changes"]
                    .as_array()
                    .is_some_and(|changes| !changes.is_empty())
        })
        .await;
        let snapshot = manager
            .get_resource_snapshot(ResourceKind::Pods, Some("team-a"))
            .await
            .unwrap();
        assert_eq!(snapshot.sync_state, ResourceSyncState::Synced);
        assert!(snapshot.error.is_none());
        assert_eq!(snapshot.rows.len(), 1);
        assert_eq!(snapshot.rows[0].name, "after-timeout");
        assert_safe_json(&log);

        manager.disconnect_context().await;
        assert_eq!(manager.live_task_count(), 0);
    }

    #[tokio::test]
    async fn empty_resource_lists_emit_state_only_synced_batches() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let f = fixture().await;
        let (log, sink) = event_log();
        let manager = ClusterManager::new(test_config(vec![f.path.clone()]), sink);
        manager.connect_context("ctx-a").await.unwrap();

        log.wait_for_event(Duration::from_secs(2), |name, payload| {
            name == RESOURCE_CACHE_DELTA_EVENT
                && payload["kind"] == "cron_jobs"
                && payload["sync_state"] == "synced"
                && payload["changes"] == serde_json::json!([])
        })
        .await;
        let event = log
            .snapshot()
            .into_iter()
            .find(|(name, payload)| {
                name == RESOURCE_CACHE_DELTA_EVENT
                    && payload["kind"] == "cron_jobs"
                    && payload["sync_state"] == "synced"
                    && payload["changes"] == serde_json::json!([])
            })
            .expect("cronjobs synced state event");
        assert_eq!(event.1["namespace"], serde_json::Value::Null);
        assert!(event.1["error"].is_null());
        let snapshot = manager
            .get_resource_snapshot(ResourceKind::CronJobs, None)
            .await
            .unwrap();
        assert_eq!(snapshot.sync_state, ResourceSyncState::Synced);
        assert!(snapshot.error.is_none());
        assert!(snapshot.rows.is_empty());

        manager.disconnect_context().await;
        assert_eq!(manager.live_task_count(), 0);
    }

    #[tokio::test]
    async fn shutdown_is_clean_and_emits_disconnected() {
        let _serial = MANAGER_TEST_LOCK.lock().await;
        let f = fixture().await;
        let (log, sink) = event_log();
        let manager = ClusterManager::new(test_config(vec![f.path.clone()]), sink);
        manager.connect_context("ctx-a").await.unwrap();
        assert!(manager.live_task_count() >= 2);

        manager.shutdown().await;
        assert_eq!(manager.live_task_count(), 0);
        assert_eq!(
            manager.connection_status().await,
            ConnectionStatus::Disconnected
        );
        assert_eq!(log.statuses().last(), Some(&ConnectionStatus::Disconnected));
        assert_eq!(
            manager.list_namespaces().await.unwrap_err().code,
            ErrorCode::NotConnected
        );
        // Shutdown is idempotent and does not leave tasks behind.
        manager.shutdown().await;
        assert_eq!(manager.live_task_count(), 0);
        assert_eq!(
            manager.connect_context("ctx-a").await.unwrap_err().code,
            ErrorCode::Cancelled
        );
        assert_safe_json(&log);
    }
}
