use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nala_infr_lib::manager::{ClusterManager, ManagerConfig};
use nala_infr_lib::resource_store::resource_catalog;
use nala_infr_lib::types::{ConnectionStatus, ResourceKind, ResourceSyncState};
use serde_json::Value;

const CACHE_EVENT: &str = "resource-cache:delta";

fn kubectl_command() -> Command {
    let mut command = Command::new("minikube");
    command.args(["kubectl", "--"]);
    command
}

#[tokio::test]
#[ignore = "requires local workstation minikube context"]
async fn minikube_contexts_connect_and_namespaces() {
    let manager = ClusterManager::new(
        ManagerConfig {
            request_timeout: Duration::from_secs(60),
            ..Default::default()
        },
        Arc::new(|_, _| {}),
    );

    let contexts = manager
        .list_contexts()
        .await
        .expect("list default workstation kubeconfig contexts");
    let minikube = contexts
        .contexts
        .iter()
        .find(|context| context.name == "minikube")
        .expect("minikube context present in workstation kubeconfig");
    let current = contexts.current_context.as_deref() == Some("minikube");
    let safe_metadata = minikube.server.starts_with("https://")
        && !minikube.server.contains('@')
        && !minikube.server.contains('?')
        && !minikube.server.contains('#')
        && minikube
            .server
            .strip_prefix("https://")
            .is_some_and(|rest| !rest.contains('/'));
    let serialized = serde_json::to_string(&contexts).expect("serialize contexts");
    let no_secret_markers = !serialized.contains("token")
        && !serialized.contains("client-key")
        && !serialized.contains("password")
        && !serialized.contains("certificate-authority");

    let connected = manager
        .connect_context("minikube")
        .await
        .expect("connect minikube context");
    let connected_ok = matches!(
        connected,
        ConnectionStatus::Connected { ref context, .. } if context == "minikube"
    );

    let payload = manager
        .list_namespaces()
        .await
        .expect("list namespaces from minikube");
    let mut listed: Vec<String> = payload
        .namespaces
        .iter()
        .map(|namespace| namespace.name.clone())
        .collect();
    listed.sort();

    let output = kubectl_command()
        .args(["get", "ns", "-o", "jsonpath={.items[*].metadata.name}"])
        .output()
        .expect("run kubectl get ns");
    assert!(
        output.status.success(),
        "kubectl get namespace command failed"
    );
    let mut expected: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .map(str::to_string)
        .collect();
    expected.sort();
    let namespaces_match_kubectl = listed == expected;

    manager.shutdown().await;
    let clean_shutdown = manager.live_task_count() == 0;

    assert!(current, "current context was not minikube");
    assert!(safe_metadata, "minikube context metadata was not sanitized");
    assert!(
        no_secret_markers,
        "contexts payload contained secret-like fields"
    );
    assert!(
        connected_ok,
        "connect did not return Connected for minikube"
    );
    assert!(
        namespaces_match_kubectl,
        "namespace count or content differs from kubectl"
    );
    assert!(clean_shutdown, "manager tasks remained after shutdown");

    println!(
        "live_context=minikube current={current} safe_metadata={safe_metadata} connected={connected_ok} namespaces_match_kubectl={namespaces_match_kubectl}"
    );
}

struct OwnedNamespace {
    name: String,
    created: bool,
}

impl OwnedNamespace {
    fn create(name: String, cleanup_label: &str) -> Self {
        let output = kubectl_command()
            .args(["create", "namespace", &name])
            .output()
            .expect("run kubectl create namespace");
        assert!(
            output.status.success(),
            "unique test namespace creation failed"
        );
        let owned = Self {
            name,
            created: true,
        };
        let label = format!("nala-infr-task={cleanup_label}");
        let output = kubectl_command()
            .args(["label", "namespace", &owned.name, &label])
            .output()
            .expect("run kubectl label namespace");
        assert!(
            output.status.success(),
            "unique test namespace labeling failed"
        );
        owned
    }

    fn cleanup(&mut self) -> bool {
        if !self.created {
            return true;
        }
        let output = kubectl_command()
            .args([
                "delete",
                "namespace",
                &self.name,
                "--wait=true",
                "--timeout=90s",
            ])
            .output();
        if output.as_ref().is_ok_and(|output| output.status.success()) {
            self.created = false;
            true
        } else {
            false
        }
    }
}

impl Drop for OwnedNamespace {
    fn drop(&mut self) {
        let _ = self.cleanup();
    }
}

fn kubectl_resource_count(resource: &str, namespaced: bool) -> usize {
    let template = "go-template={{len .items}}";
    let mut command = kubectl_command();
    command.args(["get", resource]);
    if namespaced {
        command.arg("--all-namespaces");
    }
    let output = command
        .args(["-o", template])
        .output()
        .expect("run kubectl resource count");
    assert!(output.status.success(), "kubectl resource count failed");
    String::from_utf8(output.stdout)
        .expect("kubectl count is UTF-8")
        .trim()
        .parse()
        .expect("kubectl count is numeric")
}

fn matching_delta(
    events: &[(String, Value)],
    kind: ResourceKind,
    namespace: &str,
    name: &str,
    operation: &str,
    expected_metric: Option<(&str, &str)>,
) -> bool {
    let kind = serde_json::to_value(kind).expect("serialize resource kind");
    events.iter().any(|(event, payload)| {
        event == CACHE_EVENT
            && payload["kind"] == kind
            && payload["namespace"].as_str() == Some(namespace)
            && payload["changes"].as_array().is_some_and(|changes| {
                changes.iter().any(|change| {
                    change["operation"].as_str() == Some(operation)
                        && change["row"]["name"].as_str() == Some(name)
                        && change["row"]["namespace"].as_str() == Some(namespace)
                        && expected_metric.is_none_or(|(key, value)| {
                            change["row"]["metrics"][key].as_str() == Some(value)
                        })
                })
            })
    })
}

