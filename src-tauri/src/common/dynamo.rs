use aws_config::meta::region::RegionProviderChain;
use aws_config::profile::ProfileFileCredentialsProvider;
use aws_config::Region;
use aws_sdk_cloudwatch::Client as CloudWatchClient;
use aws_sdk_dynamodb::{config::Credentials, Client as DynamoClient};
use serde_json::Value;

pub(crate) async fn create_dynamo_client(
    config: &Value,
    tunnel_port: Option<u16>,
) -> Result<DynamoClient, String> {
    let region = config
        .get("region")
        .and_then(|v| v.as_str())
        .ok_or("Missing region")?;

    let region_provider = RegionProviderChain::first_try(Region::new(region.to_string()))
        .or_default_provider()
        .or_else("us-east-1");

    let mut config_builder =
        aws_config::defaults(aws_config::BehaviorVersion::latest()).region(region_provider);

    // Handle different auth types
    if let Some(auth_kind) = config.get("authKind").and_then(|v| v.as_str()) {
        match auth_kind {
            "accessKey" | "sso" | "assumeRole" => {
                let access_key_id = config
                    .get("accessKeyId")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing accessKeyId")?;
                let secret_access_key = config
                    .get("secretAccessKey")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing secretAccessKey")?;
                let session_token = config
                    .get("sessionToken")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());

                let creds = Credentials::new(
                    access_key_id,
                    secret_access_key,
                    session_token,
                    None,
                    "dockit-agent",
                );
                config_builder = config_builder.credentials_provider(creds);
            }
            "profile" => {
                let profile_name = config
                    .get("profileName")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing profileName")?;
                let profile_provider = ProfileFileCredentialsProvider::builder()
                    .profile_name(profile_name)
                    .build();
                config_builder = config_builder.credentials_provider(profile_provider);
            }
            _ => {
                return Err(format!("Unsupported auth kind: {}", auth_kind));
            }
        }
    } else {
        // Fallback to direct credentials for backward compatibility
        let access_key_id = config
            .get("accessKeyId")
            .and_then(|v| v.as_str())
            .ok_or("Missing accessKeyId")?;
        let secret_access_key = config
            .get("secretAccessKey")
            .and_then(|v| v.as_str())
            .ok_or("Missing secretAccessKey")?;

        let creds = Credentials::new(access_key_id, secret_access_key, None, None, "dockit-agent");
        config_builder = config_builder.credentials_provider(creds);
    }

    let mut endpoint = config
        .get("endpointUrl")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .map(str::to_owned);
    if let Some(proxy) = config.get("socks5Proxy").and_then(Value::as_str) {
        let proxy = aws_smithy_http_client::proxy::ProxyConfig::https(format!("http://{proxy}"))
            .map_err(|e| format!("Invalid DynamoDB tunnel proxy: {e}"))?;
        let client = aws_smithy_http_client::Builder::new().build_with_connector_fn(move |_, _| {
            aws_smithy_http_client::Connector::builder()
                .tls_provider(tls_provider())
                .proxy_config(proxy.clone())
                .build()
        });
        config_builder = config_builder.http_client(client);
    } else if let Some(local_port) = config
        .get("tunnelLocalPort")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok())
    {
        let mut url = url::Url::parse(
            endpoint
                .as_deref()
                .ok_or("Missing DynamoDB tunnel endpoint")?,
        )
        .map_err(|e| e.to_string())?;
        let host = url
            .host_str()
            .ok_or("Missing DynamoDB endpoint host")?
            .to_owned();
        url.set_port(Some(local_port))
            .map_err(|_| "Invalid DynamoDB tunnel port")?;
        endpoint = Some(url.to_string());
        let client = aws_smithy_http_client::Builder::new().build_with_connector_fn(move |_, _| {
            aws_smithy_http_client::Connector::builder()
                .tls_provider(tls_provider())
                .build_with_resolver(LoopbackDns(host.clone()))
        });
        config_builder = config_builder.http_client(client);
    } else if let Some(local_port) = tunnel_port {
        endpoint = Some(format!("http://127.0.0.1:{local_port}"));
    }
    if let Some(endpoint) = endpoint {
        config_builder = config_builder.endpoint_url(endpoint);
    }

    let aws_config = config_builder.load().await;
    Ok(DynamoClient::new(&aws_config))
}

fn tls_provider() -> aws_smithy_http_client::tls::Provider {
    aws_smithy_http_client::tls::Provider::Rustls(
        aws_smithy_http_client::tls::rustls_provider::CryptoMode::AwsLc,
    )
}

#[derive(Clone, Debug)]
struct LoopbackDns(String);

impl aws_smithy_runtime_api::client::dns::ResolveDns for LoopbackDns {
    fn resolve_dns<'a>(
        &'a self,
        name: &'a str,
    ) -> aws_smithy_runtime_api::client::dns::DnsFuture<'a> {
        use aws_smithy_runtime_api::client::dns::{DnsFuture, ResolveDnsError};
        DnsFuture::new(async move {
            if name.eq_ignore_ascii_case(&self.0) {
                return Ok(vec![std::net::Ipv4Addr::LOCALHOST.into()]);
            }
            tokio::net::lookup_host((name, 0))
                .await
                .map(|addresses| addresses.map(|address| address.ip()).collect())
                .map_err(ResolveDnsError::new)
        })
    }
}

