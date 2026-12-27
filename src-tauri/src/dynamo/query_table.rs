use crate::dynamo::types::ApiResponse;
use aws_sdk_dynamodb::Client;
use serde_json::Value;

pub struct QueryTableInput<'a> {
    pub table_name: &'a str,
    pub payload: &'a Value,
}

pub async fn query_table(
    client: &Client,
    input: QueryTableInput<'_>,
) -> Result<ApiResponse, String> {
    super::read::execute(
        client,
        input.table_name,
        input.payload,
        super::read::Operation::Query,
    )
    .await
}
