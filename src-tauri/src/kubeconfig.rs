use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kube::config::{KubeConfigOptions, Kubeconfig};
use kube::Client;
use url::Url;

use crate::errors::{classify_kube_error, classify_kubeconfig_error, AppError, ErrorCode};
use crate::types::{ContextSummary, ContextsPayload};

pub const KUBECONFIG_ENV: &str = "KUBECONFIG";

/// Read `KUBECONFIG` using the platform path-list separator, ignoring empty entries.
pub fn parse_kubeconfig_env(value: Option<&OsStr>) -> Vec<PathBuf> {
    value
        .map(|value| {
            std::env::split_paths(value)
                .filter(|path| !path.as_os_str().is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Resolve kubeconfig paths from an explicit override, `KUBECONFIG`, or the default
/// `~/.kube/config` location. Kept pure so path precedence is testable without mutating
/// process environment variables.
pub fn resolve_paths(
    kubeconfig_env: Option<&OsStr>,
    home: Option<&Path>,
    override_paths: Option<&[PathBuf]>,
) -> Vec<PathBuf> {
    if let Some(paths) = override_paths {
        return paths
            .iter()
            .filter(|path| !path.as_os_str().is_empty())
            .cloned()
            .collect();
    }
    let env_paths = parse_kubeconfig_env(kubeconfig_env);
    if !env_paths.is_empty() {
        return env_paths;
    }
    match home {
        Some(home) => vec![home.join(".kube").join("config")],
        None => Vec::new(),
    }
}

/// Resolve kubeconfig paths for the current process.
pub fn kubeconfig_paths(override_paths: Option<&[PathBuf]>) -> Vec<PathBuf> {
    let env_value = std::env::var_os(KUBECONFIG_ENV);
    let home = home::home_dir();
    resolve_paths(env_value.as_deref(), home.as_deref(), override_paths)
}

/// Load and merge kubeconfig files in order using kube-rs merge semantics
/// (first file wins for duplicate named entries and `current-context`).
pub fn load_kubeconfig(paths: &[PathBuf]) -> Result<Kubeconfig, AppError> {
    if paths.is_empty() {
        return Err(ErrorCode::KubeconfigMissing.into());
    }
    let mut merged: Option<Kubeconfig> = None;
    for path in paths {
        let config =
            Kubeconfig::read_from(path).map_err(|error| classify_kubeconfig_error(&error))?;
        merged = Some(match merged {
            Some(previous) => previous
                .merge(config)
                .map_err(|error| classify_kubeconfig_error(&error))?,
            None => config,
        });
    }
    Ok(merged.unwrap_or_default())
}

/// Convert a parsed kubeconfig into sorted, renderer-safe context metadata.
pub fn contexts_from_kubeconfig(kubeconfig: &Kubeconfig) -> ContextsPayload {
    let current_context = kubeconfig
        .current_context
        .clone()
        .filter(|name| !name.is_empty());

    let mut contexts: Vec<ContextSummary> = kubeconfig
        .contexts
        .iter()
        .map(|named| {
            let context = named.context.as_ref();
            let cluster_name = context.map(|ctx| ctx.cluster.clone()).unwrap_or_default();
            let server = kubeconfig
                .clusters
                .iter()
                .find(|named_cluster| named_cluster.name == cluster_name)
                .and_then(|named_cluster| named_cluster.cluster.as_ref())
                .and_then(|cluster| cluster.server.as_deref())
                .map(sanitize_server)
                .unwrap_or_default();
            let namespace = context
                .and_then(|ctx| ctx.namespace.clone())
                .filter(|namespace| !namespace.is_empty());
            ContextSummary {
                name: named.name.clone(),
                cluster: cluster_name,
                server,
                namespace,
                is_current: current_context.as_deref() == Some(named.name.as_str()),
            }
        })
        .collect();
    contexts.sort_by(|a, b| a.name.cmp(&b.name));

    ContextsPayload {
        contexts,
        current_context,
    }
}

/// Load kubeconfig paths and return sorted safe context metadata.
pub fn list_contexts(paths: &[PathBuf]) -> Result<ContextsPayload, AppError> {
    let kubeconfig = load_kubeconfig(paths)?;
    Ok(contexts_from_kubeconfig(&kubeconfig))
}

/// Sanitize a cluster server URL to `scheme://host[:port]` with userinfo, path,
/// query, and fragment removed. Invalid URLs never leak raw credentials.
pub fn sanitize_server(raw: &str) -> String {
    match Url::parse(raw) {
        Ok(url) => {
            let scheme = url.scheme();
            match url.host_str() {
                Some(host) => {
                    let host = if host.contains(':') && !host.starts_with('[') {
                        format!("[{host}]")
                    } else {
                        host.to_string()
                    };
                    match url.port() {
                        Some(port) => format!("{scheme}://{host}:{port}"),
                        None => format!("{scheme}://{host}"),
                    }
                }
                None => format!("{scheme}://"),
            }
        }
        Err(_) => sanitize_server_fallback(raw),
    }
}

fn sanitize_server_fallback(raw: &str) -> String {
    let trimmed = raw.trim();
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return String::new();
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    // Strip any userinfo component even when the URL failed to parse.
    let authority = authority.rsplit('@').next().unwrap_or_default();
    if scheme.is_empty() || authority.is_empty() {
        String::new()
    } else {
        format!("{scheme}://{authority}")
    }
}

/// Result of building a selected context client configuration.
pub struct ClientConnection {
    pub client: Client,
    pub namespace: String,
}

/// Build a kube client for `context` with bounded connect/read/write timeouts and no
/// hidden request retries. Context namespace defaults to `default` when unset/empty.
pub async fn build_client(
    paths: &[PathBuf],
    context: &str,
    timeout: Duration,
) -> Result<ClientConnection, AppError> {
    let kubeconfig = load_kubeconfig(paths)?;
    let selected = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .ok_or(ErrorCode::ContextNotFound)?;
    let namespace = selected
        .context
        .as_ref()
        .and_then(|ctx| ctx.namespace.as_deref())
        .map(str::trim)
        .filter(|namespace| !namespace.is_empty())
        .unwrap_or("default")
        .to_string();

    let mut config = kube::Config::from_custom_kubeconfig(
        kubeconfig,
        &KubeConfigOptions {
            context: Some(context.to_string()),
            cluster: None,
            user: None,
        },
    )
    .await
    .map_err(|error| classify_kubeconfig_error(&error))?;
    config.connect_timeout = Some(timeout);
    config.read_timeout = Some(timeout);
    config.write_timeout = Some(timeout);
    config.default_retry = false;

    let client = Client::try_from(config).map_err(|error| classify_kube_error(&error))?;
    Ok(ClientConnection { client, namespace })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{kubeconfig_yaml, temp_dir};
    use std::time::Duration;

    fn paths(list: &[&Path]) -> Vec<PathBuf> {
        list.iter().map(|path| path.to_path_buf()).collect()
    }

    #[test]
    fn resolves_default_and_kubeconfig_path_lists() {
        let env_value = std::env::join_paths([
            PathBuf::from("/tmp/first.yaml"),
            PathBuf::from("/tmp/second.yaml"),
        ])
        .unwrap();
        let env_paths = parse_kubeconfig_env(Some(&env_value));
        assert_eq!(
            env_paths,
            vec![
                PathBuf::from("/tmp/first.yaml"),
                PathBuf::from("/tmp/second.yaml")
            ]
        );

        let home = Path::new("/home/tester");
        let default_paths = resolve_paths(None, Some(home), None);
        assert_eq!(default_paths, vec![home.join(".kube").join("config")]);

        let from_env = resolve_paths(Some(&env_value), Some(home), None);
        assert_eq!(from_env, env_paths);

        let override_paths = vec![PathBuf::from("/tmp/override.yaml")];
        let from_override = resolve_paths(Some(&env_value), Some(home), Some(&override_paths));
        assert_eq!(from_override, override_paths);

        let empty_env = resolve_paths(Some(OsStr::new("")), Some(home), None);
        assert_eq!(empty_env, default_paths);
    }

    #[test]
    fn loads_and_merges_multiple_files_first_wins_with_current_context() {
        let dir = temp_dir("kubeconfig-merge");
        let first = dir.path().join("first.yaml");
        let second = dir.path().join("second.yaml");
        std::fs::write(
            &first,
            kubeconfig_yaml(
                "ctx-shared",
                &[(
                    "ctx-shared",
                    "cluster-shared",
                    "https://first.example:6443/secret?x=1#frag",
                    Some("team-a"),
                )],
                "SECRET_FIRST_TOKEN",
            ),
        )
        .unwrap();
        // current-context intentionally omitted in the second file; first-file value must remain.
        let yaml = "apiVersion: v1\nkind: Config\nclusters:\n- name: cluster-shared\n  cluster:\n    server: https://second.example:6443\n- name: cluster-second\n  cluster:\n    server: https://second-only.example:6443\ncontexts:\n- name: ctx-shared\n  context:\n    cluster: cluster-shared\n- name: ctx-second\n  context:\n    cluster: cluster-second\n    namespace: team-b\nusers:\n- name: user-shared\n  user:\n    token: SECRET_SECOND_TOKEN\n";
        std::fs::write(&second, yaml).unwrap();

        let loaded = list_contexts(&paths(&[&first, &second])).unwrap();
        assert_eq!(loaded.current_context.as_deref(), Some("ctx-shared"));
        assert_eq!(loaded.contexts.len(), 2);
        assert_eq!(loaded.contexts[0].name, "ctx-second");
        assert_eq!(loaded.contexts[0].cluster, "cluster-second");
        assert_eq!(
            loaded.contexts[0].server,
            "https://second-only.example:6443"
        );
        assert_eq!(loaded.contexts[0].namespace.as_deref(), Some("team-b"));
        assert!(!loaded.contexts[0].is_current);
        assert_eq!(loaded.contexts[1].name, "ctx-shared");
        assert_eq!(loaded.contexts[1].cluster, "cluster-shared");
        assert_eq!(loaded.contexts[1].server, "https://first.example:6443");
        assert_eq!(loaded.contexts[1].namespace.as_deref(), Some("team-a"));
        assert!(loaded.contexts[1].is_current);
    }

    #[test]
    fn sanitizes_server_urls_and_deduplicates_no_secrets() {
        assert_eq!(
            sanitize_server(
                "https://user:pass@api.example.com:6443/path/cluster?token=secret#frag"
            ),
            "https://api.example.com:6443"
        );
        assert_eq!(
            sanitize_server("http://127.0.0.1:8080/"),
            "http://127.0.0.1:8080"
        );
        assert_eq!(
            sanitize_server("https://[::1]:6443/x"),
            "https://[::1]:6443"
        );
        assert_eq!(sanitize_server("not a url"), "");
        assert_eq!(
            sanitize_server("https://user:pass@api.example.com/path"),
            "https://api.example.com"
        );

        let dir = temp_dir("kubeconfig-secrets");
        let file = dir.path().join("config.yaml");
        let secret_token = "AZH636_SECRET_TOKEN_MARKER";
        let secret_key = "AZH636_SECRET_CLIENT_KEY_MARKER";
        let yaml = format!(
            "apiVersion: v1\nkind: Config\ncurrent-context: ctx\nclusters:\n- name: cluster\n  cluster:\n    server: https://user:password@cluster.example:6443/path?x=1#frag\ncontexts:\n- name: ctx\n  context:\n    cluster: cluster\n    user: user\n    namespace: ''\nusers:\n- name: user\n  user:\n    token: {secret_token}\n    client-key-data: {secret_key}\n"
        );
        std::fs::write(&file, yaml).unwrap();
        let payload = list_contexts(&paths(&[&file])).unwrap();
        assert_eq!(payload.contexts.len(), 1);
        assert_eq!(payload.contexts[0].server, "https://cluster.example:6443");
        assert_eq!(payload.contexts[0].namespace, None);
        let json = serde_json::to_string(&payload).unwrap();
        assert!(!json.contains(secret_token));
        assert!(!json.contains(secret_key));
        assert!(!json.contains("password"));
        assert!(!json.contains("cluster.example/path"));
    }

    #[test]
    fn handles_empty_missing_and_invalid_kubeconfigs() {
        let dir = temp_dir("kubeconfig-errors");
        let empty = dir.path().join("empty.yaml");
        std::fs::write(&empty, "").unwrap();
        let payload = list_contexts(&paths(&[&empty])).unwrap();
        assert_eq!(payload.contexts, Vec::new());
        assert_eq!(payload.current_context, None);

        let missing = dir.path().join("missing.yaml");
        let missing_err = list_contexts(&paths(&[&missing])).unwrap_err();
        assert_eq!(missing_err.code, ErrorCode::KubeconfigMissing);
        assert!(!missing_err.message.contains("missing.yaml"));

        let invalid = dir.path().join("invalid.yaml");
        std::fs::write(&invalid, "clusters: [not valid").unwrap();
        let invalid_err = list_contexts(&paths(&[&invalid])).unwrap_err();
        assert_eq!(invalid_err.code, ErrorCode::KubeconfigInvalid);

        let no_paths = list_contexts(&[]).unwrap_err();
        assert_eq!(no_paths.code, ErrorCode::KubeconfigMissing);
    }

    #[tokio::test]
    async fn builds_selected_context_client_with_timeout_and_namespace_default() {
        let dir = temp_dir("kubeconfig-client");
        let file = dir.path().join("config.yaml");
        std::fs::write(
            &file,
            kubeconfig_yaml(
                "ctx-a",
                &[
                    (
                        "ctx-a",
                        "cluster-a",
                        "http://127.0.0.1:65534",
                        Some("team-a"),
                    ),
                    ("ctx-b", "cluster-b", "http://127.0.0.1:65533", None),
                ],
                "SECRET_BUILD_TOKEN",
            ),
        )
        .unwrap();

        let built = build_client(&paths(&[&file]), "ctx-a", Duration::from_millis(250))
            .await
            .unwrap();
        assert_eq!(built.namespace, "team-a");
        assert_eq!(built.client.default_namespace(), "team-a");

        let built = build_client(&paths(&[&file]), "ctx-b", Duration::from_millis(250))
            .await
            .unwrap();
        assert_eq!(built.namespace, "default");

        let missing_context = match build_client(
            &paths(&[&file]),
            "does-not-exist",
            Duration::from_millis(250),
        )
        .await
        {
            Ok(_) => panic!("unknown context should fail"),
            Err(error) => error,
        };
        assert_eq!(missing_context.code, ErrorCode::ContextNotFound);
    }
}
