use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::errors::AppError;

pub const CONTEXTS_UPDATED_EVENT: &str = "cluster:contexts-updated";
pub const CONNECTION_STATUS_EVENT: &str = "cluster:connection-status";
pub const RESOURCE_CACHE_DELTA_EVENT: &str = "resource-cache:delta";

/// Resource kinds supported by the shared Rust-owned cache.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    Pods,
    Deployments,
    StatefulSets,
    DaemonSets,
    ReplicaSets,
    Jobs,
    CronJobs,
    Services,
    Endpoints,
    EndpointSlices,
    Ingresses,
    ConfigMaps,
    Secrets,
    Namespaces,
    PersistentVolumeClaims,
    PersistentVolumes,
    StorageClasses,
    Events,
    Nodes,
}

/// Readiness of one catalog kind's initial list or latest relist.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ResourceSyncState {
    #[default]
    Pending,
    Syncing,
    Synced,
    Error,
}

/// Renderer-safe projection of one Kubernetes object.
///
/// Raw Kubernetes values, including Secret data and arbitrary event messages, are kept in
/// the Rust cache and never included in this IPC type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceRow {
    pub kind: ResourceKind,
    pub name: String,
    pub namespace: Option<String>,
    pub uid: String,
    pub status: Option<String>,
    pub age: Option<String>,
    pub metrics: BTreeMap<String, String>,
}

/// Immediate local snapshot for one kind and optional namespace filter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceSnapshot {
    pub context: String,
    pub generation: u64,
    pub kind: ResourceKind,
    pub namespace: Option<String>,
    pub sync_state: ResourceSyncState,
    /// Safe terminal list error for this kind, cleared after a successful list/reconcile.
    pub error: Option<AppError>,
    /// State revision used to discard any event that was already reflected in this snapshot.
    pub sequence: u64,
    pub rows: Vec<ResourceRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceDeltaOperation {
    Added,
    Modified,
    Deleted,
}

/// A safe row change. Deletes retain the last safe row so consumers can identify the object.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceDeltaChange {
    pub operation: ResourceDeltaOperation,
    pub row: ResourceRow,
}

/// Batched watch changes scoped to one context generation, kind, and namespace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceDeltaBatch {
    pub context: String,
    pub generation: u64,
    pub sequence: u64,
    pub kind: ResourceKind,
    pub namespace: Option<String>,
    pub sync_state: ResourceSyncState,
    pub error: Option<AppError>,
    /// Empty for state-only notices.
    pub changes: Vec<ResourceDeltaChange>,
}

