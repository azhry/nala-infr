use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::TlsAcceptor;

use crate::manager::EventSink;
use crate::types::{ConnectionStatus, CONNECTION_STATUS_EVENT};

static TEST_CERT_DER: &[u8] = include_bytes!("../tests/fixtures/test-cert.der");
static TEST_KEY_DER: &[u8] = include_bytes!("../tests/fixtures/test-key.der");

pub struct FakeTlsApi {
    pub addr: SocketAddr,
    task: JoinHandle<()>,
}

impl Drop for FakeTlsApi {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Local TLS server with a self-signed certificate that is not trusted by the client.
#[allow(deprecated)]
pub async fn start_fake_tls_api() -> FakeTlsApi {
    let cert = CertificateDer::from(TEST_CERT_DER.to_vec());
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(TEST_KEY_DER.to_vec()));
    let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("test tls protocol versions")
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .expect("test tls server config");
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind fake tls api");
    let addr = listener.local_addr().expect("fake tls api addr");
    let task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let _ = acceptor.accept(stream).await;
            });
        }
    });
    FakeTlsApi { addr, task }
}

pub const SECRET_SERVER_MARKER: &str = "AZH636_SECRET_SERVER_MARKER_DO_NOT_LEAK";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub struct TempDir {
    path: PathBuf,
}

impl TempDir {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

pub fn temp_dir(prefix: &str) -> TempDir {
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let path = std::env::temp_dir().join(format!(
        "nala-infr-azh636-{prefix}-{}-{counter}-{unique}",
        std::process::id()
    ));
    std::fs::create_dir_all(&path).expect("create temp dir");
    TempDir { path }
}

/// Build a kubeconfig fixture with a fake API server and marker-bearing credentials.
pub fn kubeconfig_yaml(
    current_context: &str,
    contexts: &[(&str, &str, &str, Option<&str>)],
    token_marker: &str,
) -> String {
    let mut yaml = String::from("apiVersion: v1\nkind: Config\n");
    yaml.push_str(&format!("current-context: {current_context}\n"));
    yaml.push_str("clusters:\n");
    for (_, cluster, server, _) in contexts {
        yaml.push_str(&format!(
            "- name: {cluster}\n  cluster:\n    server: {server}\n"
        ));
    }
    yaml.push_str("contexts:\n");
    for (context, cluster, _, namespace) in contexts {
        yaml.push_str(&format!(
            "- name: {context}\n  context:\n    cluster: {cluster}\n    user: user-{context}\n"
        ));
        if let Some(namespace) = namespace {
            yaml.push_str(&format!("    namespace: {namespace}\n"));
        }
    }
    yaml.push_str("users:\n");
    for (context, _, _, _) in contexts {
        yaml.push_str(&format!(
            "- name: user-{context}\n  user:\n    token: {token_marker}\n"
        ));
    }
    yaml
}

#[derive(Clone, Debug)]
pub struct FakeApiState {
    pub version_status: u16,
    pub version_delay_ms: u64,
    pub namespaces_status: u16,
    pub namespaces_delay_ms: u64,
    pub namespace_get_status: Option<u16>,
    pub namespace_delay_ms: u64,
    pub namespaces: Vec<(String, Option<String>)>,
    pub error_marker: String,
    pub version_hits: usize,
    pub namespaces_hits: usize,
    pub namespace_get_hits: usize,
    pub resource_lists: HashMap<String, Vec<Value>>,
    pub resource_list_failures: HashMap<String, Vec<u16>>,
    pub resource_list_delay_ms: HashMap<String, u64>,
    pub resource_watch_failures: HashMap<String, u32>,
    pub resource_watch_events: HashMap<String, Vec<Value>>,
    pub resource_list_hits: HashMap<String, usize>,
    pub resource_watch_hits: HashMap<String, usize>,
}

impl Default for FakeApiState {
    fn default() -> Self {
        Self {
            version_status: 200,
            version_delay_ms: 0,
            namespaces_status: 200,
            namespaces_delay_ms: 0,
            namespace_get_status: None,
            namespace_delay_ms: 0,
            namespaces: vec![
                ("default".to_string(), Some("Active".to_string())),
                ("kube-system".to_string(), Some("Active".to_string())),
                ("team-a".to_string(), Some("Active".to_string())),
                ("team-b".to_string(), Some("Terminating".to_string())),
            ],
            error_marker: SECRET_SERVER_MARKER.to_string(),
            version_hits: 0,
            namespaces_hits: 0,
            namespace_get_hits: 0,
            resource_lists: HashMap::new(),
            resource_list_failures: HashMap::new(),
            resource_list_delay_ms: HashMap::new(),
            resource_watch_failures: HashMap::new(),
            resource_watch_events: HashMap::new(),
            resource_list_hits: HashMap::new(),
            resource_watch_hits: HashMap::new(),
        }
    }
}

pub struct FakeApi {
    pub addr: SocketAddr,
    task: JoinHandle<()>,
}

impl Drop for FakeApi {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub async fn start_fake_api(state: Arc<Mutex<FakeApiState>>) -> FakeApi {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind fake api");
    let addr = listener.local_addr().expect("fake api addr");
    let server_state = state.clone();
    let task = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let connection_state = server_state.clone();
            tokio::spawn(async move {
                handle_connection(stream, connection_state).await;
            });
        }
    });
    FakeApi { addr, task }
}

