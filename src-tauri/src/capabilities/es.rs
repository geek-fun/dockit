use std::net::SocketAddr;
use std::sync::Arc;

use serde_json::Value;

use data_studio_agent::capabilities::registry::CapabilityRegistry;
use data_studio_agent::capabilities::types::{
    Capability, CapabilityHandler, RiskLevel, SourceKind,
};

// ---------------------------------------------------------------------------
// ES capability handlers
// ---------------------------------------------------------------------------

/// Helper: execute an ES HTTP request with common setup
pub(crate) async fn execute_es_http(
    method: &str,
    path: &str,
    body: Option<&str>,
    config: &Value,
    extra_root_certs: Option<Vec<reqwest::Certificate>>,
) -> Result<String, String> {
    let result = execute_es_request(method, path, body, config, extra_root_certs).await?;
    Ok(crate::common::format::truncate_tool_output(
        result.to_string(),
    ))
}

async fn execute_es_request(
    method: &str,
    path: &str,
    body: Option<&str>,
    config: &Value,
    extra_root_certs: Option<Vec<reqwest::Certificate>>,
) -> Result<Value, String> {
    if config["authType"] == "aws" {
        let raw = crate::common::opensearch::execute(config, method, path, body, extra_root_certs)
            .await?;
        return serde_json::from_str(&raw).map_err(|_| "Invalid OpenSearch response".into());
    }
    let ssl = crate::common::es::get_es_ssl_flag(config);
    let mut headers = crate::common::es::build_es_headers(config);
    let tunnel_original_host = config
        .get("tunnelOriginalHost")
        .and_then(|v| v.as_str())
        .filter(|h| !h.is_empty());

    // Dynamic proxy mode keeps the original host and port (TLS SNI / IP SANs /
    // certificate validation). Fixed-target plain-HTTP / IP-literal forwards
    // connect directly to 127.0.0.1 because hyper-util skips custom DNS
    // resolvers for IP literals.
    let (base_url, client) = match tunnel_original_host {
        Some(original_host) => {
            let config_port = config
                .get("port")
                .and_then(|v| v.as_u64())
                .ok_or("Missing port in connection config")? as u16;
            let original_port = config
                .get("tunnelOriginalPort")
                .and_then(|v| v.as_u64())
                .and_then(|port| u16::try_from(port).ok());
            let trimmed = original_host.trim();
            let host = trimmed
                .trim_start_matches("http://")
                .trim_start_matches("https://");
            let protocol = if trimmed.starts_with("https://") {
                "https"
            } else if trimmed.starts_with("http://") {
                "http"
            } else if config.get("protocol").and_then(|v| v.as_str()) == Some("https") {
                "https"
            } else if config.get("protocol").and_then(|v| v.as_str()) == Some("http") {
                "http"
            } else if ssl {
                "https"
            } else {
                "http"
            };
            let socks5_proxy = config
                .get("socks5Proxy")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            match socks5_proxy {
                // Dynamic proxy mode: route through the local SOCKS5 proxy,
                // keeping the real hostname/IP and remote port.
                Some(proxy) => {
                    let target_port = original_port.unwrap_or(config_port);
                    let authority_host = if host.contains(':') && !host.starts_with('[') {
                        format!("[{host}]")
                    } else {
                        host.to_string()
                    };
                    let base = format!("{}://{}:{}", protocol, authority_host, target_port);
                    let client = crate::common::http_client::create_http_client(
                        "manual",
                        Some(format!("socks5h://{}", proxy)),
                        Some(ssl),
                        None,
                        None,
                        extra_root_certs,
                    );
                    (base, client)
                }
                None if protocol == "http" || crate::common::http_client::is_ip_literal(host) => {
                    let default_port = if protocol == "https" { 443 } else { 80 };
                    if !headers.contains_key(reqwest::header::HOST) {
                        if let Some(host_header) = crate::common::http_client::format_host_header(
                            host,
                            original_port,
                            default_port,
                        ) {
                            if let Ok(value) = reqwest::header::HeaderValue::from_str(&host_header)
                            {
                                headers.insert(reqwest::header::HOST, value);
                            }
                        }
                    }
                    let base = format!("{}://127.0.0.1:{}", protocol, config_port);
                    let client = crate::common::http_client::create_http_client(
                        "none",
                        None,
                        Some(ssl),
                        None,
                        None,
                        extra_root_certs,
                    );
                    (base, client)
                }
                None => {
                    let base = format!("{}://{}:{}", protocol, host, config_port);
                    let client = crate::common::http_client::create_http_client(
                        "none",
                        None,
                        Some(ssl),
                        None,
                        Some((
                            host.to_string(),
                            SocketAddr::from(([127, 0, 0, 1], config_port)),
                        )),
                        extra_root_certs,
                    );
                    (base, client)
                }
            }
        }
        None => {
            let base = crate::common::es::build_es_base_url(config)?;
            let client = crate::common::http_client::create_http_client(
                "system",
                None,
                Some(ssl),
                None,
                None,
                extra_root_certs,
            );
            (base, client)
        }
    };

    let url = format!("{}{}", base_url, path);
    let method =
        reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| format!("Bad method: {}", e))?;

    let mut request = client.request(method, &url).headers(headers);
    if let Some(body) = body {
        request = request.body(body.to_string());
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("ES request failed: {}", e))?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| format!("Failed to read ES response: {}", e))?;

    let data = serde_json::from_str::<Value>(&body).unwrap_or(Value::String(body));
    let message = if status >= 400 {
        data.get("error")
            .and_then(|e| e.get("reason"))
            .and_then(|r| r.as_str())
            .or_else(|| data.as_str())
            .unwrap_or("Request failed")
            .to_string()
    } else {
        String::new()
    };

    let mut result = serde_json::json!({
        "status": status,
        "data": data,
    });
    if !message.is_empty() {
        result["message"] = serde_json::json!(message);
    }

    Ok(result)
}

