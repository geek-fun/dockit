use std::collections::HashMap;
use std::net::SocketAddr;
use std::str::FromStr;
use std::sync::OnceLock;

use crate::common::http_client::{create_http_client, format_host_header, is_ip_literal};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, HOST};
use serde::Deserialize;
use serde_json::{json, Value};

static SECURE_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static INSECURE_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

#[derive(Deserialize)]
struct Agent {
    ssl: bool,
    http_proxy: Option<String>,
}

#[derive(Deserialize)]
pub struct FetchApiOptions {
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    agent: Agent,
}

/// Tunnel routing info for a request: keep the original hostname in the URL
/// (SNI / certificate validation) while TCP goes to the local tunnel port
/// (port-forward mode) or through the local SOCKS5 proxy (Socks5 mode).
struct TunnelTarget {
    hostname: String,
    original_port: Option<u16>,
    local_port: u16,
    socks5_proxy: Option<String>,
}

fn headermap_from_hashmap<'a, I, S>(headers: I) -> HeaderMap
where
    I: Iterator<Item = (S, S)> + 'a,
    S: AsRef<str> + 'a,
{
    headers
        .map(|(name, val)| {
            (
                HeaderName::from_str(name.as_ref()),
                HeaderValue::from_str(val.as_ref()),
            )
        })
        // We ignore the errors here. If you want to get a list of failed conversions, you can use Iterator::partition
        // to help you out here
        .filter(|(k, v)| k.is_ok() && v.is_ok())
        .map(|(k, v)| (k.unwrap(), v.unwrap()))
        .collect()
}

/// Categorize a reqwest error into a user-friendly type and message
fn categorize_request_error(e: &reqwest::Error) -> (&'static str, String) {
    let url_hint = e
        .url()
        .map(|u| u.host_str().unwrap_or("unknown"))
        .unwrap_or("unknown");
    let raw = format!("{}", e);

    if e.is_connect() {
        // Drill into source chain for more specific errors
        let source_chain = format!("{:?}", e);

        if source_chain.contains("dns error")
            || source_chain.contains("Name or service not known")
            || source_chain.contains("nodename nor servname provided")
            || source_chain.contains("getaddrinfo")
            || source_chain.contains("No such host")
            || source_chain.contains("failed to lookup address")
        {
            return (
                "DNS_ERROR",
                format!("Cannot resolve hostname '{}'. Please verify the host address is correct and the DNS is reachable.", url_hint),
            );
        }

        if source_chain.contains("Connection refused")
            || source_chain.contains("connection refused")
        {
            return (
                "CONNECTION_REFUSED",
                format!("Connection refused by '{}'. Please verify the host and port are correct and the service is running.", url_hint),
            );
        }

        if source_chain.contains("certificate")
            || source_chain.contains("SSL")
            || source_chain.contains("tls")
            || source_chain.contains("HandshakeFailure")
            || source_chain.contains("CertificateRequired")
        {
            return (
                "SSL_ERROR",
                format!("SSL/TLS error connecting to '{}'. Try disabling SSL verification or check the server's certificate.", url_hint),
            );
        }

        return (
            "CONNECTION_ERROR",
            format!("Failed to connect to '{}'. Please check the host, port, and network connectivity. Detail: {}", url_hint, raw),
        );
    }

    if e.is_timeout() {
        return (
            "TIMEOUT",
            format!("Connection to '{}' timed out. The server may be unreachable or too slow to respond.", url_hint),
        );
    }

    if e.is_request() {
        return (
            "REQUEST_ERROR",
            format!(
                "Invalid request to '{}'. Please check the connection settings. Detail: {}",
                url_hint, raw
            ),
        );
    }

    (
        "UNKNOWN_ERROR",
        format!("Unexpected error connecting to '{}': {}", url_hint, raw),
    )
}

