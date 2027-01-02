use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Duration;

use kube::api::ApiResource;
use serde_json::Value;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tokio::sync::{broadcast, RwLock};

use crate::errors::AppError;
use crate::types::{
    ResourceDeltaBatch, ResourceDeltaChange, ResourceDeltaOperation, ResourceKind, ResourceRow,
    ResourceSnapshot, ResourceSyncState,
};

pub const RESOURCE_DELTA_BATCH_WINDOW: Duration = Duration::from_millis(100);
const SUBSCRIBER_BUFFER: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CatalogEntry {
    pub kind: ResourceKind,
    pub kind_name: &'static str,
    pub group: &'static str,
    pub version: &'static str,
    pub plural: &'static str,
    pub kubectl_resource: &'static str,
    pub namespaced: bool,
}

impl CatalogEntry {
    pub fn api_resource(self) -> ApiResource {
        ApiResource {
            group: self.group.to_string(),
            version: self.version.to_string(),
            api_version: if self.group.is_empty() {
                self.version.to_string()
            } else {
                format!("{}/{}", self.group, self.version)
            },
            kind: self.kind_name.to_string(),
            plural: self.plural.to_string(),
        }
    }
}

pub const RESOURCE_CATALOG: [CatalogEntry; 19] = [
    CatalogEntry {
        kind: ResourceKind::Pods,
        kind_name: "Pod",
        group: "",
        version: "v1",
        plural: "pods",
        kubectl_resource: "pods",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Deployments,
        kind_name: "Deployment",
        group: "apps",
        version: "v1",
        plural: "deployments",
        kubectl_resource: "deployments",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::StatefulSets,
        kind_name: "StatefulSet",
        group: "apps",
        version: "v1",
        plural: "statefulsets",
        kubectl_resource: "statefulsets",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::DaemonSets,
        kind_name: "DaemonSet",
        group: "apps",
        version: "v1",
        plural: "daemonsets",
        kubectl_resource: "daemonsets",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::ReplicaSets,
        kind_name: "ReplicaSet",
        group: "apps",
        version: "v1",
        plural: "replicasets",
        kubectl_resource: "replicasets",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Jobs,
        kind_name: "Job",
        group: "batch",
        version: "v1",
        plural: "jobs",
        kubectl_resource: "jobs",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::CronJobs,
        kind_name: "CronJob",
        group: "batch",
        version: "v1",
        plural: "cronjobs",
        kubectl_resource: "cronjobs",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Services,
        kind_name: "Service",
        group: "",
        version: "v1",
        plural: "services",
        kubectl_resource: "services",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Endpoints,
        kind_name: "Endpoints",
        group: "",
        version: "v1",
        plural: "endpoints",
        kubectl_resource: "endpoints",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::EndpointSlices,
        kind_name: "EndpointSlice",
        group: "discovery.k8s.io",
        version: "v1",
        plural: "endpointslices",
        kubectl_resource: "endpointslices",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Ingresses,
        kind_name: "Ingress",
        group: "networking.k8s.io",
        version: "v1",
        plural: "ingresses",
        kubectl_resource: "ingresses",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::ConfigMaps,
        kind_name: "ConfigMap",
        group: "",
        version: "v1",
        plural: "configmaps",
        kubectl_resource: "configmaps",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Secrets,
        kind_name: "Secret",
        group: "",
        version: "v1",
        plural: "secrets",
        kubectl_resource: "secrets",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Namespaces,
        kind_name: "Namespace",
        group: "",
        version: "v1",
        plural: "namespaces",
        kubectl_resource: "namespaces",
        namespaced: false,
    },
    CatalogEntry {
        kind: ResourceKind::PersistentVolumeClaims,
        kind_name: "PersistentVolumeClaim",
        group: "",
        version: "v1",
        plural: "persistentvolumeclaims",
        kubectl_resource: "persistentvolumeclaims",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::PersistentVolumes,
        kind_name: "PersistentVolume",
        group: "",
        version: "v1",
        plural: "persistentvolumes",
        kubectl_resource: "persistentvolumes",
        namespaced: false,
    },
    CatalogEntry {
        kind: ResourceKind::StorageClasses,
        kind_name: "StorageClass",
        group: "storage.k8s.io",
        version: "v1",
        plural: "storageclasses",
        kubectl_resource: "storageclasses",
        namespaced: false,
    },
    CatalogEntry {
        kind: ResourceKind::Events,
        kind_name: "Event",
        group: "events.k8s.io",
        version: "v1",
        plural: "events",
        kubectl_resource: "events",
        namespaced: true,
    },
    CatalogEntry {
        kind: ResourceKind::Nodes,
        kind_name: "Node",
        group: "",
        version: "v1",
        plural: "nodes",
        kubectl_resource: "nodes",
        namespaced: false,
    },
];

