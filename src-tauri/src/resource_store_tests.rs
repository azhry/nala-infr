use super::*;
use crate::errors::ErrorCode;
use crate::types::ResourceDeltaOperation;
use sysinfo::{Pid, ProcessesToUpdate, System};

const GENERATION: u64 = 7;

fn pod(name: &str, namespace: &str, uid: &str, phase: &str) -> Value {
    serde_json::json!({
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {
            "name": name,
            "namespace": namespace,
            "uid": uid,
            "creationTimestamp": "2025-01-01T00:00:00Z"
        },
        "spec": {"containers": [{"name": "main"}]},
        "status": {"phase": phase, "containerStatuses": []}
    })
}

async fn started_store() -> ResourceStore {
    let store = ResourceStore::new();
    store
        .begin_generation(GENERATION, "test-context".to_string())
        .await;
    assert!(store.begin_cache_epoch(GENERATION, 1).await);
    store
}

#[test]
fn catalog_has_nineteen_unique_resource_kinds() {
    let kinds: BTreeSet<_> = resource_catalog().iter().map(|entry| entry.kind).collect();
    let expected = BTreeSet::from([
        ResourceKind::Pods,
        ResourceKind::Deployments,
        ResourceKind::StatefulSets,
        ResourceKind::DaemonSets,
        ResourceKind::ReplicaSets,
        ResourceKind::Jobs,
        ResourceKind::CronJobs,
        ResourceKind::Services,
        ResourceKind::Endpoints,
        ResourceKind::EndpointSlices,
        ResourceKind::Ingresses,
        ResourceKind::ConfigMaps,
        ResourceKind::Secrets,
        ResourceKind::Namespaces,
        ResourceKind::PersistentVolumeClaims,
        ResourceKind::PersistentVolumes,
        ResourceKind::StorageClasses,
        ResourceKind::Events,
        ResourceKind::Nodes,
    ]);
    assert_eq!(resource_catalog().len(), 19);
    assert_eq!(kinds, expected);
    let endpoint_slices = catalog_entry(ResourceKind::EndpointSlices);
    assert_eq!(
        endpoint_slices.api_resource().api_version,
        "discovery.k8s.io/v1"
    );
    assert_eq!(endpoint_slices.plural, "endpointslices");
    assert!(endpoint_slices.namespaced);
}

#[tokio::test]
async fn reconcile_resync_is_duplicate_free_and_removes_missing_objects() {
    let store = started_store().await;
    let first = store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![
                pod("alpha", "team-a", "uid-alpha", "Running"),
                pod("beta", "team-a", "uid-beta", "Pending"),
            ],
        )
        .await;
    assert_eq!(first.len(), 2);
    assert!(first
        .iter()
        .all(|delta| delta.operation == ResourceDeltaOperation::Added));

    let unchanged = store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![
                pod("alpha", "team-a", "uid-alpha", "Running"),
                pod("beta", "team-a", "uid-beta", "Pending"),
            ],
        )
        .await;
    assert!(unchanged.is_empty());

    let resync = store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![pod("alpha", "team-a", "uid-alpha", "Succeeded")],
        )
        .await;
    assert_eq!(resync.len(), 2);
    assert!(resync.iter().any(|delta| {
        delta.operation == ResourceDeltaOperation::Modified && delta.row.name == "alpha"
    }));
    assert!(resync.iter().any(|delta| {
        delta.operation == ResourceDeltaOperation::Deleted && delta.row.name == "beta"
    }));
    assert_eq!(
        store.cache_count(GENERATION, ResourceKind::Pods).await,
        Some(1)
    );
    let snapshot = store
        .snapshot(GENERATION, ResourceKind::Pods, None)
        .await
        .unwrap();
    assert_eq!(snapshot.rows.len(), 1);
    assert_eq!(snapshot.rows[0].name, "alpha");
    assert_eq!(snapshot.rows[0].status.as_deref(), Some("Succeeded"));
}

