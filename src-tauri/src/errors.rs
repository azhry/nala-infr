use serde::{Deserialize, Serialize};

use kube::config::KubeconfigError;

/// Stable, renderer-safe error codes. The raw error chain never crosses the IPC boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    KubeconfigMissing,
    KubeconfigInvalid,
    AuthExpired,
    ApiUnreachable,
    TlsFailure,
    RbacForbidden,
    ContextNotFound,
    NamespaceNotFound,
    NotConnected,
    CommandInvalid,
    OperationTimeout,
    Cancelled,
    StateStorageFailed,
    InternalError,
}

impl ErrorCode {
    /// Fixed, human-readable message associated with each code. Never derived from raw errors.
    pub const fn message(self) -> &'static str {
        match self {
            Self::KubeconfigMissing => "Kubeconfig file was not found.",
            Self::KubeconfigInvalid => "Kubeconfig is invalid.",
            Self::AuthExpired => "Cluster credentials are invalid or expired.",
            Self::ApiUnreachable => "Kubernetes API server is unreachable.",
            Self::TlsFailure => "TLS verification with the Kubernetes API server failed.",
            Self::RbacForbidden => "Access to the requested Kubernetes resource is forbidden.",
            Self::ContextNotFound => "The requested kubeconfig context does not exist.",
            Self::NamespaceNotFound => "The requested namespace does not exist.",
            Self::NotConnected => "No cluster context is connected.",
            Self::CommandInvalid => "The request contains an invalid value.",
            Self::OperationTimeout => "The Kubernetes operation timed out.",
            Self::Cancelled => "The Kubernetes operation was cancelled.",
            Self::StateStorageFailed => "Shell state could not be read or saved.",
            Self::InternalError => "An internal error occurred.",
        }
    }
}

/// Renderer-facing error. Serializes as `{ code, message }` with a fixed safe message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("{code:?}: {message}")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
}

impl AppError {
    pub fn new(code: ErrorCode) -> Self {
        Self {
            code,
            message: code.message().to_string(),
        }
    }
}

impl From<ErrorCode> for AppError {
    fn from(code: ErrorCode) -> Self {
        Self::new(code)
    }
}

/// Map a kubeconfig loading error to a fixed safe code without retaining raw messages.
pub fn classify_kubeconfig_error(error: &KubeconfigError) -> AppError {
    let code = match error {
        KubeconfigError::FindPath => ErrorCode::KubeconfigMissing,
        KubeconfigError::ReadConfig(source, _) => match source.kind() {
            std::io::ErrorKind::NotFound => ErrorCode::KubeconfigMissing,
            _ => ErrorCode::KubeconfigInvalid,
        },
        KubeconfigError::CurrentContextNotSet
        | KubeconfigError::KindMismatch
        | KubeconfigError::ApiVersionMismatch
        | KubeconfigError::MissingClusterUrl
        | KubeconfigError::ParseClusterUrl(_)
        | KubeconfigError::ParseProxyUrl(_)
        | KubeconfigError::Parse(_) => ErrorCode::KubeconfigInvalid,
        KubeconfigError::LoadContext(_) => ErrorCode::ContextNotFound,
        KubeconfigError::LoadClusterOfContext(_) => ErrorCode::KubeconfigInvalid,
        KubeconfigError::LoadCertificateAuthority(_)
        | KubeconfigError::LoadClientCertificate(_)
        | KubeconfigError::LoadClientKey(_)
        | KubeconfigError::ParseCertificates(_) => ErrorCode::TlsFailure,
    };
    code.into()
}