pub fn resource_catalog() -> &'static [CatalogEntry] {
    &RESOURCE_CATALOG
}

pub fn catalog_entry(kind: ResourceKind) -> &'static CatalogEntry {
    RESOURCE_CATALOG
        .iter()
        .find(|entry| entry.kind == kind)
        .expect("every ResourceKind has a catalog entry")
}

#[derive(Debug, Clone)]
struct CachedObject {
    // Kept only in Rust for future in-process use; renderer payloads use `row` exclusively.
    _raw: Value,
    row: ResourceRow,
}

#[derive(Debug, Default)]
struct KindCache {
    sync_state: ResourceSyncState,
    error: Option<AppError>,
    objects: HashMap<String, CachedObject>,
}

#[derive(Debug)]
struct PendingStateNotice {
    generation: u64,
    cache_epoch: u64,
    revision: u64,
    kind: ResourceKind,
    sync_state: ResourceSyncState,
    error: Option<AppError>,
}

struct StoreState {
    generation: u64,
    cache_epoch: u64,
    context: Option<String>,
    sequence: u64,
    kinds: HashMap<ResourceKind, KindCache>,
    pending_notices: Vec<PendingStateNotice>,
}

impl StoreState {
    fn empty_kinds() -> HashMap<ResourceKind, KindCache> {
        RESOURCE_CATALOG
            .iter()
            .map(|entry| (entry.kind, KindCache::default()))
            .collect()
    }
}

/// Shared cache state. Raw object values are private and are never serialized to IPC.
pub struct ResourceStore {
    state: RwLock<StoreState>,
    subscribers: broadcast::Sender<ResourceDeltaBatch>,
}

impl Default for ResourceStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ResourceStore {
    pub fn new() -> Self {
        let (subscribers, _) = broadcast::channel(SUBSCRIBER_BUFFER);
        Self {
            state: RwLock::new(StoreState {
                generation: 0,
                cache_epoch: 0,
                context: None,
                sequence: 0,
                kinds: StoreState::empty_kinds(),
                pending_notices: Vec::new(),
            }),
            subscribers,
        }
    }

    pub(crate) async fn begin_generation(&self, generation: u64, context: String) {
        let mut state = self.state.write().await;
        state.generation = generation;
        state.cache_epoch = 0;
        state.context = Some(context);
        state.sequence = 0;
        state.kinds = StoreState::empty_kinds();
        state.pending_notices.clear();
    }

    pub(crate) async fn clear_generation(&self, generation: u64) {
        let mut state = self.state.write().await;
        state.generation = generation;
        state.cache_epoch = state.cache_epoch.wrapping_add(1);
        state.context = None;
        state.sequence = 0;
        state.kinds = StoreState::empty_kinds();
        state.pending_notices.clear();
    }

    pub(crate) async fn begin_cache_epoch(&self, generation: u64, cache_epoch: u64) -> bool {
        let mut state = self.state.write().await;
        if state.generation != generation || state.context.is_none() {
            return false;
        }
        state.cache_epoch = cache_epoch;
        state.pending_notices.clear();
        let transitions: Vec<ResourceKind> = state
            .kinds
            .iter()
            .filter(|(_, cache)| cache.sync_state == ResourceSyncState::Synced)
            .map(|(kind, _)| *kind)
            .collect();
        for kind in transitions {
            state.sequence = state.sequence.wrapping_add(1);
            let revision = state.sequence;
            if let Some(cache) = state.kinds.get_mut(&kind) {
                cache.sync_state = ResourceSyncState::Syncing;
                cache.error = None;
            }
            state.pending_notices.push(PendingStateNotice {
                generation,
                cache_epoch,
                revision,
                kind,
                sync_state: ResourceSyncState::Syncing,
                error: None,
            });
        }
        true
    }

