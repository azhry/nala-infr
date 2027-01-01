use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use nala_infr_lib::manager::{ClusterManager, ManagerConfig};
use nala_infr_lib::types::ConnectionStatus;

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

    let output = Command::new("kubectl")
        .args(["get", "ns", "-o", "jsonpath={.items[*].metadata.name}"])
        .output()
        .expect("run kubectl get ns");
    assert!(
        output.status.success(),
        "kubectl get ns failed: {}",
        String::from_utf8_lossy(&output.stderr)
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
    assert!(
        safe_metadata,
        "minikube context metadata was not sanitized: {minikube:?}"
    );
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
        "namespace mismatch: listed={listed:?} kubectl={expected:?}"
    );
    assert!(clean_shutdown, "manager tasks remained after shutdown");

    println!(
        "live_context=minikube current={current} safe_metadata={safe_metadata} connected={connected_ok} namespaces_match_kubectl={namespaces_match_kubectl}"
    );
}