fn request_target(
    url: &str,
    saved: Option<&Value>,
    revision: Option<&str>,
) -> Result<url::Url, String> {
    let expected = saved
        .map(|saved| -> Result<_, String> {
            if saved["authType"] == "aws" {
                return Err("Use the signed AWS request path".into());
            }
            crate::common::safety::verify_revision(saved, revision)?;
            url::Url::parse(&crate::common::es::build_es_base_url(saved)?)
                .map_err(|_| "Invalid saved endpoint".into())
        })
        .transpose()?;
    let target = if crate::common::es::split_host(url).0.is_some() {
        url::Url::parse(url)
    } else {
        let scheme = expected.as_ref().map_or("http", url::Url::scheme);
        url::Url::parse(&format!("{scheme}://{url}"))
    }
    .map_err(|_| "Invalid target URL")?;
    if expected.is_some_and(|base| target.origin() != base.origin()) {
        return Err("The saved connection changed. Reopen it before continuing.".into());
    }
    Ok(target)
}

#[tauri::command]
pub async fn fetch_api<R: tauri::Runtime>(
    import_batch: Option<crate::common::imports::ImportBatch>,
    app: tauri::AppHandle<R>,
    url: String,
    options: FetchApiOptions,
    connection_id: Option<String>,
    revision: Option<String>,
    ssh_tunnel: Option<Value>,
    entitlement: tauri::State<'_, crate::entitlement::EntitlementState>,
) -> Result<String, String> {
    let saved = connection_id
        .as_deref()
        .map(|id| crate::common::connection_resolver::ConnectionResolver::resolve(&app, id))
        .transpose()?;
    let target = request_target(&url, saved.as_ref(), revision.as_deref())?;
    let url = target.to_string();
    let mut checked = None;
    let read = crate::common::safety::search_read(&options.method, target.path());
    if let Some(saved) = saved {
        let checked_target = if let Some(batch) = import_batch {
            if target.query().is_some()
                || target.fragment().is_some()
                || !target.username().is_empty()
                || target.password().is_some()
                || options
                    .agent
                    .http_proxy
                    .as_deref()
                    .is_some_and(|p| !p.is_empty())
                || ssh_tunnel.as_ref().filter(|t| t["enabled"] == true)
                    != saved.get("sshTunnel").filter(|t| t["enabled"] == true)
            {
                return Err("Import route does not match the saved connection".into());
            }
            batch.search(
                &saved,
                &options.method,
                target.path(),
                options.body.as_deref(),
            )?
        } else {
            crate::common::safety::guard(
                &app,
                &saved,
                "Editor",
                &format!("{} {}", options.method, target.path()),
                &json!({"body":options.body}),
                read,
            )
            .await?
        };
        checked = Some(checked_target);
    } else if !read {
        return Err("Select a saved connection before running this request".into());
    }
    let ssh_tunnel = crate::common::ssh_bridge::effective_ssh_tunnel(&app, ssh_tunnel);
    let (final_url, tunnel) = if let Some(ref ssh_config) = ssh_tunnel {
        resolve_url_via_ssh(&app, &url, ssh_config).await?
    } else {
        (url, None)
    };
    if options
        .agent
        .http_proxy
        .as_deref()
        .is_some_and(|proxy| !proxy.is_empty())
    {
        crate::entitlement::ensure_local_ultimate(&entitlement, "HTTP/SOCKS proxy")?;
    }

    if let Some(checked_target) = checked {
        checked_target.ensure_current(&app)?;
    }
    fetch_raw(&final_url, &options, tunnel, None).await
}

