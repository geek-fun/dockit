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

pub(crate) const APPROVAL_SECONDS: u64 = 180;

struct Pending<R: tauri::Runtime> {
    id: String,
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> Drop for Pending<R> {
    fn drop(&mut self) {
        let removed = PENDING
            .lock()
            .ok()
            .and_then(|mut queue| queue.remove(&self.id));
        if removed.is_some() {
            let _ = self
                .app
                .emit_to("main", "write-approval-cancelled", &self.id);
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

fn preview(v: &Value, depth: usize, truncated: &mut bool) -> Value {
    if depth > 10 {
        *truncated = true;
        return json!("…");
    }
    match v {
        Value::Object(m) => {
            *truncated |= m.len() > 200;
            Value::Object(
                m.iter()
                    .take(200)
                    .map(|(k, v)| {
                        let sensitive = sensitive(k) || (k == "value" && v_is_secret(m));
                        (
                            k.clone(),
                            if sensitive {
                                json!("••••")
                            } else {
                                preview(v, depth + 1, truncated)
                            },
                        )
                    })
                    .collect(),
            )
        }
        Value::Array(a) => {
            *truncated |= a.len() > 100;
            Value::Array(
                a.iter()
                    .take(100)
                    .map(|v| preview(v, depth + 1, truncated))
                    .collect(),
            )
        }
        Value::String(s) if s.trim_start().starts_with(['{', '[']) => {
            if let Ok(value) = serde_json::from_str(s) {
                preview(&value, depth + 1, truncated)
            } else {
                *truncated |= s.lines().nth(100).is_some();
                Value::Array(
                    s.lines()
                        .take(100)
                        .map(|line| match serde_json::from_str(line) {
                            Ok(entry) => preview(&entry, depth + 1, truncated),
                            Err(_) => {
                                *truncated = true;
                                json!("…")
                            }
                        })
                        .collect(),
                )
            }
        }
        Value::String(s) => {
            *truncated |= s.chars().nth(4096).is_some();
            json!(s.chars().take(4096).collect::<String>())
        }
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
) -> Result<CheckedTarget, String> {
    let protected = check(config, operation, read)?;
    if read || (!protected && !matches!(source, "Agent" | "MCP")) {
        return Ok(CheckedTarget::new(config, Value::Null));
    }
    let id = field_id(config)?;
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
    let mut truncated = false;
    let content = preview(args, 0, &mut truncated);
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
    let pending = Pending {
        id: Uuid::new_v4().to_string(),
        app: app.clone(),
    };
    let (tx, rx) = oneshot::channel();
    {
        let mut queue = PENDING.lock().map_err(|_| "Approval service unavailable")?;
        if queue.len() >= 32 {
            return Err("Finish pending write approvals before submitting more changes".into());
        }
        queue.insert(pending.id.clone(), tx);
    }
    let info = json!({
        "requestId": pending.id,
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
        "truncated": truncated || display.chars().nth(64000).is_some(),
        "expiresAt": super::aws::now() + APPROVAL_SECONDS
    });
    app.emit_to("main", "write-approval", info)
        .map_err(|_| "Cannot show the write approval")?;
    let approved = tokio::time::timeout(Duration::from_secs(APPROVAL_SECONDS), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(false);
    if !approved {
        return Err("Write cancelled or approval expired. No request was sent.".into());
    }
    let checked = CheckedTarget::new(config, caller);
    checked.ensure_current(app)?;
    Ok(checked)
}

fn field_id(config: &Value) -> Result<&str, String> {
    config["connectionId"]
        .as_str()
        .ok_or_else(|| "A saved connection is required for this operation".into())
}

#[derive(Clone, Debug)]
pub(crate) struct CheckedTarget {
    saved: Value,
    caller: Value,
}

impl CheckedTarget {
    pub(crate) fn new(saved: &Value, caller: Value) -> Self {
        Self {
            saved: saved.clone(),
            caller,
        }
    }

    // An STS verification event may persist the initial pin while approval is open.
    pub(crate) fn matches(&self, current: &Value) -> bool {
        if current == &self.saved {
            return true;
        }
        let auth = &self.saved["auth"];
        if !auth.is_object()
            || !auth["principalId"].is_null()
            || !auth["principalRole"].is_null()
            || !self.caller["id"].is_string()
            || !self.caller["role"].is_string()
        {
            return false;
        }
        let mut pinned = self.saved.clone();
        pinned["auth"]["principalId"] = self.caller["id"].clone();
        pinned["auth"]["principalRole"] = self.caller["role"].clone();
        current == &pinned
    }

    pub(crate) fn ensure_current<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        let current = ConnectionResolver::resolve(app, field_id(&self.saved)?)?;
        if !self.matches(&current) {
            return Err("The connection changed while this operation was pending. Reopen it before continuing.".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn saved_target_approval_is_single_use_and_rechecks_pending_changes() {
        use tauri::Listener;
        use tauri_plugin_store::StoreExt;
        let app = crate::common::test_app();
        let handle = app.handle();
        let store = handle.store(".store.dat").unwrap();
        let (opened, requests) = std::sync::mpsc::channel();
        handle.listen_any("write-approval", move |event| {
            let approval: Value = serde_json::from_str(event.payload()).unwrap();
            opened
                .send(approval["requestId"].as_str().unwrap().to_owned())
                .unwrap();
        });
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
            let id = requests.try_recv().unwrap();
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
        let (tx, rx) = std::sync::mpsc::channel();
        handle.listen_any("write-approval-cancelled", move |event| {
            tx.send(serde_json::from_str::<String>(event.payload()).unwrap())
                .unwrap();
        });
        let abandoned = {
            let saved = ConnectionResolver::resolve(handle, "1").unwrap();
            let mut operation = Box::pin(guard(handle, &saved, "Agent", "write", &args, false));
            tokio::select! {
                biased;
                r = &mut operation => panic!("approval was skipped: {r:?}"),
                _ = tokio::task::yield_now() => {}
            }
            let id = requests.try_recv().unwrap();
            drop(operation);
            id
        };
        assert_eq!(rx.try_recv().unwrap(), abandoned);
        assert!(resolve_write_approval(abandoned, true).is_err());
        assert!(requests.try_recv().is_err());
    }

    #[test]
    fn protects_changed_targets_and_redacts_nested_and_bulk_proposals() {
        assert!(verify_revision(&json!({"revision":"r2"}), Some("r1")).is_err());
        assert!(verify_revision(&json!({"revision":"r2"}), None).is_err());
        assert!(verify_revision(&json!({"revision":"r2"}), Some("r2")).is_ok());
        let v = json!({"attributes":[{"key":"secretAccessKey","value":"fixture"}],"body":"{\"index\":{}}\n{\"password\":\"fixture\"}\n"});
        assert!(!preview(&v, 0, &mut false).to_string().contains("fixture"));
    }

    #[test]
    fn pin_is_only_accepted_for_the_caller_that_was_approved() {
        let saved = json!({"revision":"v1", "host":"search.example", "auth":{"identityId":"ref"}});
        let caller = json!({"id":"caller", "role":"developer"});
        let checked = CheckedTarget::new(&saved, caller.clone());
        let mut pinned = saved.clone();
        pinned["auth"]["principalId"] = caller["id"].clone();
        assert!(!checked.matches(&pinned));
        pinned["auth"]["principalRole"] = caller["role"].clone();
        assert!(checked.matches(&saved));
        assert!(checked.matches(&pinned));
        assert!(!CheckedTarget::new(&saved, Value::Null).matches(&pinned));
        assert!(!CheckedTarget::new(&pinned, caller).matches(&saved));
        for key in [
            "/auth/principalRole",
            "/auth/principalId",
            "/auth/identityId",
            "/revision",
            "/host",
        ] {
            let mut changed = pinned.clone();
            *changed.pointer_mut(key).unwrap() = json!("other");
            assert!(!checked.matches(&changed), "{key}");
        }
    }

    #[test]
    fn redaction_and_preview_limits_are_independent() {
        let mut truncated = false;
        let v = preview(
            &json!({"token":"x".repeat(5000),"field":"語".repeat(4096)}),
            0,
            &mut truncated,
        );
        assert!(!truncated);
        assert_eq!(v["token"], "••••");
        let wide = Value::Object((0..201).map(|i| (i.to_string(), json!(i))).collect());
        let deep = (0..12).fold(json!(1), |v, _| json!({"x":v}));
        for input in [
            json!({"password":"a","v":"語".repeat(4097)}),
            json!(vec![1; 101]),
            wide,
            deep,
            json!("{}\n".repeat(101)),
            json!("{}\ninvalid"),
        ] {
            let mut truncated = false;
            preview(&input, 0, &mut truncated);
            assert!(truncated);
        }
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
            &mut false,
        );
        assert!(!payload.to_string().contains("sensitive"));
    }
}
