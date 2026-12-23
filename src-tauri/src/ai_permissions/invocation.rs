use super::{load_permission_policy, policy::PolicyAction, scope::AgentAccess, AiPolicy};
use data_studio_agent::{
    capabilities::{
        registry,
        types::{Capability, RiskLevel, SourceKind},
    },
    tool_executor::{ToolCallPreparation, ToolExecutionError},
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_store::StoreExt;

struct Authorization {
    risk: RiskLevel,
    confirmation: bool,
    app_local: bool,
}

fn authorize(
    name: &str,
    args: &Value,
    config: &Value,
    access: Option<&AgentAccess>,
) -> Result<Authorization, String> {
    let app = crate::APP_HANDLE.get().ok_or("App not initialized")?;
    let cap = registry::registry().get(name).ok_or_else(|| {
        super::AccessDenial::other("invalid_input", "unknown", "Unknown capability").encode()
    })?;
    let app_local = matches!(cap.source_kind, SourceKind::AppLocal);
    if !app_local {
        if let Some(id) = config.get("connectionId").and_then(Value::as_str) {
            let connections = app
                .store(".store.dat")
                .map_err(|e| e.to_string())?
                .get("connections")
                .and_then(|value| value.as_array().cloned())
                .unwrap_or_default();
            if !connections
                .iter()
                .any(|connection| match &connection["id"] {
                    Value::String(value) => value == id,
                    Value::Number(value) => value.to_string() == id,
                    _ => false,
                })
            {
                return Err(super::AccessDenial::other(
                    "permission",
                    "connection",
                    "Saved connection is no longer available",
                )
                .encode());
            }
        }
    }
    let policy = load_permission_policy(app)?;
    let session = access.map(|access| access.current(name)).transpose()?;
    evaluate(policy, cap, args, config, session)
}

fn evaluate(
    policy: AiPolicy,
    cap: &Capability,
    args: &Value,
    config: &Value,
    session: Option<super::scope::SessionAccess>,
) -> Result<Authorization, String> {
    let app_local = matches!(cap.source_kind, SourceKind::AppLocal);
    let id = (!app_local)
        .then(|| config.get("connectionId").and_then(Value::as_str))
        .flatten();
    let restriction = match (id, &session) {
        (Some(id), Some(session)) => Some(session.restrictions.get(id).ok_or_else(|| {
            super::AccessDenial::other(
                "permission",
                "conversation",
                "Connection is no longer attached to this conversation",
            )
            .encode()
        })?),
        _ => None,
    };
    let decision = policy
        .authorize(cap, args, id, restriction)
        .map_err(|error| {
            super::AccessDenial::decode(&error)
                .unwrap_or_else(|| super::AccessDenial::other("invalid_input", "unknown", &error))
                .encode()
        })?;
    let risk = if decision == PolicyAction::Ask {
        RiskLevel::Destructive
    } else {
        cap.risk_level
    };
    let confirmation = session
        .as_ref()
        .map(|session| session.confirmation_required(risk))
        .transpose()?
        .unwrap_or(false);
    Ok(Authorization {
        risk,
        confirmation,
        app_local,
    })
}

pub(crate) fn prepare_agent_call(
    access: &AgentAccess,
    name: &str,
    args: &Value,
    config: &Value,
) -> Result<ToolCallPreparation, String> {
    let authorization = authorize(name, args, config, Some(access)).map_err(|error| {
        super::AccessDenial::from_error(&error)
            .with_context(config)
            .encode()
    })?;
    let mut config = if config.is_object() {
        config.clone()
    } else {
        json!({})
    };
    if !authorization.app_local {
        if let Some(id) = config["connectionId"].as_str() {
            let app = crate::APP_HANDLE.get().ok_or("App not initialized")?;
            let current = crate::common::connection_resolver::ConnectionResolver::resolve(app, id)?;
            config["__target_revision"] = current["revision"].clone();
        }
    }
    config["__ai_confirmation_required"] = json!(authorization.confirmation);
    Ok(ToolCallPreparation {
        connection_config: config,
        risk_level: Some(authorization.risk),
        confirmation_required: Some(authorization.confirmation),
    })
}

fn check_confirmation(config: &Value, required: bool) -> Result<(), ToolExecutionError> {
    if required
        && config
            .get("__ai_confirmation_required")
            .and_then(Value::as_bool)
            != Some(true)
    {
        return Err(ToolExecutionError::ConfirmationRequired);
    }
    Ok(())
}

pub(crate) async fn invoke_ai(
    name: &str,
    args: &Value,
    config: &Value,
    access: Option<&AgentAccess>,
) -> Result<String, ToolExecutionError> {
    let denial = |error: String| {
        let denial = super::AccessDenial::from_error(&error).with_context(config);
        if access.is_some() {
            ToolExecutionError::Denied(denial.encode())
        } else if matches!(denial.kind.as_str(), "permission" | "rule") {
            ToolExecutionError::Denied(denial.message)
        } else {
            ToolExecutionError::Failed(denial.message)
        }
    };
    let initial = authorize(name, args, config, access).map_err(&denial)?;
    if access.is_some() {
        check_confirmation(config, initial.confirmation)?;
    }
    let resolved = if initial.app_local {
        None
    } else {
        match config.get("connectionId").and_then(Value::as_str) {
            Some(id) => {
                let app = crate::APP_HANDLE
                    .get()
                    .ok_or("App not initialized".to_string())?;
                let expected =
                    crate::common::connection_resolver::ConnectionResolver::resolve(app, id)?;
                if access.is_some()
                    && config
                        .get("__target_revision")
                        .is_some_and(|revision| *revision != expected["revision"])
                {
                    return Err(ToolExecutionError::Denied(
                        "The connection changed after the tool was prepared".into(),
                    ));
                }
                let read = crate::common::safety::capability_read(name, args);
                let checked_target = crate::common::safety::guard(
                    app,
                    &expected,
                    if access.is_some() { "Agent" } else { "MCP" },
                    name,
                    args,
                    read,
                )
                .await
                .map_err(ToolExecutionError::Denied)?;
                let mut routed = expected.clone();
                crate::common::ssh_bridge::resolve_ssh_in_place(app, &mut routed).await?;
                checked_target.ensure_current(app)?;
                Some(routed)
            }
            None => {
                return Err(ToolExecutionError::Denied(
                    "Select a saved database connection".into(),
                ))
            }
        }
    };
    // Resolution can await connection/SSH setup. Revalidate at dispatch after it completes.
    let authorization = authorize(name, args, config, access).map_err(&denial)?;
    if access.is_some() {
        check_confirmation(config, authorization.confirmation)?;
    }
    let dispatch = crate::common::aws::dispatch(name, args.clone(), resolved);
    if access.is_some() && !crate::common::safety::capability_read(name, &Value::Null) {
        return Ok(
            tokio::time::timeout(std::time::Duration::from_secs(30), dispatch)
                .await
                .map_err(|_| {
                    ToolExecutionError::Failed(
                        "Tool execution timed out. Verify the outcome before retrying.".into(),
                    )
                })??,
        );
    }
    Ok(dispatch.await?)
}

fn read_tool(config: &Value) -> &'static str {
    match config.get("dbType").and_then(Value::as_str) {
        Some("MONGODB") => "mongo__list_collections",
        Some("DYNAMODB") => "dynamo__list_tables",
        _ => "es__cat_indices",
    }
}

