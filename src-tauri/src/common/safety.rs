use super::connection_resolver::ConnectionResolver;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::Emitter;
use tokio::sync::oneshot;
use uuid::Uuid;

static PENDING: LazyLock<Mutex<HashMap<String, oneshot::Sender<bool>>>> =
    LazyLock::new(Default::default);

struct Pending(String);
impl Drop for Pending {
    fn drop(&mut self) {
        if let Ok(mut queue) = PENDING.lock() {
            queue.remove(&self.0);
        }
    }
}

#[tauri::command]
pub fn resolve_write_approval(request_id: String, approved: bool) -> Result<(), String> {
    let sender = PENDING
        .lock()
        .map_err(|_| "Approval service unavailable")?
        .remove(&request_id)
        .ok_or("This approval has expired")?;
    sender
        .send(approved)
        .map_err(|_| "The operation was cancelled".into())
}

pub(crate) fn verify_revision(saved: &Value, revision: Option<&str>) -> Result<(), String> {
    if saved["revision"].as_str() != revision {
        return Err("The saved connection has changed. Reopen it before continuing.".into());
    }
    Ok(())
}

pub(crate) fn search_read(method: &str, path: &str) -> bool {
    let path = path.split('?').next().unwrap_or_default().trim_matches('/');
    if path.is_empty() {
        return matches!(method, "GET" | "HEAD");
    }
    if path.contains(['%', '\\', '#']) || path.contains("..") || path.contains("//") {
        return false;
    }
    let parts: Vec<_> = path.split('/').collect();
    let query = matches!(
        parts.as_slice(),
        ["_search" | "_count" | "_mget" | "_msearch" | "_field_caps" | "_validate"]
            | [
                _,
                "_search" | "_count" | "_mget" | "_msearch" | "_field_caps"
            ]
            | [_, "_explain", _]
            | ["_validate", "query"]
            | [_, "_validate", "query"]
    );
    match method {
        "GET" | "HEAD" => {
            query
                || matches!(
                    parts.as_slice(),
                    [
                        "_cat",
                        "indices" | "aliases" | "nodes" | "shards" | "health" | "templates"
                    ] | ["_cluster", "health" | "stats" | "settings"]
                        | ["_nodes"]
                        | ["_nodes", "stats"]
                        | ["_alias"
                            | "_aliases"
                            | "_mapping"
                            | "_settings"
                            | "_stats"
                            | "_template"
                            | "_index_template"
                            | "_data_stream"]
                        | [
                            "_alias" | "_mapping" | "_template" | "_index_template" | "_snapshot",
                            _
                        ]
                        | [
                            _,
                            "_mapping" | "_settings" | "_alias" | "_aliases" | "_stats"
                        ]
                        | [_, "_doc" | "_source" | "_alias", _]
                )
                || (parts.len() == 1 && !path.starts_with('_'))
        }
        "POST" => query,
        _ => false,
    }
}

pub(crate) fn partiql_read(statement: &str) -> bool {
    use sqlparser::tokenizer::{Token, Tokenizer};
    let dialect = sqlparser::dialect::GenericDialect {};
    let Ok(tokens) = Tokenizer::new(&dialect, statement).tokenize() else {
        return false;
    };
    let mut tokens = tokens
        .into_iter()
        .filter(|t| !matches!(t, Token::Whitespace(_)))
        .peekable();
    if !matches!(tokens.next(),Some(Token::Word(w)) if w.quote_style.is_none() && w.value.eq_ignore_ascii_case("SELECT"))
    {
        return false;
    }
    while let Some(t) = tokens.next() {
        match t {
            Token::SemiColon => return tokens.peek().is_none(),
            Token::Word(w)
                if w.quote_style.is_none()
                    && matches!(
                        w.value.to_ascii_uppercase().as_str(),
                        "UPDATE"
                            | "DELETE"
                            | "INSERT"
                            | "DROP"
                            | "TRUNCATE"
                            | "MERGE"
                            | "ALTER"
                            | "CREATE"
                    ) =>
            {
                return false
            }
            _ => {}
        }
    }
    true
}

