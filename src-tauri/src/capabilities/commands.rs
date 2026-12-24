use data_studio_agent::capabilities::registry;
use data_studio_agent::capabilities::types::Capability;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::common::connection_resolver::ConnectionResolver;
use crate::common::ssh_bridge::resolve_ssh_in_place;

/// Invoke a capability by name with JSON arguments.
///
/// Credentials come from one of two sources:
/// - `connection_id` — a saved connection resolved from the store (capability path)
/// - `config` — a raw connection config for unsaved connections (e.g. the
///   connect dialog's Table Filter preview), where no connection_id exists yet.
/// `config` takes precedence when both are provided.
///
/// This is the UI-facing entry point into the capability system.
/// The agent loop uses `invoke_capability_inner` directly.
#[tauri::command]
pub async fn invoke_capability<R: tauri::Runtime>(
    import_batch: Option<crate::common::imports::ImportBatch>,
    name: String,
    args: Value,
    connection_id: Option<String>,
    config: Option<Value>,
    revision: Option<String>,
    app: AppHandle<R>,
) -> Result<String, String> {
    use crate::common::safety;
    let read = safety::capability_read(&name, &args);
    if config.is_some() && !read {
        return Err("Mutations must use a saved connection".into());
    }
    let mut resolved = match (config, connection_id) {
        (Some(cfg), _) => Some(ConnectionResolver::normalize(&cfg)?),
        (None, Some(id)) => {
            let saved = ConnectionResolver::resolve(&app, &id)?;
            safety::verify_revision(&saved, revision.as_deref())?;
            Some(saved)
        }
        (None, None) => None,
    };

    if let Some(ref mut cfg) = resolved {
        let checked_target = if let Some(batch) = import_batch {
            batch.dynamo(cfg, &name, &args)?
        } else {
            safety::guard(&app, cfg, "Editor", &name, &args, read).await?
        };
        resolve_ssh_in_place(&app, cfg).await?;
        if !read {
            checked_target.ensure_current(&app)?;
        }
    }

    crate::common::format::EDITOR_RESPONSE
        .scope((), crate::common::aws::dispatch(&name, args, resolved))
        .await
}

/// Return all agent-available capabilities, optionally filtered by database type.
///
/// `source_kinds` — list of database type strings (e.g. "ELASTICSEARCH",
/// "DYNAMODB", "MONGODB"). Only tools matching those types plus DocKit
/// environment tools are returned. When absent, all agent-tagged
/// capabilities are returned.
///
/// Output format matches the old `get_all_tools()` for backward
/// compatibility — JSON object with `tools` (OpenAI format) and
/// `metadata` keys.
#[tauri::command]
pub async fn get_available_tools(source_kinds: Option<Vec<String>>) -> Result<String, String> {
    let reg = registry::registry();
    let db_types = source_kinds.unwrap_or_default();

    // matching_sources returns only DocKit tools when db_types is empty,
    // and DocKit + matching database tools when db_types are provided.
    let caps = reg.matching_sources(&db_types);

    let openai_tools: Vec<Value> = caps.iter().map(|c| to_openai_tool(c)).collect();
    let metadata: serde_json::Map<String, Value> = caps
        .iter()
        .map(|cap| (cap.name.to_string(), to_metadata(cap)))
        .collect();

    let result = json!({
        "tools": openai_tools,
        "metadata": metadata,
    });

    serde_json::to_string(&result).map_err(|e| e.to_string())
}

fn to_openai_tool(cap: &Capability) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": cap.name,
            "description": cap.description,
            "parameters": cap.input_schema.clone()
        }
    })
}