#[tokio::test]
async fn stale_generation_and_epoch_updates_are_discarded() {
    let store = started_store().await;
    store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![pod("old", "team-a", "uid-old", "Running")],
        )
        .await;
    store
        .begin_generation(GENERATION + 1, "next-context".to_string())
        .await;
    assert!(store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![pod("stale", "team-a", "uid-stale", "Running")],
        )
        .await
        .is_empty());
    assert!(store
        .apply_watch_object(
            GENERATION,
            1,
            ResourceKind::Pods,
            ResourceDeltaOperation::Added,
            pod("stale-watch", "team-a", "uid-stale-watch", "Running"),
        )
        .await
        .is_none());
    assert_eq!(
        store.cache_count(GENERATION + 1, ResourceKind::Pods).await,
        Some(0)
    );

    store.begin_cache_epoch(GENERATION + 1, 2).await;
    assert!(store
        .apply_watch_object(
            GENERATION + 1,
            1,
            ResourceKind::Pods,
            ResourceDeltaOperation::Added,
            pod("stale-epoch", "team-a", "uid-stale-epoch", "Running"),
        )
        .await
        .is_none());
}

#[tokio::test]
async fn snapshot_subscription_filters_locally_and_batches_changes() {
    let store = started_store().await;
    store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![
                pod("team-a-pod", "team-a", "uid-a", "Running"),
                pod("team-b-pod", "team-b", "uid-b", "Running"),
            ],
        )
        .await;
    let (snapshot, mut receiver) = store
        .snapshot_and_subscribe(GENERATION, ResourceKind::Pods, Some("team-a".to_string()))
        .await
        .unwrap();
    assert_eq!(snapshot.rows.len(), 1);
    assert_eq!(snapshot.rows[0].name, "team-a-pod");

    let mut buffer = DeltaBatchBuffer::default();
    let added = store
        .apply_watch_object(
            GENERATION,
            1,
            ResourceKind::Pods,
            ResourceDeltaOperation::Added,
            pod("next", "team-a", "uid-next", "Pending"),
        )
        .await
        .unwrap();
    buffer.push(added);
    let modified = store
        .apply_watch_object(
            GENERATION,
            1,
            ResourceKind::Pods,
            ResourceDeltaOperation::Modified,
            pod("next", "team-a", "uid-next", "Running"),
        )
        .await
        .unwrap();
    buffer.push(modified);
    assert_eq!(RESOURCE_DELTA_BATCH_WINDOW, Duration::from_millis(100));
    let batches = store.publish_batches(buffer.drain()).await;
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].changes.len(), 1);
    assert_eq!(
        batches[0].changes[0].operation,
        ResourceDeltaOperation::Added
    );
    assert_eq!(batches[0].changes[0].row.status.as_deref(), Some("Running"));
    let received = receiver.recv().await.unwrap();
    assert_eq!(received, batches[0]);
    assert_eq!(received.namespace.as_deref(), Some("team-a"));
    assert!(store
        .snapshot(GENERATION, ResourceKind::Pods, Some("team-b".to_string()))
        .await
        .unwrap()
        .rows
        .iter()
        .all(|row| row.namespace.as_deref() == Some("team-b")));
}

#[tokio::test]
async fn secret_projection_and_serialized_batch_exclude_raw_values_and_keys() {
    let store = started_store().await;
    let raw = serde_json::json!({
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": "credentials", "namespace": "team-a", "uid": "secret-uid"},
        "type": "Opaque",
        "data": {"private-key-marker": "c2VjcmV0LXZhbHVlLW1hcmtlcg=="}
    });
    store
        .reconcile_list(GENERATION, 1, ResourceKind::Secrets, vec![raw.clone()])
        .await;
    let snapshot = store
        .snapshot(GENERATION, ResourceKind::Secrets, None)
        .await
        .unwrap();
    let projected = serde_json::to_string(&snapshot).unwrap();
    assert!(!projected.contains("private-key-marker"));
    assert!(!projected.contains("c2VjcmV0LXZhbHVlLW1hcmtlcg=="));
    assert!(!projected.contains("secret-value-marker"));
    assert_eq!(
        snapshot.rows[0]
            .metrics
            .get("key_count")
            .map(String::as_str),
        Some("1")
    );
    {
        let state = store.state.read().await;
        assert_eq!(
            state.kinds[&ResourceKind::Secrets].objects["secret-uid"]._raw,
            raw
        );
    }

    let delta = store
        .apply_watch_object(
            GENERATION,
            1,
            ResourceKind::Secrets,
            ResourceDeltaOperation::Modified,
            serde_json::json!({
                "apiVersion": "v1",
                "kind": "Secret",
                "metadata": {"name": "credentials", "namespace": "team-a", "uid": "secret-uid"},
                "type": "kubernetes.io/tls",
                "data": {"private-key-marker": "bmV3LXNlY3JldA=="}
            }),
        )
        .await
        .unwrap();
    let batches = store.publish_batches(vec![delta]).await;
    let payload = serde_json::to_string(&batches).unwrap();
    assert!(!payload.contains("private-key-marker"));
    assert!(!payload.contains("bmV3LXNlY3JldA=="));
    {
        let state = store.state.read().await;
        assert_eq!(
            state.kinds[&ResourceKind::Secrets].objects["secret-uid"]._raw["data"]
                ["private-key-marker"],
            "bmV3LXNlY3JldA=="
        );
    }
}

