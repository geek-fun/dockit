use async_trait::async_trait;
use data_studio_agent::tool_executor::{
    ToolCallPreparation, ToolEnvelope, ToolExecutionError, ToolExecutor, ToolResultMetadata,
};
use serde_json::Value;
use std::collections::HashMap;

const TOOL_ENVELOPE_MAX_CHARS: usize = 32768;
const TOOL_ENVELOPE_SUMMARY_CHARS: usize = 4096;

fn char_truncate(input: &str, max_chars: usize) -> (String, bool) {
    if input.chars().count() <= max_chars {
        return (input.to_string(), false);
    }
    let truncated: String = input.chars().take(max_chars).collect();
    (truncated, true)
}

pub(crate) struct DocKitToolExecutor {
    pub(crate) access: crate::ai_permissions::AgentAccess,
}

#[async_trait]
impl ToolExecutor for DocKitToolExecutor {
    fn tool_timeout_secs(&self, name: &str) -> Option<u64> {
        // The runtime includes interactive approval in the execution deadline.
        (!crate::common::safety::capability_read(name, &Value::Null))
            .then_some(crate::common::safety::APPROVAL_SECONDS + 60)
    }

    fn is_tool_idempotent(
        &self,
        name: &str,
        risk: Option<data_studio_agent::capabilities::types::RiskLevel>,
    ) -> bool {
        matches!(
            risk,
            Some(data_studio_agent::capabilities::types::RiskLevel::Safe)
        ) && crate::common::safety::capability_read(name, &Value::Null)
    }

    fn prepare(
        &self,
        tool_name: &str,
        arguments: &Value,
        config: &Value,
        _connections: &HashMap<String, Value>,
    ) -> Result<ToolCallPreparation, String> {
        crate::ai_permissions::prepare_agent_call(&self.access, tool_name, arguments, config)
    }

    async fn execute(
        &self,
        tool_name: &str,
        arguments: &Value,
        connection_config: &Value,
    ) -> Result<ToolEnvelope, String> {
        self.execute_checked(tool_name, arguments, connection_config)
            .await
            .map_err(|e| e.to_string())
    }

    async fn execute_checked(
        &self,
        tool_name: &str,
        arguments: &Value,
        connection_config: &Value,
    ) -> Result<ToolEnvelope, ToolExecutionError> {
        let start = std::time::Instant::now();
        let raw = crate::ai_permissions::invoke_ai(
            tool_name,
            arguments,
            connection_config,
            Some(&self.access),
        )
        .await?;
        let duration_ms = start.elapsed().as_millis() as u64;
        let (full_result, truncated) = char_truncate(&raw, TOOL_ENVELOPE_MAX_CHARS);
        let (summary, _) = char_truncate(&full_result, TOOL_ENVELOPE_SUMMARY_CHARS);

        Ok(ToolEnvelope {
            summary,
            full_result,
            metadata: ToolResultMetadata {
                tool_name: tool_name.to_string(),
                duration_ms,
                truncated,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use data_studio_agent::{capabilities::types::RiskLevel, storage::db::AgentDb};
    use std::sync::{Arc, Mutex};

    #[test]
    fn write_capable_tools_allow_review_without_automatic_replay() {
        let executor = DocKitToolExecutor {
            access: crate::ai_permissions::AgentAccess {
                session_id: "test".into(),
                studio: false,
                connections: HashMap::new(),
                db: AgentDb(Arc::new(Mutex::new(
                    rusqlite::Connection::open_in_memory().unwrap(),
                ))),
            },
        };
        for name in [
            "dynamo__execute_query",
            "mongo__aggregate",
            "es__bulk",
            "unknown",
        ] {
            assert!(
                executor.tool_timeout_secs(name).unwrap() > crate::common::safety::APPROVAL_SECONDS
            );
            assert!(!executor.is_tool_idempotent(name, Some(RiskLevel::Safe)));
        }
        assert_eq!(executor.tool_timeout_secs("es__search"), None);
        assert!(executor.is_tool_idempotent("es__search", Some(RiskLevel::Safe)));
        assert!(!executor.is_tool_idempotent("es__search", Some(RiskLevel::Elevated)));
    }
}