pub(crate) struct EsSearch;
pub(crate) struct EsGetDocument;
pub(crate) struct EsIndexDocument;
pub(crate) struct EsUpdateDocument;
pub(crate) struct EsDeleteDocument;
pub(crate) struct EsDeleteByQuery;
pub(crate) struct EsCatIndices;
pub(crate) struct EsGetMapping;
pub(crate) struct EsCreateIndex;
pub(crate) struct EsDeleteIndex;
pub(crate) struct EsPutMapping;
pub(crate) struct EsCatAliases;
pub(crate) struct EsGetAlias;
pub(crate) struct EsPutAlias;
pub(crate) struct EsDeleteAlias;
pub(crate) struct EsUpdateAliases;
pub(crate) struct EsBulk;
pub(crate) struct EsCount;
pub(crate) struct EsReindex;
pub(crate) struct EsClusterHealth;
pub(crate) struct EsCatNodes;
pub(crate) struct EsCatShards;
pub(crate) struct EsListSnapshots;
pub(crate) struct EsRestoreSnapshot;

macro_rules! impl_es_handler {
    ($struct:ty, $method:expr, $path_fn:expr, $has_body:expr) => {
        #[async_trait::async_trait]
        impl CapabilityHandler for $struct {
            async fn handle(
                &self,
                args: &Value,
                connection_config: Option<&Value>,
            ) -> Result<String, String> {
                let config = connection_config
                    .ok_or_else(|| "ES requires a connection config".to_string())?;
                let path_builder = $path_fn;
                let path = path_builder(args)?;
                let body = if $has_body {
                    args.get("body").map(|b| b.to_string())
                } else {
                    None
                };
                execute_es_http($method, &path, body.as_deref(), config, None).await
            }
        }
    };
}

// ---- Handlers ----

impl_es_handler!(
    EsSearch,
    "POST",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, true)?;
        Ok(format!(
            "/{}/_search",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    true
);

impl_es_handler!(
    EsGetDocument,
    "GET",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, true)?;
        let id = args
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing id".to_string())?;
        Ok(format!(
            "/{}/_doc/{}",
            crate::common::validation::url_encode_segment(index),
            crate::common::validation::url_encode_segment(id)
        ))
    },
    false
);

impl_es_handler!(
    EsIndexDocument,
    "POST",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        match args.get("id").and_then(|v| v.as_str()) {
            Some(id) => Ok(format!(
                "/{}/_doc/{}",
                crate::common::validation::url_encode_segment(index),
                crate::common::validation::url_encode_segment(id)
            )),
            None => Ok(format!(
                "/{}/_doc",
                crate::common::validation::url_encode_segment(index)
            )),
        }
    },
    true
);

impl_es_handler!(
    EsUpdateDocument,
    "POST",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        let id = args
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing id".to_string())?;
        Ok(format!(
            "/{}/_update/{}",
            crate::common::validation::url_encode_segment(index),
            crate::common::validation::url_encode_segment(id)
        ))
    },
    true
);

impl_es_handler!(
    EsDeleteDocument,
    "DELETE",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        let id = args
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing id".to_string())?;
        Ok(format!(
            "/{}/_doc/{}",
            crate::common::validation::url_encode_segment(index),
            crate::common::validation::url_encode_segment(id)
        ))
    },
    false
);