async fn handle_connection(mut stream: TcpStream, state: Arc<Mutex<FakeApiState>>) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        match tokio::time::timeout(Duration::from_secs(2), stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => return,
            Ok(Ok(read)) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
                if buffer.len() > 64 * 1024 {
                    return;
                }
            }
        }
    }
    let request = String::from_utf8_lossy(&buffer);
    let first_line = request.lines().next().unwrap_or_default();
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    let path = target.split('?').next().unwrap_or(target);
    let is_watch = target
        .split('?')
        .nth(1)
        .is_some_and(|query| query.split('&').any(|pair| pair == "watch=true"));

    let (status, body, delay_ms, hold_watch_open) = {
        let mut state = state.lock().expect("fake api state lock");
        if path == "/version" {
            state.version_hits += 1;
            let status = state.version_status;
            let delay = state.version_delay_ms;
            if status == 200 {
                (
                    200,
                    "{\"major\":\"1\",\"minor\":\"30\",\"gitVersion\":\"v1.30.0\",\"gitCommit\":\"fake\",\"gitTreeState\":\"clean\",\"buildDate\":\"\",\"goVersion\":\"go1.22\",\"compiler\":\"gc\",\"platform\":\"windows/amd64\"}".to_string(),
                    delay,
                    false,
                )
            } else {
                (
                    status,
                    error_body(status, &state.error_marker),
                    delay,
                    false,
                )
            }
        } else if method == "GET" && is_watch && supported_resource_path(path) {
            *state
                .resource_watch_hits
                .entry(path.to_string())
                .or_default() += 1;
            let failures = state
                .resource_watch_failures
                .entry(path.to_string())
                .or_default();
            if *failures > 0 {
                *failures -= 1;
                (500, error_body(500, &state.error_marker), 0, false)
            } else if let Some(events) = state.resource_watch_events.remove(path) {
                let body = events
                    .into_iter()
                    .map(|event| event.to_string())
                    .collect::<Vec<_>>()
                    .join("\n");
                (200, body, 0, false)
            } else {
                (200, String::new(), 0, true)
            }
        } else if method == "GET" && path == "/api/v1/namespaces" {
            state.namespaces_hits += 1;
            let status = state.namespaces_status;
            let delay = state.namespaces_delay_ms;
            if status == 200 {
                (200, namespace_list_body(&state.namespaces), delay, false)
            } else {
                (
                    status,
                    error_body(status, &state.error_marker),
                    delay,
                    false,
                )
            }
        } else if method == "GET"
            && path
                .strip_prefix("/api/v1/namespaces/")
                .is_some_and(|rest| !rest.is_empty() && !rest.contains('/'))
        {
            state.namespace_get_hits += 1;
            let name = path
                .strip_prefix("/api/v1/namespaces/")
                .unwrap_or_default()
                .to_string();
            let forced = state.namespace_get_status;
            let delay = state.namespace_delay_ms;
            let found = state
                .namespaces
                .iter()
                .find(|(namespace, _)| namespace == &name)
                .cloned();
            if let Some(status) = forced {
                (
                    status,
                    error_body(status, &state.error_marker),
                    delay,
                    false,
                )
            } else if let Some((name, phase)) = found {
                (200, namespace_body(&name, phase.as_deref()), delay, false)
            } else {
                (404, error_body(404, &state.error_marker), delay, false)
            }
        } else if method == "GET" && supported_resource_path(path) {
            *state
                .resource_list_hits
                .entry(path.to_string())
                .or_default() += 1;
            let forced_status = state
                .resource_list_failures
                .get_mut(path)
                .and_then(|statuses| {
                    if statuses.is_empty() {
                        None
                    } else {
                        Some(statuses.remove(0))
                    }
                })
                .filter(|status| *status != 0);
            let delay = state.resource_list_delay_ms.get(path).copied().unwrap_or(0);
            if let Some(status) = forced_status {
                (
                    status,
                    error_body(status, &state.error_marker),
                    delay,
                    false,
                )
            } else {
                let items = state.resource_lists.get(path).cloned().unwrap_or_default();
                (200, resource_list_body(path, &items), delay, false)
            }
        } else {
            (404, error_body(404, &state.error_marker), 0, false)
        }
    };

    if delay_ms > 0 {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
    if hold_watch_open {
        let response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n";
        let _ = stream.write_all(response.as_bytes()).await;
        let mut closed = [0_u8; 1024];
        let _ = tokio::time::timeout(Duration::from_secs(30), stream.read(&mut closed)).await;
        return;
    }
    let reason = status_reason(status);
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn namespace_list_body(namespaces: &[(String, Option<String>)]) -> String {
    let items: Vec<Value> = namespaces
        .iter()
        .map(|(name, status)| {
            let mut item = serde_json::json!({
                "apiVersion": "v1",
                "kind": "Namespace",
                "metadata": {"name": name}
            });
            if let Some(status) = status {
                item["status"] = serde_json::json!({"phase": status});
            }
            item
        })
        .collect();
    serde_json::json!({
        "apiVersion": "v1",
        "kind": "NamespaceList",
        "metadata": {"resourceVersion": "1"},
        "items": items
    })
    .to_string()
}

fn supported_resource_path(path: &str) -> bool {
    matches!(
        path,
        "/api/v1/pods"
            | "/apis/apps/v1/deployments"
            | "/apis/apps/v1/statefulsets"
            | "/apis/apps/v1/daemonsets"
            | "/apis/apps/v1/replicasets"
            | "/apis/batch/v1/jobs"
            | "/apis/batch/v1/cronjobs"
            | "/api/v1/services"
            | "/api/v1/endpoints"
            | "/apis/discovery.k8s.io/v1/endpointslices"
            | "/apis/networking.k8s.io/v1/ingresses"
            | "/api/v1/configmaps"
            | "/api/v1/secrets"
            | "/api/v1/namespaces"
            | "/api/v1/persistentvolumeclaims"
            | "/api/v1/persistentvolumes"
            | "/apis/storage.k8s.io/v1/storageclasses"
            | "/apis/events.k8s.io/v1/events"
            | "/api/v1/nodes"
    )
}

fn resource_list_body(path: &str, items: &[Value]) -> String {
    let (api_version, kind) = match path {
        "/api/v1/pods" => ("v1", "PodList"),
        "/apis/apps/v1/deployments" => ("apps/v1", "DeploymentList"),
        "/apis/apps/v1/statefulsets" => ("apps/v1", "StatefulSetList"),
        "/apis/apps/v1/daemonsets" => ("apps/v1", "DaemonSetList"),
        "/apis/apps/v1/replicasets" => ("apps/v1", "ReplicaSetList"),
        "/apis/batch/v1/jobs" => ("batch/v1", "JobList"),
        "/apis/batch/v1/cronjobs" => ("batch/v1", "CronJobList"),
        "/api/v1/services" => ("v1", "ServiceList"),
        "/api/v1/endpoints" => ("v1", "EndpointsList"),
        "/apis/discovery.k8s.io/v1/endpointslices" => ("discovery.k8s.io/v1", "EndpointSliceList"),
        "/apis/networking.k8s.io/v1/ingresses" => ("networking.k8s.io/v1", "IngressList"),
        "/api/v1/configmaps" => ("v1", "ConfigMapList"),
        "/api/v1/secrets" => ("v1", "SecretList"),
        "/api/v1/namespaces" => ("v1", "NamespaceList"),
        "/api/v1/persistentvolumeclaims" => ("v1", "PersistentVolumeClaimList"),
        "/api/v1/persistentvolumes" => ("v1", "PersistentVolumeList"),
        "/apis/storage.k8s.io/v1/storageclasses" => ("storage.k8s.io/v1", "StorageClassList"),
        "/apis/events.k8s.io/v1/events" => ("events.k8s.io/v1", "EventList"),
        "/api/v1/nodes" => ("v1", "NodeList"),
        _ => ("v1", "List"),
    };
    serde_json::json!({
        "apiVersion": api_version,
        "kind": kind,
        "metadata": {"resourceVersion": "1"},
        "items": items
    })
    .to_string()
}

fn namespace_body(name: &str, status: Option<&str>) -> String {
    let mut item = serde_json::json!({
        "apiVersion": "v1",
        "kind": "Namespace",
        "metadata": {"name": name}
    });
    if let Some(status) = status {
        item["status"] = serde_json::json!({"phase": status});
    }
    item.to_string()
}

fn error_body(code: u16, marker: &str) -> String {
    serde_json::json!({
        "kind": "Status",
        "apiVersion": "v1",
        "metadata": {},
        "status": "Failure",
        "message": format!("{marker} raw upstream message {code}"),
        "reason": status_reason(code).replace(' ', ""),
        "code": code
    })
    .to_string()
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        408 => "Request Timeout",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Error",
    }
}

