use super::aws::{credentials, field};
use aws_credential_types::Credentials;
use aws_sigv4::{
    http_request::{sign, SignableBody, SignableRequest, SigningSettings},
    sign::v4,
};
use reqwest::{
    header::{HeaderName, HeaderValue, CONTENT_TYPE},
    Client, Method, Request, Url,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, SystemTime};

pub(crate) fn sign_request(
    request: &mut Request,
    creds: &Credentials,
    region: &str,
    service: &str,
    time: SystemTime,
) -> Result<(), String> {
    let identity = creds.clone().into();
    let params = v4::SigningParams::builder()
        .identity(&identity)
        .region(region)
        .name(service)
        .time(time)
        .settings(SigningSettings::default())
        .build()
        .map_err(|_| "Invalid AWS signing parameters")?
        .into();
    let body = match request.body() {
        None => &[][..],
        Some(body) => body
            .as_bytes()
            .ok_or("AWS signing requires a buffered payload")?,
    };
    let headers = request
        .headers()
        .iter()
        .map(|(k, v)| v.to_str().map(|v| (k.as_str(), v)))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid signing header")?;
    let input = SignableRequest::new(
        request.method().as_str(),
        request.url().as_str(),
        headers.into_iter(),
        SignableBody::Bytes(body),
    )
    .map_err(|_| "Invalid AWS request target")?;
    let (instructions, _) = sign(input, &params)
        .map_err(|_| "AWS request signing failed")?
        .into_parts();
    for (name, value) in instructions.headers() {
        let mut header = HeaderValue::from_str(value).map_err(|_| "Invalid AWS signing header")?;
        header.set_sensitive(true);
        request.headers_mut().insert(
            HeaderName::from_bytes(name.as_bytes()).map_err(|_| "Invalid AWS signing header")?,
            header,
        );
    }
    Ok(())
}

fn endpoint(config: &Value) -> Result<Url, String> {
    if config["type"] != "OPENSEARCH"
        || config["authType"] != "aws"
        || config["protocol"] != "https"
    {
        return Err("OpenSearch IAM requires an HTTPS endpoint".into());
    }
    let url = Url::parse(&super::es::build_es_base_url(config)?)
        .map_err(|_| "Invalid OpenSearch endpoint")?;
    let host = url
        .domain()
        .ok_or("AWS IAM requires the original DNS hostname")?;
    if url.scheme() != "https"
        || host.trim_end_matches('.') == "localhost"
        || host.trim_end_matches('.').ends_with(".localhost")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "Use the original OpenSearch hostname without credentials, paths or parameters".into(),
        );
    }
    if let Some(original) = config["tunnelOriginalHost"].as_str() {
        let (scheme, original) = super::es::split_host(original);
        if scheme == Some("http")
            || !original.eq_ignore_ascii_case(host)
            || config["tunnelOriginalPort"].as_u64() != url.port_or_known_default().map(u64::from)
            || !config["socks5Proxy"].is_string()
        {
            return Err("The SSH route changed the AWS authority. Use a tunnel that preserves the original hostname and port.".into());
        }
    }
    Ok(url)
}

fn selector(config: &Value, request: &mut Request) -> Result<(), String> {
    let host = request.url().domain().ok_or("Missing Serverless host")?;
    let account = host.split_once(".aoss.").is_some_and(|(prefix, tail)| {
        prefix.len() == 12
            && prefix.bytes().all(|b| b.is_ascii_digit())
            && tail.ends_with(".on.aws")
    });
    let name = config["collectionName"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let id = config["collectionId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (key, value) = match (name, id) {
        (None, None) if !account => return Ok(()),
        (Some(n), None) => ("x-amz-aoss-collection-name", n),
        (None, Some(id)) => ("x-amz-aoss-collection-id", id),
        _ => {
            return Err(
                "Select exactly one Serverless collection name or ID for the account endpoint"
                    .into(),
            )
        }
    };
    if !value
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("Invalid collection name or ID".into());
    }
    request.headers_mut().insert(
        key,
        HeaderValue::from_str(value).map_err(|_| "Invalid Serverless collection selector")?,
    );
    Ok(())
}