fn to_metadata(cap: &Capability) -> Value {
    json!({
        "riskLevel": cap.risk_level,
        "requiredPermission": cap.required_permission
    })
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use data_studio_agent::capabilities::types::{
        Capability, CapabilityHandler, RiskLevel, SourceKind,
    };
    use serde_json::{json, Value};
    use std::sync::Arc;

    #[tokio::test]
    async fn editor_mutations_require_a_current_saved_writable_target() {
        use tauri_plugin_store::StoreExt;
        let app = crate::common::test_app();
        let saved = json!({"id":1,"type":"DYNAMODB","revision":"v1","readOnly":true});
        app.store(".store.dat")
            .unwrap()
            .set("connections", json!([saved]));
        let request = |config, revision| {
            super::invoke_capability(
                None,
                "dynamo__batch_write_items".into(),
                json!({"items":[]}),
                Some("1".into()),
                config,
                revision,
                app.handle().clone(),
            )
        };
        assert!(request(Some(saved), None)
            .await
            .unwrap_err()
            .contains("saved connection"));
        assert!(request(None, Some("v0".into()))
            .await
            .unwrap_err()
            .contains("changed"));
        assert!(request(None, Some("v1".into()))
            .await
            .unwrap_err()
            .contains("READ_ONLY"));
    }

    struct TestHandler;
    #[async_trait]
    impl CapabilityHandler for TestHandler {
        async fn handle(&self, _: &Value, _: Option<&Value>) -> Result<String, String> {
            Ok("ok".to_string())
        }
    }

    fn make_cap(name: &'static str, risk: RiskLevel, perm: &'static str) -> Capability {
        Capability {
            name,
            description: "desc",
            handler: Arc::new(TestHandler),
            input_schema: json!({"type": "object", "properties": {}}),
            risk_level: risk,
            required_permission: perm,
            source_kind: SourceKind::AppLocal,
            tags: &["agent"],
            parallel_ok: false,
        }
    }

    #[test]
    fn test_to_openai_tool_format() {
        let cap = make_cap("test__tool", RiskLevel::Safe, "read");
        let tool = super::to_openai_tool(&cap);
        assert_eq!(tool["type"], "function");
        assert_eq!(tool["function"]["name"], "test__tool");
        assert_eq!(tool["function"]["description"], "desc");
        assert!(tool["function"]["parameters"].is_object());
    }

    #[test]
    fn test_to_openai_tool_includes_schema() {
        let mut cap = make_cap("test__schema", RiskLevel::Elevated, "write");
        cap.input_schema = json!({"type": "object", "properties": {"idx": {"type": "string"}}, "required": ["idx"]});
        let tool = super::to_openai_tool(&cap);
        let params = &tool["function"]["parameters"];
        assert_eq!(params["properties"]["idx"]["type"], "string");
        assert_eq!(params["required"][0], "idx");
    }

    #[test]
    fn test_to_metadata_safe() {
        let cap = make_cap("safe__tool", RiskLevel::Safe, "read");
        let meta = super::to_metadata(&cap);
        assert_eq!(meta["riskLevel"], "safe");
        assert_eq!(meta["requiredPermission"], "read");
    }

    #[test]
    fn test_to_metadata_destructive() {
        let cap = make_cap("dest__tool", RiskLevel::Destructive, "delete");
        let meta = super::to_metadata(&cap);
        assert_eq!(meta["riskLevel"], "destructive");
        assert_eq!(meta["requiredPermission"], "delete");
    }

    #[test]
    fn test_to_metadata_elevated() {
        let cap = make_cap("elev__tool", RiskLevel::Elevated, "create");
        let meta = super::to_metadata(&cap);
        assert_eq!(meta["riskLevel"], "elevated");
    }

    #[test]
    fn test_get_available_tools_variants() {
        data_studio_agent::capabilities::registry::init_registry(&[|reg| {
            reg.register(Capability {
                name: "es__search",
                description: "test",
                handler: Arc::new(TestHandler),
                input_schema: json!({"type": "object", "properties": {}}),
                risk_level: RiskLevel::Safe,
                required_permission: "read",
                source_kind: SourceKind::Database("ELASTICSEARCH"),
                tags: &["agent"],
                parallel_ok: false,
            });
            reg.register(Capability {
                name: "es__cat_indices",
                description: "test",
                handler: Arc::new(TestHandler),
                input_schema: json!({"type": "object", "properties": {}}),
                risk_level: RiskLevel::Safe,
                required_permission: "read",
                source_kind: SourceKind::Database("ELASTICSEARCH"),
                tags: &["agent"],
                parallel_ok: false,
            });
        }]);

        // With no source filter: all tools returned
        let result = futures::executor::block_on(super::get_available_tools(None));
        assert!(result.is_ok(), "got: {:?}", result.err());
        let body = result.unwrap();
        assert!(
            body.contains("tools"),
            "response should contain tools array"
        );
        assert!(
            body.contains("metadata"),
            "response should contain metadata"
        );

        // With ES source: ES tools included
        let result = futures::executor::block_on(super::get_available_tools(Some(vec![
            "ELASTICSEARCH".to_string(),
        ])));
        assert!(result.is_ok(), "got: {:?}", result.err());
        let body = result.unwrap();
        assert!(body.contains("es__search"), "should include es__search");
        assert!(
            body.contains("es__cat_indices"),
            "should include es__cat_indices"
        );

        // With empty source list: no DB tools
        let result = futures::executor::block_on(super::get_available_tools(Some(vec![])));
        assert!(result.is_ok(), "got: {:?}", result.err());
        let body = result.unwrap();
        assert!(
            !body.contains("es__search"),
            "should NOT include es__search"
        );
        assert!(
            !body.contains("es__cat_indices"),
            "should NOT include ES tools"
        );
    }

    #[test]
    fn test_es_capabilities_match_es_family_sources() {
        // Local registry (no global OnceLock races): es__* capabilities register
        // under SourceKind::SearchEngine and must surface for every ES-family type.
        let mut reg = data_studio_agent::capabilities::registry::CapabilityRegistry::new();
        crate::capabilities::es::register_all(&mut reg);

        for db_type in ["ELASTICSEARCH", "OPENSEARCH", "EASYSEARCH"] {
            let caps = reg.matching_sources(&[db_type.to_string()]);
            assert!(
                caps.iter().any(|c| c.name == "es__search"),
                "{db_type} should expose es__search"
            );
        }

        let mongo = reg.matching_sources(&["MONGODB".to_string()]);
        assert!(
            !mongo.iter().any(|c| c.name == "es__search"),
            "MONGODB should not expose es__search"
        );
    }

    #[test]
    fn test_to_openai_tool_minimal_fields() {
        let cap = Capability {
            name: "minimal",
            description: "",
            handler: Arc::new(TestHandler),
            input_schema: json!({"type": "object", "properties": {}}),
            risk_level: RiskLevel::Safe,
            required_permission: "read",
            source_kind: SourceKind::AppLocal,
            tags: &[],
            parallel_ok: false,
        };
        let tool = super::to_openai_tool(&cap);
        assert_eq!(tool["type"], "function");
        assert_eq!(tool["function"]["name"], "minimal");
        assert_eq!(tool["function"]["description"], "");
    }

    #[test]
    fn test_to_metadata_all_risk_levels() {
        let levels = [
            (RiskLevel::Safe, "safe"),
            (RiskLevel::Elevated, "elevated"),
            (RiskLevel::Destructive, "destructive"),
        ];
        for (risk, expected) in &levels {
            let cap = make_cap("test_tool", *risk, "read");
            let meta = super::to_metadata(&cap);
            assert_eq!(meta["riskLevel"], *expected, "mismatch for {:?}", risk);
        }
    }
}