    pub(crate) async fn set_sync_state(
        &self,
        generation: u64,
        cache_epoch: u64,
        kind: ResourceKind,
        sync_state: ResourceSyncState,
    ) -> bool {
        let mut state = self.state.write().await;
        if state.generation != generation || state.cache_epoch != cache_epoch {
            return false;
        }
        if sync_state == ResourceSyncState::Error {
            return false;
        }
        let (previous_state, previous_error) = state
            .kinds
            .get(&kind)
            .map(|cache| (cache.sync_state, cache.error.is_some()))
            .unwrap_or_default();
        if sync_state == ResourceSyncState::Syncing && previous_state == ResourceSyncState::Error {
            return true;
        }
        if previous_state == sync_state && !previous_error {
            return true;
        }
        state.sequence = state.sequence.wrapping_add(1);
        let revision = state.sequence;
        let cache = state.kinds.entry(kind).or_default();
        cache.sync_state = sync_state;
        cache.error = None;
        state.pending_notices.push(PendingStateNotice {
            generation,
            cache_epoch,
            revision,
            kind,
            sync_state,
            error: None,
        });
        true
    }

    pub(crate) async fn set_sync_error(
        &self,
        generation: u64,
        cache_epoch: u64,
        kind: ResourceKind,
        error: AppError,
    ) -> bool {
        let mut state = self.state.write().await;
        if state.generation != generation || state.cache_epoch != cache_epoch {
            return false;
        }
        let previous = state
            .kinds
            .get(&kind)
            .map(|cache| (cache.sync_state, cache.error.clone()));
        if let Some((ResourceSyncState::Error, Some(previous_error))) = previous {
            if previous_error == error {
                return true;
            }
        }
        state.sequence = state.sequence.wrapping_add(1);
        let revision = state.sequence;
        let cache = state.kinds.entry(kind).or_default();
        cache.sync_state = ResourceSyncState::Error;
        cache.error = Some(error.clone());
        state.pending_notices.push(PendingStateNotice {
            generation,
            cache_epoch,
            revision,
            kind,
            sync_state: ResourceSyncState::Error,
            error: Some(error),
        });
        true
    }

    /// Replace the cache with one authoritative list and emit only visible row changes.
    pub(crate) async fn reconcile_list(
        &self,
        generation: u64,
        cache_epoch: u64,
        kind: ResourceKind,
        raw_objects: Vec<Value>,
    ) -> Vec<PendingDelta> {
        let mut incoming = HashMap::with_capacity(raw_objects.len());
        for raw in raw_objects {
            if let Some(row) = project_resource_row(kind, &raw) {
                incoming.insert(object_key(&row), CachedObject { _raw: raw, row });
            }
        }

        let mut state = self.state.write().await;
        if state.generation != generation || state.cache_epoch != cache_epoch {
            return Vec::new();
        }

        let mut cache = state.kinds.remove(&kind).unwrap_or_default();
        let mut previous = std::mem::take(&mut cache.objects);
        let mut deltas = Vec::new();

        for (key, object) in incoming {
            let operation = match previous.remove(&key) {
                None => Some(ResourceDeltaOperation::Added),
                Some(old) if old.row != object.row => Some(ResourceDeltaOperation::Modified),
                Some(_) => None,
            };
            cache.objects.insert(key, object.clone());
            if let Some(operation) = operation {
                state.sequence = state.sequence.wrapping_add(1);
                deltas.push(PendingDelta {
                    generation,
                    cache_epoch,
                    revision: state.sequence,
                    kind,
                    operation,
                    row: object.row,
                });
            }
        }

        for (_, object) in previous {
            state.sequence = state.sequence.wrapping_add(1);
            deltas.push(PendingDelta {
                generation,
                cache_epoch,
                revision: state.sequence,
                kind,
                operation: ResourceDeltaOperation::Deleted,
                row: object.row,
            });
        }

        let transitioned = cache.sync_state != ResourceSyncState::Synced || cache.error.is_some();
        cache.sync_state = ResourceSyncState::Synced;
        cache.error = None;
        state.kinds.insert(kind, cache);
        if deltas.is_empty() && transitioned {
            state.sequence = state.sequence.wrapping_add(1);
            let revision = state.sequence;
            state.pending_notices.push(PendingStateNotice {
                generation,
                cache_epoch,
                revision,
                kind,
                sync_state: ResourceSyncState::Synced,
                error: None,
            });
        }
        deltas
    }