fn prepare(
    config: &Value,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<Request, String> {
    let base = endpoint(config)?;
    let service = field(config, "awsService")?;
    if !matches!(service, "es" | "aoss") {
        return Err("Select the es or aoss service".into());
    }
    if !path.starts_with('/') || path.starts_with("//") || path.contains(['#', '\\', '\r', '\n']) {
        return Err("Use a relative OpenSearch path without a fragment".into());
    }
    let url = base.join(path).map_err(|_| "Invalid OpenSearch path")?;
    if url.origin() != base.origin()
        || url
            .query_pairs()
            .any(|(k, _)| k.to_ascii_lowercase().starts_with("x-amz-"))
    {
        return Err(
            "AWS request must retain the selected endpoint and use host-managed signing".into(),
        );
    }
    let resource = url.path().trim_end_matches('/');
    let op = resource.rsplit('/').next().unwrap_or_default();
    let mut verb = Method::from_bytes(method.as_bytes()).map_err(|_| "Invalid HTTP method")?;
    if service == "es" && verb == Method::POST && url.query().is_some_and(|s| !s.is_empty()) {
        verb = match op {
            "_search" | "_count" | "_mget" | "_msearch" | "_explain" | "_field_caps" => Method::GET,
            "_bulk" => Method::PUT,
            _ => {
                return Err(concat!(
                    "Managed OpenSearch ignores signed POST query parameters. ",
                    "Use an equivalent supported method or remove the parameters."
                )
                .into())
            }
        };
    }
    if service == "aoss"
        && (resource.is_empty()
            || [
                "/_cluster",
                "/_nodes",
                "/_snapshot",
                "/_cat/nodes",
                "/_cat/shards",
                "/_cat/health",
                "/_tasks",
            ]
            .iter()
            .any(|prefix| resource == *prefix || resource.starts_with(&format!("{prefix}/"))))
    {
        return Err("This management API is unavailable for OpenSearch Serverless".into());
    }
    let ndjson = matches!(op, "_bulk" | "_msearch") || resource.ends_with("/_msearch/template");
    let mut request = Request::new(verb, url);
    let bytes = body.unwrap_or_default().as_bytes();
    if !bytes.is_empty() {
        if ndjson && !bytes.ends_with(b"\n") {
            return Err("NDJSON requests must end with a newline".into());
        }
        *request.body_mut() = Some(bytes.to_vec().into());
        request.headers_mut().insert(
            CONTENT_TYPE,
            HeaderValue::from_static(if ndjson {
                "application/x-ndjson"
            } else {
                "application/json"
            }),
        );
    }
    let digest = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    request.headers_mut().insert(
        "x-amz-content-sha256",
        HeaderValue::from_str(&digest).map_err(|_| "Invalid payload digest")?,
    );
    if service == "aoss" {
        selector(config, &mut request)?;
    }
    Ok(request)
}

pub(crate) fn diagnostic(status: u16, service: &str, body: &str) -> Option<&'static str> {
    let message = body.to_ascii_lowercase();
    if message.contains("expiredtoken")
        || message.contains("security token included in the request is expired")
    {
        Some("AWS_SESSION_EXPIRED. Sign in to the selected identity again. Check the write outcome before retrying.")
    } else if message.contains("signature")
        || message.contains("credential should be scoped")
        || message.contains("requesttimetooskewed")
    {
        Some("AWS signature rejected. Check the endpoint, signing Region, service and clock.")
    } else if status == 403
        && (message.contains("security_exception") || message.contains("no permissions for"))
    {
        Some("OpenSearch denied this action. Check backend role mappings and index permissions.")
    } else if status == 403
        && (message.contains("not authorized to perform") || message.contains("explicit deny"))
    {
        Some("AWS denied this action. Check IAM and the resource policy.")
    } else if matches!(status, 401 | 403) && service == "aoss" {
        Some("Serverless denied access. Check the collection selector, IAM API access, data access and network policies.")
    } else if matches!(status, 401 | 403) {
        Some("OpenSearch denied access. Check AWS credentials, IAM, the domain policy and role mappings.")
    } else {
        None
    }
}

