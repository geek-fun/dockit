pub(crate) const TOOL_OUTPUT_MAX_BYTES: usize = 32 * 1024; // 32 KB

// Interactive queries need a complete JSON envelope, including the last cursor.
// Agent and MCP calls retain the default output limit.
tokio::task_local! {
    pub(crate) static EDITOR_RESPONSE: ();
}

/// Truncate tool output to a maximum byte length, preserving UTF-8 character
/// boundaries. If the output exceeds the limit, a truncation notice is appended.
pub(crate) fn truncate_tool_output(output: String) -> String {
    if output.len() <= TOOL_OUTPUT_MAX_BYTES || EDITOR_RESPONSE.try_with(|_| ()).is_ok() {
        return output;
    }
    // Find the nearest char boundary at or before the byte limit to avoid splitting a UTF-8 codepoint.
    let boundary = (0..=TOOL_OUTPUT_MAX_BYTES)
        .rev()
        .find(|&i| output.is_char_boundary(i))
        .unwrap_or(0);
    let omitted = output.len() - boundary;
    format!(
        "{}\n\n[Output truncated: {} bytes omitted. Consider refining your query to return fewer results.]",
        &output[..boundary], omitted
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn interactive_result_does_not_change_concurrent_tool_limits() {
        let response = "a".repeat(40_000);
        let (ui, agent) = tokio::join!(
            EDITOR_RESPONSE.scope((), async { truncate_tool_output(response.clone()) }),
            async { truncate_tool_output(response.clone()) }
        );
        assert_eq!(ui, response);
        assert!(agent.contains("truncated"));
    }

    #[test]
    fn test_truncate_short() {
        let s = "short".to_string();
        assert_eq!(truncate_tool_output(s.clone()), s);
    }

    #[test]
    fn test_truncate_long() {
        let result = truncate_tool_output("a".repeat(40000));
        assert!(result.contains("truncated"));
        assert!(result.len() < 40000);
    }

    #[test]
    fn test_truncate_utf8_boundary() {
        let result = truncate_tool_output("🦀".repeat(20000));
        assert!(result.contains("truncated"));
    }
}