async fn fetch_raw(
    url: &str,
    options: &FetchApiOptions,
    tunnel: Option<TunnelTarget>,
    extra_root_certs: Option<Vec<reqwest::Certificate>>,
) -> Result<String, String> {
    // When URL points to localhost (e.g. SSH tunnel), bypass proxy
    let is_local = url.contains("127.0.0.1") || url.contains("localhost");
    let proxy_url = if is_local {
        None
    } else {
        options.agent.http_proxy.clone()
    };
    let has_explicit_proxy = proxy_url.as_deref().is_some_and(|p| !p.is_empty());
    let mut request_url = url.to_string();
    let mut headers = headermap_from_hashmap(options.headers.iter());
    let client = if let Some(t) = tunnel {
        // Tunneled requests route HTTPS through the local dynamic proxy
        // (preserving TLS SNI, IP SANs, and original port). Fixed-target
        // plain-HTTP / IP-literal forwards connect directly to 127.0.0.1
        // because hyper-util skips custom DNS resolvers for IP literals.
        match t.socks5_proxy {
            Some(proxy) => create_http_client(
                "manual",
                Some(format!("socks5h://{}", proxy)),
                Some(options.agent.ssl),
                None,
                None,
                extra_root_certs,
            ),
            None => {
                let normalized_url = if request_url.contains("://") {
                    request_url.clone()
                } else {
                    format!("http://{request_url}")
                };
                let parsed = url::Url::parse(&normalized_url).ok();
                let is_plain_http = parsed
                    .as_ref()
                    .is_some_and(|parsed| parsed.scheme() == "http");
                if is_plain_http || is_ip_literal(&t.hostname) {
                    if let Some(mut direct) = parsed {
                        let default_port = if direct.scheme() == "https" { 443 } else { 80 };
                        let _ = direct.set_host(Some("127.0.0.1"));
                        let _ = direct.set_port(Some(t.local_port));
                        request_url = direct.to_string();
                        if !headers.contains_key(HOST) {
                            if let Some(host_header) =
                                format_host_header(&t.hostname, t.original_port, default_port)
                            {
                                if let Ok(value) = HeaderValue::from_str(&host_header) {
                                    headers.insert(HOST, value);
                                }
                            }
                        }
                    }
                    create_http_client(
                        "none",
                        None,
                        Some(options.agent.ssl),
                        None,
                        None,
                        extra_root_certs,
                    )
                } else {
                    create_http_client(
                        "none",
                        None,
                        Some(options.agent.ssl),
                        None,
                        Some((t.hostname, SocketAddr::from(([127, 0, 0, 1], t.local_port)))),
                        extra_root_certs,
                    )
                }
            }
        }
    } else if has_explicit_proxy {
        create_http_client(
            "manual",
            proxy_url,
            Some(options.agent.ssl),
            None,
            None,
            None,
        )
    } else if is_local {
        create_http_client("none", None, Some(options.agent.ssl), None, None, None)
    } else if options.agent.ssl {
        SECURE_CLIENT
            .get_or_init(|| create_http_client("system", None, Some(true), None, None, None))
            .clone()
    } else {
        INSECURE_CLIENT
            .get_or_init(|| create_http_client("system", None, Some(false), None, None, None))
            .clone()
    };

    let response = client
        .request(
            reqwest::Method::from_bytes(options.method.as_bytes()).unwrap(),
            &request_url,
        )
        .headers(headers)
        .body(options.body.clone().unwrap_or_default())
        .send()
        .await;

    match response {
        Ok(resp) => {
            let status_code = resp.status().as_u16();
            let is_success = resp.status().is_success();
            let body = resp.text().await;
            match body {
                Ok(body) => {
                    let data: serde_json::Value =
                        serde_json::from_str(&body).unwrap_or(json!(&body));
                    let message = if is_success {
                        "Success".to_string()
                    } else {
                        format!("Failed to fetch API (HTTP {})", status_code)
                    };
                    let result = json!({
                        "status": status_code,
                        "message": message,
                        "data": data
                    });
                    Ok(result.to_string())
                }
                Err(e) => {
                    let result = json!({
                        "status": 500,
                        "message": format!("Failed to read response body {}", e),
                        "data": Option::<serde_json::Value>::None,
                    });
                    Err(result.to_string())
                }
            }
        }
        Err(e) => {
            let (error_type, user_message) = categorize_request_error(&e);
            let result = json!({
                "status": 500,
                "message": user_message,
                "error_type": error_type,
                "data": Option::<serde_json::Value>::None,
            });
            Err(result.to_string())
        }
    }
}

