use std::env;
use std::net::SocketAddr;
use std::time::Duration;

fn get_proxy(http_proxy: Option<String>) -> Option<String> {
    if let Some(proxy) = http_proxy {
        if !proxy.is_empty() {
            return Some(proxy);
        }
    }
    env::var("HTTPS_PROXY")
        .ok()
        .or_else(|| env::var("https_proxy").ok())
        .or_else(|| env::var("HTTP_PROXY").ok())
        .or_else(|| env::var("http_proxy").ok())
        .or_else(|| {
            env::var("all_proxy")
                .ok()
                .filter(|p| p.starts_with("http://"))
        })
}

const CONNECT_TIMEOUT_SECS: u64 = 15;

pub(crate) fn is_ip_literal(host: &str) -> bool {
    let bare = host.trim().trim_start_matches('[').trim_end_matches(']');
    bare.parse::<std::net::IpAddr>().is_ok()
}

/// Format an HTTP `Host` header value for a tunneled plain-HTTP request
/// rewritten to `127.0.0.1:<local_port>`. Returns `None` when the original
/// host is empty or already `127.0.0.1`.
pub(crate) fn format_host_header(
    host: &str,
    port: Option<u16>,
    default_port: u16,
) -> Option<String> {
    let host = host.trim();
    if host.is_empty() || host == "127.0.0.1" {
        return None;
    }
    let authority_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    match port {
        Some(p) if p != default_port => Some(format!("{authority_host}:{p}")),
        _ => Some(authority_host),
    }
}

/// Detect the system proxy that would route traffic to `host:port`, using
/// hyper-util's OS-aware matcher: environment variables first, then the
/// macOS network configuration (SCDynamicStore) or the Windows registry.
/// Honors NO_PROXY / the OS exception list for the target host.
pub use data_studio_agent::net::proxy::system_proxy_for;

#[tauri::command]
pub async fn detect_system_proxy(
    host: Option<String>,
    port: Option<u16>,
) -> Result<Option<String>, String> {
    match (host, port) {
        (Some(h), Some(p)) => Ok(system_proxy_for(&h, p)),
        _ => Ok(system_proxy_for("proxy-check.invalid", 443)),
    }
}

pub fn create_http_client(
    proxy_mode: &str,
    proxy_url: Option<String>,
    ssl: Option<bool>,
    request_timeout: Option<Duration>,
    dns_override: Option<(String, SocketAddr)>,
    extra_root_certs: Option<Vec<reqwest::Certificate>>,
) -> reqwest::Client {
    let mut builder = reqwest::ClientBuilder::new()
        .danger_accept_invalid_certs(!ssl.unwrap_or(true))
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .no_proxy();

    if let Some(duration) = request_timeout {
        builder = builder.timeout(duration);
    }

    match proxy_mode {
        "manual" => {
            if let Some(proxy_url) = get_proxy(proxy_url) {
                match reqwest::Proxy::all(&proxy_url) {
                    Ok(proxy) => {
                        builder = builder.proxy(proxy);
                    }
                    Err(e) => {
                        log::warn!("Failed to configure proxy '{}': {}", proxy_url, e);
                    }
                };
            }
        }
        "none" => {
            // no_proxy() already called on builder above — no proxy used
        }
        _ => {
            // "system" (default): let reqwest auto-detect from OS proxy settings.
            // Re-build without no_proxy() so system-proxy feature takes effect.
            builder = reqwest::ClientBuilder::new()
                .danger_accept_invalid_certs(!ssl.unwrap_or(true))
                .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS));
            if let Some(duration) = request_timeout {
                builder = builder.timeout(duration);
            }
        }
    }

    if let Some((domain, addr)) = dns_override {
        builder = builder.resolve(&domain, addr);
    }

    if let Some(certs) = extra_root_certs {
        for cert in certs {
            builder = builder.add_root_certificate(cert);
        }
    }

    builder.build().expect("Failed to build HTTP client")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_get_proxy_explicit() {
        assert_eq!(
            get_proxy(Some("http://proxy:8080".into())),
            Some("http://proxy:8080".into())
        );
    }

    #[test]
    fn test_get_proxy_explicit_empty() {
        // Empty explicit proxy falls through to env vars — test that it doesn't crash
        let result = get_proxy(Some("".into()));
        // Result depends on env vars — just ensure no panic and valid type
        let _: Option<String> = result;
    }

    #[test]
    fn test_get_proxy_none() {
        // No explicit proxy and no env vars set
        let result = get_proxy(None);
        let _: Option<String> = result;
    }

    #[test]
    fn test_create_http_client_default_mode() {
        let client = create_http_client("system", None, None, None, None, None);
        // Should return a valid client without panicking
        let _ = client;
    }

    #[test]
    fn test_create_http_client_no_proxy_mode() {
        let client = create_http_client("none", None, None, None, None, None);
        let _ = client;
    }

    #[test]
    fn test_create_http_client_manual_proxy() {
        let client = create_http_client(
            "manual",
            Some("http://proxy:8080".into()),
            Some(true),
            None,
            None,
            None,
        );
        let _ = client;
    }

    #[test]
    fn test_create_http_client_with_timeout() {
        let client = create_http_client(
            "system",
            None,
            None,
            Some(Duration::from_secs(30)),
            None,
            None,
        );
        let _ = client;
    }

    #[test]
    fn test_is_ip_literal_and_format_host_header() {
        assert!(is_ip_literal("10.0.1.50"));
        assert!(is_ip_literal("127.0.0.1"));
        assert!(is_ip_literal("::1"));
        assert!(is_ip_literal("[2001:db8::1]"));
        assert!(!is_ip_literal("es.example.com"));

        assert_eq!(format_host_header("127.0.0.1", Some(9200), 80), None);
        assert_eq!(format_host_header("", Some(9200), 80), None);
        assert_eq!(
            format_host_header("198.51.100.10", Some(9200), 80).as_deref(),
            Some("198.51.100.10:9200")
        );
        assert_eq!(
            format_host_header("es.example.com", Some(80), 80).as_deref(),
            Some("es.example.com")
        );
        assert_eq!(
            format_host_header("2001:db8::1", Some(9200), 80).as_deref(),
            Some("[2001:db8::1]:9200")
        );
    }
}