    pub(crate) async fn apply_watch_object(
        &self,
        generation: u64,
        cache_epoch: u64,
        kind: ResourceKind,
        operation: ResourceDeltaOperation,
        raw: Value,
    ) -> Option<PendingDelta> {
        let row = project_resource_row(kind, &raw)?;
        let key = object_key(&row);
        let mut state = self.state.write().await;
        if state.generation != generation || state.cache_epoch != cache_epoch {
            return None;
        }

        let mut cache = state.kinds.remove(&kind).unwrap_or_default();
        let (operation, row) = match operation {
            ResourceDeltaOperation::Deleted => {
                let old = cache.objects.remove(&key)?;
                (ResourceDeltaOperation::Deleted, old.row)
            }
            ResourceDeltaOperation::Added | ResourceDeltaOperation::Modified => {
                let previous = cache.objects.insert(
                    key,
                    CachedObject {
                        _raw: raw.clone(),
                        row: row.clone(),
                    },
                );
                match previous {
                    None => (ResourceDeltaOperation::Added, row),
                    Some(old) if old.row != row => (ResourceDeltaOperation::Modified, row),
                    Some(_) => {
                        state.kinds.insert(kind, cache);
                        return None;
                    }
                }
            }
        };

        state.sequence = state.sequence.wrapping_add(1);
        let delta = PendingDelta {
            generation,
            cache_epoch,
            revision: state.sequence,
            kind,
            operation,
            row,
        };
        state.kinds.insert(kind, cache);
        Some(delta)
    }

    pub async fn snapshot(
        &self,
        generation: u64,
        kind: ResourceKind,
        namespace: Option<String>,
    ) -> Option<ResourceSnapshot> {
        let state = self.state.read().await;
        if state.generation != generation {
            return None;
        }
        let context = state.context.clone()?;
        let cache = state.kinds.get(&kind)?;
        let entry = catalog_entry(kind);
        let mut rows: Vec<ResourceRow> = cache
            .objects
            .values()
            .filter(|object| {
                !entry.namespaced
                    || namespace
                        .as_deref()
                        .is_none_or(|requested| object.row.namespace.as_deref() == Some(requested))
            })
            .map(|object| object.row.clone())
            .collect();
        rows.sort_by(|left, right| {
            left.namespace
                .cmp(&right.namespace)
                .then_with(|| left.name.cmp(&right.name))
                .then_with(|| left.uid.cmp(&right.uid))
        });
        Some(ResourceSnapshot {
            context,
            generation,
            kind,
            namespace,
            sync_state: cache.sync_state,
            error: cache.error.clone(),
            sequence: state.sequence,
            rows,
        })
    }

    /// Register the update receiver before reading the snapshot so changes cannot be missed.
    /// Consumers discard any received batch whose sequence is already in the snapshot.
    pub async fn snapshot_and_subscribe(
        &self,
        generation: u64,
        kind: ResourceKind,
        namespace: Option<String>,
    ) -> Option<(ResourceSnapshot, broadcast::Receiver<ResourceDeltaBatch>)> {
        let receiver = self.subscribers.subscribe();
        let snapshot = self.snapshot(generation, kind, namespace).await?;
        Some((snapshot, receiver))
    }