/// Classify a `kube::Error` into a stable safe code using only structured fields and
/// source-chain kinds (never exposing the raw message to the renderer).
pub fn classify_kube_error(error: &kube::Error) -> AppError {
    let code = match error {
        kube::Error::Api(status) => match status.code {
            401 => ErrorCode::AuthExpired,
            403 => ErrorCode::RbacForbidden,
            408 | 504 => ErrorCode::OperationTimeout,
            500..=599 => ErrorCode::ApiUnreachable,
            _ => ErrorCode::InternalError,
        },
        kube::Error::RustlsTls(_) | kube::Error::TlsRequired => ErrorCode::TlsFailure,
        kube::Error::Auth(_) => ErrorCode::AuthExpired,
        kube::Error::InferKubeconfig(error) => classify_kubeconfig_error(error).code,
        kube::Error::HyperError(source) => {
            classify_source_chain(source).unwrap_or(ErrorCode::ApiUnreachable)
        }
        kube::Error::Service(source) => {
            classify_source_chain(source.as_ref()).unwrap_or(ErrorCode::ApiUnreachable)
        }
        _ => ErrorCode::InternalError,
    };
    code.into()
}

fn classify_source_chain(error: &(dyn std::error::Error + 'static)) -> Option<ErrorCode> {
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(error);
    let mut saw_tls = false;
    let mut saw_timeout = false;
    let mut saw_unreachable = false;
    while let Some(err) = current {
        let text = format!("{} {:?}", err, err).to_ascii_lowercase();
        if contains_any(
            &text,
            &[
                "tls",
                "ssl",
                "rustls",
                "certificate",
                "handshake",
                "webpki",
                "x509",
                "invalid peer",
                "unknown issuer",
                "bad signature",
            ],
        ) {
            saw_tls = true;
        }
        if contains_any(&text, &["timed out", "timeout", "deadline elapsed"]) {
            saw_timeout = true;
        }
        if contains_any(
            &text,
            &[
                "connection refused",
                "actively refused",
                "refused",
                "dns",
                "lookup",
                "name or service",
                "no such host",
                "nodename nor servname",
                "network is unreachable",
                "host unreachable",
                "failed to connect",
                "error trying to connect",
                "connect error",
                "connection closed",
                "connection reset",
            ],
        ) {
            saw_unreachable = true;
        }
        current = err.source();
    }
    if saw_tls {
        Some(ErrorCode::TlsFailure)
    } else if saw_timeout {
        Some(ErrorCode::OperationTimeout)
    } else if saw_unreachable {
        Some(ErrorCode::ApiUnreachable)
    } else {
        None
    }
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| haystack.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{start_fake_api, start_fake_tls_api, temp_dir, FakeApiState};
    use kube::config::KubeConfigOptions;
    use kube::Client;

    const SECRET_MARKER: &str = "AZH636_SECRET_MARKER_DO_NOT_LEAK";

    async fn client_for_context(context: &str, server: &str) -> (Client, kube::Config) {
        let yaml = format!(
            "apiVersion: v1\nkind: Config\ncurrent-context: {context}\nclusters:\n- name: test-cluster\n  cluster:\n    server: {server}\ncontexts:\n- name: {context}\n  context:\n    cluster: test-cluster\n    user: test-user\nusers:\n- name: test-user\n  user:\n    token: {SECRET_MARKER}\n"
        );
        let kubeconfig = kube::config::Kubeconfig::from_yaml(&yaml).expect("fixture yaml");
        let mut config = kube::Config::from_custom_kubeconfig(
            kubeconfig,
            &KubeConfigOptions {
                context: Some(context.to_string()),
                cluster: None,
                user: None,
            },
        )
        .await
        .expect("custom kubeconfig config");
        config.connect_timeout = Some(std::time::Duration::from_millis(500));
        config.read_timeout = Some(std::time::Duration::from_millis(500));
        config.write_timeout = Some(std::time::Duration::from_millis(500));
        config.default_retry = false;
        let client = Client::try_from(config.clone()).expect("client");
        (client, config)
    }

    #[test]
    fn state_storage_failed_serializes_with_fixed_safe_message() {
        let error = AppError::new(ErrorCode::StateStorageFailed);
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(json["code"], "state_storage_failed");
        assert_eq!(json["message"], "Shell state could not be read or saved.");
        assert_eq!(error.message, ErrorCode::StateStorageFailed.message());
    }

    #[tokio::test]
    async fn classifies_required_error_codes() {
        // missing file -> kubeconfig_missing (temp fixture path with a marker)
        let dir = temp_dir("errors-missing");
        let missing_path = dir.path().join(format!("{SECRET_MARKER}.yaml"));
        let missing = kube::config::Kubeconfig::read_from(&missing_path).unwrap_err();
        let missing_err = classify_kubeconfig_error(&missing);
        assert_eq!(missing_err.code, ErrorCode::KubeconfigMissing);

        // invalid yaml -> kubeconfig_invalid (temp fixture with secret marker content)
        let invalid_path = dir.path().join("invalid.yaml");
        std::fs::write(
            &invalid_path,
            format!("apiVersion: v1\nkind: Config\nclusters: [{SECRET_MARKER}\n"),
        )
        .unwrap();
        let invalid = kube::config::Kubeconfig::read_from(&invalid_path).unwrap_err();
        let invalid_err = classify_kubeconfig_error(&invalid);
        assert_eq!(invalid_err.code, ErrorCode::KubeconfigInvalid);

        // expired auth -> auth_expired via controlled fake API server returning 401
        let state = std::sync::Arc::new(std::sync::Mutex::new(FakeApiState {
            version_status: 401,
            ..Default::default()
        }));
        let server = start_fake_api(state).await;
        let (client, _) = client_for_context("expired", &format!("http://{}", server.addr)).await;
        let err = client.apiserver_version().await.unwrap_err();
        let expired_err = classify_kube_error(&err);
        assert_eq!(expired_err.code, ErrorCode::AuthExpired);

        // RBAC forbidden -> rbac_forbidden via controlled fake API server returning 403
        let state = std::sync::Arc::new(std::sync::Mutex::new(FakeApiState {
            version_status: 403,
            ..Default::default()
        }));
        let server = start_fake_api(state).await;
        let (client, _) = client_for_context("forbidden", &format!("http://{}", server.addr)).await;
        let err = client.apiserver_version().await.unwrap_err();
        let forbidden_err = classify_kube_error(&err);
        assert_eq!(forbidden_err.code, ErrorCode::RbacForbidden);

        // unreachable -> api_unreachable via a closed local port
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = listener.local_addr().unwrap();
        drop(listener);
        let (client, _) = client_for_context("unreachable", &format!("http://{closed_addr}")).await;
        let err = client.apiserver_version().await.unwrap_err();
        let unreachable_err = classify_kube_error(&err);
        assert_eq!(unreachable_err.code, ErrorCode::ApiUnreachable);

        // TLS failure -> tls_failure via HTTPS client against an untrusted local TLS server
        let tls_server = start_fake_tls_api().await;
        let (client, _) = client_for_context("tls", &format!("https://{}", tls_server.addr)).await;
        let err = client.apiserver_version().await.unwrap_err();
        let tls_err = classify_kube_error(&err);
        assert_eq!(tls_err.code, ErrorCode::TlsFailure);

        // secret markers must not appear in any error payload or debug representation
        let payloads = [
            serde_json::to_string(&missing_err).unwrap(),
            serde_json::to_string(&invalid_err).unwrap(),
            serde_json::to_string(&expired_err).unwrap(),
            serde_json::to_string(&forbidden_err).unwrap(),
            serde_json::to_string(&unreachable_err).unwrap(),
            serde_json::to_string(&tls_err).unwrap(),
        ];
        for payload in &payloads {
            assert!(!payload.contains(SECRET_MARKER));
            assert!(!payload.contains("token"));
        }
        for err in [
            &missing_err,
            &invalid_err,
            &expired_err,
            &forbidden_err,
            &unreachable_err,
            &tls_err,
        ] {
            let text = format!("{err} {err:?}");
            assert!(!text.contains(SECRET_MARKER));
        }

        println!("missing_file -> kubeconfig_missing");
        println!("invalid_yaml -> kubeconfig_invalid");
        println!("expired_auth -> auth_expired");
        println!("unreachable_api -> api_unreachable");
        println!("tls_failure -> tls_failure");
        println!("rbac_forbidden -> rbac_forbidden");
        println!("error_cases_exit=0");
    }
}
