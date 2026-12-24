use super::{
    aws::{credentials, field},
    opensearch::{diagnostic, http_client, sign_request},
};
use aws_credential_types::Credentials;
use reqwest::{Client, Method, Request, Url};
use serde_json::{json, Value};
use std::time::SystemTime;

struct Discovery<'a> {
    endpoint: Url,
    client: Client,
    credentials: Credentials,
    region: &'a str,
    service: &'a str,
}

impl Discovery<'_> {
    async fn send(&self, action: &str, body: Option<Value>) -> Result<Value, String> {
        let region = self.region;
        let service = self.service;
        let path = match (service, action) {
            ("es", "ListDomainNames") => "/2021-01-01/domain?engineType=OpenSearch",
            ("es", "DescribeDomains") => "/2021-01-01/opensearch/domain-info",
            ("aoss", "ListCollections" | "BatchGetCollection") => "/",
            _ => return Err("Unknown OpenSearch discovery action".into()),
        };
        let url = self
            .endpoint
            .join(path)
            .map_err(|_| "Invalid discovery endpoint")?;
        let mut request = Request::new(
            if body.is_none() {
                Method::GET
            } else {
                Method::POST
            },
            url,
        );
        if let Some(body) = body {
            let content_type = if service == "aoss" {
                "application/x-amz-json-1.0"
            } else {
                "application/json"
            };
            request.headers_mut().insert(
                "content-type",
                reqwest::header::HeaderValue::from_static(content_type),
            );
            if service == "aoss" {
                request.headers_mut().insert(
                    "x-amz-target",
                    format!("OpenSearchServerless.{action}")
                        .parse()
                        .map_err(|_| "Invalid AWS target")?,
                );
            }
            *request.body_mut() = Some(body.to_string().into());
        }
        sign_request(
            &mut request,
            &self.credentials,
            region,
            service,
            SystemTime::now(),
        )?;
        let response =
            self.client.execute(request).await.map_err(|_| {
                format!("{action} failed. Check connectivity to the regional AWS API.")
            })?;
        let status = response.status().as_u16();
        let text = response
            .text()
            .await
            .map_err(|_| "Could not read the discovery response")?;
        if status >= 300 {
            let reason = diagnostic(status, service, &text)
                .unwrap_or("Check discovery permissions or enter an endpoint manually.");
            return Err(format!("{action} ({status}). {reason}"));
        }
        serde_json::from_str(&text).map_err(|_| "Unexpected AWS discovery response".into())
    }

    async fn list(&self) -> Result<Value, String> {
        let managed = self.service == "es";
        let mut resources = Vec::new();
        let mut warnings = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut next = json!({});
        loop {
            let response = if managed {
                self.send("ListDomainNames", None).await
            } else {
                self.send("ListCollections", Some(next.clone())).await
            };
            let value = match response {
                Ok(v) => v,
                Err(e) if resources.is_empty() || !optional_denial(&e) => return Err(e),
                Err(e) => {
                    warnings.push(e);
                    break;
                }
            };
            let summaries = value[if managed {
                "DomainNames"
            } else {
                "collectionSummaries"
            }]
            .as_array()
            .ok_or("Invalid OpenSearch discovery result")?;
            let names = summaries
                .iter()
                .filter_map(|s| s[if managed { "DomainName" } else { "name" }].as_str())
                .collect::<Vec<_>>();
            for group in names.chunks(5) {
                let details = if managed {
                    self.send("DescribeDomains", Some(json!({"DomainNames":group})))
                        .await
                } else {
                    self.send("BatchGetCollection", Some(json!({"names":group})))
                        .await
                };
                let details = match details {
                    Ok(v) => v,
                    Err(e) if optional_denial(&e) => {
                        if !warnings.contains(&e) {
                            warnings.push(e);
                        }
                        Value::Null
                    }
                    Err(e) => return Err(e),
                };
                let entries = details[if managed {
                    "DomainStatusList"
                } else {
                    "collectionDetails"
                }]
                .as_array();
                for name in group {
                    let found = entries.and_then(|entries| {
                        entries
                            .iter()
                            .find(|item| item[if managed { "DomainName" } else { "name" }] == *name)
                    });
                    let endpoint = found.and_then(resource_endpoint);
                    if endpoint.is_none() {
                        warnings.push(format!(
                            "{name} — endpoint unavailable. Enter the endpoint manually."
                        ));
                    }
                    resources.push(json!({"name":name,"endpoint":endpoint}));
                }
            }
            let Some(token) = value["nextToken"].as_str().filter(|t| !t.is_empty()) else {
                break;
            };
            if !seen.insert(token.to_owned()) {
                warnings.push("AWS repeated a discovery page token.".into());
                break;
            }
            next["nextToken"] = json!(token);
        }
        Ok(json!({"resources":resources,"warnings":warnings}))
    }
}

fn optional_denial(error: &str) -> bool {
    error.contains("(403)")
        && !error.contains("signature")
        && !error.contains("AWS_SESSION_EXPIRED")
}