    pub(crate) async fn publish_batches(
        &self,
        deltas: Vec<PendingDelta>,
    ) -> Vec<ResourceDeltaBatch> {
        let mut state = self.state.write().await;
        let Some(context) = state.context.clone() else {
            return Vec::new();
        };
        let generation = state.generation;
        let cache_epoch = state.cache_epoch;
        let notices: Vec<PendingStateNotice> = state
            .pending_notices
            .drain(..)
            .filter(|notice| notice.generation == generation && notice.cache_epoch == cache_epoch)
            .collect();
        let mut grouped: BTreeMap<(ResourceKind, Option<String>), Vec<PendingDelta>> =
            BTreeMap::new();
        for delta in deltas {
            if delta.generation == generation && delta.cache_epoch == cache_epoch {
                grouped
                    .entry((delta.kind, delta.row.namespace.clone()))
                    .or_default()
                    .push(delta);
            }
        }

        let mut batches: Vec<ResourceDeltaBatch> = grouped
            .into_iter()
            .map(|((kind, namespace), mut changes)| {
                changes.sort_by(|left, right| {
                    left.row
                        .name
                        .cmp(&right.row.name)
                        .then_with(|| left.row.uid.cmp(&right.row.uid))
                });
                let sequence = changes
                    .iter()
                    .map(|change| change.revision)
                    .max()
                    .unwrap_or(state.sequence);
                let (sync_state, error) = state
                    .kinds
                    .get(&kind)
                    .map(|cache| (cache.sync_state, cache.error.clone()))
                    .unwrap_or_default();
                ResourceDeltaBatch {
                    context: context.clone(),
                    generation,
                    sequence,
                    kind,
                    namespace,
                    sync_state,
                    error,
                    changes: changes
                        .into_iter()
                        .map(|change| ResourceDeltaChange {
                            operation: change.operation,
                            row: change.row,
                        })
                        .collect(),
                }
            })
            .collect();
        batches.extend(notices.into_iter().map(|notice| ResourceDeltaBatch {
            context: context.clone(),
            generation: notice.generation,
            sequence: notice.revision,
            kind: notice.kind,
            namespace: None,
            sync_state: notice.sync_state,
            error: notice.error,
            changes: Vec::new(),
        }));
        batches.sort_by_key(|batch| batch.sequence);
        drop(state);

        for batch in &batches {
            let _ = self.subscribers.send(batch.clone());
        }
        batches
    }