fn valid_identifier(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && !name.chars().any(char::is_control)
}

// Keep only identifiers. Never put a connector's raw response or errors into the prompt.
fn schema_names(tool: &str, raw: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(raw).ok()?;
    let (kind, rows) = match tool {
        "mongo__list_collections" => ("collections", value.pointer("/data/collections")?),
        "dynamo__list_tables" => ("tables", value.pointer("/data/tableNames")?),
        "es__cat_indices" if value.is_array() => ("indices", &value),
        "es__cat_indices" if matches!(value["status"].as_u64(), Some(200..=299)) => {
            ("indices", &value["data"])
        }
        _ => return None,
    };
    let names: Vec<&str> = rows
        .as_array()?
        .iter()
        .filter_map(|row| {
            if kind == "indices" {
                row.get("index")?
                    .as_str()
                    .filter(|name| !crate::capabilities::es::is_system_index(name))
            } else {
                row.as_str()
            }
        })
        .filter(|name| valid_identifier(name))
        .take(24)
        .collect();
    Some(json!({(kind): names}))
}

async fn schema_context<'a, Fut>(
    sources: &'a HashMap<String, Value>,
    budget: Duration,
    fetch: impl Fn(&'static str, Value, &'a Value) -> Fut,
    can_read: impl Fn(&str, &Value) -> bool,
) -> (Vec<String>, String)
where
    Fut: std::future::Future<Output = Option<String>>,
{
    let mut connections = sources.iter().collect::<Vec<_>>();
    connections.sort_by_key(|(alias, _)| *alias);
    let deadline = tokio::time::Instant::now() + budget;
    let mut seen = HashSet::new();
    let mut requests = Vec::new();
    for &(_, config) in &connections {
        let Some(id) = config["connectionId"].as_str() else {
            continue;
        };
        let tool = read_tool(config);
        if !seen.insert((id, tool)) {
            continue;
        }
        let mut args = json!({});
        if tool == "mongo__list_collections" && !config["database"].is_null() {
            let Some(db) = config["database"]
                .as_str()
                .filter(|db| valid_identifier(db))
            else {
                continue;
            };
            args["database"] = json!(db);
        }
        let request = fetch(tool, args.clone(), config);
        requests.push(async move {
            let raw = tokio::time::timeout_at(deadline, request).await.ok()??;
            let mut names = schema_names(tool, &raw)?;
            if let Some(database) = args.get("database") {
                names["database"] = database.clone();
            }
            Some(((id, tool), names))
        });
        if requests.len() == 6 {
            break;
        }
    }
    let metadata: HashMap<_, _> = futures::future::join_all(requests)
        .await
        .into_iter()
        .flatten()
        .collect();

    // Access may have changed while a connector or SSH tunnel was opening.
    let mut readable = Vec::new();
    let mut schemas = Vec::new();
    let mut remaining = 8192;
    for (alias, config) in connections {
        let Some(id) = config["connectionId"].as_str() else {
            continue;
        };
        let tool = read_tool(config);
        if readable.iter().any(|value| value == id) || !can_read(tool, config) {
            continue;
        }
        readable.push(id.to_owned());
        if let Some(names) = metadata.get(&(id, tool)) {
            let entry = json!({"source":alias, "schema":names}).to_string();
            if entry.len() < remaining {
                remaining -= entry.len() + 1;
                schemas.push(entry);
            }
        }
    }
    (readable, schemas.join("\n"))
}

