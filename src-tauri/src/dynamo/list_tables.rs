use crate::dynamo::types::ApiResponse;
use aws_sdk_dynamodb::error::ProvideErrorMetadata;
use aws_sdk_dynamodb::Client;
use serde_json::json;

pub async fn list_tables(client: &Client) -> Result<ApiResponse, String> {
    let mut all_tables: Vec<String> = Vec::new();
    let mut exclusive_start_table_name: Option<String> = None;

    loop {
        let mut request = client.list_tables();
        if let Some(start) = exclusive_start_table_name.as_ref() {
            request = request.exclusive_start_table_name(start);
        }

        match request.send().await {
            Ok(response) => {
                let names = response.table_names().to_vec();
                all_tables.extend(names);

                match response.last_evaluated_table_name() {
                    Some(next) if !next.is_empty() => {
                        exclusive_start_table_name = Some(next.to_string());
                    }
                    _ => break,
                }
            }
            Err(e) => {
                return Ok(failure(
                    "ListTables",
                    e.code(),
                    e.raw_response().map(|r| r.status().as_u16()),
                ))
            }
        }
    }

    Ok(ApiResponse {
        status: 200,
        message: "Tables listed successfully".to_string(),
        data: Some(json!({ "tableNames": all_tables })),
    })
}

fn failure(operation: &str, code: Option<&str>, status: Option<u16>) -> ApiResponse {
    let code = code.unwrap_or("TransportError");
    let (status, advice) = match code {
        "AccessDeniedException" | "AccessDenied" if operation == "ListTables" => (
            403,
            "Discovery denied. Enter an authorized table name in the explicit table filter.",
        ),
        "AccessDeniedException" | "AccessDenied" => (
            403,
            "Table metadata access denied. Check dynamodb:DescribeTable.",
        ),
        "ExpiredToken" | "ExpiredTokenException" => {
            (401, "The AWS session expired. Sign in again.")
        }
        "InvalidSignatureException"
        | "UnrecognizedClientException"
        | "InvalidClientTokenId"
        | "IncompleteSignatureException" => (
            401,
            "Check the AWS credentials, session token, Region and system clock.",
        ),
        "ResourceNotFoundException" => (404, "Check the table name and Region."),
        "TransportError" => (
            status.unwrap_or(502),
            "Check the endpoint, network and SSH route.",
        ),
        _ => (status.unwrap_or(500), "DynamoDB rejected the request."),
    };
    ApiResponse {
        status,
        message: format!("{operation} failed [{code}]. {advice}"),
        data: None,
    }
}

pub(crate) async fn discover(
    client: &Client,
    config: &serde_json::Value,
) -> Result<ApiResponse, String> {
    if config.pointer("/tableFilter/kind").and_then(|v| v.as_str()) != Some("explicit") {
        return list_tables(client).await;
    }
    let names = config
        .pointer("/tableFilter/tableNames")
        .and_then(|v| v.as_array())
        .filter(|v| !v.is_empty())
        .ok_or("Enter an explicit table name")?;
    let mut tables = Vec::new();
    let mut warnings = Vec::new();
    let mut unverified = Vec::new();
    let mut failed = None;
    for name in names {
        let table = name
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Invalid explicit table name")?;
        match client.describe_table().table_name(table).send().await {
            Ok(_) => tables.push(table),
            Err(error) => {
                let response = failure(
                    "DescribeTable",
                    error.code(),
                    error.raw_response().map(|r| r.status().as_u16()),
                );
                if !matches!(response.status, 403 | 404) {
                    return Ok(response);
                }
                if response.status == 403
                    && config
                        .pointer("/tableFilter/manual")
                        .and_then(|v| v.as_array())
                        .is_some_and(|entries| {
                            entries.iter().any(|e| {
                                e["table"] == table
                                    && e["pk"].as_str().is_some_and(|pk| !pk.trim().is_empty())
                                    && matches!(e["pkType"].as_str(), Some("S" | "N" | "B"))
                            })
                        })
                {
                    tables.push(table);
                    unverified.push(table);
                }
                warnings.push(format!("{table} — {}", response.message));
                failed = Some(response);
            }
        }
    }
    if tables.is_empty() {
        if let Some(response) = failed {
            return Ok(response);
        }
    }
    Ok(ApiResponse {
        status: 200,
        message: "Checked explicit tables".into(),
        data: Some(
            json!({"tableNames":tables,"warnings":warnings,"explicit":true,"unverified":unverified}),
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn discovery_uses_only_the_authorized_api_and_distinguishes_an_empty_account() {
        use wiremock::{
            matchers::{body_json, header},
            Mock, MockServer, ResponseTemplate,
        };
        for (code, status) in [
            ("AccessDeniedException", 403),
            ("ExpiredTokenException", 401),
            ("", 200),
        ] {
            let server = MockServer::start().await;
            let response = if code.is_empty() {
                ResponseTemplate::new(200).set_body_json(json!({"TableNames":[]}))
            } else {
                ResponseTemplate::new(400)
                    .set_body_json(json!({"__type":code,"message":"private details"}))
            };
            Mock::given(header("x-amz-target", "DynamoDB_20120810.ListTables"))
                .respond_with(response)
                .expect(1)
                .mount(&server)
                .await;
            let client=crate::common::dynamo::create_dynamo_client(&json!({"region":"us-east-1","endpointUrl":server.uri(),"accessKeyId":"dummy","secretAccessKey":"dummy"}),None).await.unwrap();
            let response = discover(&client, &json!({})).await.unwrap();
            assert_eq!(response.status, status, "{}", response.message);
            assert!(!response.message.contains("private details"));
            if code.is_empty() {
                assert_eq!(response.data.unwrap()["tableNames"], json!([]));
            } else {
                assert!(response.data.is_none());
            }
            for name in ["granted", "hidden"] {
                let result = if name == "granted" {
                    ResponseTemplate::new(200).set_body_json(json!({}))
                } else {
                    ResponseTemplate::new(400)
                        .set_body_json(json!({"__type":"AccessDeniedException"}))
                };
                Mock::given(header("x-amz-target", "DynamoDB_20120810.DescribeTable"))
                    .and(body_json(json!({"TableName":name})))
                    .respond_with(result)
                    .expect(1)
                    .mount(&server)
                    .await;
            }
            let data = discover(
                &client,
                &json!({"tableFilter":{"kind":"explicit","tableNames":["granted","hidden"]}}),
            )
            .await
            .unwrap()
            .data
            .unwrap();
            assert_eq!(data["tableNames"], json!(["granted"]));
            assert_eq!(data["warnings"].as_array().unwrap().len(), 1);
        }
    }
    #[test]
    fn discovery_denials_are_not_authentication_failures() {
        for (code, status) in [
            ("AccessDeniedException", 403),
            ("ExpiredTokenException", 401),
            ("UnrecognizedClientException", 401),
            ("ThrottlingException", 400),
        ] {
            let result = failure("ListTables", Some(code), Some(400));
            assert_eq!(result.status, status);
            assert!(result.message.contains(code));
            assert!(result.data.is_none());
        }
    }
}