pub(crate) fn pipeline_read(value: &Value) -> bool {
    value.as_array().is_some_and(|stages| {
        stages.iter().all(|stage| {
            stage
                .as_object()
                .filter(|map| map.len() == 1)
                .is_some_and(|map| {
                    map.keys().all(|name| {
                        matches!(
                            name.as_str(),
                            "$match"
                                | "$group"
                                | "$sort"
                                | "$limit"
                                | "$project"
                                | "$unwind"
                                | "$addFields"
                                | "$set"
                                | "$skip"
                                | "$count"
                                | "$unset"
                                | "$replaceRoot"
                                | "$replaceWith"
                                | "$sortByCount"
                                | "$sample"
                                | "$bucket"
                                | "$bucketAuto"
                                | "$geoNear"
                                | "$densify"
                                | "$fill"
                                | "$setWindowFields"
                                | "$documents"
                                | "$search"
                                | "$searchMeta"
                                | "$vectorSearch"
                                | "$indexStats"
                                | "$collStats"
                                | "$lookup"
                                | "$graphLookup"
                                | "$facet"
                                | "$unionWith"
                        )
                    })
                })
                && !contains_output(stage)
        })
    })
}

fn contains_output(v: &Value) -> bool {
    match v {
        Value::Array(a) => a.iter().any(contains_output),
        Value::Object(m) => m
            .iter()
            .any(|(k, v)| matches!(k.as_str(), "$out" | "$merge") || contains_output(v)),
        _ => false,
    }
}

pub(crate) fn capability_read(name: &str, args: &Value) -> bool {
    match name {
        "dynamo__execute_query" => args["statement"].as_str().is_some_and(partiql_read),
        "mongo__aggregate" => pipeline_read(&args["pipeline"]),
        "dynamo__batch_get_items"
        | "dynamo__describe_backup"
        | "dynamo__describe_continuous_backups"
        | "dynamo__describe_limits"
        | "dynamo__describe_table"
        | "dynamo__describe_ttl"
        | "dynamo__get_table_metrics"
        | "dynamo__list_backups"
        | "dynamo__list_tables"
        | "dynamo__list_tags"
        | "dynamo__query_table"
        | "dynamo__scan_table"
        | "es__cat_aliases"
        | "es__cat_indices"
        | "es__cat_nodes"
        | "es__cat_shards"
        | "es__cluster_health"
        | "es__count"
        | "es__get_alias"
        | "es__get_document"
        | "es__get_mapping"
        | "es__list_snapshots"
        | "es__search"
        | "mongo__collection_stats"
        | "mongo__count_documents"
        | "mongo__database_stats"
        | "mongo__distinct"
        | "mongo__find"
        | "mongo__get_slow_queries"
        | "mongo__list_collections"
        | "mongo__list_databases"
        | "mongo__list_indexes"
        | "mongo__list_users"
        | "mongo__repl_set_status"
        | "mongo__sample_documents"
        | "mongo__server_status"
        | "mongo__shard_status" => true,
        _ => false,
    }
}

pub(crate) fn serverless_unsupported(name: &str) -> bool {
    matches!(
        name,
        "es__cat_nodes"
            | "es__cat_shards"
            | "es__cluster_health"
            | "es__list_snapshots"
            | "es__restore_snapshot"
            | "es__reindex"
            | "es__delete_by_query"
            | "es__put_alias"
            | "es__delete_alias"
    )
}

fn check(config: &Value, operation: &str, read: bool) -> Result<bool, String> {
    if config["awsService"] == "aoss" && serverless_unsupported(operation) {
        return Err("This operation is unavailable on OpenSearch Serverless".into());
    }
    if read {
        return Ok(false);
    }
    if config["readOnly"] == true {
        return Err("READ_ONLY. This connection blocks changes and unrecognized commands.".into());
    }
    Ok(config["environment"] == "production" || config["protectedMode"] == true)
}

fn sensitive(key: &str) -> bool {
    let lower = key.to_ascii_lowercase().replace(['-', '_'], "");
    [
        "password",
        "secret",
        "token",
        "authorization",
        "apikey",
        "accesskey",
        "credential",
        "signature",
        "externalid",
    ]
    .iter()
    .any(|field| lower.contains(field))
}

fn v_is_secret(m: &serde_json::Map<String, Value>) -> bool {
    m.get("key").and_then(Value::as_str).is_some_and(sensitive)
}