#[tokio::test]
async fn ten_thousand_cached_objects_report_cache_process_working_set_bytes() {
    let store = started_store().await;
    let objects = (0..10_000)
        .map(|index| {
            pod(
                &format!("pod-{index}"),
                "cache-test",
                &format!("uid-{index}"),
                "Running",
            )
        })
        .collect();
    store
        .reconcile_list(GENERATION, 1, ResourceKind::Pods, objects)
        .await;
    assert_eq!(
        store.cache_count(GENERATION, ResourceKind::Pods).await,
        Some(10_000)
    );

    let pid = Pid::from_u32(std::process::id());
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    let working_set_bytes = system
        .process(pid)
        .expect("current backend test process is visible")
        .memory();
    assert!(working_set_bytes > 0);
    println!(
            "cached_objects=10000 cache_working_set_bytes={working_set_bytes} measurement=cache_process_not_full_app_process_tree"
        );
}

#[tokio::test]
async fn empty_and_relist_transitions_emit_sequenced_state_only_batches() {
    let store = started_store().await;
    let mut receiver = store.subscribers.subscribe();

    let changes = store
        .reconcile_list(GENERATION, 1, ResourceKind::Pods, Vec::new())
        .await;
    assert!(changes.is_empty());
    let batches = store.publish_batches(changes).await;
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].sequence, 1);
    assert_eq!(batches[0].sync_state, ResourceSyncState::Synced);
    assert!(batches[0].error.is_none());
    assert!(batches[0].namespace.is_none());
    assert!(batches[0].changes.is_empty());
    assert_eq!(receiver.recv().await.unwrap(), batches[0]);

    assert!(
        store
            .set_sync_state(
                GENERATION,
                1,
                ResourceKind::Pods,
                ResourceSyncState::Syncing,
            )
            .await
    );
    let batches = store.publish_batches(Vec::new()).await;
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].sequence, 2);
    assert_eq!(batches[0].sync_state, ResourceSyncState::Syncing);
    assert!(batches[0].namespace.is_none());
    assert!(batches[0].changes.is_empty());
    let snapshot = store
        .snapshot(GENERATION, ResourceKind::Pods, None)
        .await
        .unwrap();
    assert_eq!(snapshot.sync_state, ResourceSyncState::Syncing);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.sequence, 2);
}

#[tokio::test]
async fn sync_error_preserves_rows_and_clears_only_after_successful_reconcile() {
    let store = started_store().await;
    store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![pod("alpha", "team-a", "uid-alpha", "Running")],
        )
        .await;
    assert!(store.publish_batches(Vec::new()).await.is_empty());

    let error: AppError = ErrorCode::RbacForbidden.into();
    assert!(
        store
            .set_sync_error(GENERATION, 1, ResourceKind::Pods, error.clone())
            .await
    );
    let batches = store.publish_batches(Vec::new()).await;
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].sync_state, ResourceSyncState::Error);
    assert_eq!(batches[0].error.as_ref(), Some(&error));
    assert!(batches[0].changes.is_empty());
    assert!(batches[0].namespace.is_none());
    let snapshot = store
        .snapshot(GENERATION, ResourceKind::Pods, None)
        .await
        .unwrap();
    assert_eq!(snapshot.sync_state, ResourceSyncState::Error);
    assert_eq!(snapshot.error.as_ref(), Some(&error));
    assert_eq!(snapshot.rows.len(), 1);
    assert!(serde_json::to_string(&snapshot)
        .unwrap()
        .contains("rbac_forbidden"));

    assert!(
        store
            .set_sync_state(
                GENERATION,
                1,
                ResourceKind::Pods,
                ResourceSyncState::Syncing,
            )
            .await
    );
    assert!(store.publish_batches(Vec::new()).await.is_empty());
    let snapshot = store
        .snapshot(GENERATION, ResourceKind::Pods, None)
        .await
        .unwrap();
    assert_eq!(snapshot.sync_state, ResourceSyncState::Error);
    assert_eq!(snapshot.error.as_ref(), Some(&error));
    assert_eq!(snapshot.rows.len(), 1);

    let changes = store
        .reconcile_list(
            GENERATION,
            1,
            ResourceKind::Pods,
            vec![pod("alpha", "team-a", "uid-alpha", "Running")],
        )
        .await;
    assert!(changes.is_empty());
    let batches = store.publish_batches(changes).await;
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].sync_state, ResourceSyncState::Synced);
    assert!(batches[0].error.is_none());
    let snapshot = store
        .snapshot(GENERATION, ResourceKind::Pods, None)
        .await
        .unwrap();
    assert_eq!(snapshot.sync_state, ResourceSyncState::Synced);
    assert!(snapshot.error.is_none());
    assert_eq!(snapshot.rows.len(), 1);
}

