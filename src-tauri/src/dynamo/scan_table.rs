use crate::dynamo::types::ApiResponse;
use aws_sdk_dynamodb::Client;
use serde_json::Value;

pub struct ScanTableInput<'a> {
    pub table_name: &'a str,
    pub payload: &'a Value,
}

pub async fn scan_table(client: &Client, input: ScanTableInput<'_>) -> Result<ApiResponse, String> {
    super::read::execute(
        client,
        input.table_name,
        input.payload,
        super::read::Operation::Scan,
    )
    .await
}