/// Resolve SSH tunnel and keep the original URL hostname (TLS SNI /
/// certificate validation) while routing TCP through the local tunnel
/// endpoint via a DNS override. When tunneled, the URL port is rewritten
/// to the local tunnel port: reqwest always uses the URL port for the
/// connection (the resolve() override only replaces the IP).
async fn resolve_url_via_ssh<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: &str,
    ssh_config: &Value,
) -> Result<(String, Option<TunnelTarget>), String> {
    use crate::common::ssh_bridge::resolve_ssh_tunnel;
    use url::Url;

    // Frontend buildURL() produces scheme-less URLs like "host:port/path".
    // Url::parse needs a scheme, so prepend http:// if missing.
    let normalized = if url.contains("://") {
        url.to_string()
    } else {
        format!("http://{}", url)
    };
    let parsed = Url::parse(&normalized).map_err(|e| format!("Invalid URL: {}", e))?;
    let host = parsed.host_str().unwrap_or("localhost").to_string();
    let port = parsed.port_or_known_default().unwrap_or(9200);

    let endpoint = resolve_ssh_tunnel(
        app,
        Some(ssh_config),
        &host,
        port,
        parsed.scheme() == "http",
    )
    .await?;
    let local_port = endpoint.local_port;
    let socks5_proxy = endpoint.socks5_port.map(|p| format!("127.0.0.1:{p}"));
    let tunnel = local_port.map(|local_port| TunnelTarget {
        hostname: host.clone(),
        original_port: Some(port),
        local_port,
        socks5_proxy,
    });

    // Dynamic proxy mode keeps the URL untouched (real host + real port):
    // TLS sees the real hostname/IP. Fixed-target cleartext HTTP / IP-literal
    // forwards rewrite to 127.0.0.1:<local_port> directly.
    let final_url = if local_port.is_some() && endpoint.socks5_port.is_none() {
        let mut tunneled = parsed;
        if tunneled.scheme() == "http" || is_ip_literal(&host) {
            tunneled
                .set_host(Some("127.0.0.1"))
                .map_err(|_| "Failed to set tunnel host".to_string())?;
        }
        tunneled
            .set_port(Some(endpoint.port))
            .map_err(|_| "Failed to set tunnel port".to_string())?;
        tunneled.to_string()
    } else {
        url.to_string()
    };

    Ok((final_url, tunnel))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// S2: a tunneled HTTPS request must keep the original hostname for TLS
    /// (SNI / certificate validation) while TCP goes to the local tunnel
    /// endpoint. reqwest resolves the IP via the override but uses the URL
    /// port, so the tunneled URL carries the local tunnel port (regression
    /// for #472 — the legacy bare-IP URL fails the handshake, proven by
    /// tls_test_server::negative_control).
    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_fetch_raw_tunnel_preserves_hostname_for_tls() {
        use crate::common::tls_test_server::{spawn_tls_server, test_root_certificate};

        let addr = spawn_tls_server().await;
        let tunnel = TunnelTarget {
            hostname: "es.example.com".to_string(),
            original_port: None,
            local_port: addr.port(),
            socks5_proxy: None,
        };
        let options = FetchApiOptions {
            method: "GET".to_string(),
            headers: HashMap::new(),
            body: None,
            agent: Agent {
                ssl: true,
                http_proxy: None,
            },
        };

        let result = fetch_raw(
            &format!("https://es.example.com:{}/", addr.port()),
            &options,
            Some(tunnel),
            Some(vec![test_root_certificate()]),
        )
        .await;

        assert!(
            result.is_ok(),
            "tunneled TLS fetch must succeed, got: {:?}",
            result.err()
        );
        assert!(result.unwrap().contains("\"status\":200"));
    }

    /// S4: Socks5 mode routes through a real local SOCKS5 proxy while the
    /// URL keeps the real hostname (wiremock as the target server).
    #[tokio::test]
    async fn test_fetch_raw_socks5_via_real_socks5_proxy() {
        use async_trait::async_trait;
        use data_studio_agent::net::{
            dial::Dialer,
            forward::{start_dynamic, DynamicProtocol},
            DuplexStream, NetError,
        };
        use std::sync::Arc;
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"socks5":"ok"}"#))
            .mount(&server)
            .await;

        struct TestDialer(SocketAddr);
        #[async_trait]
        impl Dialer for TestDialer {
            async fn dial(&self, host: &str, port: u16) -> Result<Box<dyn DuplexStream>, NetError> {
                assert_eq!(host, "es.example.com");
                assert_eq!(port, self.0.port());
                let stream = tokio::net::TcpStream::connect(self.0)
                    .await
                    .map_err(|e| NetError::Connect(e.to_string()))?;
                Ok(Box::new(stream))
            }
        }
        let proxy = start_dynamic(
            Arc::new(TestDialer(*server.address())),
            ([127, 0, 0, 1], 0).into(),
            DynamicProtocol::Socks5,
        )
        .await
        .unwrap();
        let socks_port = proxy.listen.port();

        let tunnel = TunnelTarget {
            hostname: "es.example.com".to_string(),
            original_port: None,
            local_port: 0,
            socks5_proxy: Some(format!("127.0.0.1:{}", socks_port)),
        };
        let options = FetchApiOptions {
            method: "GET".to_string(),
            headers: HashMap::new(),
            body: None,
            agent: Agent {
                ssl: false,
                http_proxy: None,
            },
        };

        let result = fetch_raw(
            &format!("http://es.example.com:{}/", server.address().port()),
            &options,
            Some(tunnel),
            None,
        )
        .await;

        assert!(
            result.is_ok(),
            "Socks5 fetch must succeed, got: {:?}",
            result.err()
        );
        assert!(result.unwrap().contains("socks5"));
    }

    /// S3: plain-HTTP tunneled request routes through the local tunnel
    /// endpoint via the resolve() override (wiremock on 127.0.0.1).
    #[tokio::test]
    async fn test_fetch_raw_tunnel_plain_http_via_wiremock() {
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"hello":"world"}"#))
            .mount(&server)
            .await;

        let tunnel = TunnelTarget {
            hostname: "es.example.com".to_string(),
            original_port: None,
            local_port: server.address().port(),
            socks5_proxy: None,
        };
        let options = FetchApiOptions {
            method: "GET".to_string(),
            headers: HashMap::new(),
            body: None,
            agent: Agent {
                ssl: false,
                http_proxy: None,
            },
        };

        let result = fetch_raw(
            &format!("http://es.example.com:{}/", server.address().port()),
            &options,
            Some(tunnel),
            None,
        )
        .await;

        assert!(
            result.is_ok(),
            "tunneled HTTP fetch must succeed, got: {:?}",
            result.err()
        );
        assert!(result.unwrap().contains("hello"));
    }

    #[tokio::test]
    async fn test_fetch_raw_tunnel_plain_http_ip_literals_reach_local_tunnel() {
        use wiremock::matchers::{header, method};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        for (raw_host, expected_host_header) in [
            ("198.51.100.10", "198.51.100.10:9200"),
            ("[2001:db8::1]", "[2001:db8::1]:9200"),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("GET"))
                .and(header("host", expected_host_header))
                .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"ip":"ok"}"#))
                .expect(1)
                .mount(&server)
                .await;

            let tunnel = TunnelTarget {
                hostname: raw_host.to_string(),
                original_port: Some(9200),
                local_port: server.address().port(),
                socks5_proxy: None,
            };
            let options = FetchApiOptions {
                method: "GET".to_string(),
                headers: HashMap::new(),
                body: None,
                agent: Agent {
                    ssl: false,
                    http_proxy: None,
                },
            };

            let result = fetch_raw(
                &format!("http://{}:{}/", raw_host, server.address().port()),
                &options,
                Some(tunnel),
                None,
            )
            .await;

            assert!(
                result.is_ok(),
                "tunneled HTTP IP literal ({raw_host}) must reach local tunnel, got: {:?}",
                result.err()
            );
            assert!(result.unwrap().contains("\"ip\":\"ok\""));
        }
    }
}

