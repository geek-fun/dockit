use crate::common::{dynamo::create_dynamo_client, ssh_bridge::resolve_ssh_in_place};
use tauri::{Manager, Runtime};

#[tauri::command]
pub async fn dynamo_test_connection<R: Runtime>(
    app: tauri::AppHandle<R>,
    config: serde_json::Value,
    ssh_tunnel: Option<serde_json::Value>,
) -> Result<crate::common::response::ApiResponse<serde_json::Value>, String> {
    use crate::common::response::ApiResponse;

    if matches!(
        config
            .pointer("/auth/kind")
            .and_then(serde_json::Value::as_str),
        Some("profile" | "sso" | "assumeRole")
    ) {
        crate::entitlement::ensure_local_ultimate(
            app.state::<crate::entitlement::EntitlementState>().inner(),
            "AWS Profile / SSO",
        )?;
    }
    let mut config = config;
    config["type"] = serde_json::json!("DYNAMODB");
    if let Some(route) = ssh_tunnel {
        config["sshTunnel"] = route;
    }
    let mut normalized =
        crate::common::connection_resolver::ConnectionResolver::normalize(&config)?;
    resolve_ssh_in_place(&app, &mut normalized).await?;
    let client = create_dynamo_client(&normalized, None).await?;
    let response = crate::dynamo::list_tables::discover(&client, &normalized).await?;
    if response.status >= 400 {
        if response.message.contains("ExpiredToken") {
            crate::common::aws::expired(&normalized).await;
        }
        return Ok(ApiResponse::err(response.status, response.message));
    }
    Ok(ApiResponse::ok(
        response.data.ok_or("Missing discovery response")?,
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn test_extract_dynamo_remote_target_region_fallback() {
        let config = json!({"region": "eu-central-1"});
        let (host, port) = crate::common::ssh_bridge::extract_remote_target(&config);
        assert_eq!(host, "dynamodb.eu-central-1.amazonaws.com");
        assert_eq!(port, 443);
    }

    #[test]
    fn test_extract_dynamo_remote_target_endpoint_url_wins() {
        let config = json!({"region": "eu-central-1", "endpointUrl": "http://ddb.corp:8000"});
        let (host, port) = crate::common::ssh_bridge::extract_remote_target(&config);
        assert_eq!(host, "ddb.corp");
        assert_eq!(port, 8000);
    }

    #[test]
    fn test_extract_dynamo_remote_target_fallback_localhost() {
        let (host, port) = crate::common::ssh_bridge::extract_remote_target(&json!({}));
        assert_eq!(host, "localhost");
        assert_eq!(port, 443);
    }
}