#[test]
fn daemonset_and_cronjob_projections_use_their_native_status_fields() {
    let daemonset = serde_json::json!({
        "apiVersion": "apps/v1",
        "kind": "DaemonSet",
        "metadata": {"name": "agent", "namespace": "team-a", "uid": "ds-1", "creationTimestamp": "2025-01-01T00:00:00Z"},
        "spec": {"replicas": 99},
        "status": {
            "desiredNumberScheduled": 3,
            "numberReady": 2,
            "numberAvailable": 2,
            "updatedNumberScheduled": 3,
            "readyReplicas": 1,
            "availableReplicas": 1,
            "updatedReplicas": 1
        }
    });
    let row = project_resource_row(ResourceKind::DaemonSets, &daemonset).unwrap();
    assert_eq!(row.status.as_deref(), Some("2/3 ready"));
    assert_eq!(row.metrics.get("desired").map(String::as_str), Some("3"));
    assert_eq!(row.metrics.get("ready").map(String::as_str), Some("2"));
    assert_eq!(row.metrics.get("available").map(String::as_str), Some("2"));
    assert_eq!(row.metrics.get("updated").map(String::as_str), Some("3"));

    let cronjob = serde_json::json!({
        "apiVersion": "batch/v1",
        "kind": "CronJob",
        "metadata": {"name": "tick", "namespace": "team-a", "uid": "cj-1", "creationTimestamp": "2025-01-01T00:00:00Z"},
        "spec": {"schedule": "*/1 * * * *", "suspend": false},
        "status": {
            "lastScheduleTime": "2026-12-31T23:59:00Z",
            "active": [{"name": "tick-1"}]
        }
    });
    let row = project_resource_row(ResourceKind::CronJobs, &cronjob).unwrap();
    assert_eq!(
        row.metrics.get("last_schedule").map(String::as_str),
        Some("2026-12-31T23:59:00Z")
    );
    assert_eq!(
        row.metrics.get("schedule").map(String::as_str),
        Some("*/1 * * * *")
    );

    let mut unscheduled = cronjob.clone();
    unscheduled["status"]
        .as_object_mut()
        .unwrap()
        .remove("lastScheduleTime");
    let row = project_resource_row(ResourceKind::CronJobs, &unscheduled).unwrap();
    assert!(!row.metrics.contains_key("last_schedule"));

    let deployment = serde_json::json!({
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "dep-1", "creationTimestamp": "2025-01-01T00:00:00Z"},
        "spec": {"replicas": 2},
        "status": {"readyReplicas": 1, "availableReplicas": 1, "updatedReplicas": 1}
    });
    let row = project_resource_row(ResourceKind::Deployments, &deployment).unwrap();
    assert_eq!(row.status.as_deref(), Some("1/2 ready"));
    assert_eq!(row.metrics.get("desired").map(String::as_str), Some("2"));

    let pod_row = project_resource_row(
        ResourceKind::Pods,
        &serde_json::json!({
            "apiVersion": "v1",
            "kind": "Pod",
            "metadata": {"name": "p", "namespace": "team-a", "uid": "pod-1"},
            "spec": {"containers": [{"name": "main"}]},
            "status": {"phase": "Running", "containerStatuses": [{"ready": true, "restartCount": 2}]}
        }),
    )
    .unwrap();
    assert_eq!(pod_row.status.as_deref(), Some("Running"));
    assert_eq!(
        pod_row.metrics.get("containers_ready").map(String::as_str),
        Some("1/1")
    );
    assert_eq!(
        pod_row.metrics.get("restart_count").map(String::as_str),
        Some("2")
    );
}