impl_es_handler!(
    EsDeleteByQuery,
    "POST",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        Ok(format!(
            "/{}/_delete_by_query",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    true
);

pub(crate) fn is_system_index(name: &str) -> bool {
    name.starts_with(['.', '_'])
}

fn index_name(row: &Value) -> &str {
    row["index"].as_str().unwrap_or_default()
}

// Keep the envelope parseable for schema lookups even on large clusters.
fn format_indices(mut response: Value, include_system: bool) -> String {
    use crate::common::format::{truncate_tool_output, TOOL_OUTPUT_MAX_BYTES};
    if !matches!(response["status"].as_u64(), Some(200..=299)) {
        return truncate_tool_output(response.to_string());
    }
    let Some(rows) = response["data"].as_array_mut() else {
        return truncate_tool_output(response.to_string());
    };
    rows.retain(|row| include_system || !is_system_index(index_name(row)));
    rows.sort_by(|a, b| {
        let (a, b) = (index_name(a), index_name(b));
        (is_system_index(a), a).cmp(&(is_system_index(b), b))
    });

    if crate::common::format::EDITOR_RESPONSE
        .try_with(|_| ())
        .is_ok()
    {
        return response.to_string();
    }

    // Reserve space for the status, array delimiters and truncation flag.
    let mut remaining = TOOL_OUTPUT_MAX_BYTES - 64;
    for (i, row) in rows.iter().enumerate() {
        let Some(rest) = remaining.checked_sub(row.to_string().len() + 1) else {
            rows.truncate(i);
            response["truncated"] = Value::Bool(true);
            break;
        };
        remaining = rest;
    }
    response.to_string()
}

#[async_trait::async_trait]
impl CapabilityHandler for EsCatIndices {
    async fn handle(
        &self,
        args: &Value,
        connection_config: Option<&Value>,
    ) -> Result<String, String> {
        let config =
            connection_config.ok_or_else(|| "ES requires a connection config".to_string())?;
        if config["authType"] == "aws" {
            if let Some(target) = config["targetIndex"].as_str().filter(|s| !s.is_empty()) {
                return Ok(serde_json::json!({
                    "status": 200, "data": [{"index": target, "manual": true}],
                    "message": "Configured target only. Access has not been probed."
                })
                .to_string());
            }
        }
        let include_system = args
            .get("include_system")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        // Only request system indices from ES when explicitly needed — this keeps the
        // response smaller (avoiding truncation of user indices) and avoids pulling
        // system data unnecessarily.
        let query = if include_system {
            "/_cat/indices?format=json&expand_wildcards=all"
        } else {
            "/_cat/indices?format=json"
        };

        let response = execute_es_request("GET", query, None, config, None).await?;
        Ok(format_indices(response, include_system))
    }
}

impl_es_handler!(
    EsGetMapping,
    "GET",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, true)?;
        Ok(format!(
            "/{}/_mapping",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    false
);

impl_es_handler!(
    EsCreateIndex,
    "PUT",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        Ok(format!(
            "/{}",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    true
);

impl_es_handler!(
    EsDeleteIndex,
    "DELETE",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        Ok(format!(
            "/{}",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    false
);

impl_es_handler!(
    EsPutMapping,
    "PUT",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        Ok(format!(
            "/{}/_mapping",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    true
);

impl_es_handler!(
    EsCatAliases,
    "GET",
    |_args: &Value| -> Result<String, String> { Ok("/_cat/aliases?format=json".to_string()) },
    false
);

impl_es_handler!(
    EsGetAlias,
    "GET",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, true)?;
        Ok(format!(
            "/{}/_alias",
            crate::common::validation::url_encode_segment(index)
        ))
    },
    false
);

impl_es_handler!(
    EsPutAlias,
    "PUT",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        let name = args
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing name".to_string())?;
        Ok(format!(
            "/{}/_alias/{}",
            crate::common::validation::url_encode_segment(index),
            crate::common::validation::url_encode_segment(name)
        ))
    },
    true
);

impl_es_handler!(
    EsDeleteAlias,
    "DELETE",
    |args: &Value| -> Result<String, String> {
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        let name = args
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing name".to_string())?;
        Ok(format!(
            "/{}/_alias/{}",
            crate::common::validation::url_encode_segment(index),
            crate::common::validation::url_encode_segment(name)
        ))
    },
    false
);

impl_es_handler!(
    EsUpdateAliases,
    "POST",
    |_args: &Value| -> Result<String, String> { Ok("/_aliases".to_string()) },
    true
);

#[async_trait::async_trait]
impl CapabilityHandler for EsBulk {
    async fn handle(
        &self,
        args: &Value,
        connection_config: Option<&Value>,
    ) -> Result<String, String> {
        let config =
            connection_config.ok_or_else(|| "ES requires a connection config".to_string())?;
        let index = args
            .get("index")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing index".to_string())?;
        crate::common::validation::validate_index_name(index, false)?;
        let body = args
            .get("body")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing body (NDJSON bulk operations)".to_string())?;
        let path = format!(
            "/{}/_bulk",
            crate::common::validation::url_encode_segment(index)
        );
        execute_es_http("POST", &path, Some(body), config, None).await
    }
}

impl_es_handler!(
    EsCount,
    "POST",
    |args: &Value| -> Result<String, String> {
        match args
            .get("index")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            Some(index) => {
                crate::common::validation::validate_index_name(index, true)?;
                Ok(format!(
                    "/{}/_count",
                    crate::common::validation::url_encode_segment(index)
                ))
            }
            None => Ok("/_count".to_string()),
        }
    },
    true
);

impl_es_handler!(
    EsReindex,
    "POST",
    |_args: &Value| -> Result<String, String> { Ok("/_reindex".to_string()) },
    true
);

impl_es_handler!(
    EsClusterHealth,
    "GET",
    |_args: &Value| -> Result<String, String> { Ok("/_cluster/health".to_string()) },
    false
);

impl_es_handler!(
    EsCatNodes,
    "GET",
    |_args: &Value| -> Result<String, String> { Ok("/_cat/nodes?format=json&bytes=b".to_string()) },
    false
);

impl_es_handler!(
    EsCatShards,
    "GET",
    |_args: &Value| -> Result<String, String> { Ok("/_cat/shards?format=json".to_string()) },
    false
);

impl_es_handler!(
    EsListSnapshots,
    "GET",
    |_args: &Value| -> Result<String, String> { Ok("/_snapshot/_all".to_string()) },
    false
);

impl_es_handler!(
    EsRestoreSnapshot,
    "POST",
    |args: &Value| -> Result<String, String> {
        let repo = args
            .get("repo")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing repo".to_string())?;
        let snap = args
            .get("snap")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Missing snap".to_string())?;
        Ok(format!(
            "/_snapshot/{}/{}/_restore",
            crate::common::validation::url_encode_segment(repo),
            crate::common::validation::url_encode_segment(snap)
        ))
    },
    true
);

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

pub(crate) fn register_all(registry: &mut CapabilityRegistry) {
    // Each entry: (name, description, json_schema_type, is_required).
    // json_schema_type is the OpenAPI type string ("string", "object", "integer", etc.).
    let es_schema = |props: &[(&str, &str, &str, bool)]| -> Value {
        let mut properties = serde_json::Map::new();
        properties.insert(
            "connection_id".to_string(),
            serde_json::json!({"type": "string", "description": "ID of the target connection from the session"}),
        );
        for (name, desc, type_str, _required) in props {
            properties.insert(
                name.to_string(),
                serde_json::json!({"type": type_str, "description": desc}),
            );
        }
        let required: Vec<String> = std::iter::once("connection_id".to_string())
            .chain(
                props
                    .iter()
                    .filter(|(_, _, _, r)| *r)
                    .map(|(n, _, _, _)| n.to_string()),
            )
            .collect();
        serde_json::json!({
            "type": "object",
            "properties": properties,
            "required": required,
        })
    };

    macro_rules! reg {
        ($name:expr, $desc:expr, $handler:expr, $schema:expr, $risk:expr, $perm:expr, $tags:expr, $parallel_ok:expr) => {
            registry.register(Capability {
                name: $name,
                description: $desc,
                handler: Arc::new($handler),
                input_schema: $schema,
                risk_level: $risk,
                required_permission: $perm,
                source_kind: SourceKind::SearchEngine,
                tags: $tags,
                parallel_ok: $parallel_ok,
            });
        };
        ($name:expr, $desc:expr, $handler:expr, $schema:expr, $risk:expr, $perm:expr, $tags:expr) => {
            reg!($name, $desc, $handler, $schema, $risk, $perm, $tags, false)
        };
    }

    reg!("es__search", "Execute an Elasticsearch search query using Query DSL and return matching documents with scores.\n\nUse when a task needs data from Elasticsearch/OpenSearch (document counts, content search, aggregations) — instead of shelling out to curl or a local client.\n\nExample: {\"index\": \"orders*\", \"body\": {\"query\": {\"match\": {\"status\": \"shipped\"}}}}.", EsSearch,
         es_schema(&[("index", "Target index name", "string", true), ("body", "Elasticsearch Query DSL body", "object", true)]),
         RiskLevel::Safe, "read", &["agent"], true);

    reg!(
        "es__get_document",
        "Get a single document by its ID from an Elasticsearch index.",
        EsGetDocument,
        es_schema(&[
            ("index", "Target index name", "string", true),
            ("id", "Document ID", "string", true)
        ]),
        RiskLevel::Safe,
        "read",
        &["agent"],
        true
    );

    reg!(
        "es__index_document",
        "Create or replace a document in an Elasticsearch index. Omit id to auto-generate one.",
        EsIndexDocument,
        es_schema(&[
            ("index", "Target index name", "string", true),
            (
                "id",
                "Optional document ID; omit to auto-generate",
                "string",
                false
            ),
            ("body", "Document body to index", "object", true)
        ]),
        RiskLevel::Elevated,
        "create",
        &["agent"]
    );

    reg!(
        "es__update_document",
        "Partially update an existing document in an Elasticsearch index using the Update API.",
        EsUpdateDocument,
        es_schema(&[
            ("index", "Target index name", "string", true),
            ("id", "Document ID to update", "string", true),
            ("body", "Update body", "object", true)
        ]),
        RiskLevel::Elevated,
        "update",
        &["agent"]
    );

    reg!(
        "es__delete_document",
        "Delete a single document by ID from an Elasticsearch index.",
        EsDeleteDocument,
        es_schema(&[
            ("index", "Target index name", "string", true),
            ("id", "Document ID to delete", "string", true)
        ]),
        RiskLevel::Destructive,
        "delete",
        &["agent"]
    );

    reg!(
        "es__delete_by_query",
        "Delete ALL documents matching a query. WARNING: bulk destructive operation.",
        EsDeleteByQuery,
        es_schema(&[
            ("index", "Target index name", "string", true),
            (
                "body",
                "Query DSL to match documents for deletion",
                "object",
                true
            )
        ]),
        RiskLevel::Destructive,
        "delete",
        &["agent"]
    );

    reg!("es__cat_indices", "List user indices with health status, document count, and storage size. Results are sorted alphabetically. System/hidden indices (starting with . or _) are ONLY included when the user explicitly asks for them — pass include_system=true. NEVER include system indices in routine listing. First step for any Elasticsearch task: list indices, then get_mapping to inspect structure, then search. Report results in the user's language (中文/English).", EsCatIndices,
         es_schema(&[("include_system", "ONLY set to true when the user explicitly asks for system indices or hidden indices. Default false — system indices are excluded.", "boolean", false)]),
         RiskLevel::Safe, "read", &["agent", "ui"]);

    reg!("es__get_mapping", "Get the field mapping (schema) for an Elasticsearch index, showing field names and data types. Use this to understand an index's structure before querying. Report results in the user's language (中文/English).", EsGetMapping,
         es_schema(&[("index", "Target index name", "string", true)]),
         RiskLevel::Safe, "read", &["agent"], true);

    reg!(
        "es__create_index",
        "Create a new Elasticsearch index with optional custom mappings and settings.",
        EsCreateIndex,
        es_schema(&[
            ("index", "Name for the new index", "string", true),
            (
                "body",
                "Optional index body with settings and mappings",
                "object",
                false
            )
        ]),
        RiskLevel::Elevated,
        "create",
        &["agent"]
    );

    reg!("es__delete_index", "Delete an entire Elasticsearch index and all its data permanently. This action is IRREVERSIBLE.", EsDeleteIndex,
         es_schema(&[("index", "Name of the index to delete", "string", true)]),
         RiskLevel::Destructive, "delete", &["agent", "ui"]);

    reg!(
        "es__put_mapping",
        "Add or update field mappings in an existing Elasticsearch index.",
        EsPutMapping,
        es_schema(&[
            ("index", "Target index name", "string", true),
            ("body", "Mapping body", "object", true)
        ]),
        RiskLevel::Elevated,
        "update",
        &["agent"]
    );

    reg!(
        "es__cat_aliases",
        "List all index aliases, their target indices, and routing configuration.",
        EsCatAliases,
        es_schema(&[]),
        RiskLevel::Safe,
        "read",
        &["agent", "ui"]
    );

    reg!(
        "es__get_alias",
        "Get the aliases defined on a specific index.",
        EsGetAlias,
        es_schema(&[("index", "Target index name", "string", true)]),
        RiskLevel::Safe,
        "read",
        &["agent"]
    );

    reg!(
        "es__put_alias",
        "Create or update an alias pointing to a specific index.",
        EsPutAlias,
        es_schema(&[
            ("index", "Target index name", "string", true),
            ("name", "Alias name", "string", true),
            (
                "body",
                "Optional alias body with filter/routing",
                "object",
                false
            )
        ]),
        RiskLevel::Elevated,
        "update",
        &["agent"]
    );

    reg!(
        "es__delete_alias",
        "Remove an alias from a specific index. Does NOT delete the index or its data.",
        EsDeleteAlias,
        es_schema(&[
            ("index", "Target index name", "string", true),
            ("name", "Alias name to remove", "string", true)
        ]),
        RiskLevel::Destructive,
        "delete",
        &["agent", "ui"]
    );

    reg!("es__update_aliases", "Atomically add and/or remove multiple aliases in a single operation using the _aliases endpoint.", EsUpdateAliases,
         es_schema(&[("body", "Alias actions body", "object", true)]),
         RiskLevel::Elevated, "update", &["agent"]);

    reg!("es__bulk", "Execute bulk index/create/update/delete operations in a single request using the NDJSON _bulk endpoint.\n\nUse when you need to batch multiple document operations (index, create, update, delete) for performance — instead of calling index_document/update_document/delete_document individually.\n\nExample: {\"index\": \"orders\", \"body\": \"{\\\"index\\\":{\\\"_id\\\":\\\"1\\\"}}\\n{\\\"status\\\":\\\"shipped\\\"}\\n{\\\"delete\\\":{\\\"_id\\\":\\\"2\\\"}}\\n\"}.", EsBulk,
         es_schema(&[("index", "Target index name", "string", true), ("body", "NDJSON bulk operations body — one action+metadata line per operation, an optional source line for writes, separated by newlines", "string", true)]),
         RiskLevel::Elevated, "create", &["agent"]);

    reg!("es__count", "Count documents in an Elasticsearch index, optionally matching a query. Supports wildcard patterns and counting across all indices.\n\nUse when you need a quick document count (with optional query filter) — instead of running a full search and checking hits.total.value.\n\nExample: {\"index\": \"orders*\", \"body\": {\"query\": {\"term\": {\"status\": \"shipped\"}}}}.", EsCount,
         es_schema(&[("index", "Target index name or pattern (supports wildcards, e.g. orders*). Omit to count all indices.", "string", false), ("body", "Optional Elasticsearch query DSL to filter documents before counting", "object", false)]),
         RiskLevel::Safe, "read", &["agent"], true);

    reg!("es__reindex", "Copy documents from one index to another using the _reindex API, with optional query filtering and script transformations.\n\nUse when migrating data between indices, changing mappings, reindexing a subset of documents, or copying data to a new index.\n\nExample: {\"body\": {\"source\": {\"index\": \"old-orders\"}, \"dest\": {\"index\": \"new-orders\"}}}.", EsReindex,
         es_schema(&[("body", "Reindex request body with source.index and dest.index", "object", true)]),
         RiskLevel::Elevated, "create", &["agent"]);

    reg!("es__cluster_health", "Get the current health status of the Elasticsearch cluster (green/yellow/red) with active shards, pending tasks, and node counts.\n\nUse when checking cluster-wide health or diagnosing why queries/operations are failing.\n\nReport results in the user's language (中文/English).", EsClusterHealth,
         es_schema(&[]),
         RiskLevel::Safe, "read", &["agent", "ui"], true);

    reg!("es__cat_nodes", "List all nodes in the Elasticsearch cluster with their name, role, heap usage, and load metrics (JSON format, sizes in bytes).\n\nUse when inspecting cluster topology, node resource usage, or which nodes participate in the cluster.\n\nReport results in the user's language (中文/English).", EsCatNodes,
         es_schema(&[]),
         RiskLevel::Safe, "read", &["agent", "ui"], true);

    reg!("es__cat_shards", "List all shards across indices with their state (started/unassigned), node assignment, and sizes (JSON format).\n\nUse when inspecting shard distribution, finding unassigned shards, or debugging storage layout.\n\nReport results in the user's language (中文/English).", EsCatShards,
         es_schema(&[]),
         RiskLevel::Safe, "read", &["agent", "ui"], true);

    reg!("es__list_snapshots", "List all snapshots across all registered snapshot repositories.\n\nUse when inspecting available backups before a restore operation.\n\nReport results in the user's language (中文/English).", EsListSnapshots,
         es_schema(&[]),
         RiskLevel::Safe, "read", &["agent", "ui"], true);

    reg!("es__restore_snapshot", "Restore a snapshot into the cluster from a repository. DESTRUCTIVE WARNING: restoring a snapshot can overwrite existing indices and their data — verify the target indices before proceeding.\n\nUse when recovering data from a snapshot backup.\n\nExample: {\"repo\": \"my-backups\", \"snap\": \"snap-2026-01\", \"body\": {\"indices\": \"orders*\", \"rename_pattern\": \"(.+)\", \"rename_replacement\": \"restored_$1\"}}.", EsRestoreSnapshot,
         es_schema(&[("repo", "Repository containing the snapshot", "string", true), ("snap", "Snapshot name to restore", "string", true), ("body", "Restore request body (indices, rename_pattern, rename_replacement, etc.)", "object", false)]),
         RiskLevel::Elevated, "create", &["agent", "ui"]);
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    /// S1: SSH-tunneled HTTPS request must keep the original hostname for
    /// SNI / certificate validation while TCP goes through the local tunnel
    /// endpoint (regression for issue #472).
    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_execute_es_http_tunnel_preserves_hostname_for_tls() {
        use crate::common::tls_test_server::{spawn_tls_server, test_root_certificate};

        let addr = spawn_tls_server().await;
        let config = json!({
            "host": "127.0.0.1",
            "port": addr.port(),
            "tunnelOriginalHost": "es.example.com",
            "sslCertVerification": true,
        });

        let result = super::execute_es_http(
            "GET",
            "/",
            None,
            &config,
            Some(vec![test_root_certificate()]),
        )
        .await;

        assert!(
            result.is_ok(),
            "tunneled TLS request must succeed, got: {:?}",
            result.err()
        );
        assert!(
            result.unwrap().contains("\"status\":200"),
            "expected 200 from TLS server"
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_execute_es_http_tunnel_plain_http_ip_literal_reaches_local_tunnel() {
        use wiremock::matchers::{header, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/_cat/indices"))
            .and(header("host", "198.51.100.10:9200"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"ok":true}"#))
            .expect(1)
            .mount(&server)
            .await;

        let config = json!({
            "host": "127.0.0.1",
            "port": server.address().port(),
            "protocol": "http",
            "tunnelOriginalHost": "198.51.100.10",
            "tunnelOriginalPort": 9200,
        });

        let result = super::execute_es_http("GET", "/_cat/indices", None, &config, None).await;
        assert!(
            result.is_ok(),
            "IP-literal tunneled ES request must succeed, got: {:?}",
            result.err()
        );
        assert!(result.unwrap().contains("\"ok\":true"));
    }

    #[cfg(not(target_os = "windows"))]
    fn mock_config(server: &wiremock::MockServer) -> serde_json::Value {
        let addr = server.address();
        json!({"host": format!("http://{}", addr.ip()), "port": addr.port()})
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_execute_es_http_get() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/_cat/indices"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"[{"index":"my-index","health":"green"}]"#),
            )
            .mount(&server)
            .await;

        let result =
            super::execute_es_http("GET", "/_cat/indices", None, &mock_config(&server), None).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("my-index"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_execute_es_http_post_with_body() {
        use wiremock::matchers::{body_json, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_search"))
            .and(body_json(json!({"query": {"match_all": {}}})))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"{"hits":{"total":{"value":1},"hits":[]}}"#),
            )
            .mount(&server)
            .await;

        let result = super::execute_es_http(
            "POST",
            "/my-index/_search",
            Some(r#"{"query":{"match_all":{}}}"#),
            &mock_config(&server),
            None,
        )
        .await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        let body = result.unwrap();
        assert!(
            body.contains("hits"),
            "response should contain query hits, got: {}",
            body
        );
        assert!(
            body.contains("\"status\":200"),
            "response should have 200 status, got: {}",
            body
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_execute_es_http_handles_404() {
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(404).set_body_string(r#"{"error":"not_found"}"#))
            .mount(&server)
            .await;

        let result =
            super::execute_es_http("GET", "/missing", None, &mock_config(&server), None).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("404"));
    }

    // ---- Handler-level tests through CapabilityHandler::handle() ----

    #[tokio::test]
    async fn test_handler_rejects_missing_config() {
        use super::CapabilityHandler;
        use super::EsSearch;

        let handler = EsSearch;
        let args = json!({"index": "my-index", "body": {"query": {"match_all": {}}}});
        let result = handler.handle(&args, None).await;

        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.contains("connection config"), "got: {}", err);
    }

    #[tokio::test]
    async fn test_es_search_missing_index() {
        use super::CapabilityHandler;
        use super::EsSearch;

        let handler = EsSearch;
        let config = json!({"host": "http://localhost", "port": 9200});
        let args = json!({"body": {"query": {"match_all": {}}}});
        let result = handler.handle(&args, Some(&config)).await;

        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing index"));
    }

    #[tokio::test]
    async fn test_es_get_document_missing_index() {
        use super::CapabilityHandler;
        use super::EsGetDocument;

        let handler = EsGetDocument;
        let config = json!({"host": "http://localhost", "port": 9200});
        let args = json!({"id": "doc-1"});
        let result = handler.handle(&args, Some(&config)).await;

        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing index"));
    }

    #[tokio::test]
    async fn test_es_get_document_missing_id() {
        use super::CapabilityHandler;
        use super::EsGetDocument;

        let handler = EsGetDocument;
        let config = json!({"host": "http://localhost", "port": 9200});
        let args = json!({"index": "my-index"});
        let result = handler.handle(&args, Some(&config)).await;

        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing id"));
    }

    #[tokio::test]
    async fn test_es_search_invalid_index_name() {
        use super::CapabilityHandler;
        use super::EsSearch;

        let handler = EsSearch;
        let config = json!({"host": "http://localhost", "port": 9200});
        let args = json!({"index": "INVALID/INDEX", "body": {"query": {"match_all": {}}}});
        let result = handler.handle(&args, Some(&config)).await;

        assert!(result.is_err());
        assert!(result.unwrap_err().contains("invalid characters"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_create_index_via_wiremock() {
        use super::CapabilityHandler;
        use super::EsCreateIndex;
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("PUT"))
            .and(path("/test-index"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"acknowledged":true}"#))
            .mount(&server)
            .await;

        let handler = EsCreateIndex;
        let args = json!({"index": "test-index", "body": {"settings": {"number_of_shards": 1}}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;

        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("acknowledged"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_delete_index_via_wiremock() {
        use super::CapabilityHandler;
        use super::EsDeleteIndex;
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("DELETE"))
            .and(path("/old-index"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"acknowledged":true}"#))
            .mount(&server)
            .await;

        let handler = EsDeleteIndex;
        let args = json!({"index": "old-index"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;

        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("acknowledged"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_search_happy_path_via_wiremock() {
        use super::CapabilityHandler;
        use super::EsSearch;
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_search"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(
                    r#"{"hits":{"total":{"value":2},"hits":[{"_index":"my-index","_id":"1","_source":{"name":"hello"}}]}}"#,
                ),
            )
            .mount(&server)
            .await;

        let handler = EsSearch;
        let args = json!({"index": "my-index", "body": {"query": {"match_all": {}}}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;

        assert!(result.is_ok(), "got: {:?}", result.err());
        let body = result.unwrap();
        assert!(
            body.contains("hits"),
            "expected hits in response, got: {}",
            body
        );
        assert!(
            body.contains("my-index"),
            "expected index name in response, got: {}",
            body
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_handles_non_json_response() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/_cat/indices"))
            .respond_with(ResponseTemplate::new(200).set_body_string("plain text response"))
            .mount(&server)
            .await;

        let result = super::execute_es_http(
            "GET",
            "/_cat/indices?format=json&expand_wildcards=all",
            None,
            &mock_config(&server),
            None,
        )
        .await;

        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("plain text response"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_execute_es_http_bad_method() {
        let server = wiremock::MockServer::start().await;
        // reqwest rejects methods with spaces as invalid tokens
        let result =
            super::execute_es_http("BAD METHOD", "/test", None, &mock_config(&server), None).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Bad method"));
    }

    // ---- Remaining handler tests ----

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_index_document_with_id() {
        use super::{CapabilityHandler, EsIndexDocument};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_doc/doc-1"))
            .respond_with(
                ResponseTemplate::new(201).set_body_string(r#"{"_id":"doc-1","result":"created"}"#),
            )
            .mount(&server)
            .await;

        let handler = EsIndexDocument;
        let args =
            serde_json::json!({"index": "my-index", "id": "doc-1", "body": {"title": "hello"}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("created"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_index_document_without_id() {
        use super::{CapabilityHandler, EsIndexDocument};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_doc"))
            .respond_with(
                ResponseTemplate::new(201)
                    .set_body_string(r#"{"_id":"auto-id","result":"created"}"#),
            )
            .mount(&server)
            .await;

        let handler = EsIndexDocument;
        let args = serde_json::json!({"index": "my-index", "body": {"title": "hello"}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("auto-id"));
    }

    #[tokio::test]
    async fn test_es_index_document_missing_index() {
        use super::{CapabilityHandler, EsIndexDocument};
        let handler = EsIndexDocument;
        let config = serde_json::json!({"host": "http://localhost", "port": 9200});
        let args = serde_json::json!({"body": {"title": "hello"}});
        let result = handler.handle(&args, Some(&config)).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing index"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_update_document_via_wiremock() {
        use super::{CapabilityHandler, EsUpdateDocument};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_update/doc-1"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(r#"{"_id":"doc-1","result":"updated"}"#),
            )
            .mount(&server)
            .await;

        let handler = EsUpdateDocument;
        let args = serde_json::json!({"index": "my-index", "id": "doc-1", "body": {"doc": {"title": "updated"}}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("updated"));
    }

    #[tokio::test]
    async fn test_es_update_document_missing_id() {
        use super::{CapabilityHandler, EsUpdateDocument};
        let handler = EsUpdateDocument;
        let config = serde_json::json!({"host": "http://localhost", "port": 9200});
        let args = serde_json::json!({"index": "my-index", "body": {"doc": {"title": "updated"}}});
        let result = handler.handle(&args, Some(&config)).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing id"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_delete_document_via_wiremock() {
        use super::{CapabilityHandler, EsDeleteDocument};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("DELETE"))
            .and(path("/my-index/_doc/doc-1"))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(r#"{"_id":"doc-1","result":"deleted"}"#),
            )
            .mount(&server)
            .await;

        let handler = EsDeleteDocument;
        let args = serde_json::json!({"index": "my-index", "id": "doc-1"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("deleted"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_delete_by_query_via_wiremock() {
        use super::{CapabilityHandler, EsDeleteByQuery};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_delete_by_query"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"deleted":5}"#))
            .mount(&server)
            .await;

        let handler = EsDeleteByQuery;
        let args = serde_json::json!({"index": "my-index", "body": {"query": {"match_all": {}}}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("deleted"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_get_mapping_via_wiremock() {
        use super::{CapabilityHandler, EsGetMapping};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/my-index/_mapping"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"my-index":{"mappings":{"properties":{"name":{"type":"text"}}}}}"#,
            ))
            .mount(&server)
            .await;

        let handler = EsGetMapping;
        let args = serde_json::json!({"index": "my-index"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("text"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_put_mapping_via_wiremock() {
        use super::{CapabilityHandler, EsPutMapping};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("PUT"))
            .and(path("/my-index/_mapping"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"acknowledged":true}"#))
            .mount(&server)
            .await;

        let handler = EsPutMapping;
        let args = serde_json::json!({"index": "my-index", "body": {"properties": {"new_field": {"type": "keyword"}}}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("acknowledged"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_cat_aliases_via_wiremock() {
        use super::{CapabilityHandler, EsCatAliases};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/_cat/aliases"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"[{"alias":"my-alias","index":"my-index"}]"#),
            )
            .mount(&server)
            .await;

        let handler = EsCatAliases;
        let args = serde_json::json!({});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("my-alias"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_get_alias_via_wiremock() {
        use super::{CapabilityHandler, EsGetAlias};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/my-index/_alias"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"{"my-index":{"aliases":{"my-alias":{}}}}"#),
            )
            .mount(&server)
            .await;

        let handler = EsGetAlias;
        let args = serde_json::json!({"index": "my-index"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("my-alias"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_put_alias_via_wiremock() {
        use super::{CapabilityHandler, EsPutAlias};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("PUT"))
            .and(path("/my-index/_alias/my-alias"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"acknowledged":true}"#))
            .mount(&server)
            .await;

        let handler = EsPutAlias;
        let args = serde_json::json!({"index": "my-index", "name": "my-alias"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("acknowledged"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_delete_alias_via_wiremock() {
        use super::{CapabilityHandler, EsDeleteAlias};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("DELETE"))
            .and(path("/my-index/_alias/my-alias"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"acknowledged":true}"#))
            .mount(&server)
            .await;

        let handler = EsDeleteAlias;
        let args = serde_json::json!({"index": "my-index", "name": "my-alias"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("acknowledged"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_update_aliases_via_wiremock() {
        use super::{CapabilityHandler, EsUpdateAliases};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/_aliases"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"acknowledged":true}"#))
            .mount(&server)
            .await;

        let handler = EsUpdateAliases;
        let args = serde_json::json!({"body": {"actions": [{"add": {"index": "my-index", "alias": "my-alias"}}]}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("acknowledged"));
    }

    #[tokio::test]
    async fn configured_alias_skips_global_listing() {
        use super::CapabilityHandler;
        let config = serde_json::json!({"authType":"aws","targetIndex":"orders"});
        let raw = super::EsCatIndices
            .handle(&serde_json::json!({}), Some(&config))
            .await
            .unwrap();
        let result: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            result["data"],
            serde_json::json!([{"index":"orders","manual":true}])
        );
    }

    #[test]
    fn cat_indices_preserves_errors_and_bounds_complete_rows() {
        let failure =
            serde_json::json!({"status":403,"message":"denied","data":[{"index":".hidden"}]});
        assert_eq!(
            super::format_indices(failure.clone(), false),
            failure.to_string()
        );
        let rows = vec![serde_json::json!({"index":"logs", "uuid":"x".repeat(200)}); 500];
        let body = super::format_indices(serde_json::json!({"status":200,"data":rows}), false);
        assert!(body.len() <= crate::common::format::TOOL_OUTPUT_MAX_BYTES);
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["truncated"], true);
        assert!(parsed["data"].as_array().unwrap().len() >= 24);
        assert_eq!(parsed["data"][0]["index"], "logs");
    }

    // ---- EsCatIndices specific tests ----

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_cat_indices_include_system() {
        use super::CapabilityHandler;
        use wiremock::matchers::{method, path, query_param};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/_cat/indices"))
            .and(query_param("expand_wildcards", "all"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"[
                    {"index":".system-index","health":"green"},
                    {"index":"user-index","health":"yellow"},
                    {"index":"_internal","health":"green"}
                ]"#,
            ))
            .mount(&server)
            .await;

        let handler = super::EsCatIndices;
        let args = serde_json::json!({"include_system": true});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        let body: serde_json::Value = serde_json::from_str(&result.unwrap()).unwrap();
        assert_eq!(body["status"], 200);
        assert_eq!(body["data"][0]["index"], "user-index");
        assert_eq!(body["data"][1]["index"], ".system-index");
        assert_eq!(body["data"][2]["index"], "_internal");
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_cat_indices_sorts_results() {
        use super::CapabilityHandler;
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/_cat/indices"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"[
                    {"index":".hidden","health":"green"},
                    {"index":"_internal","health":"green"},
                    {"index":"z-last","health":"green"},
                    {"index":"a-first","health":"green"},
                    {"index":"m-middle","health":"yellow"}
                ]"#,
            ))
            .mount(&server)
            .await;

        let handler = super::EsCatIndices;
        let args = serde_json::json!({});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        let body: serde_json::Value = serde_json::from_str(&result.unwrap()).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"status":200,"data":[
                {"index":"a-first","health":"green"},
                {"index":"m-middle","health":"yellow"},
                {"index":"z-last","health":"green"}
            ]})
        );
    }

    // ---- register_all ----

    #[tokio::test]
    async fn test_es_register_all_registers_capabilities() {
        use data_studio_agent::capabilities::registry::CapabilityRegistry;

        let mut reg = CapabilityRegistry::new();
        super::register_all(&mut reg);

        assert!(reg.get("es__search").is_some());
        assert!(reg.get("es__get_document").is_some());
        assert!(reg.get("es__index_document").is_some());
        assert!(reg.get("es__update_document").is_some());
        assert!(reg.get("es__delete_document").is_some());
        assert!(reg.get("es__delete_by_query").is_some());
        assert!(reg.get("es__cat_indices").is_some());
        assert!(reg.get("es__get_mapping").is_some());
        assert!(reg.get("es__create_index").is_some());
        assert!(reg.get("es__delete_index").is_some());
        assert!(reg.get("es__put_mapping").is_some());
        assert!(reg.get("es__cat_aliases").is_some());
        assert!(reg.get("es__get_alias").is_some());
        assert!(reg.get("es__put_alias").is_some());
        assert!(reg.get("es__delete_alias").is_some());
        assert!(reg.get("es__update_aliases").is_some());
        assert!(reg.get("es__bulk").is_some());
        assert!(reg.get("es__count").is_some());
        assert!(reg.get("es__reindex").is_some());
        assert!(reg.get("es__cluster_health").is_some());
        assert!(reg.get("es__cat_nodes").is_some());
        assert!(reg.get("es__cat_shards").is_some());
        assert!(reg.get("es__list_snapshots").is_some());
        assert!(reg.get("es__restore_snapshot").is_some());

        let all_agent = reg.agent_tools();
        let es_agent: Vec<_> = all_agent
            .iter()
            .filter(|c| c.name.starts_with("es__"))
            .collect();
        assert_eq!(
            es_agent.len(),
            24,
            "expected 24 ES capabilities tagged for agent"
        );
    }

    // ---- EsBulk ----

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_bulk_via_wiremock() {
        use super::{CapabilityHandler, EsBulk};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_bulk"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"{"errors":false,"items":[{"index":{"_id":"1","result":"created"}},{"delete":{"_id":"2","result":"deleted"}}]}"#),
            )
            .mount(&server)
            .await;

        let handler = EsBulk;
        let body =
            "{\"index\":{\"_id\":\"1\"}}\n{\"title\":\"hello\"}\n{\"delete\":{\"_id\":\"2\"}}\n";
        let args = serde_json::json!({"index": "my-index", "body": body});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("items"));
    }

    #[tokio::test]
    async fn test_es_bulk_missing_index() {
        use super::{CapabilityHandler, EsBulk};
        let handler = EsBulk;
        let config = serde_json::json!({"host": "http://localhost", "port": 9200});
        let args = serde_json::json!({"body": "{}"});
        let result = handler.handle(&args, Some(&config)).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing index"));
    }

    #[tokio::test]
    async fn test_es_bulk_missing_body() {
        use super::{CapabilityHandler, EsBulk};
        let handler = EsBulk;
        let config = serde_json::json!({"host": "http://localhost", "port": 9200});
        let args = serde_json::json!({"index": "my-index"});
        let result = handler.handle(&args, Some(&config)).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing body"));
    }

    // ---- EsCount ----

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_count_with_index_via_wiremock() {
        use super::{CapabilityHandler, EsCount};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/my-index/_count"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"{"count":42,"_shards":{"total":1,"successful":1}}"#),
            )
            .mount(&server)
            .await;

        let handler = EsCount;
        let args = serde_json::json!({"index": "my-index"});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("count"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_count_all_indices_via_wiremock() {
        use super::{CapabilityHandler, EsCount};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/_count"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"{"count":100,"_shards":{"total":5,"successful":5}}"#),
            )
            .mount(&server)
            .await;

        let handler = EsCount;
        let args = serde_json::json!({});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("count"));
    }

    // ---- EsReindex ----

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_reindex_via_wiremock() {
        use super::{CapabilityHandler, EsReindex};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/_reindex"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(r#"{"took":123,"total":10,"created":10,"batches":1}"#),
            )
            .mount(&server)
            .await;

        let handler = EsReindex;
        let args = serde_json::json!({"body": {"source": {"index": "old-index"}, "dest": {"index": "new-index"}}});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(result.is_ok(), "got: {:?}", result.err());
        assert!(result.unwrap().contains("created"));
    }

    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn test_es_reindex_missing_body() {
        use super::{CapabilityHandler, EsReindex};
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let server = MockServer::start().await;
        // The reindex handler does not validate `body` itself — a missing body is
        // forwarded as-is and rejected by ES with a 400. Verify the handler
        // surfaces ES's rejection instead of failing on the missing argument.
        Mock::given(method("POST"))
            .and(path("/_reindex"))
            .respond_with(
                ResponseTemplate::new(400)
                    .set_body_string(r#"{"error":{"reason":"request body is required"}}"#),
            )
            .mount(&server)
            .await;

        let handler = EsReindex;
        let args = serde_json::json!({});
        let result = handler.handle(&args, Some(&mock_config(&server))).await;
        assert!(
            result.is_ok(),
            "missing body must not error locally, got: {:?}",
            result.err()
        );
        assert!(result.unwrap().contains("400"));
    }
}