async fn wait_for_delta(
    events: &Arc<Mutex<Vec<(String, Value)>>>,
    kind: ResourceKind,
    namespace: &str,
    name: &str,
    operation: &str,
    expected_metric: Option<(&str, &str)>,
) -> u64 {
    let started = Instant::now();
    let deadline = started + Duration::from_secs(1);
    loop {
        let snapshot = events.lock().expect("event log lock").clone();
        if matching_delta(&snapshot, kind, namespace, name, operation, expected_metric) {
            return started.elapsed().as_millis() as u64;
        }
        assert!(
            Instant::now() < deadline,
            "live resource delta was not observed within one second"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn run_kubectl(args: &[&str]) {
    let output = kubectl_command()
        .args(args)
        .output()
        .expect("run kubectl workload operation");
    assert!(output.status.success(), "kubectl workload operation failed");
}

#[tokio::test]
#[ignore = "requires the actual local minikube Kubernetes API"]
async fn minikube_catalog_parity_and_watch_driven_workload_lifecycle() {
    let event_log = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
    let event_sink = event_log.clone();
    let manager = ClusterManager::new(
        ManagerConfig {
            request_timeout: Duration::from_secs(60),
            ..Default::default()
        },
        Arc::new(move |name, payload| {
            event_sink
                .lock()
                .expect("event log lock")
                .push((name.to_string(), payload));
        }),
    );
    let contexts = manager
        .list_contexts()
        .await
        .expect("list workstation kubeconfig contexts");
    assert_eq!(contexts.current_context.as_deref(), Some("minikube"));
    manager
        .connect_context("minikube")
        .await
        .expect("connect the actual minikube API");

    let sync_deadline = tokio::time::Instant::now() + Duration::from_secs(90);
    loop {
        let mut all_synced = true;
        for entry in resource_catalog() {
            let snapshot = manager
                .get_resource_snapshot(entry.kind, None)
                .await
                .expect("read initial cache snapshot");
            if snapshot.sync_state != ResourceSyncState::Synced {
                all_synced = false;
                break;
            }
        }
        if all_synced {
            break;
        }
        assert!(
            tokio::time::Instant::now() < sync_deadline,
            "catalog kinds did not reach initial sync"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let mut counts_match = true;
    for entry in resource_catalog() {
        let kind = serde_json::to_value(entry.kind).expect("serialize resource kind");
        let mut matched_count = None;
        let mut last_counts = None;
        for _ in 0..3 {
            let snapshot = manager
                .get_resource_snapshot(entry.kind, None)
                .await
                .expect("read catalog snapshot");
            let kubectl_count = kubectl_resource_count(entry.kubectl_resource, entry.namespaced);
            last_counts = Some((snapshot.rows.len(), kubectl_count));
            if snapshot.rows.len() == kubectl_count {
                matched_count = Some(kubectl_count);
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if let Some(count) = matched_count {
            println!(
                "catalog_count kind={} count={count}",
                kind.as_str().expect("resource kind is a string")
            );
        } else {
            counts_match = false;
            let (cache_count, kubectl_count) = last_counts.expect("count attempts ran");
            println!(
                "catalog_count_mismatch kind={} cache={cache_count} kubectl={kubectl_count}",
                kind.as_str().expect("resource kind is a string")
            );
        }
    }
    assert!(counts_match, "cache counts differ from kubectl");

    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock after Unix epoch")
        .as_millis();
    let cleanup_label = format!("azh637-{}-{suffix}", std::process::id());
    let namespace_name = format!("nala-infr-{cleanup_label}");
    let mut namespace = OwnedNamespace::create(namespace_name, &cleanup_label);
    let deployment = "cache-probe";
    run_kubectl(&[
        "create",
        "deployment",
        deployment,
        "--image=registry.k8s.io/pause:3.10",
        "--replicas=1",
        "--namespace",
        &namespace.name,
    ]);
    let add_ms = wait_for_delta(
        &event_log,
        ResourceKind::Deployments,
        &namespace.name,
        deployment,
        "added",
        Some(("desired", "1")),
    )
    .await;

    let scale_resource = format!("deployment/{deployment}");
    run_kubectl(&[
        "scale",
        &scale_resource,
        "--replicas=2",
        "--namespace",
        &namespace.name,
    ]);
    let update_ms = wait_for_delta(
        &event_log,
        ResourceKind::Deployments,
        &namespace.name,
        deployment,
        "modified",
        Some(("desired", "2")),
    )
    .await;

    run_kubectl(&[
        "delete",
        "deployment",
        deployment,
        "--namespace",
        &namespace.name,
        "--wait=false",
    ]);
    let delete_ms = wait_for_delta(
        &event_log,
        ResourceKind::Deployments,
        &namespace.name,
        deployment,
        "deleted",
        Some(("desired", "2")),
    )
    .await;
    manager.shutdown().await;
    assert_eq!(
        manager.live_task_count(),
        0,
        "cache tasks survived shutdown"
    );
    let cleanup_complete = namespace.cleanup();

    assert!(cleanup_complete, "owned test namespace cleanup failed");
    assert!(add_ms <= 1_000 && update_ms <= 1_000 && delete_ms <= 1_000);
    println!(
        "catalog_kind_count=19 catalog_counts_match=true add_ms={add_ms} update_ms={update_ms} delete_ms={delete_ms} owned_namespace_cleanup=complete cleanup_selector=nala-infr-task={cleanup_label}"
    );
}