#[test]
fn legacy_requests_inherit_the_saved_scheme_and_still_check_origin() {
    let mut saved =
        json!({"host":"search.example","port":9200,"sslCertVerification":true,"revision":"v1"});
    let url = "search.example:9200/_search";
    assert_eq!(request_target(url, None, None).unwrap().scheme(), "http");
    assert_eq!(
        request_target(url, Some(&saved), Some("v1"))
            .unwrap()
            .scheme(),
        "https"
    );
    for invalid in [
        "http://search.example:9200",
        "other.example:9200",
        "search.example:80",
    ] {
        assert!(request_target(invalid, Some(&saved), Some("v1")).is_err());
    }
    assert!(request_target(url, Some(&saved), None).is_err());
    saved["protocol"] = json!("http");
    assert_eq!(
        request_target(url, Some(&saved), Some("v1"))
            .unwrap()
            .scheme(),
        "http"
    );
    saved["authType"] = json!("aws");
    assert!(request_target(url, Some(&saved), Some("v1")).is_err());
}

#[tokio::test]
async fn bulk_import_rechecks_the_saved_connection_before_sending() {
    use crate::common::imports::{begin_import, finish_import};
    use tauri::{Listener, Manager};
    use tauri_plugin_store::StoreExt;
    use wiremock::{
        matchers::{method, path},
        Mock, MockServer, ResponseTemplate,
    };
    let app = crate::common::test_app();
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/_bulk"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"items":[]})))
        .expect(1)
        .mount(&server)
        .await;
    app.listen_any("write-approval", |event| {
        let info: Value = serde_json::from_str(event.payload()).unwrap();
        crate::common::safety::resolve_write_approval(
            info["requestId"].as_str().unwrap().into(),
            true,
        )
        .unwrap();
    });
    let mut saved = json!({"type":"ELASTICSEARCH","id":1,"host":"127.0.0.1",
        "port":server.address().port(),"revision":"v1","protectedMode":true});
    let store = app.store(".store.dat").unwrap();
    store.set("connections", json!([saved]));
    let plan = serde_json::from_value(
        json!({"engine":"ELASTICSEARCH","target":"orders","append":false,
        "connectionId":"1","revision":"v1","fileName":"example.json","sample":{},"limit":2}),
    )
    .unwrap();
    let id = begin_import(app.handle().clone(), plan).await.unwrap();
    let request = |seq, index| {
        fetch_api(
            Some(serde_json::from_value(json!({"id":id,"sequence":seq})).unwrap()),
            app.handle().clone(),
            format!("{}/_bulk", server.address()),
            FetchApiOptions {
                method: "POST".into(),
                headers: HashMap::new(),
                body: Some(format!("{}\n{{}}\n", json!({"index":{"_index":index}}))),
                agent: Agent {
                    ssl: false,
                    http_proxy: None,
                },
            },
            Some("1".into()),
            Some("v1".into()),
            None,
            app.state(),
        )
    };
    assert!(request(0, "wrong").await.is_err());
    request(0, "orders").await.unwrap();
    saved["readOnly"] = json!(true);
    store.set("connections", json!([saved]));
    assert!(request(1, "orders").await.is_err());
    finish_import(id).unwrap();
}
