use super::types::ApiResponse;
use crate::common::dynamodb_utils::{
    convert_attr_value_to_json, convert_json_to_attr_value, item_attribute_types,
};
use aws_sdk_dynamodb::{
    error::ProvideErrorMetadata,
    types::{AttributeValue, ReturnConsumedCapacity},
    Client,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

type Attributes = HashMap<String, AttributeValue>;

#[derive(Clone, Copy)]
pub(super) enum Operation {
    Query,
    Scan,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Condition {
    #[serde(alias = "name")]
    key: String,
    operator: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    value: Option<Value>,
    value2: Option<Value>,
}

#[derive(Deserialize)]
struct Read {
    partition_key: Option<Condition>,
    sort_key: Option<Condition>,
    index_name: Option<String>,
    limit: Option<i32>,
    filters: Option<Vec<Condition>>,
    exclusive_start_key: Option<HashMap<String, Value>>,
}

#[derive(Default)]
struct Expressions {
    names: HashMap<String, String>,
    values: Attributes,
    keys: Option<String>,
    filter: Option<String>,
}

#[derive(PartialEq, Clone, Copy)]
enum Position {
    Partition,
    Sort,
    Filter,
}

fn scalar(value: &Value, kind: &str, key: bool) -> Result<AttributeValue, String> {
    if !matches!(kind, "S" | "N" | "B") && (key || kind != "BOOL") {
        return Err("Unsupported DynamoDB scalar type".into());
    }
    let attr = convert_json_to_attr_value(value, kind)
        .map_err(|_| format!("Invalid DynamoDB {kind} operand"))?;
    if key
        && (matches!(&attr, AttributeValue::S(s) if s.is_empty())
            || matches!(&attr, AttributeValue::B(b) if b.as_ref().is_empty()))
    {
        return Err("A DynamoDB key cannot be empty".into());
    }
    Ok(attr)
}

impl Expressions {
    fn condition(&mut self, condition: &Condition, position: Position) -> Result<String, String> {
        let is_key = position != Position::Filter;
        if condition.key.is_empty() {
            return Err("An attribute name is required".into());
        }
        let op = match condition.operator.as_deref() {
            Some(op) => op.trim().to_ascii_lowercase(),
            None if is_key => "=".into(),
            None => return Err("Missing filter operator".into()),
        };
        let op = match op.as_str() {
            "!=" => "<>",
            "not contain" => "not contains",
            other => other,
        };
        let arity = match op {
            "=" => 1,
            ">" | "<" | ">=" | "<=" | "begins_with" if position != Position::Partition => 1,
            "between" if position != Position::Partition => 2,
            "<>" | "contains" | "not contains" if !is_key => 1,
            "attribute_exists" | "attribute_not_exists" if !is_key => 0,
            _ => return Err("Unsupported DynamoDB operator for this condition".into()),
        };
        if condition.value.is_some() != (arity > 0) || condition.value2.is_some() != (arity == 2) {
            return Err(format!("{op} requires {arity} operand(s)"));
        }
        let i = self.names.len();
        let name = format!("#a{i}");
        self.names.insert(name.clone(), condition.key.clone());
        let first = format!(":v{i}");
        let second = format!(":v{i}end");
        let mut previous = None;
        for (arg, placeholder) in [(&condition.value, &first), (&condition.value2, &second)] {
            if let Some(v) = arg {
                let kind = condition.kind.as_deref().unwrap_or_else(|| {
                    if v.is_number() {
                        "N"
                    } else if is_key || op == "begins_with" {
                        "S"
                    } else if v.is_boolean()
                        || v.as_str().is_some_and(|s| {
                            s.eq_ignore_ascii_case("true") || s.eq_ignore_ascii_case("false")
                        })
                    {
                        "BOOL"
                    } else if v
                        .as_str()
                        .is_some_and(|s| s.parse::<f64>().is_ok_and(f64::is_finite))
                    {
                        "N"
                    } else {
                        "S"
                    }
                });
                if previous.is_some_and(|k| k != kind) {
                    return Err("BETWEEN requires matching types".into());
                }
                previous = Some(kind);
                if op == "begins_with" && !matches!(kind, "S" | "B") {
                    return Err("begins_with requires a string or binary operand".into());
                }
                self.values
                    .insert(placeholder.clone(), scalar(v, kind, is_key)?);
            }
        }
        Ok(match op {
            "between" => format!("{name} BETWEEN {first} AND {second}"),
            "attribute_exists" | "attribute_not_exists" => format!("{op}({name})"),
            "contains" | "begins_with" => format!("{op}({name}, {first})"),
            "not contains" => format!("(NOT contains({name}, {first}))"),
            _ => format!("{name} {op} {first}"),
        })
    }

    fn build(input: &Read, operation: Operation) -> Result<Self, String> {
        let mut expr = Self::default();
        match operation {
            Operation::Query => {
                let pk = input
                    .partition_key
                    .as_ref()
                    .ok_or("A partition key is required for Query")?;
                let mut keys = expr.condition(pk, Position::Partition)?;
                if let Some(sk) = &input.sort_key {
                    if sk.key == pk.key {
                        return Err("Partition and sort keys must be distinct".into());
                    }
                    keys.push_str(" AND ");
                    keys.push_str(&expr.condition(sk, Position::Sort)?);
                }
                expr.keys = Some(keys);
            }
            Operation::Scan if input.partition_key.is_some() || input.sort_key.is_some() => {
                return Err("Scan does not accept key conditions".into())
            }
            Operation::Scan => {}
        }
        let filters = input
            .filters
            .iter()
            .flatten()
            .map(|filter| {
                if [&input.partition_key, &input.sort_key]
                    .iter()
                    .any(|c| c.as_ref().is_some_and(|c| c.key == filter.key))
                {
                    return Err("Use a key condition for a Query key".into());
                }
                expr.condition(filter, Position::Filter)
            })
            .collect::<Result<Vec<_>, String>>()?;
        expr.filter = (!filters.is_empty()).then(|| filters.join(" AND "));
        Ok(expr)
    }
}

fn cursor(key: &Attributes) -> Value {
    Value::Object(
        key.iter()
            .map(|(name, v)| {
                let encoded = match v {
                    AttributeValue::N(n) => json!({"N":n}),
                    AttributeValue::B(_) => json!({"B":convert_attr_value_to_json(v)}),
                    _ => convert_attr_value_to_json(v),
                };
                (name.clone(), encoded)
            })
            .collect(),
    )
}

fn decode_cursor(key: HashMap<String, Value>) -> Result<Attributes, String> {
    key.into_iter()
        .map(|(name, v)| {
            let attr = match &v {
                Value::Object(map) if map.len() == 1 => {
                    let (kind, value) = map.iter().next().ok_or("Invalid pagination key")?;
                    scalar(value, kind, true)?
                }
                Value::Number(_) => scalar(&v, "N", true)?,
                Value::String(_) => scalar(&v, "S", true)?,
                _ => return Err("Invalid pagination key".into()),
            };
            Ok((name, attr))
        })
        .collect()
}

pub(super) async fn execute(
    client: &Client,
    table: &str,
    payload: &Value,
    operation: Operation,
) -> Result<ApiResponse, String> {
    let input: Read =
        serde_json::from_value(payload.clone()).map_err(|_| "Invalid DynamoDB query parameters")?;
    let expressions = Expressions::build(&input, operation)?;
    let limit = input.limit.unwrap_or(10);
    if limit < 1 {
        return Err("Limit must be positive".into());
    }
    let start = input
        .exclusive_start_key
        .map(decode_cursor)
        .transpose()?
        .filter(|key| !key.is_empty());
    let label = match operation {
        Operation::Scan => "Scan",
        Operation::Query => "Query",
    };
    macro_rules! request {
        ($builder:expr) => {{
            let result = $builder.table_name(table).limit(limit)
                .set_index_name(input.index_name)
                .set_exclusive_start_key(start)
                .set_filter_expression(expressions.filter)
                .set_expression_attribute_names((!expressions.names.is_empty()).then_some(expressions.names))
                .set_expression_attribute_values((!expressions.values.is_empty()).then_some(expressions.values))
                .return_consumed_capacity(ReturnConsumedCapacity::Total)
                .send().await;
            match result {
                Ok(response) => {
                    let items = response.items();
                    let rows:Vec<Value> = items.iter().map(|item| Value::Object(item.iter()
                        .map(|(k,v)| (k.clone(), convert_attr_value_to_json(v))).collect())).collect();
                    Ok(ApiResponse {status:200,message:format!("{label} executed successfully"), data:Some(json!({
                        "items":rows,
                        "attribute_types":item_attribute_types(items),
                        "count":response.count(),
                        "scanned_count":response.scanned_count(),
                        "consumed_capacity":response.consumed_capacity().and_then(|c| c.capacity_units()),
                        "last_evaluated_key":response.last_evaluated_key().map(cursor)
                    }))})
                }
                Err(e) => Ok(ApiResponse {
                    status:e.raw_response().map_or(502,|r|r.status().as_u16() as _),
                    message:format!("{label} failed [{}] {}",e.code().unwrap_or("TransportError"),e.message().unwrap_or("Check the endpoint and network connection")),
                    data:None
                })
            }
        }};
    }
    match operation {
        Operation::Query => request!(client
            .query()
            .set_key_condition_expression(expressions.keys)),
        Operation::Scan => request!(client.scan()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compile(value: Value, operation: Operation) -> Result<Expressions, String> {
        let input: Read = serde_json::from_value(value).map_err(|e| e.to_string())?;
        Expressions::build(&input, operation)
    }

    #[test]
    fn types_ranges_exclusions_and_zero_operand_conditions() {
        let plan=compile(json!({
            "partition_key":{"name":"id","value":"001"},
            "sort_key":{"name":"range","type":"N","operator":"between","value":"1.01","value2":"99999999999999999999999"},
            "filters":[{"key":"order","operator":"not contain","type":"S","value":"007"},
                       {"key":"absent","operator":"attribute_not_exists"}]
        }),Operation::Query).unwrap();
        assert_eq!(
            plan.keys.as_deref(),
            Some("#a0 = :v0 AND #a1 BETWEEN :v1 AND :v1end")
        );
        assert_eq!(
            plan.filter.as_deref(),
            Some("(NOT contains(#a2, :v2)) AND attribute_not_exists(#a3)")
        );
        assert_eq!(plan.values.len(), 4);
        assert_eq!(plan.values[":v0"], AttributeValue::S("001".into()));
        assert_eq!(
            plan.values[":v1end"],
            AttributeValue::N("99999999999999999999999".into())
        );
        assert_eq!(plan.values[":v2"], AttributeValue::S("007".into()));
        let plan = compile(
            json!({"filters":[{"key":"k","operator":"attribute_exists"}]}),
            Operation::Scan,
        )
        .unwrap();
        assert!(plan.values.is_empty());
    }

    #[test]
    fn no_downgrade_or_ignored_filters() {
        for filter in [
            json!({"key":"k","operator":"between","value":"1"}),
            json!({"key":"k","operator":"attribute_exists","value":"x"}),
            json!({"key":"k","operator":"~","value":"x"}),
            json!({"key":"k","operator":"=","value":"a","value2":"b"}),
            json!({"key":"k","operator":"begins_with","type":"N","value":"42"}),
            json!({"key":"k","operator":"between","value":"1","value2":"abc"}),
            json!({"operator":"=","value":"x"}),
        ] {
            for op in [Operation::Scan, Operation::Query] {
                let mut input = json!({"filters":[filter]});
                if matches!(op, Operation::Query) {
                    input["partition_key"] = json!({"name":"pk","value":"x"});
                }
                assert!(compile(input, op).is_err());
            }
        }
        for input in [
            json!({}),
            json!({"partition_key":{"name":"pk","value":"1","operator":">"}}),
            json!({"partition_key":{"name":"pk","value":"1"},"sort_key":{"name":"k","value":"x","operator":"contains"}}),
        ] {
            assert!(compile(input, Operation::Query).is_err());
        }
    }

    #[test]
    fn cursor_preserves_binary_decimal_and_numeric_looking_strings() {
        let attributes = HashMap::from([
            ("id".into(), AttributeValue::S("001".into())),
            (
                "decimal".into(),
                AttributeValue::N("99999999999999999999999.123".into()),
            ),
            (
                "blob".into(),
                AttributeValue::B(aws_sdk_dynamodb::primitives::Blob::new([0, 255])),
            ),
        ]);
        assert_eq!(
            decode_cursor(serde_json::from_value(cursor(&attributes)).unwrap()).unwrap(),
            attributes
        );
    }

    #[tokio::test]
    #[ignore = "Requires an isolated DynamoDB Local instance on 127.0.0.1"]
    async fn dynamodb_local_matches_sdk() {
        use aws_sdk_dynamodb::{
            config::{BehaviorVersion, Credentials, Region},
            types::{
                AttributeDefinition, BillingMode, KeySchemaElement, KeyType, ScalarAttributeType,
            },
        };
        let port = std::env::var("DOCKIT_TEST_DYNAMO_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let client = Client::from_conf(
            aws_sdk_dynamodb::Config::builder()
                .behavior_version(BehaviorVersion::latest())
                .region(Region::new("us-east-1"))
                .credentials_provider(Credentials::new("local", "local", None, None, "test"))
                .endpoint_url(format!("http://127.0.0.1:{port}"))
                .build(),
        );
        let table = format!("dockit-{}", uuid::Uuid::new_v4());
        let builder = client
            .create_table()
            .table_name(&table)
            .billing_mode(BillingMode::PayPerRequest);
        [
            ("id", ScalarAttributeType::N, KeyType::Hash),
            ("sort", ScalarAttributeType::S, KeyType::Range),
        ]
        .into_iter()
        .fold(builder, |b, (name, kind, key)| {
            b.attribute_definitions(
                AttributeDefinition::builder()
                    .attribute_name(name)
                    .attribute_type(kind)
                    .build()
                    .unwrap(),
            )
            .key_schema(
                KeySchemaElement::builder()
                    .attribute_name(name)
                    .key_type(key)
                    .build()
                    .unwrap(),
            )
        })
        .send()
        .await
        .unwrap();
        for (i, tag) in ["ok", "skip", "ok", "ok"].iter().enumerate() {
            client
                .put_item()
                .table_name(&table)
                .item("id", AttributeValue::N("9007199254740993".into()))
                .item("sort", AttributeValue::S(format!("00{i}")))
                .item("rank", AttributeValue::N(i.to_string()))
                .item("tag", AttributeValue::S(tag.to_string()))
                .send()
                .await
                .unwrap();
        }
        let sdk = client
            .query()
            .table_name(&table)
            .key_condition_expression("id = :id AND #s BETWEEN :a AND :b")
            .expression_attribute_names("#s", "sort")
            .expression_attribute_values(":id", AttributeValue::N("9007199254740993".into()))
            .expression_attribute_values(":a", AttributeValue::S("000".into()))
            .expression_attribute_values(":b", AttributeValue::S("002".into()))
            .filter_expression("NOT contains(tag, :skip)")
            .expression_attribute_values(":skip", AttributeValue::S("skip".into()))
            .send()
            .await
            .unwrap();
        let mut input = json!({"partition_key":{"name":"id","type":"N","value":"9007199254740993"},
            "sort_key":{"name":"sort","type":"S","operator":"between","value":"000","value2":"002"},
            "filters":[{"key":"tag","operator":"not contain","value":"skip"}]});
        let read = |payload: Value, op| {
            let client = &client;
            let table = &table;
            async move {
                let result = execute(client, table, &payload, op).await.unwrap();
                assert_eq!(result.status, 200, "{}", result.message);
                result.data.unwrap()
            }
        };
        let result = read(input.clone(), Operation::Query).await;
        assert_eq!(result["count"], 2);
        assert_eq!(result["scanned_count"], sdk.scanned_count());
        assert!(result["consumed_capacity"].is_number());
        for (row, item) in sdk.items().iter().enumerate() {
            assert_eq!(
                result["items"][row]["sort"],
                convert_attr_value_to_json(&item["sort"])
            );
        }
        input["sort_key"] = json!({"name":"sort","operator":"begins_with","value":"00"});
        input["limit"] = json!(1);
        let first = read(input.clone(), Operation::Query).await;
        input["exclusive_start_key"] = first["last_evaluated_key"].clone();
        let second = read(input.clone(), Operation::Query).await;
        assert_eq!(second["count"], 0);
        input["exclusive_start_key"] = second["last_evaluated_key"].clone();
        assert_eq!(
            read(input, Operation::Query).await["items"][0]["sort"],
            "002"
        );
        let scan = read(
            json!({"filters": [
                {"key":"rank","operator":"between","value":"1","value2":"3"},
                {"key":"tag","operator":"not contains","value":"skip"},
                {"key":"tag","operator":"attribute_exists"}
            ]}),
            Operation::Scan,
        )
        .await;
        assert_eq!(scan["count"], 2);
        assert_eq!(scan["scanned_count"], 4);
        use crate::dynamo::update_item::{update_item, UpdateItemInput};
        let change = json!({
          "keys":[{"key":"id","type":"N","value":"9007199254740993"},{"key":"sort","type":"S","value":"000"}],
          "attributes":[{"key":"tag","type":"S","value":"changed"}],
          "expected":[{"key":"tag","type":"S","value":"ok"}]
        });
        for expected in [200, 409] {
            let result = update_item(
                &client,
                UpdateItemInput {
                    table_name: &table,
                    payload: &change,
                },
            )
            .await
            .unwrap();
            assert_eq!(result.status, expected, "{}", result.message);
        }
        let batch = [
            json!({"attributes":[
                {"key":"id","type":"N","value":"9007199254740993"},
                {"key":"sort","type":"S","value":"000"},
                {"key":"tag","type":"S","value":"overwrite"}
            ]}),
            json!({"attributes":[
                {"key":"id","type":"N","value":"9007199254740993"},
                {"key":"sort","type":"S","value":"004"}
            ]}),
        ];
        let append = crate::dynamo::batch_write_item::append_items(&client, &table, "id", &batch)
            .await
            .unwrap()
            .data
            .unwrap();
        assert_eq!(append["skipped"], 1);
        assert_eq!(append["inserted"], 1);
        let actual = client
            .get_item()
            .table_name(&table)
            .key("id", AttributeValue::N("9007199254740993".into()))
            .key("sort", AttributeValue::S("000".into()))
            .send()
            .await
            .unwrap();
        assert_eq!(
            actual.item().unwrap()["tag"],
            AttributeValue::S("changed".into())
        );
        client
            .delete_table()
            .table_name(&table)
            .send()
            .await
            .unwrap();
    }
}