#[tauri::command]
pub async fn get_ai_context(
    session_id: String,
    connections: HashMap<String, Value>,
    context_kind: String,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    crate::entitlement::ensure_local_ultimate(
        &app.state::<crate::entitlement::EntitlementState>(),
        "AI",
    )?;
    let studio = match context_kind.as_str() {
        "dataStudio" => true,
        "sidebarAssistant" => false,
        _ => return Err("Unknown AI context".into()),
    };
    let access = AgentAccess {
        session_id,
        connections,
        studio,
        db: app
            .state::<data_studio_agent::storage::db::AgentDb>()
            .inner()
            .clone(),
    };
    let access_ref = &access;
    let (readable, schema) =
        schema_context(
            &access.connections,
            Duration::from_secs(3),
            |tool, args, config| async move {
                invoke_ai(tool, &args, config, Some(access_ref)).await.ok()
            },
            |tool, config| {
                matches!(
                    authorize(tool, &json!({}), config, Some(&access)),
                    Ok(Authorization {
                        confirmation: false,
                        ..
                    })
                )
            },
        )
        .await;
    let policy = load_permission_policy(&app)?;
    let session = access.current("")?;
    let effective_permissions =
        connection_permission_context(&policy, &access.connections, &session.restrictions);
    Ok(
        json!({"readableConnectionIds": readable, "schema": schema, "effectivePermissions": effective_permissions}),
    )
}