pub(crate) async fn create_cloudwatch_client(
    config: &Value,
    tunnel_port: Option<u16>,
) -> Result<CloudWatchClient, String> {
    let region = config
        .get("region")
        .and_then(|v| v.as_str())
        .ok_or("Missing region")?;

    let region_provider = RegionProviderChain::first_try(Region::new(region.to_string()))
        .or_default_provider()
        .or_else("us-east-1");

    let mut config_builder =
        aws_config::defaults(aws_config::BehaviorVersion::latest()).region(region_provider);

    // Handle different auth types
    if let Some(auth_kind) = config.get("authKind").and_then(|v| v.as_str()) {
        match auth_kind {
            "accessKey" | "sso" | "assumeRole" => {
                let access_key_id = config
                    .get("accessKeyId")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing accessKeyId")?;
                let secret_access_key = config
                    .get("secretAccessKey")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing secretAccessKey")?;
                let session_token = config
                    .get("sessionToken")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());

                let creds = Credentials::new(
                    access_key_id,
                    secret_access_key,
                    session_token,
                    None,
                    "dockit-agent",
                );
                config_builder = config_builder.credentials_provider(creds);
            }
            "profile" => {
                let profile_name = config
                    .get("profileName")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing profileName")?;
                let profile_provider = ProfileFileCredentialsProvider::builder()
                    .profile_name(profile_name)
                    .build();
                config_builder = config_builder.credentials_provider(profile_provider);
            }
            _ => {
                return Err(format!("Unsupported auth kind: {}", auth_kind));
            }
        }
    } else {
        let access_key_id = config
            .get("accessKeyId")
            .and_then(|v| v.as_str())
            .ok_or("Missing accessKeyId")?;
        let secret_access_key = config
            .get("secretAccessKey")
            .and_then(|v| v.as_str())
            .ok_or("Missing secretAccessKey")?;

        let creds = Credentials::new(access_key_id, secret_access_key, None, None, "dockit-agent");
        config_builder = config_builder.credentials_provider(creds);
    }

    // Apply tunnel endpoint override before the configured endpoint_url
    if let Some(local_port) = tunnel_port {
        config_builder = config_builder.endpoint_url(format!("http://127.0.0.1:{}", local_port));
    } else if let Some(endpoint) = config.get("endpointUrl").and_then(|v| v.as_str()) {
        if !endpoint.is_empty() {
            config_builder = config_builder.endpoint_url(endpoint);
        }
    }

    let aws_config = config_builder.load().await;
    Ok(CloudWatchClient::new(&aws_config))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn test_create_dynamo_client_access_key() {
        // Explicit credentials + region = no network I/O in config resolution.
        let config = json!({
            "region": "us-east-1",
            "authKind": "accessKey",
            "accessKeyId": "AKID123",
            "secretAccessKey": "SAK456",
        });
        let result = create_dynamo_client(&config, None).await;
        assert!(
            result.is_ok(),
            "should resolve config with explicit creds: {:?}",
            result.err()
        );
    }

    #[tokio::test]
    async fn test_create_dynamo_client_missing_region() {
        let config = json!({
            "authKind": "accessKey",
            "accessKeyId": "AKID",
            "secretAccessKey": "SAK",
        });
        let result = create_dynamo_client(&config, None).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("region"));
    }

    #[tokio::test]
    async fn test_create_dynamo_client_missing_access_key() {
        let config = json!({
            "region": "us-east-1",
            "authKind": "accessKey",
            // no accessKeyId
        });
        let result = create_dynamo_client(&config, None).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn test_create_dynamo_client_endpoint_url() {
        let config = json!({
            "region": "us-east-1",
            "authKind": "accessKey",
            "accessKeyId": "AKID",
            "secretAccessKey": "SAK",
            "endpointUrl": "http://localhost:8000",
        });
        let result = create_dynamo_client(&config, None).await;
        assert!(
            result.is_ok(),
            "custom endpoint should not block: {:?}",
            result.err()
        );
    }

    #[tokio::test]
    async fn test_create_dynamo_client_http_connect_proxy() {
        // Socks5/CONNECT mode: real endpoint URL preserved + proxy connector.
        let config = json!({
            "region": "us-east-1",
            "authKind": "accessKey",
            "accessKeyId": "AKID",
            "secretAccessKey": "SAK",
            "endpointUrl": "https://dynamodb.us-east-1.amazonaws.com",
            "socks5Proxy": "127.0.0.1:51234",
        });
        let result = create_dynamo_client(&config, None).await;
        assert!(
            result.is_ok(),
            "CONNECT proxy mode must build a client: {:?}",
            result.err()
        );
    }

    #[tokio::test]
    async fn test_create_dynamo_client_tunnel_endpoint() {
        let config = json!({
            "region": "us-east-1",
            "authKind": "accessKey",
            "accessKeyId": "AKID",
            "secretAccessKey": "SAK",
            "endpointUrl": "http://real-host:8000",
        });
        let result = create_dynamo_client(&config, Some(9999)).await;
        assert!(
            result.is_ok(),
            "tunnel endpoint should override: {:?}",
            result.err()
        );
    }

    #[tokio::test]
    async fn test_create_dynamo_client_unsupported_auth() {
        let config = json!({
            "region": "us-east-1",
            "authKind": "unknown_type",
        });
        let result = create_dynamo_client(&config, None).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Unsupported auth kind"));
    }

    #[tokio::test]
    async fn test_create_cloudwatch_client_access_key() {
        let config = json!({
            "region": "us-east-1",
            "authKind": "accessKey",
            "accessKeyId": "AKID",
            "secretAccessKey": "SAK",
        });
        let result = create_cloudwatch_client(&config, None).await;
        assert!(
            result.is_ok(),
            "cloudwatch client with explicit creds: {:?}",
            result.err()
        );
    }
}