/// Safe kubeconfig context metadata exposed to the renderer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextSummary {
    pub name: String,
    pub cluster: String,
    pub server: String,
    pub namespace: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextsPayload {
    pub contexts: Vec<ContextSummary>,
    pub current_context: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamespaceSummary {
    pub name: String,
    pub status: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamespacesPayload {
    pub context: String,
    pub namespace: String,
    pub namespaces: Vec<NamespaceSummary>,
}

/// Tagged connection lifecycle state. Contains no credentials or raw error text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ConnectionStatus {
    Disconnected,
    Connecting {
        context: String,
    },
    Connected {
        context: String,
        namespace: String,
    },
    Reconnecting {
        context: String,
        namespace: String,
        attempt: u32,
    },
    Error {
        context: Option<String>,
        error: AppError,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::ErrorCode;

    #[test]
    fn payloads_serialize_with_documented_fields_and_tags() {
        let contexts = ContextsPayload {
            contexts: vec![ContextSummary {
                name: "minikube".to_string(),
                cluster: "minikube".to_string(),
                server: "https://127.0.0.1:6443".to_string(),
                namespace: Some("default".to_string()),
                is_current: true,
            }],
            current_context: Some("minikube".to_string()),
        };
        let json = serde_json::to_value(&contexts).unwrap();
        assert_eq!(json["current_context"], "minikube");
        assert_eq!(json["contexts"][0]["name"], "minikube");
        assert_eq!(json["contexts"][0]["server"], "https://127.0.0.1:6443");
        assert_eq!(json["contexts"][0]["is_current"], true);
        let keys: Vec<_> = json["contexts"][0]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        assert_eq!(
            keys,
            vec!["cluster", "is_current", "name", "namespace", "server"]
        );

        let namespaces = NamespacesPayload {
            context: "minikube".to_string(),
            namespace: "default".to_string(),
            namespaces: vec![NamespaceSummary {
                name: "default".to_string(),
                status: Some("Active".to_string()),
            }],
        };
        let json = serde_json::to_value(&namespaces).unwrap();
        assert_eq!(json["context"], "minikube");
        assert_eq!(json["namespace"], "default");
        assert_eq!(json["namespaces"][0]["name"], "default");
        assert_eq!(json["namespaces"][0]["status"], "Active");

        assert_eq!(
            serde_json::to_value(ConnectionStatus::Disconnected).unwrap(),
            serde_json::json!({"state": "disconnected"})
        );
        assert_eq!(
            serde_json::to_value(ConnectionStatus::Connecting {
                context: "ctx".to_string()
            })
            .unwrap(),
            serde_json::json!({"state": "connecting", "context": "ctx"})
        );
        assert_eq!(
            serde_json::to_value(ConnectionStatus::Connected {
                context: "ctx".to_string(),
                namespace: "default".to_string()
            })
            .unwrap(),
            serde_json::json!({"state": "connected", "context": "ctx", "namespace": "default"})
        );
        assert_eq!(
            serde_json::to_value(ConnectionStatus::Reconnecting {
                context: "ctx".to_string(),
                namespace: "default".to_string(),
                attempt: 2
            })
            .unwrap(),
            serde_json::json!({
                "state": "reconnecting",
                "context": "ctx",
                "namespace": "default",
                "attempt": 2
            })
        );
        let error = ErrorCode::RbacForbidden.into();
        let json = serde_json::to_value(ConnectionStatus::Error {
            context: Some("ctx".to_string()),
            error,
        })
        .unwrap();
        assert_eq!(json["state"], "error");
        assert_eq!(json["context"], "ctx");
        assert_eq!(json["error"]["code"], "rbac_forbidden");
        assert_eq!(json["error"]["message"], ErrorCode::RbacForbidden.message());
    }

    #[test]
    fn resource_snapshot_and_state_only_batch_serialize_contract_fields() {
        let snapshot = ResourceSnapshot {
            context: "ctx".to_string(),
            generation: 3,
            kind: ResourceKind::Pods,
            namespace: None,
            sync_state: ResourceSyncState::Error,
            error: Some(ErrorCode::RbacForbidden.into()),
            sequence: 9,
            rows: Vec::new(),
        };
        let json = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(json["sync_state"], "error");
        assert_eq!(json["error"]["code"], "rbac_forbidden");
        assert_eq!(json["error"]["message"], ErrorCode::RbacForbidden.message());
        assert_eq!(json["sequence"], 9);
        assert_eq!(json["rows"], serde_json::json!([]));

        let synced = ResourceSnapshot {
            sync_state: ResourceSyncState::Synced,
            error: None,
            ..snapshot.clone()
        };
        let json = serde_json::to_value(&synced).unwrap();
        assert_eq!(json["sync_state"], "synced");
        assert!(json["error"].is_null());

        let batch = ResourceDeltaBatch {
            context: "ctx".to_string(),
            generation: 3,
            sequence: 10,
            kind: ResourceKind::CronJobs,
            namespace: None,
            sync_state: ResourceSyncState::Error,
            error: Some(ErrorCode::OperationTimeout.into()),
            changes: Vec::new(),
        };
        let json = serde_json::to_value(&batch).unwrap();
        assert_eq!(json["sync_state"], "error");
        assert_eq!(json["error"]["code"], "operation_timeout");
        assert_eq!(json["changes"], serde_json::json!([]));
        assert!(json["namespace"].is_null());
    }
}