fn connection_permission_context(
    policy: &AiPolicy,
    connections: &std::collections::HashMap<String, Value>,
    restrictions: &std::collections::HashMap<String, super::PermissionRules>,
) -> std::collections::HashMap<String, super::PermissionRules> {
    connections
        .iter()
        .filter_map(|(alias, config)| {
            let id = config["connectionId"].as_str()?;
            let restriction = restrictions.get(id)?;
            let effective = policy.effective_permissions(id);
            let allowed = |action| {
                effective.get(action) == Some(true)
                    && restriction.get(action) != Some(false)
                    && (action != super::chain::Permission::Manage
                        || restriction.manage == Some(true))
            };
            use super::chain::Permission::{Create, Delete, Manage, Read, Update};
            Some((
                alias.clone(),
                super::PermissionRules::explicit(
                    allowed(Read),
                    allowed(Create),
                    allowed(Update),
                    allowed(Delete),
                    allowed(Manage),
                ),
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::{
        scope::{ConfirmationRuleAction, SessionAccess},
        PermissionRules,
    };
    use super::*;
    use data_studio_agent::capabilities::types::{Capability, CapabilityHandler, SourceKind};
    use std::{collections::HashMap, sync::Arc};

    #[test]
    fn schema_context_reads_successful_index_envelopes_only() {
        let mut rows = vec![json!({"index":".hidden"}); 24];
        rows.extend([
            json!({"index":"_internal"}),
            json!({"index":"logs","docs.count":42}),
        ]);
        let response = json!({"status":200,"data":rows});
        assert_eq!(
            schema_names("es__cat_indices", &response.to_string()),
            Some(json!({"indices":["logs"]}))
        );
        for status in [
            json!(199),
            json!(300),
            json!(403),
            json!(null),
            json!("200"),
        ] {
            let response = json!({"status":status,"data":rows});
            assert!(schema_names("es__cat_indices", &response.to_string()).is_none());
        }
        assert!(schema_names("es__cat_indices", r#"{"data":[{"index":"logs"}]}"#).is_none());
    }

    #[test]
    fn schema_context_is_bounded_and_excludes_messages_and_row_data() {
        assert_eq!(
            schema_names("es__cat_indices", r#"[{"index":"logs","docs.count":7}]"#),
            Some(json!({"indices":["logs"]}))
        );
        assert_eq!(
            schema_names(
                "mongo__list_collections",
                r#"{"data":{"collections":["orders","bad\nname"]},"message":"ignored"}"#
            ),
            Some(json!({"collections":["orders"]}))
        );
        let tables = json!({"data":{"tableNames":vec!["test"; 100]}}).to_string();
        assert_eq!(
            schema_names("dynamo__list_tables", &tables).unwrap()["tables"]
                .as_array()
                .unwrap()
                .len(),
            24
        );
        assert!(schema_names("dynamo__list_tables", r#"{"message":"failure"}"#).is_none());
    }

    #[tokio::test]
    async fn schema_context_keeps_fast_results_and_rechecks_access_after_fetch() {
        let sources = HashMap::from([
            ("a".into(), json!({"connectionId":"slow"})),
            (
                "b".into(),
                json!({"connectionId":"fast","dbType":"OPENSEARCH"}),
            ),
            (
                "c".into(),
                json!({"connectionId":"revoked","dbType":"EASYSEARCH"}),
            ),
            ("d".into(), json!({"connectionId":"failed"})),
        ]);
        let fetched = &std::cell::Cell::new(false);
        let (readable, schema) = schema_context(
            &sources,
            Duration::from_millis(30),
            |tool, _, config| async move {
                assert_eq!(tool, "es__cat_indices");
                match config["connectionId"].as_str().unwrap() {
                    "slow" => std::future::pending().await,
                    "failed" => None,
                    _ => {
                        fetched.set(true);
                        Some(json!({"status":200,"data":[{"index":"logs"}]}).to_string())
                    }
                }
            },
            |_, config| {
                assert!(fetched.get());
                config["connectionId"] != "revoked"
            },
        )
        .await;
        assert_eq!(readable, ["slow", "fast", "failed"]);
        assert_eq!(
            serde_json::from_str::<Value>(&schema).unwrap(),
            json!({"source":"b","schema":{"indices":["logs"]}})
        );
    }

    #[tokio::test]
    async fn schema_context_deduplicates_before_limiting_requests_and_preserves_alias_order() {
        let mut sources = HashMap::from([("a".into(), json!({"connectionId":"1"}))]);
        for id in 1..=7 {
            sources.insert(format!("b{id}"), json!({"connectionId":id.to_string()}));
        }
        let calls = std::cell::RefCell::new(Vec::new());
        let (readable, schema) = schema_context(
            &sources,
            Duration::from_secs(1),
            |_, _, config| {
                calls
                    .borrow_mut()
                    .push(config["connectionId"].as_str().unwrap().to_owned());
                std::future::ready(Some(r#"[{"index":"logs"}]"#.into()))
            },
            |_, _| true,
        )
        .await;
        assert_eq!(calls.into_inner(), ["1", "2", "3", "4", "5", "6"]);
        assert_eq!(readable, ["1", "2", "3", "4", "5", "6", "7"]);
        let aliases: Vec<_> = schema
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap()["source"].clone())
            .collect();
        assert_eq!(aliases, ["a", "b2", "b3", "b4", "b5", "b6"]);
    }

    #[tokio::test]
    async fn schema_context_rejects_invalid_databases_and_bounds_prompt_size() {
        let mut sources = HashMap::new();
        for (id, database) in [
            json!(""),
            json!("bad\nname"),
            json!("x".repeat(129)),
            json!(42),
            json!("orders"),
            json!("inventory"),
            json!("billing"),
        ]
        .into_iter()
        .enumerate()
        {
            sources.insert(
                id.to_string(),
                json!({"connectionId":id.to_string(),"dbType":"MONGODB","database":database}),
            );
        }
        let calls = std::cell::Cell::new(0);
        let (_, schema) = schema_context(
            &sources,
            Duration::from_secs(1),
            |tool, args, _| {
                calls.set(calls.get() + 1);
                assert_eq!(tool, "mongo__list_collections");
                assert!(matches!(
                    args["database"].as_str(),
                    Some("orders" | "inventory" | "billing")
                ));
                std::future::ready(Some(
                    json!({"data":{"collections":vec!["x".repeat(128);24]}}).to_string(),
                ))
            },
            |_, _| true,
        )
        .await;
        assert_eq!(calls.get(), 3);
        assert_eq!(schema.lines().count(), 2);
        assert!(schema.len() <= 8192);
        assert!(schema.contains("orders"));
        assert!(!schema.contains("billing"));
    }

    struct NeverExecute;
    #[async_trait::async_trait]
    impl CapabilityHandler for NeverExecute {
        async fn handle(&self, _: &Value, _: Option<&Value>) -> Result<String, String> {
            panic!("authorization must not execute a capability")
        }
    }
    fn cap() -> Capability {
        Capability {
            name: "sqlkit__execute_write",
            required_permission: "create",
            source_kind: SourceKind::SqlDatabase,
            risk_level: RiskLevel::Elevated,
            handler: Arc::new(NeverExecute),
            description: "",
            input_schema: json!({}),
            tags: &["agent"],
            parallel_ok: false,
        }
    }
    fn policy() -> AiPolicy {
        AiPolicy {
            permission_defaults: Some(PermissionRules::explicit(true, true, true, true, true)),
            ..Default::default()
        }
    }
    fn session() -> SessionAccess {
        SessionAccess {
            restrictions: HashMap::from([(
                "42".into(),
                PermissionRules::explicit(true, true, true, true, true),
            )]),
            mode: "Auto".into(),
            rule: None,
        }
    }
    #[test]
    fn invalid_payloads_are_distinct_from_revoked_conversation_access() {
        let invalid = evaluate(
            policy(),
            &cap(),
            &json!({}),
            &json!({"connectionId":"42"}),
            Some(session()),
        )
        .err()
        .unwrap();
        assert_eq!(
            super::super::AccessDenial::decode(&invalid).unwrap().kind,
            "invalid_input"
        );
        let revoked = evaluate(
            policy(),
            &cap(),
            &json!({"sql":"UPDATE t SET x=1"}),
            &json!({"connectionId":"99"}),
            Some(session()),
        )
        .err()
        .unwrap();
        let denial = super::super::AccessDenial::decode(&revoked).unwrap();
        assert_eq!(denial.kind, "permission");
        assert_eq!(denial.source, "conversation");
    }

    #[test]
    fn connection_revocation_denies_even_after_successful_preflight() {
        let cap = cap();
        let config = json!({"connectionId":"42"});
        let args = json!({"sql":"UPDATE t SET x=1"});
        let mut policy = policy();
        assert!(evaluate(policy.clone(), &cap, &args, &config, Some(session())).is_ok());
        policy.connection_permissions.insert(
            "42".into(),
            PermissionRules {
                update: Some(false),
                ..Default::default()
            },
        );
        assert!(evaluate(policy, &cap, &args, &config, Some(session())).is_err());
    }
    #[test]
    fn confirmation_never_bypasses_connection_or_conversation_denial() {
        let config = json!({"connectionId":"42","__ai_confirmation_required":true});
        let mut session = session();
        session.rule = Some(ConfirmationRuleAction::AllowAlways);
        session.restrictions.get_mut("42").unwrap().update = Some(false);
        assert!(evaluate(
            policy(),
            &cap(),
            &json!({"sql":"UPDATE t SET x=1"}),
            &config,
            Some(session)
        )
        .is_err());
    }
    #[test]
    fn always_allow_never_bypasses_connection_denial() {
        let mut session = session();
        session.rule = Some(ConfirmationRuleAction::AllowAlways);
        let mut policy = policy();
        policy.connection_permissions.insert(
            "42".into(),
            PermissionRules {
                update: Some(false),
                ..Default::default()
            },
        );
        assert!(evaluate(
            policy,
            &cap(),
            &json!({"sql":"UPDATE t SET x=1"}),
            &json!({"connectionId":"42","__ai_confirmation_required":true}),
            Some(session)
        )
        .is_err());
    }
    #[test]
    fn scripted_elasticsearch_calls_require_destructive_confirmation_in_auto_mode() {
        for (name, args) in [
            (
                "es__update_document",
                json!({"body":{"script":{"id":"stored-update"}}}),
            ),
            (
                "es__bulk",
                json!({"body":"{\"update\":{\"_id\":\"1\"}}\n{\"script\":\"ctx.op = 'delete'\"}\n"}),
            ),
            (
                "es__reindex",
                json!({"body":{"source":{"index":"source"}, "dest":{"index":"target"}, "script":{"source":"ctx.op = 'delete'"}}}),
            ),
        ] {
            let mut cap = cap();
            cap.name = name;
            cap.required_permission = if name == "es__update_document" {
                "update"
            } else {
                "create"
            };
            cap.source_kind = SourceKind::Database("ELASTICSEARCH");
            let config = json!({"connectionId":"42","__ai_confirmation_required":false});
            let decision = evaluate(policy(), &cap, &args, &config, Some(session())).unwrap();
            assert_eq!(decision.risk, RiskLevel::Destructive);
            assert!(decision.confirmation);
            assert_eq!(
                check_confirmation(&config, decision.confirmation),
                Err(ToolExecutionError::ConfirmationRequired)
            );
        }
    }
    #[test]
    fn unbound_targets_are_denied_but_mcp_has_no_conversation_attachment_requirement() {
        let config = json!({"connectionId":"99"});
        let args = json!({"sql":"UPDATE t SET x=1"});
        assert!(evaluate(policy(), &cap(), &args, &config, Some(session())).is_err());
        assert!(evaluate(policy(), &cap(), &args, &config, None).is_ok());
    }
    #[test]
    fn payload_controls_confirmation_and_all_required_actions() {
        let args = json!({"sql":"INSERT INTO t VALUES(1); DELETE FROM t"});
        let config = json!({"connectionId":"42"});
        let decision = evaluate(policy(), &cap(), &args, &config, Some(session())).unwrap();
        assert_eq!(decision.risk, RiskLevel::Destructive);
        assert!(decision.confirmation);
        let mut policy = policy();
        policy.connection_permissions.insert(
            "42".into(),
            PermissionRules {
                delete: Some(false),
                ..Default::default()
            },
        );
        assert!(evaluate(policy, &cap(), &args, &config, Some(session())).is_err());
    }
    #[test]
    fn stricter_confirmation_requires_renewed_approval() {
        assert!(check_confirmation(&json!({"__ai_confirmation_required":false}), false).is_ok());
        assert_eq!(
            check_confirmation(&json!({"__ai_confirmation_required":false}), true),
            Err(ToolExecutionError::ConfirmationRequired)
        );
        assert!(check_confirmation(&json!({"__ai_confirmation_required":true}), true).is_ok());
    }
    #[test]
    fn app_local_capabilities_bypass_connection_access_and_attachment_checks() {
        let mut cap = cap();
        cap.name = "dockit__list_connections";
        cap.source_kind = SourceKind::AppLocal;
        cap.risk_level = RiskLevel::Safe;
        let mut empty_session = session();
        empty_session.restrictions.clear();
        let deny_all_policy = AiPolicy {
            permission_defaults: Some(PermissionRules::explicit(false, false, false, false, false)),
            ..Default::default()
        };

        let decision = evaluate(
            deny_all_policy,
            &cap,
            &json!({}),
            &json!({"connectionId": "unattached-99"}),
            Some(empty_session),
        )
        .expect("AppLocal capabilities should not require connection access or attachment");
        assert!(decision.app_local);
        assert!(!decision.confirmation);
    }
    #[test]
    fn refreshed_context_follows_connection_grants_and_current_conversation_limits() {
        let connections = HashMap::from([("example".into(), json!({"connectionId":"42"}))]);
        let mut policy = policy();
        policy.permission_defaults =
            Some(PermissionRules::explicit(true, true, true, false, false));
        let mut restrictions = session().restrictions;
        let initial = connection_permission_context(&policy, &connections, &restrictions);
        assert_eq!(initial["example"].manage, Some(false));
        let saved = serde_json::to_string(&PermissionRules::explicit(true, true, true, true, true))
            .unwrap();
        policy
            .connection_permissions
            .insert("42".into(), serde_json::from_str(&saved).unwrap());
        let refreshed = connection_permission_context(&policy, &connections, &restrictions);
        assert_eq!(refreshed["example"].manage, Some(true));
        assert_eq!(refreshed["example"].delete, Some(true));
        restrictions.get_mut("42").unwrap().manage = Some(false);
        assert_eq!(
            connection_permission_context(&policy, &connections, &restrictions)["example"].manage,
            Some(false)
        );
        restrictions.clear();
        assert!(connection_permission_context(&policy, &connections, &restrictions).is_empty());
    }
}