fn resource_endpoint(item: &Value) -> Option<String> {
    let raw = item["collectionEndpoint"]
        .as_str()
        .or_else(|| item["Endpoint"].as_str())
        .or_else(|| item["EndpointV2"].as_str())
        .or_else(|| item["Endpoints"]["vpc"].as_str())
        .or_else(|| item["Endpoints"]["vpcv2"].as_str())?;
    let host = raw.trim_start_matches("https://").trim_end_matches('/');
    (!host.is_empty()
        && host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-')))
    .then(|| format!("https://{host}"))
}

#[tauri::command]
pub async fn aws_discover_search(config: Value) -> Result<Value, String> {
    let region = field(&config, "region")?;
    if !region
        .bytes()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err("Invalid AWS Region".into());
    }
    let service = field(&config, "awsService")?;
    if !matches!(service, "aoss" | "es") {
        return Err("Invalid OpenSearch service".into());
    }
    let suffix = if region.starts_with("cn-") {
        "amazonaws.com.cn"
    } else {
        "amazonaws.com"
    };
    let host = format!("{service}.{region}.{suffix}");
    let endpoint =
        Url::parse(&format!("https://{host}")).map_err(|_| "Invalid AWS discovery endpoint")?;
    let mut config_with_route = config.clone();
    if let Some(app) = crate::APP_HANDLE.get() {
        config_with_route["host"] = json!(host);
        config_with_route["port"] = json!(443);
        config_with_route["protocol"] = json!("https");
        config_with_route["type"] = json!("OPENSEARCH");
        config_with_route["authType"] = json!("aws");
        super::ssh_bridge::resolve_ssh_in_place(app, &mut config_with_route).await?;
        if config.pointer("/sshTunnel/enabled") == Some(&Value::Bool(true))
            && !config_with_route["socks5Proxy"].is_string()
        {
            return Err("The selected AWS discovery route is unavailable".into());
        }
    }
    let result = Discovery {
        endpoint,
        client: http_client(&config_with_route, None)?,
        credentials: credentials(&config_with_route).await?,
        region,
        service,
    }
    .list()
    .await;
    if result
        .as_ref()
        .is_err_and(|e| e.contains("AWS_SESSION_EXPIRED"))
    {
        super::aws::expired(&config_with_route).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        matchers::{body_json, header, header_regex, method, path, query_param},
        Mock, MockServer, ResponseTemplate,
    };

    fn fixture<'a>(server: &MockServer, service: &'a str) -> Discovery<'a> {
        Discovery {
            endpoint: Url::parse(&server.uri()).unwrap(),
            client: Client::builder().no_proxy().build().unwrap(),
            credentials: Credentials::new("fixture", "fixture", Some("local".into()), None, "test"),
            region: "us-west-2",
            service,
        }
    }

    #[tokio::test]
    async fn managed_discovery_preserves_parameters_and_scopes_describe() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2021-01-01/domain"))
            .and(query_param("engineType", "OpenSearch"))
            .and(header_regex("authorization", "/us-west-2/es/aws4_request"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"DomainNames":[{"DomainName":"qa"}]})),
            )
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/2021-01-01/opensearch/domain-info"))
            .and(body_json(json!({"DomainNames":["qa"]})))
            .and(header("x-amz-security-token", "local"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "DomainStatusList":[{"DomainName":"qa","Endpoints":{"vpc":"vpc.example.com"}}]
            })))
            .expect(1)
            .mount(&server)
            .await;
        let result = fixture(&server, "es").list().await.unwrap();
        assert_eq!(
            result["resources"][0]["endpoint"],
            "https://vpc.example.com"
        );
    }

    #[tokio::test]
    async fn serverless_discovery_pages_and_retains_partial_results_without_secrets() {
        let server = MockServer::start().await;
        for (page, name, next) in [
            (json!({}), "orders", Some("more")),
            (json!({"nextToken":"more"}), "limited", None),
        ] {
            Mock::given(header(
                "x-amz-target",
                "OpenSearchServerless.ListCollections",
            ))
            .and(header_regex(
                "authorization",
                "/us-west-2/aoss/aws4_request",
            ))
            .and(body_json(page))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "collectionSummaries":[{"name":name}], "nextToken":next
            })))
            .expect(1)
            .mount(&server)
            .await;
            let response = if name == "orders" {
                ResponseTemplate::new(200).set_body_json(json!({
                    "collectionDetails":[{"name":name, "collectionEndpoint":"https://orders.example.com"}]
                }))
            } else {
                ResponseTemplate::new(403).set_body_string("confidential")
            };
            Mock::given(header(
                "x-amz-target",
                "OpenSearchServerless.BatchGetCollection",
            ))
            .and(body_json(json!({"names":[name]})))
            .respond_with(response)
            .expect(1)
            .mount(&server)
            .await;
        }
        let result = fixture(&server, "aoss").list().await.unwrap();
        assert_eq!(
            result["resources"][0]["endpoint"],
            "https://orders.example.com"
        );
        assert!(result["resources"][1]["endpoint"].is_null());
        assert!(!result["warnings"].as_array().unwrap().is_empty());
        assert!(!result.to_string().contains("confidential"));
    }

    #[test]
    fn endpoints_cover_vpc_public_and_collection_domains() {
        for record in [
            json!({"Endpoints":{"vpc":"vpc.example.com"}}),
            json!({"Endpoint":"vpc.example.com"}),
            json!({"collectionEndpoint":"https://vpc.example.com/"}),
        ] {
            assert_eq!(
                resource_endpoint(&record).as_deref(),
                Some("https://vpc.example.com")
            );
        }
        assert!(resource_endpoint(&json!({"Endpoint":"other.example.com/path"})).is_none());
    }
}