pub fn event_log() -> (EventLog, EventSink) {
    let log = EventLog::default();
    let events = log.events.clone();
    let sink: EventSink = Arc::new(move |name, payload| {
        events
            .lock()
            .expect("event log lock")
            .push((name.to_string(), payload));
    });
    (log, sink)
}

#[derive(Clone, Default)]
pub struct EventLog {
    pub events: Arc<Mutex<Vec<(String, Value)>>>,
}

impl EventLog {
    pub fn snapshot(&self) -> Vec<(String, Value)> {
        self.events.lock().expect("event log lock").clone()
    }

    pub fn statuses(&self) -> Vec<ConnectionStatus> {
        self.snapshot()
            .into_iter()
            .filter(|(name, _)| name == CONNECTION_STATUS_EVENT)
            .map(|(_, payload)| serde_json::from_value(payload).expect("status payload"))
            .collect()
    }

    pub async fn wait_for_statuses<F>(&self, timeout: Duration, predicate: F) -> ConnectionStatus
    where
        F: Fn(&[ConnectionStatus]) -> bool,
    {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let statuses = self.statuses();
            if predicate(&statuses) {
                return statuses.last().expect("statuses not empty").clone();
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for statuses; observed: {:?}",
                statuses
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    pub async fn wait_for_event<F>(&self, timeout: Duration, predicate: F) -> (String, Value)
    where
        F: Fn(&str, &Value) -> bool,
    {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Some(event) = self
                .snapshot()
                .into_iter()
                .find(|(name, payload)| predicate(name, payload))
            {
                return event;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for event; observed: {:?}",
                self.snapshot()
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}