    #[cfg(test)]
    pub(crate) async fn cache_count(&self, generation: u64, kind: ResourceKind) -> Option<usize> {
        let state = self.state.read().await;
        if state.generation != generation || state.context.is_none() {
            return None;
        }
        state.kinds.get(&kind).map(|cache| cache.objects.len())
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PendingDelta {
    pub generation: u64,
    pub cache_epoch: u64,
    pub revision: u64,
    pub kind: ResourceKind,
    pub operation: ResourceDeltaOperation,
    pub row: ResourceRow,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DeltaKey {
    kind: ResourceKind,
    namespace: Option<String>,
    uid: String,
}

#[derive(Default)]
pub(crate) struct DeltaBatchBuffer {
    changes: HashMap<DeltaKey, PendingDelta>,
}

impl DeltaBatchBuffer {
    pub fn push(&mut self, next: PendingDelta) {
        let key = DeltaKey {
            kind: next.kind,
            namespace: next.row.namespace.clone(),
            uid: next.row.uid.clone(),
        };
        let Some(previous) = self.changes.remove(&key) else {
            self.changes.insert(key, next);
            return;
        };
        let operation = match (previous.operation, next.operation) {
            (ResourceDeltaOperation::Added, ResourceDeltaOperation::Deleted) => return,
            (ResourceDeltaOperation::Added, _) => ResourceDeltaOperation::Added,
            (ResourceDeltaOperation::Deleted, ResourceDeltaOperation::Added) => {
                ResourceDeltaOperation::Modified
            }
            (_, operation) => operation,
        };
        self.changes.insert(
            key,
            PendingDelta {
                operation,
                revision: previous.revision.max(next.revision),
                ..next
            },
        );
    }

    pub fn drain(&mut self) -> Vec<PendingDelta> {
        self.changes.drain().map(|(_, delta)| delta).collect()
    }

    pub fn clear(&mut self) {
        self.changes.clear();
    }
}

pub fn project_resource_row(kind: ResourceKind, raw: &Value) -> Option<ResourceRow> {
    let name = text(raw, &["metadata", "name"])?;
    let namespace = text(raw, &["metadata", "namespace"]);
    let uid = text(raw, &["metadata", "uid"]).unwrap_or_default();
    let age = format_age(text(raw, &["metadata", "creationTimestamp"]).as_deref());
    let mut metrics = BTreeMap::new();
    let status = match kind {
        ResourceKind::Pods => {
            let total = array_len(raw, &["spec", "containers"]);
            let ready = array_count(raw, &["status", "containerStatuses"], |container| {
                container.get("ready").and_then(Value::as_bool) == Some(true)
            });
            put(&mut metrics, "containers_ready", format!("{ready}/{total}"));
            put(
                &mut metrics,
                "restart_count",
                array(raw, &["status", "containerStatuses"])
                    .map(|items| {
                        items
                            .iter()
                            .map(|item| number(item, &["restartCount"]))
                            .sum::<u64>()
                            .to_string()
                    })
                    .unwrap_or_else(|| "0".to_string()),
            );
            put_opt(&mut metrics, "node", text(raw, &["spec", "nodeName"]));
            put_opt(&mut metrics, "pod_ip", text(raw, &["status", "podIP"]));
            text(raw, &["status", "phase"])
        }
        ResourceKind::Deployments | ResourceKind::StatefulSets | ResourceKind::ReplicaSets => {
            let desired = value_at(raw, &["spec", "replicas"])
                .and_then(Value::as_u64)
                .unwrap_or(1);
            let ready = number(raw, &["status", "readyReplicas"]);
            let available = number(raw, &["status", "availableReplicas"]);
            let updated = number(raw, &["status", "updatedReplicas"]);
            put(&mut metrics, "desired", desired.to_string());
            put(&mut metrics, "ready", ready.to_string());
            put(&mut metrics, "available", available.to_string());
            put(&mut metrics, "updated", updated.to_string());
            Some(format!("{ready}/{desired} ready"))
        }
        ResourceKind::DaemonSets => {
            let desired = number(raw, &["status", "desiredNumberScheduled"]);
            let ready = number(raw, &["status", "numberReady"]);
            let available = number(raw, &["status", "numberAvailable"]);
            let updated = number(raw, &["status", "updatedNumberScheduled"]);
            put(&mut metrics, "desired", desired.to_string());
            put(&mut metrics, "ready", ready.to_string());
            put(&mut metrics, "available", available.to_string());
            put(&mut metrics, "updated", updated.to_string());
            Some(format!("{ready}/{desired} ready"))
        }
        ResourceKind::Jobs => {
            let active = number(raw, &["status", "active"]);
            let succeeded = number(raw, &["status", "succeeded"]);
            let failed = number(raw, &["status", "failed"]);
            put(&mut metrics, "active", active.to_string());
            put(&mut metrics, "succeeded", succeeded.to_string());
            put(&mut metrics, "failed", failed.to_string());
            put_opt(
                &mut metrics,
                "completions",
                text(raw, &["spec", "completions"]),
            );
            if condition_true(raw, "Complete") {
                Some("Complete".to_string())
            } else if condition_true(raw, "Failed") || failed > 0 {
                Some("Failed".to_string())
            } else if active > 0 {
                Some("Running".to_string())
            } else {
                Some("Pending".to_string())
            }
        }
        ResourceKind::CronJobs => {
            let active = array_len(raw, &["status", "active"]);
            put_opt(&mut metrics, "schedule", text(raw, &["spec", "schedule"]));
            put_opt(&mut metrics, "suspend", text(raw, &["spec", "suspend"]));
            put_opt(
                &mut metrics,
                "last_schedule",
                text(raw, &["status", "lastScheduleTime"]),
            );
            put(&mut metrics, "active", active.to_string());
            if bool_value(raw, &["spec", "suspend"]) == Some(true) {
                Some("Suspended".to_string())
            } else if active > 0 {
                Some("Running".to_string())
            } else {
                Some("Scheduled".to_string())
            }
        }
        ResourceKind::Services => {
            let service_type = text(raw, &["spec", "type"]);
            put_opt(&mut metrics, "type", service_type.clone());
            put_opt(
                &mut metrics,
                "cluster_ip",
                text(raw, &["spec", "clusterIP"]),
            );
            put(
                &mut metrics,
                "port_count",
                array_len(raw, &["spec", "ports"]).to_string(),
            );
            service_type
        }
        ResourceKind::Endpoints => {
            let ready = endpoint_address_count(raw, "addresses");
            let not_ready = endpoint_address_count(raw, "notReadyAddresses");
            put(&mut metrics, "ready_addresses", ready.to_string());
            put(&mut metrics, "not_ready_addresses", not_ready.to_string());
            put(
                &mut metrics,
                "port_count",
                endpoint_port_count(raw).to_string(),
            );
            Some(if ready > 0 {
                "Ready".to_string()
            } else {
                "No endpoints".to_string()
            })
        }
        ResourceKind::EndpointSlices => {
            let endpoints = array(raw, &["endpoints"]);
            let endpoint_count = endpoints.map_or(0, Vec::len);
            let ready_count = endpoints.map_or(0, |items| {
                items
                    .iter()
                    .filter(|item| bool_value(item, &["conditions", "ready"]) != Some(false))
                    .count()
            });
            let address_count = endpoints.map_or(0, |items| {
                items
                    .iter()
                    .map(|item| array_len(item, &["addresses"]))
                    .sum::<usize>()
            });
            put(&mut metrics, "ready_endpoints", ready_count.to_string());
            put(&mut metrics, "endpoint_count", endpoint_count.to_string());
            put(&mut metrics, "address_count", address_count.to_string());
            put(
                &mut metrics,
                "port_count",
                array_len(raw, &["ports"]).to_string(),
            );
            Some(if ready_count > 0 {
                "Ready".to_string()
            } else {
                "No endpoints".to_string()
            })
        }
        ResourceKind::Ingresses => {
            put_opt(
                &mut metrics,
                "class",
                text(raw, &["spec", "ingressClassName"]),
            );
            put(
                &mut metrics,
                "host_count",
                array(raw, &["spec", "rules"])
                    .map(|rules| {
                        rules
                            .iter()
                            .filter(|rule| rule.get("host").and_then(Value::as_str).is_some())
                            .count()
                            .to_string()
                    })
                    .unwrap_or_else(|| "0".to_string()),
            );
            let address_count = array_len(raw, &["status", "loadBalancer", "ingress"]);
            put(&mut metrics, "address_count", address_count.to_string());
            Some(if address_count > 0 {
                "Assigned".to_string()
            } else {
                "Pending".to_string()
            })
        }
        ResourceKind::ConfigMaps => {
            let key_count = object_len(raw, &["data"]) + object_len(raw, &["binaryData"]);
            put(&mut metrics, "key_count", key_count.to_string());
            Some("Available".to_string())
        }
        ResourceKind::Secrets => {
            let key_count = object_len(raw, &["data"]) + object_len(raw, &["stringData"]);
            put(&mut metrics, "key_count", key_count.to_string());
            text(raw, &["type"]).or_else(|| Some("Opaque".to_string()))
        }
        ResourceKind::Namespaces => text(raw, &["status", "phase"]),
        ResourceKind::PersistentVolumeClaims => {
            let phase = text(raw, &["status", "phase"]);
            put_opt(
                &mut metrics,
                "storage",
                text(raw, &["status", "capacity", "storage"])
                    .or_else(|| text(raw, &["spec", "resources", "requests", "storage"])),
            );
            put_opt(&mut metrics, "volume", text(raw, &["spec", "volumeName"]));
            put_opt(
                &mut metrics,
                "storage_class",
                text(raw, &["spec", "storageClassName"]),
            );
            phase
        }
        ResourceKind::PersistentVolumes => {
            let phase = text(raw, &["status", "phase"]);
            put_opt(
                &mut metrics,
                "storage",
                text(raw, &["spec", "capacity", "storage"]),
            );
            put_opt(
                &mut metrics,
                "claim",
                text(raw, &["spec", "claimRef", "name"]),
            );
            put_opt(
                &mut metrics,
                "storage_class",
                text(raw, &["spec", "storageClassName"]),
            );
            phase
        }
        ResourceKind::StorageClasses => {
            put_opt(&mut metrics, "provisioner", text(raw, &["provisioner"]));
            put_opt(
                &mut metrics,
                "reclaim_policy",
                text(raw, &["reclaimPolicy"]),
            );
            put_opt(
                &mut metrics,
                "volume_binding_mode",
                text(raw, &["volumeBindingMode"]),
            );
            Some("Available".to_string())
        }
        ResourceKind::Events => {
            let reason = text(raw, &["reason"]);
            let object_kind = text(raw, &["regarding", "kind"])
                .or_else(|| text(raw, &["involvedObject", "kind"]));
            let object_name = text(raw, &["regarding", "name"])
                .or_else(|| text(raw, &["involvedObject", "name"]));
            put_opt(&mut metrics, "reason", reason);
            put_opt(&mut metrics, "object_kind", object_kind);
            put_opt(&mut metrics, "object_name", object_name);
            put(
                &mut metrics,
                "count",
                text(raw, &["series", "count"])
                    .or_else(|| text(raw, &["count"]))
                    .unwrap_or_else(|| "1".to_string()),
            );
            text(raw, &["type"])
        }
        ResourceKind::Nodes => {
            let ready = condition_status(raw, "Ready") == Some("True");
            let roles = node_roles(raw);
            put(&mut metrics, "roles", roles);
            put_opt(
                &mut metrics,
                "kubelet_version",
                text(raw, &["status", "nodeInfo", "kubeletVersion"]),
            );
            put_opt(
                &mut metrics,
                "cpu",
                text(raw, &["status", "capacity", "cpu"]),
            );
            put_opt(
                &mut metrics,
                "memory",
                text(raw, &["status", "capacity", "memory"]),
            );
            Some(if ready {
                "Ready".to_string()
            } else {
                "NotReady".to_string()
            })
        }
    };

    Some(ResourceRow {
        kind,
        name,
        namespace,
        uid,
        status,
        age,
        metrics,
    })
}

fn object_key(row: &ResourceRow) -> String {
    if row.uid.is_empty() {
        format!(
            "{}/{}",
            row.namespace.as_deref().unwrap_or_default(),
            row.name
        )
    } else {
        row.uid.clone()
    }
}

fn value_at<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    path.iter()
        .try_fold(value, |current, key| current.get(*key))
}

fn text(value: &Value, path: &[&str]) -> Option<String> {
    let value = value_at(value, path)?;
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        Value::Bool(value) => Some(value.to_string()),
        _ => None,
    }
}

fn bool_value(value: &Value, path: &[&str]) -> Option<bool> {
    value_at(value, path).and_then(Value::as_bool)
}

fn number(value: &Value, path: &[&str]) -> u64 {
    value_at(value, path)
        .and_then(Value::as_u64)
        .unwrap_or_default()
}

fn array<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Vec<Value>> {
    value_at(value, path).and_then(Value::as_array)
}

fn array_len(value: &Value, path: &[&str]) -> usize {
    array(value, path).map_or(0, Vec::len)
}

fn array_count<F>(value: &Value, path: &[&str], predicate: F) -> usize
where
    F: Fn(&Value) -> bool,
{
    array(value, path).map_or(0, |items| {
        items.iter().filter(|item| predicate(item)).count()
    })
}

fn object_len(value: &Value, path: &[&str]) -> usize {
    value_at(value, path)
        .and_then(Value::as_object)
        .map_or(0, serde_json::Map::len)
}

fn condition_status<'a>(value: &'a Value, condition_type: &str) -> Option<&'a str> {
    array(value, &["status", "conditions"])?
        .iter()
        .find_map(|condition| {
            (condition.get("type").and_then(Value::as_str) == Some(condition_type))
                .then(|| condition.get("status").and_then(Value::as_str))
                .flatten()
        })
}