pub(crate) fn http_client(
    config: &Value,
    roots: Option<Vec<reqwest::Certificate>>,
) -> Result<Client, String> {
    let mut builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(120));
    if let Some(proxy) = config["socks5Proxy"].as_str() {
        builder = builder.no_proxy().proxy(
            reqwest::Proxy::all(format!("socks5h://{proxy}"))
                .map_err(|_| "Invalid AWS tunnel route")?,
        );
    }
    #[cfg(test)]
    if let Some(port) = config["fixturePort"].as_u64() {
        builder = builder.no_proxy().resolve(
            "es.example.com",
            std::net::SocketAddr::from(([127, 0, 0, 1], port as u16)),
        );
    }
    for cert in roots.into_iter().flatten() {
        builder = builder.add_root_certificate(cert);
    }
    builder
        .build()
        .map_err(|_| "Cannot create the AWS HTTPS client".into())
}

pub(crate) async fn execute(
    config: &Value,
    method: &str,
    path: &str,
    body: Option<&str>,
    roots: Option<Vec<reqwest::Certificate>>,
) -> Result<String, String> {
    let mut request = prepare(config, method, path, body)?;
    let service = field(config, "awsService")?;
    let region = field(config, "region")?;
    let creds = credentials(config).await?;
    sign_request(&mut request, &creds, region, service, SystemTime::now())?;
    let response = http_client(config, roots)?
        .execute(request)
        .await
        .map_err(|error| {
            if error.is_connect() {
                "Cannot reach OpenSearch. Check DNS, TLS, the VPC and SSH route."
            } else {
                "OpenSearch request interrupted. Check the write outcome before retrying."
            }
        })?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(|_| {
        "Unable to read the OpenSearch response. Check the target before retrying a write."
    })?;
    if status >= 300 {
        if let Some(reason) = diagnostic(status, service, &body) {
            if reason.contains("AWS_SESSION_EXPIRED") {
                super::aws::expired(config).await;
            }
            return Ok(json!({"status":status,"message":reason,"data":null}).to_string());
        }
        if status < 400 {
            return Err(
                "AWS signed requests cannot follow redirects. Check the selected endpoint.".into(),
            );
        }
    }
    let data = serde_json::from_str::<Value>(&body).unwrap_or(Value::String(body));
    let message = data
        .pointer("/error/reason")
        .or_else(|| data.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("OpenSearch request failed");
    Ok(json!({
        "status": status,
        "data": data,
        "message": if status >= 400 { message } else { "" }
    })
    .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;
    fn config() -> Value {
        json!({"type":"OPENSEARCH","authType":"aws","protocol":"https","port":443,"host":"123456789012.aoss.us-east-1.on.aws","awsService":"aoss","region":"us-east-1"})
    }
    #[tokio::test]
    async fn signed_command_rejects_stale_or_read_only_writes_before_dispatch() {
        use tauri_plugin_store::StoreExt;
        let app = crate::common::test_app();
        let mut draft = config();
        draft["id"] = json!(1);
        draft["host"] = json!("HTTPS://Search.example");
        draft["auth"] = json!({"kind":"profile","profileName":"dev"});
        draft["readOnly"] = json!(true);
        draft["revision"] = json!("v1");
        app.store(".store.dat")
            .unwrap()
            .set("connections", json!([draft]));
        let request = |id, cfg| {
            aws_search_request(
                None,
                app.handle().clone(),
                id,
                cfg,
                "POST".into(),
                "/_bulk".into(),
                Some("{}".into()),
            )
        };
        assert!(request(None, draft.clone())
            .await
            .unwrap_err()
            .contains("Save"));
        let error = request(Some("1".into()), draft.clone()).await.unwrap_err();
        assert!(error.contains("READ_ONLY"), "{error}");
        for key in [
            "/revision",
            "/host",
            "/region",
            "/auth/profileName",
            "/targetIndex",
        ] {
            let mut changed = draft.clone();
            if key == "/targetIndex" {
                changed["targetIndex"] = json!("other");
            } else {
                *changed.pointer_mut(key).unwrap() = json!("other");
            }
            let err = request(Some("1".into()), changed).await.unwrap_err();
            assert!(err.contains("target changed"), "{key}: {err}");
        }
    }

    #[test]
    fn iam_normalizes_dns_case_but_preserves_the_ssh_authority_check() {
        let mut input = config();
        input["host"] = json!("HtTpS://Search.Example");
        let mut saved =
            crate::common::connection_resolver::ConnectionResolver::normalize(&input).unwrap();
        assert_eq!(saved["host"], "search.example");
        assert_eq!(saved["protocol"], "https");
        saved["socks5Proxy"] = json!("socks5h://127.0.0.1:8080");
        saved["tunnelOriginalPort"] = json!(443);
        for host in ["HTTPS://SEARCH.EXAMPLE", "Search.Example"] {
            saved["tunnelOriginalHost"] = json!(host);
            assert_eq!(endpoint(&saved).unwrap().host_str(), Some("search.example"));
        }
        for host in [
            "http://Search.Example",
            "OTHER.example",
            "search.example/alias",
        ] {
            saved["tunnelOriginalHost"] = json!(host);
            assert!(endpoint(&saved).is_err());
        }
        saved["tunnelOriginalHost"] = json!("Search.Example");
        saved["tunnelOriginalPort"] = json!(444);
        assert!(endpoint(&saved).is_err());
    }
    fn test_credentials(token: Option<String>) -> Credentials {
        Credentials::new(
            "AKIDEXAMPLE",
            "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
            token,
            None,
            "test",
        )
    }
    #[test]
    fn official_aws_v4_header_vectors() {
        for (method, query, expected) in [
            (
                Method::GET,
                "",
                "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
            ),
            (
                Method::POST,
                "",
                "5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b",
            ),
            (
                Method::GET,
                "?Param-3=Value3&Param=Value2&%E1%88%B4=Value1",
                "371d3713e185cc334048618a97f809c9ffe339c62934c032af5a0e595648fcac",
            ),
        ] {
            let mut req = Request::new(
                method,
                Url::parse(&format!("https://example.amazonaws.com/{query}")).unwrap(),
            );
            sign_request(
                &mut req,
                &test_credentials(None),
                "us-east-1",
                "service",
                UNIX_EPOCH + Duration::from_secs(1440938160),
            )
            .unwrap();
            assert!(req.headers()["authorization"]
                .to_str()
                .unwrap()
                .ends_with(expected));
        }
    }
    #[test]
    fn serverless_selector_payload_and_session_are_signed() {
        let mut cfg = config();
        assert!(prepare(&cfg, "GET", "/index/_search", None).is_err());
        cfg["collectionName"] = json!("orders");
        let mut req = prepare(&cfg, "POST", "/index/_bulk", Some("{}\n")).unwrap();
        sign_request(
            &mut req,
            &test_credentials(Some("token".into())),
            "us-east-1",
            "aoss",
            SystemTime::now(),
        )
        .unwrap();
        let auth = req.headers()["authorization"].to_str().unwrap();
        assert!(auth.contains("/aoss/aws4_request"));
        assert!(auth.contains(
            "host;x-amz-aoss-collection-name;x-amz-content-sha256;x-amz-date;x-amz-security-token"
        ));
        assert_eq!(req.headers()["x-amz-security-token"], "token");
        assert!(req.headers()["authorization"].is_sensitive());
        assert!(prepare(&cfg, "GET", "/", None).is_err());
        for host in [
            "example.aoss.us-east-1.on.aws",
            "example.us-east-1.aoss.amazonaws.com",
        ] {
            cfg["host"] = json!(host);
            cfg["collectionName"] = Value::Null;
            assert!(prepare(&cfg, "GET", "/_cat/indices", None).is_ok());
        }
    }
    #[tokio::test]
    async fn direct_tls_signed_requests_keep_parameters_and_refuse_redirects() {
        use crate::common::tls_test_server;
        use std::sync::Arc;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let tls = tokio_rustls::TlsAcceptor::from(Arc::new(tls_test_server::server_config()));
        let server = tokio::spawn(async move {
            for status in ["200 OK", "307 Temporary Redirect"] {
                let (stream, _) = listener.accept().await.unwrap();
                let tls = tls.accept(stream).await.unwrap();
                assert_eq!(tls.get_ref().1.server_name(), Some("es.example.com"));
                let mut stream = BufReader::new(tls);
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    headers.push_str(&line.to_lowercase());
                }
                assert!(headers.starts_with("get /orders/_search?q=a%2bb&size=0 http/1.1"));
                assert!(headers.contains("/us-east-1/es/aws4_request"));
                assert!(headers.contains("host: es.example.com\r\n"));
                let response=format!("HTTP/1.1 {status}\r\nLocation: /unexpected\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                stream.write_all(response.as_bytes()).await.unwrap();
                stream.shutdown().await.unwrap();
            }
        });
        let cfg = json!({
            "type":"OPENSEARCH","authType":"aws","protocol":"https","host":"es.example.com","port":443,
            "region":"us-east-1","awsService":"es","fixturePort":port,
            "auth":{"kind":"accessKey","accessKeyId":"fixture","secretAccessKey":"test-secret"}
        });
        let run = || {
            execute(
                &cfg,
                "GET",
                "/orders/_search?q=a%2Bb&size=0",
                None,
                Some(vec![tls_test_server::test_root_certificate()]),
            )
        };
        assert_eq!(
            serde_json::from_str::<Value>(&run().await.unwrap()).unwrap()["status"],
            200
        );
        assert!(run().await.unwrap_err().contains("redirect"));
        server.await.unwrap();
    }

    #[test]
    fn managed_request_never_loses_parameters_or_changes_authority() {
        let mut cfg = config();
        cfg["awsService"] = json!("es");
        cfg["host"] = json!("domain.us-east-1.es.amazonaws.com");
        let req = prepare(&cfg, "POST", "/alias/_search?q=a%2Bb&size=2", Some("{}")).unwrap();
        assert_eq!(req.method(), Method::GET);
        assert_eq!(req.url().query(), Some("q=a%2Bb&size=2"));
        assert_eq!(req.body().unwrap().as_bytes(), Some(&b"{}"[..]));
        for path in ["//example.org/_search", "/_doc?refresh=true", "/_doc#x"] {
            assert!(prepare(&cfg, "POST", path, None).is_err());
        }
        cfg["host"] = json!("127.0.0.1");
        assert!(prepare(&cfg, "GET", "/", None).is_err());
    }
}

#[tauri::command]
pub async fn aws_search_request<R: tauri::Runtime>(
    import_batch: Option<crate::common::imports::ImportBatch>,
    app: tauri::AppHandle<R>,
    connection_id: Option<String>,
    config: Value,
    method: String,
    path: String,
    body: Option<String>,
) -> Result<String, String> {
    use super::{connection_resolver::ConnectionResolver, ssh_bridge::resolve_ssh_in_place};
    let draft = ConnectionResolver::normalize(&config)?;
    let mut resolved = if let Some(id) = connection_id.as_deref() {
        let saved = ConnectionResolver::resolve(&app, id)?;
        if [
            "revision",
            "host",
            "port",
            "protocol",
            "authType",
            "awsService",
            "region",
            "collectionId",
            "collectionName",
            "targetIndex",
        ]
        .iter()
        .any(|key| saved[*key] != draft[*key])
            || ["identityId", "kind", "profileName"]
                .iter()
                .any(|key| saved["auth"][*key] != draft["auth"][*key])
        {
            return Err(
                "The saved AWS target changed. Reopen the connection before continuing.".into(),
            );
        }
        saved
    } else {
        if method != "GET" || body.is_some() {
            return Err("Save the AWS connection before running requests".into());
        }
        draft
    };
    let read = super::safety::search_read(&method, &path);
    if connection_id.is_none() && !read {
        return Err("Use a saved connection for this request".into());
    }
    let checked_target = if let Some(batch) = import_batch {
        batch.search(&resolved, &method, &path, body.as_deref())?
    } else {
        super::safety::guard(
            &app,
            &resolved,
            "Editor",
            &format!("{method} {}", path.split('?').next().unwrap_or_default()),
            &json!({"body":body}),
            read,
        )
        .await?
    };
    let needs_tunnel = resolved
        .pointer("/sshTunnel/enabled")
        .and_then(Value::as_bool)
        == Some(true);
    resolve_ssh_in_place(&app, &mut resolved).await?;
    if connection_id.is_some() {
        checked_target.ensure_current(&app)?;
    }
    if needs_tunnel && !resolved["socks5Proxy"].is_string() {
        return Err("The selected SSH route is unavailable. The request was not sent.".into());
    }
    execute(&resolved, &method, &path, body.as_deref(), None).await
}
