//! Bridge between SSH transport layers and dockit's connection resolution.
//! Called by client factories BEFORE creating any database client.

use crate::ssh::config::SshConnectionConfig;
use crate::ssh::{start_transport_layers, TunnelManager};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

/// Resolved tunnel endpoint. The tunnel stays alive in TunnelManager
/// until the app exits — callers should NOT clean up after each use.
/// Multiple callers with the same SSH config + remote target share one tunnel.
pub struct TunnelEndpoint {
    pub host: String,
    pub port: u16,
    /// Local SOCKS5 proxy port when the tunnel runs in Socks5 mode
    /// (drivers keep the real hostname; None = port-forward mode).
    pub socks5_port: Option<u16>,
    pub local_port: Option<u16>,
}

/// SSH tunnels need a confirmed session and an active plan; without both, the
/// tunnel is dropped so the caller connects directly.
pub fn effective_ssh_tunnel<R: Runtime>(
    app: &AppHandle<R>,
    ssh_tunnel: Option<Value>,
) -> Option<Value> {
    if ssh_tunnel_allowed(app) {
        return ssh_tunnel;
    }
    let enabled = ssh_tunnel
        .as_ref()
        .and_then(|s| s.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if enabled {
        None
    } else {
        ssh_tunnel
    }
}

pub(crate) fn ssh_tunnel_allowed<R: Runtime>(app: &AppHandle<R>) -> bool {
    crate::entitlement::gate_ssh_tunnel(app).is_ok()
}

/// Resolve the SSH tunnel for a connection config in place: when enabled,
/// `host`/`port`/`endpointUrl` are rewritten to the local tunnel endpoint
/// and `sshTunnel` is removed; when disabled, `sshTunnel` is removed.
pub async fn resolve_ssh_in_place<R: Runtime>(
    app: &AppHandle<R>,
    config: &mut Value,
) -> Result<(), String> {
    if !ssh_tunnel_allowed(app) {
        if let Some(obj) = config.as_object_mut() {
            obj.remove("sshTunnel");
        }
        return Ok(());
    }

    let ssh = config.get("sshTunnel").cloned();
    let enabled = ssh
        .as_ref()
        .and_then(|s| s.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !enabled {
        if let Some(obj) = config.as_object_mut() {
            obj.remove("sshTunnel");
        }
        return Ok(());
    }

    let (remote_host, remote_port) = extract_remote_target(config);
    let original_host = config
        .get("host")
        .and_then(Value::as_str)
        .filter(|host| host.trim().starts_with("https://") || host.trim().starts_with("http://"))
        .unwrap_or(&remote_host)
        .to_owned();

    // DynamoDB region-only config: derive the AWS default endpoint so the
    // tunnel targets it and downstream clients read the rewritten local
    // endpoint (capability path otherwise bypasses the tunnel).
    if let Some(derived) = derive_region_endpoint(config) {
        if let Some(obj) = config.as_object_mut() {
            obj.insert("endpointUrl".to_string(), serde_json::json!(derived));
        }
    }

    // Read original endpointUrl before mutable borrow
    let has_endpoint_url = config.get("endpointUrl").and_then(|v| v.as_str()).is_some();
    let scheme = config
        .get("endpointUrl")
        .and_then(|v| v.as_str())
        .and_then(|u| url::Url::parse(u).ok())
        .map(|u| u.scheme().to_string())
        .filter(|s| s == "http" || s == "https")
        .unwrap_or_else(|| "http".to_string());

    // Force port-forward ONLY for DynamoDB plain-HTTP (local) targets.
    // The AWS SDK emits origin-form HTTP (not CONNECT) to a proxy, which our
    // SOCKS5/CONNECT tunnel cannot forward — so route it through a local
    // port-forward. ES and MongoDB never trigger this (gated by `type`),
    // so they keep SOCKS5/CONNECT. https DynamoDB (AWS) also keeps
    // SOCKS5/CONNECT (SigV4 + TLS need the real host).
    let force_port_forward = force_port_forward_for(config);

    let mongo = config
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|kind| kind.eq_ignore_ascii_case("mongodb"));
    let endpoint = resolve_tunnel(
        app,
        ssh.as_ref(),
        &remote_host,
        remote_port,
        force_port_forward,
        mongo,
    )
    .await?;
    if let Some(obj) = config.as_object_mut() {
        obj.remove("sshTunnel");
        let Some(local_port) = endpoint.local_port else {
            return Ok(());
        };
        let socks5_mode = endpoint.socks5_port.is_some();
        if !socks5_mode {
            obj.insert("host".to_string(), serde_json::json!(endpoint.host));
            obj.insert("port".to_string(), serde_json::json!(endpoint.port));
        }
        if has_endpoint_url && !socks5_mode {
            if scheme == "https" {
                obj.insert("tunnelLocalPort".to_string(), serde_json::json!(local_port));
            } else if let Some(url) = obj.get("endpointUrl").and_then(|v| v.as_str()) {
                let mut local = url::Url::parse(url).map_err(|e| e.to_string())?;
                local
                    .set_host(Some("127.0.0.1"))
                    .map_err(|e| e.to_string())?;
                local
                    .set_port(Some(local_port))
                    .map_err(|_| "Invalid local tunnel port")?;
                obj.insert("endpointUrl".to_string(), serde_json::json!(local.as_str()));
            }
        }
        if let Some(socks5_port) = endpoint.socks5_port {
            obj.insert(
                "socks5Proxy".to_string(),
                serde_json::json!(format!("127.0.0.1:{}", socks5_port)),
            );
        }
        obj.insert(
            "tunnelOriginalHost".to_string(),
            serde_json::json!(original_host),
        );
    }
    Ok(())
}

/// Decide whether to force port-forward tunnel mode for a connection.
///
/// Only DynamoDB plain-HTTP (local) targets need it: the AWS SDK emits
/// origin-form HTTP (not CONNECT) to a proxy, which a SOCKS5 proxy cannot
/// forward, so the client must talk plain HTTP to a local port-forward.
/// `type == "DYNAMODB"` is the primary gate (ES and MongoDB never force),
/// and within DynamoDB only `http://` (Local) forces — `https://` (AWS)
/// keeps SOCKS5/CONNECT so SigV4 signing and TLS see the real host.
/// Mirrors the `endpoint_is_http` check in `dynamo_client::dynamo_test_connection`.
fn force_port_forward_for(config: &Value) -> bool {
    let is_dynamodb = config
        .get("type")
        .and_then(|v| v.as_str())
        .map(|t| t.eq_ignore_ascii_case("DYNAMODB"))
        .unwrap_or(false);
    if !is_dynamodb {
        return false;
    }
    config
        .get("endpointUrl")
        .and_then(|v| v.as_str())
        .map(|u| u.starts_with("http://"))
        .unwrap_or(false)
}

/// Inverse of the `socks5Proxy` injection in `resolve_ssh_in_place` —
/// ssh_bridge owns both the injection and the parsing of this format.
pub(crate) fn parse_socks5_proxy(
    socks5_proxy: Option<&str>,
) -> Result<Option<(String, u16)>, String> {
    let Some(proxy) = socks5_proxy.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let (host, port_str) = proxy
        .rsplit_once(':')
        .ok_or_else(|| format!("Invalid socks5Proxy (no port separator): {}", proxy))?;
    let port: u16 = port_str
        .parse()
        .map_err(|e| format!("Invalid socks5Proxy port '{}': {}", port_str, e))?;
    Ok(Some((host.to_string(), port)))
}

pub fn extract_remote_target(config: &Value) -> (String, u16) {
    let obj = match config.as_object() {
        Some(o) => o,
        None => return ("localhost".into(), 443),
    };

    if let Some(uri) = obj.get("uri").and_then(Value::as_str) {
        if let Ok(url) = url::Url::parse(uri) {
            if url.scheme() == "mongodb" {
                if let Some(host) = url.host_str() {
                    return (host.to_owned(), url.port().unwrap_or(27017));
                }
            }
        }
    }

    if let (Some(host), Some(port)) = (
        obj.get("host").and_then(|v| v.as_str()),
        obj.get("port").and_then(|v| v.as_u64()),
    ) {
        let host = host.trim();
        if let Ok(url) = url::Url::parse(host) {
            if matches!(url.scheme(), "http" | "https") {
                if let Some(host) = url.host_str() {
                    return (host.to_owned(), url.port().unwrap_or(port as u16));
                }
            }
        }
        return (host.to_owned(), port as u16);
    }

    if let Some(url_str) = obj.get("endpointUrl").and_then(|v| v.as_str()) {
        if let Ok(parsed) = url::Url::parse(url_str) {
            let host = parsed.host_str().unwrap_or("localhost").to_string();
            let port = parsed.port_or_known_default().unwrap_or(443);
            return (host, port);
        }
    }

    // DynamoDB region-only fallback: derive the AWS default endpoint when no
    // host/port/endpointUrl is configured. ES/Mongo never reach here (they
    // always carry host/port and have no `region` field on their config).
    if let Some(region) = obj.get("region").and_then(|v| v.as_str()) {
        if !region.is_empty() {
            return (format!("dynamodb.{}.amazonaws.com", region), 443);
        }
    }

    ("localhost".into(), 443)
}

/// Derive the AWS default DynamoDB endpoint for region-only configs (no
/// host/port/endpointUrl). Returns None for any other config shape.
fn derive_region_endpoint(config: &Value) -> Option<String> {
    let has_host = config
        .get("host")
        .and_then(|v| v.as_str())
        .map(|h| !h.is_empty())
        .unwrap_or(false);
    let has_endpoint = config
        .get("endpointUrl")
        .and_then(|v| v.as_str())
        .map(|u| !u.is_empty())
        .unwrap_or(false);
    if has_host || has_endpoint {
        return None;
    }
    config
        .get("region")
        .and_then(|v| v.as_str())
        .filter(|r| !r.is_empty())
        .map(|region| format!("https://dynamodb.{}.amazonaws.com", region))
}

/// Resolve SSH tunnel to a local endpoint. The tunnel stays alive in
/// TunnelManager and is reused for subsequent calls with the same config.
/// Callers use `endpoint.host` / `endpoint.port` and do NOT clean up.
///
/// `force_port_forward` forces port-forward mode (plain-HTTP targets like
/// DynamoDB Local).
pub async fn resolve_ssh_tunnel<R: Runtime>(
    app: &AppHandle<R>,
    ssh: Option<&Value>,
    host: &str,
    port: u16,
    force_port_forward: bool,
) -> Result<TunnelEndpoint, String> {
    resolve_tunnel(app, ssh, host, port, force_port_forward, false).await
}

pub async fn resolve_mongo_tunnel<R: Runtime>(
    app: &AppHandle<R>,
    ssh: Option<&Value>,
    host: &str,
    port: u16,
) -> Result<TunnelEndpoint, String> {
    resolve_tunnel(app, ssh, host, port, false, true).await
}

async fn resolve_tunnel<R: Runtime>(
    app: &AppHandle<R>,
    ssh: Option<&Value>,
    host: &str,
    port: u16,
    force_port_forward: bool,
    mongo: bool,
) -> Result<TunnelEndpoint, String> {
    let direct = TunnelEndpoint {
        host: host.to_owned(),
        port,
        socks5_port: None,
        local_port: None,
    };
    let Some(ssh) = ssh.filter(|_| ssh_tunnel_allowed(app)) else {
        return Ok(direct);
    };
    let config = SshConnectionConfig::decode(ssh.clone())?;
    let layers = crate::ssh::transport::saved_layers(app, config)?;
    let dynamic = crate::ssh::transport::dynamic_forward(&layers, !force_port_forward);
    // The owner follows the authored configuration. The pool separately keys
    // reuse by ordered, resolved endpoints and forwarding parameters.
    let owner = tunnel_owner(ssh, host, port, force_port_forward);
    let tunnels = app.state::<TunnelManager>();
    let Some(local_port) = start_transport_layers(
        &owner,
        &layers,
        host,
        port,
        tunnels.inner(),
        force_port_forward,
    )
    .await?
    else {
        return Ok(direct);
    };
    let proxy_port = if mongo && !dynamic {
        // Keep the LAN listener a fixed-target forward. The MongoDB driver
        // uses a separate loopback proxy so TLS sees the original name.
        let loopback = layers
            .into_iter()
            .map(|layer| {
                let crate::ssh::TransportLayerConfig::Ssh(mut config) = layer;
                config.expose_lan = false;
                crate::ssh::TransportLayerConfig::Ssh(config)
            })
            .collect::<Vec<_>>();
        start_transport_layers(
            &format!("{owner}:mongo"),
            &loopback,
            host,
            port,
            tunnels.inner(),
            false,
        )
        .await?
    } else {
        dynamic.then_some(local_port)
    };
    let proxied = proxy_port.is_some();
    Ok(TunnelEndpoint {
        host: if proxied {
            host.to_owned()
        } else {
            "127.0.0.1".into()
        },
        port: if proxied { port } else { local_port },
        socks5_port: proxy_port,
        local_port: Some(local_port),
    })
}

fn tunnel_owner(ssh: &Value, host: &str, port: u16, force_local: bool) -> String {
    use std::{collections::hash_map::RandomState, hash::BuildHasher, sync::LazyLock};
    static HASHER: LazyLock<RandomState> = LazyLock::new(RandomState::new);
    format!(
        "ssh:{:016x}",
        HASHER.hash_one((ssh.to_string(), host, port, force_local))
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tunnel_owner_preserves_hop_order_and_forwarding_mode() {
        let first = json!({"profileIds": ["a", "b"]});
        let reversed = json!({"profileIds": ["b", "a"]});
        assert_ne!(
            tunnel_owner(&first, "db", 80, false),
            tunnel_owner(&reversed, "db", 80, false)
        );
        assert_ne!(
            tunnel_owner(&first, "db", 80, false),
            tunnel_owner(&first, "db", 80, true)
        );
    }

    #[test]
    fn test_extract_remote_target_from_host_port() {
        let config = json!({"host": "db.example.com", "port": 5432});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "db.example.com");
        assert_eq!(port, 5432);
    }

    #[test]
    fn test_extract_remote_target_from_endpoint_url() {
        let config = json!({"endpointUrl": "https://my-cluster.us-east-1.es.amazonaws.com:443"});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "my-cluster.us-east-1.es.amazonaws.com");
        assert_eq!(port, 443);
    }

    #[test]
    fn test_extract_remote_target_region_fallback() {
        let config = json!({"region": "us-east-1"});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "dynamodb.us-east-1.amazonaws.com");
        assert_eq!(port, 443);
    }

    #[test]
    fn test_extract_remote_target_region_fallback_skipped_when_host_present() {
        let config = json!({"region": "us-east-1", "host": "es.corp", "port": 9200});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "es.corp");
        assert_eq!(port, 9200);
    }

    #[test]
    fn test_extract_remote_target_region_fallback_skipped_when_endpoint_present() {
        let config = json!({"region": "us-east-1", "endpointUrl": "https://ddb.corp:8000"});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "ddb.corp");
        assert_eq!(port, 8000);
    }

    #[test]
    fn test_derive_region_endpoint_region_only() {
        let config = json!({"region": "us-west-2"});
        assert_eq!(
            derive_region_endpoint(&config).as_deref(),
            Some("https://dynamodb.us-west-2.amazonaws.com")
        );
    }

    #[test]
    fn test_derive_region_endpoint_none_when_host_or_endpoint_present() {
        assert_eq!(derive_region_endpoint(&json!({"host": "h"})), None);
        assert_eq!(
            derive_region_endpoint(&json!({"endpointUrl": "http://x"})),
            None
        );
        assert_eq!(derive_region_endpoint(&json!({"region": ""})), None);
        assert_eq!(derive_region_endpoint(&json!({})), None);
    }

    #[test]
    fn test_extract_remote_target_fallback_defaults() {
        let config = json!({});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "localhost");
        assert_eq!(port, 443);
    }

    #[test]
    fn test_extract_remote_target_endpoint_url_without_port() {
        let config = json!({"endpointUrl": "http://bastion.internal"});
        let (host, port) = extract_remote_target(&config);
        assert_eq!(host, "bastion.internal");
        assert_eq!(port, 80);
    }

    #[test]
    fn test_parse_socks5_proxy_none() {
        assert_eq!(parse_socks5_proxy(None).unwrap(), None);
    }

    #[test]
    fn test_parse_socks5_proxy_empty() {
        assert_eq!(parse_socks5_proxy(Some("")).unwrap(), None);
    }

    #[test]
    fn test_parse_socks5_proxy_default_localhost() {
        assert_eq!(
            parse_socks5_proxy(Some("127.0.0.1:51234")).unwrap(),
            Some(("127.0.0.1".to_string(), 51234))
        );
    }

    #[test]
    fn test_parse_socks5_proxy_custom_host() {
        assert_eq!(
            parse_socks5_proxy(Some("10.0.0.5:1080")).unwrap(),
            Some(("10.0.0.5".to_string(), 1080))
        );
    }

    #[test]
    fn test_parse_socks5_proxy_no_colon() {
        let err = parse_socks5_proxy(Some("invalid")).unwrap_err();
        assert!(err.contains("no port separator"), "got: {}", err);
    }

    #[test]
    fn test_parse_socks5_proxy_bad_port() {
        let err = parse_socks5_proxy(Some("127.0.0.1:abc")).unwrap_err();
        assert!(err.contains("Invalid socks5Proxy port"), "got: {}", err);
    }

    #[test]
    fn test_parse_socks5_proxy_empty_port() {
        assert!(parse_socks5_proxy(Some("127.0.0.1:")).is_err());
    }

    #[test]
    fn test_force_port_forward_for_dynamodb_local_http() {
        assert!(force_port_forward_for(
            &json!({"type": "DYNAMODB", "endpointUrl": "http://localhost:8000"})
        ));
    }

    #[test]
    fn test_force_port_forward_for_dynamodb_aws_https_false() {
        assert!(!force_port_forward_for(
            &json!({"type": "DYNAMODB", "endpointUrl": "https://dynamodb.us-east-1.amazonaws.com"})
        ));
    }

    #[test]
    fn test_force_port_forward_for_dynamodb_case_insensitive_type() {
        assert!(force_port_forward_for(
            &json!({"type": "dynamodb", "endpointUrl": "http://localhost:8000"})
        ));
    }

    #[test]
    fn test_force_port_forward_for_mongo_false() {
        // MongoDB config shape — never force, regardless of endpointUrl.
        assert!(!force_port_forward_for(
            &json!({"type": "MONGODB", "host": "mongo.example.com", "port": 27017, "database": "app"})
        ));
        // Even a Mongo config that happens to carry an http endpointUrl must
        // not force — the MongoDB driver issues CONNECT through a proxy.
        assert!(!force_port_forward_for(
            &json!({"type": "MONGODB", "endpointUrl": "http://mongo.example.com:27017"})
        ));
    }

    #[test]
    fn test_force_port_forward_for_es_false() {
        assert!(!force_port_forward_for(
            &json!({"type": "ELASTICSEARCH", "host": "es.example.com", "port": 9200, "protocol": "https"})
        ));
        assert!(!force_port_forward_for(
            &json!({"type": "OPENSEARCH", "host": "es.example.com", "port": 9200, "protocol": "http"})
        ));
    }

    #[test]
    fn test_force_port_forward_for_dynamodb_without_endpoint_url_false() {
        // DynamoDB with no endpointUrl (e.g. raw host:port not yet derived):
        // do not force — consistent with dynamo_client::dynamo_test_connection,
        // which also returns false when endpointUrl is absent.
        assert!(!force_port_forward_for(
            &json!({"type": "DYNAMODB", "host": "localhost", "port": 8000})
        ));
    }

    #[test]
    fn test_force_port_forward_for_missing_type_false() {
        assert!(!force_port_forward_for(
            &json!({"endpointUrl": "http://localhost:8000"})
        ));
        assert!(!force_port_forward_for(&json!({})));
    }
    #[test]
    fn extract_remote_target_prefers_host_port_and_parses_endpoint_url() {
        let config = serde_json::json!({ "host": "es.example.com", "port": 9200 });
        assert_eq!(
            extract_remote_target(&config),
            ("es.example.com".to_string(), 9200)
        );

        let from_url = serde_json::json!({ "endpointUrl": "https://search.aws.io:8443" });
        assert_eq!(
            extract_remote_target(&from_url),
            ("search.aws.io".to_string(), 8443)
        );
    }

    #[test]
    fn extract_remote_target_defaults_for_missing_or_invalid_config() {
        assert_eq!(
            extract_remote_target(&serde_json::Value::Null),
            ("localhost".to_string(), 443)
        );
        assert_eq!(
            extract_remote_target(&serde_json::json!({ "endpointUrl": "not a url" })),
            ("localhost".to_string(), 443)
        );
    }

    fn mock_app(
        state: crate::entitlement::EntitlementState,
    ) -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app")
    }

    fn enabled_tunnel() -> Value {
        json!({
            "enabled": true,
            "inline": { "host": "bastion", "port": 22, "username": "jump" }
        })
    }

    #[test]
    fn a_tunnel_is_allowed_only_for_a_confirmed_session_and_an_active_plan() {
        let unsigned = crate::entitlement::EntitlementState::load(None);
        unsigned.grant_active_plan_for_test();
        let cached_only = mock_app(unsigned);
        assert!(!ssh_tunnel_allowed(cached_only.handle()));

        let signed_out = mock_app(crate::entitlement::EntitlementState::load(None));
        assert!(!ssh_tunnel_allowed(signed_out.handle()));

        let session_only = crate::entitlement::EntitlementState::load(None);
        session_only.confirm_session();
        let free = mock_app(session_only);
        assert!(!ssh_tunnel_allowed(free.handle()));

        let paid = crate::entitlement::EntitlementState::load(None);
        paid.confirm_session();
        paid.grant_active_plan_for_test();
        let ultimate = mock_app(paid);
        assert!(ssh_tunnel_allowed(ultimate.handle()));
    }

    #[test]
    fn an_enabled_tunnel_is_dropped_unless_this_run_may_use_it() {
        let blocked = mock_app(crate::entitlement::EntitlementState::load(None));
        assert!(effective_ssh_tunnel(blocked.handle(), Some(enabled_tunnel())).is_none());
        let disabled = json!({"enabled": false});
        assert_eq!(
            effective_ssh_tunnel(blocked.handle(), Some(disabled.clone())).as_ref(),
            Some(&disabled)
        );
        assert!(effective_ssh_tunnel(blocked.handle(), None).is_none());

        let paid = crate::entitlement::EntitlementState::load(None);
        paid.confirm_session();
        paid.grant_active_plan_for_test();
        let ultimate = mock_app(paid);
        let kept = effective_ssh_tunnel(ultimate.handle(), Some(enabled_tunnel()));
        assert_eq!(kept.and_then(|v| v["enabled"].as_bool()), Some(true));
    }

    #[tokio::test]
    async fn resolve_ssh_in_place_strips_a_saved_tunnel_without_a_live_plan() {
        let cached = crate::entitlement::EntitlementState::load(None);
        cached.grant_active_plan_for_test();
        let app = mock_app(cached);
        let mut config = json!({
            "host": "db.internal",
            "port": 27017,
            "sshTunnel": enabled_tunnel(),
        });

        resolve_ssh_in_place(app.handle(), &mut config)
            .await
            .expect("dropping the tunnel does not connect");

        assert!(config.get("sshTunnel").is_none());
        assert_eq!(config["host"], "db.internal");
        assert_eq!(config["port"], 27017);
    }

    #[tokio::test]
    async fn resolve_ssh_in_place_leaves_a_non_object_config_alone() {
        let app = mock_app(crate::entitlement::EntitlementState::load(None));
        let mut config = Value::Null;
        resolve_ssh_in_place(app.handle(), &mut config)
            .await
            .unwrap();
        assert!(config.is_null());
    }

    #[tokio::test]
    async fn resolve_ssh_in_place_drops_a_disabled_tunnel_when_the_plan_allows_ssh() {
        let paid = crate::entitlement::EntitlementState::load(None);
        paid.confirm_session();
        paid.grant_active_plan_for_test();
        let app = mock_app(paid);
        let mut config = json!({
            "host": "db.internal",
            "port": 27017,
            "sshTunnel": { "enabled": false },
        });

        resolve_ssh_in_place(app.handle(), &mut config)
            .await
            .unwrap();

        assert!(config.get("sshTunnel").is_none());
        assert_eq!(config["host"], "db.internal");
    }
}