fn preview(v: &Value, depth: usize) -> Value {
    if depth > 10 {
        return json!("…");
    }
    match v {
        Value::Object(m) => Value::Object(
            m.iter()
                .take(200)
                .map(|(k, v)| {
                    let sensitive = sensitive(k) || (k == "value" && v_is_secret(m));
                    (
                        k.clone(),
                        if sensitive {
                            json!("••••")
                        } else {
                            preview(v, depth + 1)
                        },
                    )
                })
                .collect(),
        ),
        Value::Array(a) => {
            Value::Array(a.iter().take(100).map(|v| preview(v, depth + 1)).collect())
        }
        Value::String(s) if s.trim_start().starts_with(['{', '[']) => {
            if let Ok(value) = serde_json::from_str(s) {
                preview(&value, depth + 1)
            } else {
                Value::Array(
                    s.lines()
                        .take(100)
                        .map(|line| {
                            serde_json::from_str(line)
                                .map(|entry| preview(&entry, depth + 1))
                                .unwrap_or(json!("…"))
                        })
                        .collect(),
                )
            }
        }
        Value::String(s) => json!(s.chars().take(4096).collect::<String>()),
        other => other.clone(),
    }
}

pub(crate) async fn guard<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    config: &Value,
    source: &str,
    operation: &str,
    args: &Value,
    read: bool,
) -> Result<(), String> {
    let protected = check(config, operation, read)?;
    if read || (!protected && !matches!(source, "Agent" | "MCP")) {
        return Ok(());
    }
    let id = field_id(config)?;
    let pending = Pending(Uuid::new_v4().to_string());
    let (tx, rx) = oneshot::channel();
    {
        let mut queue = PENDING.lock().map_err(|_| "Approval service unavailable")?;
        if queue.len() >= 32 {
            return Err("Finish pending write approvals before submitting more changes".into());
        }
        queue.insert(pending.0.clone(), tx);
    }
    let auth = &config["auth"];
    let caller = if config["authType"] == "aws"
        || (config["type"] == "DYNAMODB" && !config["endpointUrl"].is_string())
    {
        super::aws::aws_verify_identity(
            auth.clone(),
            super::aws::field(config, "region")?.to_owned(),
        )
        .await?
    } else {
        Value::Null
    };
    let content = preview(args, 0);
    let display = serde_json::to_string_pretty(&content).map_err(|_| "Invalid change preview")?;
    let target = ["table_name", "index", "collection", "database"]
        .iter()
        .find_map(|name| args[name].as_str())
        .or(config["targetIndex"].as_str())
        .or(config["database"].as_str());
    let role = caller["role"]
        .as_str()
        .or(auth["roleName"].as_str())
        .or(auth["roleArn"].as_str());
    let info = json!({
        "requestId": pending.0,
        "source": source,
        "operation": operation,
        "connectionId": id,
        "name": config["name"],
        "environment": config["environment"],
        "label": config["environmentLabel"],
        "target": target,
        "account": caller["account"].as_str().or(auth["accountId"].as_str()),
        "role": role,
        "profile": auth["profileName"],
        "region": config["region"],
        "endpoint": config["host"].as_str().or(config["endpointUrl"].as_str()),
        "collection": config["collectionName"].as_str().or(config["collectionId"].as_str()),
        "preview": display.chars().take(64000).collect::<String>(),
        "truncated": display.chars().count() > 64000 || args.to_string().len() > content.to_string().len(),
        "expiresAt": super::aws::now() + 180
    });
    app.emit_to("main", "write-approval", info)
        .map_err(|_| "Cannot show the write approval")?;
    let approved = tokio::time::timeout(Duration::from_secs(180), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(false);
    if !approved {
        return Err("Write cancelled or approval expired. No request was sent.".into());
    }
    ensure_current(app, config)
}

fn field_id(config: &Value) -> Result<&str, String> {
    config["connectionId"]
        .as_str()
        .ok_or_else(|| "A saved connection is required for this operation".into())
}

pub(crate) fn ensure_current<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    config: &Value,
) -> Result<(), String> {
    let current = ConnectionResolver::resolve(app, field_id(config)?)?;
    if current != *config {
        return Err(
            "The connection changed while this operation was pending. Reopen it before continuing."
                .into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn saved_target_approval_is_single_use_and_rechecks_pending_changes() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        use tauri_plugin_store::StoreExt;

        let mut context = mock_context(noop_assets());
        context.config_mut().identifier = format!("com.dockit.test.{}", Uuid::new_v4());
        let app = mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .build(context)
            .unwrap();
        let handle = app.handle();
        let store = handle
            .store_builder(".store.dat")
            .disable_auto_save()
            .build()
            .unwrap();
        let mut target = json!({
            "id": 1, "name": "fixture", "type": "DYNAMODB", "revision": "old",
            "endpointUrl": "http://localhost:8000", "auth": {"kind": "accessKey"},
            "environment": "production", "readOnly": true
        });
        store.set("connections", json!([target]));
        let saved = ConnectionResolver::resolve(handle, "1").unwrap();
        let args = json!({"table_name":"orders"});
        for source in ["Editor", "Import", "Agent", "MCP"] {
            assert!(guard(handle, &saved, source, "mutation", &args, false)
                .await
                .unwrap_err()
                .contains("READ_ONLY"));
            guard(handle, &saved, source, "query", &args, true)
                .await
                .unwrap();
        }

        target["readOnly"] = json!(false);
        for (source, approve, change) in [
            ("Editor", false, false),
            ("Import", true, false),
            ("Agent", true, false),
            ("MCP", true, true),
        ] {
            if matches!(source, "Agent" | "MCP") {
                target["environment"] = json!("development");
            }
            store.set("connections", json!([target]));
            let saved = ConnectionResolver::resolve(handle, "1").unwrap();
            let operation = guard(handle, &saved, source, "mutation", &args, false);
            tokio::pin!(operation);
            tokio::select! {
                biased;
                result = &mut operation => panic!("missing approval for {source}: {result:?}"),
                _ = tokio::task::yield_now() => {}
            }
            let id = PENDING.lock().unwrap().keys().next().unwrap().clone();
            if change {
                target["revision"] = json!("new");
                store.set("connections", json!([target]));
            }
            resolve_write_approval(id.clone(), approve).unwrap();
            assert!(resolve_write_approval(id, true).is_err());
            let result = operation.await;
            if change {
                assert!(result.unwrap_err().contains("changed"));
            } else {
                assert_eq!(result.is_ok(), approve);
            }
        }
        assert!(PENDING.lock().unwrap().is_empty());
    }

    #[test]
    fn protects_changed_targets_and_redacts_nested_and_bulk_proposals() {
        assert!(verify_revision(&json!({"revision":"r2"}), Some("r1")).is_err());
        assert!(verify_revision(&json!({"revision":"r2"}), None).is_err());
        assert!(verify_revision(&json!({"revision":"r2"}), Some("r2")).is_ok());
        let v = json!({"attributes":[{"key":"secretAccessKey","value":"fixture"}],"body":"{\"index\":{}}\n{\"password\":\"fixture\"}\n"});
        assert!(!preview(&v, 0).to_string().contains("fixture"));
    }

    #[test]
    fn raw_requests_fail_closed() {
        for (method, path) in [
            ("POST", "/orders/_bulk"),
            ("POST", "/_plugins/_sql"),
            ("GET", "/_plugins/unknown"),
            ("GET", "/a/%2f_search"),
            ("PUT", "/_search"),
            ("GET", "/_cluster/reroute"),
        ] {
            assert!(!search_read(method, path));
        }
        for (method, path) in [
            ("POST", "/items/_search?size=0"),
            ("GET", "/_cat/indices?format=json"),
            ("GET", "/alias/_doc/1"),
        ] {
            assert!(search_read(method, path));
        }
        assert!(partiql_read(
            "/* comment */ SELECT * FROM t WHERE id='DELETE';"
        ));
        assert!(!partiql_read("SELECT * FROM t; DELETE FROM t"));
        assert!(!partiql_read("/* select */ UPDATE t SET a=1"));
        assert!(pipeline_read(&json!([{"$match":{}}])));
        for stage in [
            json!({"$out":"t"}),
            json!({"$merge":"t"}),
            json!({"$unknown":{}}),
            json!({"$lookup":{"pipeline":[{"$out":"t"}]}}),
        ] {
            assert!(!pipeline_read(&json!([stage])));
        }
    }
    #[test]
    fn protection_overrides_all_write_categories() {
        for op in [
            "es__bulk",
            "dynamo__create_item",
            "dynamo__execute_write",
            "mongo__delete_many",
            "future__unsafe",
            "import",
        ] {
            let read = capability_read(op, &json!({}));
            assert!(check(&json!({"readOnly":true}), op, read).is_err());
            assert!(check(&json!({"environment":"production"}), op, read).unwrap());
            assert!(check(&json!({"protectedMode":true}), op, read).unwrap());
        }
        assert!(!check(&json!({"readOnly":true}), "dynamo__query_table", true).unwrap());
        assert!(check(&json!({"awsService":"aoss"}), "es__cluster_health", true).is_err());
        let payload = preview(
            &json!({"body":{"password":"sensitive","accessKeyId":"sensitive","x-amz-security-token":"sensitive"}}),
            0,
        );
        assert!(!payload.to_string().contains("sensitive"));
    }
}