fn condition_true(value: &Value, condition_type: &str) -> bool {
    condition_status(value, condition_type) == Some("True")
}

fn endpoint_address_count(value: &Value, field: &str) -> usize {
    array(value, &["subsets"]).map_or(0, |subsets| {
        subsets
            .iter()
            .map(|subset| array_len(subset, &[field]))
            .sum()
    })
}

fn endpoint_port_count(value: &Value) -> usize {
    array(value, &["subsets"]).map_or(0, |subsets| {
        subsets
            .iter()
            .map(|subset| array_len(subset, &["ports"]))
            .sum()
    })
}

fn node_roles(value: &Value) -> String {
    let roles: BTreeSet<String> = value_at(value, &["metadata", "labels"])
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|labels| labels.keys())
        .filter_map(|key| {
            key.strip_prefix("node-role.kubernetes.io/")
                .map(str::to_string)
        })
        .collect();
    if roles.is_empty() {
        "worker".to_string()
    } else {
        roles.into_iter().collect::<Vec<_>>().join(",")
    }
}

fn format_age(timestamp: Option<&str>) -> Option<String> {
    let timestamp = OffsetDateTime::parse(timestamp?, &Rfc3339).ok()?;
    let seconds = (OffsetDateTime::now_utc() - timestamp)
        .whole_seconds()
        .max(0) as u64;
    Some(if seconds < 60 {
        format!("{seconds}s")
    } else if seconds < 3_600 {
        format!("{}m", seconds / 60)
    } else if seconds < 86_400 {
        format!("{}h", seconds / 3_600)
    } else {
        format!("{}d", seconds / 86_400)
    })
}

fn put(metrics: &mut BTreeMap<String, String>, key: &str, value: String) {
    metrics.insert(key.to_string(), value);
}

fn put_opt(metrics: &mut BTreeMap<String, String>, key: &str, value: Option<String>) {
    if let Some(value) = value {
        put(metrics, key, value);
    }
}

#[cfg(test)]
#[path = "resource_store_tests.rs"]
mod tests;
