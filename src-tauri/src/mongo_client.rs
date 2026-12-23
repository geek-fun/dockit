use base64::Engine;
use futures::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use mongodb::{options::ClientOptions, Client};
use serde::Deserialize;
use serde_json::Value;
use tauri::Manager;
use url::{form_urlencoded, Url};

#[derive(Debug, Deserialize)]
#[serde(tag = "kind")]
pub enum MongoAuth {
    #[serde(rename = "none")]
    None,
    #[serde(rename = "scram")]
    Scram {
        username: String,
        password: String,
        #[serde(rename = "authSource")]
        auth_source: Option<String>,
        #[serde(rename = "authMechanism")]
        auth_mechanism: Option<String>,
    },
    #[serde(rename = "uri")]
    Uri { uri: String },
}

#[derive(Debug, Deserialize)]
pub struct MongoConnectionConfig {
    pub host: String,
    pub port: u16,
    pub auth: MongoAuth,
    pub database: Option<String>,
    pub tls: Option<bool>,
    #[serde(default)]
    pub tunnel_port: Option<u16>,
}

fn encode_component(s: &str) -> String {
    form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// Keep the real MongoDB hostname in the driver when routing through SSH.
fn apply_socks5_proxy(client_options: &mut ClientOptions, socks5_port: Option<u16>) {
    if let Some(port) = socks5_port {
        crate::common::mongo::wire_socks5_proxy(client_options, "127.0.0.1", port);
    }
}

fn remote_target(config: &MongoConnectionConfig) -> (String, u16) {
    if let MongoAuth::Uri { uri } = &config.auth {
        if let Ok(parsed) = Url::parse(uri) {
            if parsed.scheme() == "mongodb" {
                if let Some(host) = parsed.host_str() {
                    if !host.is_empty() && !host.contains(',') {
                        return (host.to_owned(), parsed.port().unwrap_or(27017));
                    }
                }
            }
        }
    }
    (config.host.clone(), config.port)
}

fn build_uri_tunneled(
    config: &MongoConnectionConfig,
    tunnel_port: Option<u16>,
) -> Result<String, String> {
    match &config.auth {
        MongoAuth::Uri { uri } => {
            let Some(local_port) = tunnel_port else {
                return Ok(uri.clone());
            };
            let mut parsed = Url::parse(uri)
                .map_err(|e| format!("Failed to parse MongoDB URI for SSH tunneling: {}", e))?;
            if parsed.scheme() != "mongodb"
                || !matches!(parsed.host_str(), Some(host) if !host.contains(','))
            {
                return Err(
                    "SSH tunneling supports only single-host mongodb:// connection URIs."
                        .to_string(),
                );
            }
            parsed
                .set_host(Some("127.0.0.1"))
                .map_err(|_| "Failed to replace MongoDB URI host for SSH tunneling.".to_string())?;
            parsed
                .set_port(Some(local_port))
                .map_err(|_| "Failed to replace MongoDB URI port for SSH tunneling.".to_string())?;
            Ok(parsed.into())
        }
        _ => {
            let use_tls = config.tls.unwrap_or(false);
            let host_str = if let Some(local_port) = tunnel_port {
                format!("127.0.0.1:{}", local_port)
            } else {
                let host = if config.host.is_empty() {
                    "localhost".to_string()
                } else {
                    config.host.clone()
                };
                format!("{}:{}", host, config.port)
            };

            let db_path = config
                .database
                .as_deref()
                .map(|d| format!("/{}", d))
                .unwrap_or_default();

            let mut params: Vec<String> = Vec::new();
            if use_tls {
                params.push("tls=true".to_string());
            }

            match &config.auth {
                MongoAuth::Scram {
                    username,
                    password,
                    auth_source,
                    auth_mechanism,
                } => {
                    let encoded_user = encode_component(username);
                    let encoded_pass = encode_component(password);
                    let source = auth_source.as_deref().unwrap_or("admin");
                    params.push(format!("authSource={}", source));
                    if let Some(mechanism) = auth_mechanism {
                        params.push(format!("authMechanism={}", mechanism));
                    }
                    let query = if params.is_empty() {
                        String::new()
                    } else {
                        format!("?{}", params.join("&"))
                    };
                    Ok(format!(
                        "mongodb://{}:{}@{}{}{}",
                        encoded_user, encoded_pass, host_str, db_path, query
                    ))
                }
                _ => {
                    let query = if params.is_empty() {
                        String::new()
                    } else {
                        format!("?{}", params.join("&"))
                    };
                    Ok(format!("mongodb://{}{}{}", host_str, db_path, query))
                }
            }
        }
    }
}

#[tauri::command]
pub async fn mongo_test_connection(
    app: tauri::AppHandle,
    config: MongoConnectionConfig,
    ssh_tunnel: Option<serde_json::Value>,
) -> Result<crate::common::response::ApiResponse<serde_json::Value>, String> {
    use crate::common::response::ApiResponse;
    use crate::common::ssh_bridge::resolve_ssh_tunnel;

    let ssh_tunnel = crate::common::ssh_bridge::effective_ssh_tunnel(&app, ssh_tunnel);
    let (remote_host, remote_port) = remote_target(&config);
    let endpoint =
        resolve_ssh_tunnel(&app, ssh_tunnel.as_ref(), &remote_host, remote_port, false).await?;
    let tp = endpoint
        .local_port
        .filter(|_| endpoint.socks5_port.is_none());
    let uri = match build_uri_tunneled(&config, tp) {
        Ok(uri) => uri,
        Err(e) => return Ok(ApiResponse::err(400, e)),
    };

    let mut client_options = match ClientOptions::parse(&uri).await {
        Ok(opts) => opts,
        Err(e) => {
            return Ok(ApiResponse::err(
                400,
                format!("Failed to parse connection options: {}", e),
            ));
        }
    };
    if endpoint.socks5_port.is_some() {
        apply_socks5_proxy(&mut client_options, endpoint.socks5_port);
    }

    let client = match Client::with_options(client_options) {
        Ok(c) => c,
        Err(e) => {
            return Ok(ApiResponse::err(
                400,
                format!("Failed to create client: {}", e),
            ));
        }
    };

    let db = client.database("admin");
    if let Err(e) = db.run_command(mongodb::bson::doc! { "ping": 1 }).await {
        return Ok(ApiResponse::err(400, format!("Connection failed: {}", e)));
    }

    let collections = if let Some(db_name) = &config.database {
        let target_db = client.database(db_name);
        match target_db.list_collection_names().await {
            Ok(names) => names,
            Err(e) => {
                return Ok(ApiResponse::err(
                    400,
                    format!("Failed to list collections: {}", e),
                ));
            }
        }
    } else {
        Vec::new()
    };

    Ok(ApiResponse::ok(
        serde_json::json!({ "collections": collections }),
    ))
}

fn bson_to_json(bson: &Bson) -> Value {
    match bson {
        Bson::Double(v) => Value::from(*v),
        Bson::String(v) => Value::from(v.as_str()),
        Bson::Array(arr) => Value::Array(arr.iter().map(bson_to_json).collect()),
        Bson::Document(d) => {
            let map: serde_json::Map<String, Value> = d
                .iter()
                .map(|(k, v)| (k.clone(), bson_to_json(v)))
                .collect();
            Value::Object(map)
        }
        Bson::Boolean(v) => Value::from(*v),
        Bson::Null => Value::Null,
        Bson::Int32(v) => Value::from(*v),
        Bson::Int64(v) => Value::from(*v),
        Bson::ObjectId(oid) => serde_json::json!({"$oid": oid.to_string()}),
        Bson::DateTime(dt) => {
            serde_json::json!({"$date": {"$numberLong": dt.timestamp_millis().to_string()}})
        }
        Bson::Decimal128(d) => serde_json::json!({"$numberDecimal": d.to_string()}),
        Bson::Binary(b) => {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&b.bytes);
            let sub_type = format!("{:02X}", u8::from(b.subtype));
            serde_json::json!({"$binary": {"base64": encoded, "subType": sub_type}})
        }
        Bson::RegularExpression(re) => {
            serde_json::json!({"$regularExpression": {"pattern": re.pattern, "options": re.options}})
        }
        Bson::Timestamp(ts) => serde_json::json!({"$timestamp": {"t": ts.time, "i": ts.increment}}),
        Bson::JavaScriptCode(code) => serde_json::json!({"$code": code}),
        Bson::JavaScriptCodeWithScope(code_scope) => {
            serde_json::json!({"$code": code_scope.code, "$scope": code_scope.scope})
        }
        Bson::Symbol(sym) => serde_json::json!({"$symbol": sym}),
        Bson::MaxKey => serde_json::json!({"$maxKey": 1}),
        Bson::MinKey => serde_json::json!({"$minKey": 1}),
        Bson::Undefined => serde_json::json!({"$undefined": true}),
        Bson::DbPointer(db_pointer) => serde_json::to_value(db_pointer).unwrap(),
    }
}

fn doc_to_json(d: Document) -> Value {
    let map: serde_json::Map<String, Value> =
        d.into_iter().map(|(k, v)| (k, bson_to_json(&v))).collect();
    Value::Object(map)
}

fn json_to_bson_doc(val: Value) -> Result<Document, String> {
    mongodb::bson::to_document(&val)
        .map_err(|e| format!("Failed to convert to BSON document: {}", e))
}

// Convert JS-style object literals (single quotes, unquoted keys, ObjectId(), new Date()) to valid JSON.
fn js_to_json(s: &str) -> String {
    let s = s.trim();
    let mut out = String::with_capacity(s.len() + 32);
    let chars: Vec<char> = s.chars().collect();
    let len = chars.len();
    let mut i = 0;
    let mut in_string = false;
    let mut string_char = '"';

    while i < len {
        let ch = chars[i];

        if in_string {
            if ch == '\\' && i + 1 < len {
                out.push(ch);
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if ch == string_char {
                in_string = false;
                out.push('"');
                i += 1;
                continue;
            }
            if ch == '"' && string_char == '\'' {
                out.push('\\');
                out.push('"');
                i += 1;
                continue;
            }
            out.push(ch);
            i += 1;
            continue;
        }

        // Skip line comments
        if ch == '/' && i + 1 < len && chars[i + 1] == '/' {
            while i < len && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if ch == '"' || ch == '\'' {
            in_string = true;
            string_char = ch;
            out.push('"');
            i += 1;
            continue;
        }

        // Quote unquoted object keys
        if (ch.is_alphabetic() || ch == '_' || ch == '$') && !in_string {
            let start = i;
            while i < len && (chars[i].is_alphanumeric() || chars[i] == '_' || chars[i] == '$') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let mut j = i;
            while j < len && chars[j] == ' ' {
                j += 1;
            }
            if j < len && chars[j] == ':' {
                out.push('"');
                out.push_str(&word);
                out.push('"');
            } else {
                match word.as_str() {
                    "true" | "false" | "null" => out.push_str(&word),
                    "undefined" => out.push_str("null"),
                    // Skip the `new` keyword and let the next word (e.g. `Date`) be processed normally
                    "new" => {}
                    _ => {
                        if j < len && chars[j] == '(' {
                            let mut depth = 0i32;
                            let mut k = j;
                            while k < len {
                                match chars[k] {
                                    '(' => depth += 1,
                                    ')' => {
                                        depth -= 1;
                                        if depth == 0 {
                                            k += 1;
                                            break;
                                        }
                                    }
                                    _ => {}
                                }
                                k += 1;
                            }
                            let inner: String = chars[j + 1..k.saturating_sub(1)].iter().collect();
                            let inner = inner.trim().trim_matches('"').trim_matches('\'');
                            // Emit Extended JSON for known BSON types so the driver decodes them correctly
                            match word.as_str() {
                                "ObjectId" => {
                                    out.push_str("{\"$oid\":\"");
                                    out.push_str(inner);
                                    out.push_str("\"}");
                                }
                                "ISODate" | "Date" => {
                                    out.push_str("{\"$date\":\"");
                                    out.push_str(inner);
                                    out.push_str("\"}");
                                }
                                "NumberLong" | "Long" => {
                                    out.push_str("{\"$numberLong\":\"");
                                    out.push_str(inner);
                                    out.push_str("\"}");
                                }
                                "NumberDecimal" | "Decimal128" => {
                                    out.push_str("{\"$numberDecimal\":\"");
                                    out.push_str(inner);
                                    out.push_str("\"}");
                                }
                                _ => {
                                    if inner.is_empty() {
                                        out.push_str("null");
                                    } else {
                                        out.push('"');
                                        out.push_str(inner);
                                        out.push('"');
                                    }
                                }
                            }
                            i = k;
                        } else {
                            out.push_str(&word);
                        }
                    }
                }
            }
            continue;
        }

        out.push(ch);
        i += 1;
    }

    out
}

fn parse_json_arg(s: &str) -> Result<Value, String> {
    let s = s.trim();
    if s.is_empty() {
        return Ok(Value::Object(serde_json::Map::new()));
    }
    serde_json::from_str(s)
        .or_else(|_| serde_json::from_str(&js_to_json(s)))
        .map_err(|e| {
            format!(
                "Failed to parse argument '{}': {}",
                &s[..s.len().min(80)],
                e
            )
        })
}

fn split_top_level_args(s: &str) -> Vec<String> {
    let s = s.trim();
    if s.is_empty() {
        return vec![];
    }
    let mut args: Vec<String> = vec![];
    let mut depth = 0i32;
    let mut start = 0usize;
    let mut in_string = false;
    let mut string_char = '"';
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            if ch == '\\' {
                i += 2;
                continue;
            }
            if ch == string_char {
                in_string = false;
            }
            i += 1;
            continue;
        }
        match ch {
            '"' | '\'' => {
                in_string = true;
                string_char = ch;
            }
            '{' | '[' | '(' => depth += 1,
            '}' | ']' | ')' => depth -= 1,
            ',' if depth == 0 => {
                let raw: String = chars[start..i].iter().collect();
                args.push(raw.trim().to_string());
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    let last: String = chars[start..].iter().collect();
    let last = last.trim().to_string();
    if !last.is_empty() {
        args.push(last);
    }
    args
}

// Given a string starting with '(', extract the inner content and return (inner, rest_after_close_paren).
fn extract_balanced(s: &str) -> Result<(String, &str), String> {
    let chars: Vec<char> = s.chars().collect();
    if chars.is_empty() || chars[0] != '(' {
        return Err(format!("Expected '(' but got: {}", &s[..s.len().min(20)]));
    }
    let mut depth = 0i32;
    let mut in_string = false;
    let mut string_char = '"';
    let mut i = 0;
    let mut byte_pos = 0usize;

    for ch in &chars {
        if in_string {
            if *ch == '\\' {
                i += 1;
                byte_pos += ch.len_utf8();
                continue;
            }
            if *ch == string_char {
                in_string = false;
            }
            i += 1;
            byte_pos += ch.len_utf8();
            continue;
        }
        match ch {
            '"' | '\'' => {
                in_string = true;
                string_char = *ch;
            }
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    let inner: String = chars[1..i].iter().collect();
                    byte_pos += ch.len_utf8();
                    return Ok((inner, &s[byte_pos..]));
                }
            }
            _ => {}
        }
        i += 1;
        byte_pos += ch.len_utf8();
    }
    Err("Unmatched '(' in statement".to_string())
}

fn parse_chain(s: &str) -> Result<(Option<i64>, Option<u64>, Option<Document>), String> {
    let mut limit: Option<i64> = None;
    let mut skip: Option<u64> = None;
    let mut sort_doc: Option<Document> = None;
    let mut s = s.trim();

    while s.starts_with('.') {
        s = &s[1..];
        let paren_pos = match s.find('(') {
            Some(p) => p,
            None => break,
        };
        let method = s[..paren_pos].trim();
        let (arg_str, rest) = extract_balanced(&s[paren_pos..])?;
        match method {
            "limit" => {
                limit = arg_str.trim().parse::<i64>().ok();
            }
            "skip" => {
                skip = arg_str.trim().parse::<u64>().ok();
            }
            "sort" => {
                if let Ok(val) = parse_json_arg(&arg_str) {
                    sort_doc = json_to_bson_doc(val).ok();
                }
            }
            _ => {}
        }
        s = rest.trim();
    }

    Ok((limit, skip, sort_doc))
}

struct ParsedStatement {
    collection: String,
    method: String,
    args: Vec<String>,
    chain_limit: Option<i64>,
    chain_skip: Option<u64>,
    chain_sort: Option<Document>,
}

fn parse_statement(code: &str) -> Result<ParsedStatement, String> {
    let code = code.trim().trim_end_matches(';').trim();

    if !code.starts_with("db") {
        return Err(format!(
            "Statement must start with 'db': {}",
            &code[..code.len().min(60)]
        ));
    }

    let after_db = &code[2..];

    let (collection, rest) = if after_db.starts_with('[') {
        let end = after_db
            .find(']')
            .ok_or("Unmatched '[' in collection accessor")?;
        let name = after_db[1..end]
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .to_string();
        (name, &after_db[end + 1..])
    } else if after_db.starts_with(".getCollection(") {
        let start = ".getCollection(".len();
        let end = after_db[start..]
            .find(')')
            .map(|i| i + start)
            .ok_or("Unmatched '(' in getCollection")?;
        let name = after_db[start..end]
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .to_string();
        (name, &after_db[end + 1..])
    } else if after_db.starts_with('.') {
        let rest = &after_db[1..];
        let dot_pos = rest
            .find('.')
            .ok_or(format!("Missing method on collection: {}", code))?;
        (rest[..dot_pos].to_string(), &rest[dot_pos..])
    } else {
        return Err(format!(
            "Cannot parse collection from: {}",
            &code[..code.len().min(60)]
        ));
    };

    if !rest.starts_with('.') {
        return Err(format!(
            "Expected '.' before method name, got: {}",
            &rest[..rest.len().min(20)]
        ));
    }
    let rest = &rest[1..];

    let paren_pos = rest.find('(').ok_or(format!(
        "Missing '(' for method call: {}",
        &rest[..rest.len().min(30)]
    ))?;
    let method = rest[..paren_pos].trim().to_string();

    let (main_args_str, chain_str) = extract_balanced(&rest[paren_pos..])?;
    let args = split_top_level_args(&main_args_str);
    let (chain_limit, chain_skip, chain_sort) = parse_chain(chain_str)?;

    Ok(ParsedStatement {
        collection,
        method,
        args,
        chain_limit,
        chain_skip,
        chain_sort,
    })
}

fn split_statements(code: &str) -> Vec<String> {
    let mut statements: Vec<String> = vec![];
    let mut depth = 0i32;
    let mut in_string = false;
    let mut string_char = '"';
    let mut stmt_start: Option<usize> = None;
    let chars: Vec<char> = code.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            if ch == '\\' {
                i += 2;
                continue;
            }
            if ch == string_char {
                in_string = false;
            }
            i += 1;
            continue;
        }
        match ch {
            '"' | '\'' | '`' => {
                in_string = true;
                string_char = ch;
                if stmt_start.is_none() {
                    stmt_start = Some(i);
                }
            }
            '{' | '[' | '(' => {
                depth += 1;
                if stmt_start.is_none() {
                    stmt_start = Some(i);
                }
            }
            '}' | ']' | ')' => {
                if depth > 0 {
                    depth -= 1;
                }
            }
            '\n' | ';' if depth == 0 => {
                if let Some(start) = stmt_start {
                    let stmt: String = chars[start..i].iter().collect();
                    let stmt = stmt.trim().to_string();
                    if stmt.starts_with("db") {
                        statements.push(stmt);
                    }
                    stmt_start = None;
                }
            }
            ' ' | '\t' | '\r' if stmt_start.is_none() => {}
            _ => {
                if stmt_start.is_none() {
                    stmt_start = Some(i);
                }
            }
        }
        i += 1;
    }

    if let Some(start) = stmt_start {
        let stmt: String = chars[start..].iter().collect();
        let stmt = stmt.trim().trim_end_matches(';').trim().to_string();
        if stmt.starts_with("db") {
            statements.push(stmt);
        }
    }

    if statements.is_empty() {
        let single = code.trim().trim_end_matches(';').trim().to_string();
        if !single.is_empty() {
            statements.push(single);
        }
    }

    statements
}

/// Convert a Bson ID value to a clean string for JSON output.
/// ObjectId's Display impl returns `ObjectId("...")`, which is ugly in JSON.
/// This returns just the 24-char hex string for ObjectId, and the Display
/// value for other Bson types.
fn bson_id_to_string(id: &Bson) -> String {
    id.as_object_id()
        .map(|oid| oid.to_hex())
        .unwrap_or_else(|| id.to_string())
}

async fn execute_statement(
    client: &Client,
    db_name: &str,
    stmt: ParsedStatement,
) -> Result<Value, String> {
    let db = client.database(db_name);
    let coll = db.collection::<Document>(&stmt.collection);

    match stmt.method.as_str() {
        "find" => {
            let filter = if stmt.args.is_empty() || stmt.args[0].is_empty() {
                doc! {}
            } else {
                parse_json_arg(&stmt.args[0]).and_then(json_to_bson_doc)?
            };
            let mut opts = mongodb::options::FindOptions::default();
            if let Some(proj_raw) = stmt.args.get(1) {
                if !proj_raw.is_empty() {
                    if let Ok(proj) = parse_json_arg(proj_raw).and_then(json_to_bson_doc) {
                        opts.projection = Some(proj);
                    }
                }
            }
            let cap = stmt.chain_limit.unwrap_or(100).min(1000);
            // Fetch one past the cap so the panel can tell "exactly this many
            // matches" apart from "results were truncated at the limit".
            opts.limit = Some(cap + 1);
            opts.skip = stmt.chain_skip;
            opts.sort = stmt.chain_sort;
            let is_unfiltered = filter == doc! {};
            let mut cursor = coll.find(filter).with_options(opts).await.map_err(|e| e.to_string())?;
            let mut docs: Vec<Value> = vec![];
            while let Some(d) = cursor.try_next().await.map_err(|e| e.to_string())? {
                docs.push(doc_to_json(d));
            }
            if docs.len() <= cap as usize {
                return Ok(Value::Array(docs));
            }
            docs.pop();
            // Unfiltered finds piggyback the server's estimated total so the
            // panel can show "X of Y"; filtered finds only flag the truncation
            // (an exact count would need a full scan of the filter).
            let total = if is_unfiltered {
                coll.estimated_document_count().await.ok().map(|c| serde_json::json!(c))
            } else {
                None
            };
            Ok(serde_json::json!({ "documents": docs, "truncated": true, "total": total }))
        }
        "findOne" => {
            let filter = if stmt.args.is_empty() || stmt.args[0].is_empty() {
                doc! {}
            } else {
                parse_json_arg(&stmt.args[0]).and_then(json_to_bson_doc)?
            };
            let result = coll.find_one(filter).await.map_err(|e| e.to_string())?;
            Ok(result.map(doc_to_json).unwrap_or(Value::Null))
        }
        "countDocuments" => {
            let filter = if stmt.args.is_empty() || stmt.args[0].is_empty() {
                doc! {}
            } else {
                parse_json_arg(&stmt.args[0]).and_then(json_to_bson_doc)?
            };
            let count = coll.count_documents(filter).await.map_err(|e| e.to_string())?;
            Ok(Value::from(count))
        }
        "estimatedDocumentCount" => {
            let count = coll.estimated_document_count().await.map_err(|e| e.to_string())?;
            Ok(Value::from(count))
        }
        "insertOne" => {
            let doc_raw = stmt.args.first().ok_or("insertOne requires a document argument")?;
            let d = parse_json_arg(doc_raw).and_then(json_to_bson_doc)?;
            let result = coll.insert_one(d).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "acknowledged": true, "insertedId": bson_id_to_string(&result.inserted_id) }))
        }
        "insertMany" => {
            let docs_raw = stmt.args.first().ok_or("insertMany requires a documents array")?;
            let docs_val = parse_json_arg(docs_raw)?;
            let docs_arr = docs_val.as_array().ok_or("insertMany argument must be an array")?;
            let docs: Vec<Document> = docs_arr.iter().map(|v| json_to_bson_doc(v.clone())).collect::<Result<Vec<_>, _>>()?;
            let result = coll.insert_many(docs).await.map_err(|e| e.to_string())?;
            let ids: Vec<Value> = result.inserted_ids.values().map(|id| Value::from(bson_id_to_string(id))).collect();
            Ok(serde_json::json!({ "acknowledged": true, "insertedCount": ids.len(), "insertedIds": ids }))
        }
        "updateOne" => {
            let filter = parse_json_arg(stmt.args.first().ok_or("updateOne requires filter")?).and_then(json_to_bson_doc)?;
            let update = parse_json_arg(stmt.args.get(1).ok_or("updateOne requires update document")?).and_then(json_to_bson_doc)?;
            let result = coll.update_one(filter, update).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "acknowledged": true, "matchedCount": result.matched_count, "modifiedCount": result.modified_count, "upsertedId": result.upserted_id.as_ref().map(bson_id_to_string) }))
        }
        "updateMany" => {
            let filter = parse_json_arg(stmt.args.first().ok_or("updateMany requires filter")?).and_then(json_to_bson_doc)?;
            let update = parse_json_arg(stmt.args.get(1).ok_or("updateMany requires update document")?).and_then(json_to_bson_doc)?;
            let result = coll.update_many(filter, update).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "acknowledged": true, "matchedCount": result.matched_count, "modifiedCount": result.modified_count }))
        }
        "replaceOne" => {
            let filter = parse_json_arg(stmt.args.first().ok_or("replaceOne requires filter")?).and_then(json_to_bson_doc)?;
            let replacement = parse_json_arg(stmt.args.get(1).ok_or("replaceOne requires replacement")?).and_then(json_to_bson_doc)?;
            let result = coll.replace_one(filter, replacement).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "acknowledged": true, "matchedCount": result.matched_count, "modifiedCount": result.modified_count, "upsertedId": result.upserted_id.as_ref().map(bson_id_to_string) }))
        }
        "deleteOne" => {
            let filter = parse_json_arg(stmt.args.first().ok_or("deleteOne requires a filter")?).and_then(json_to_bson_doc)?;
            let result = coll.delete_one(filter).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "acknowledged": true, "deletedCount": result.deleted_count }))
        }
        "deleteMany" => {
            let filter = parse_json_arg(stmt.args.first().ok_or("deleteMany requires a filter")?).and_then(json_to_bson_doc)?;
            let result = coll.delete_many(filter).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "acknowledged": true, "deletedCount": result.deleted_count }))
        }
        "aggregate" => {
            let pipeline_raw = stmt.args.first().ok_or("aggregate requires a pipeline array")?;
            let pipeline_val = parse_json_arg(pipeline_raw)?;
            let stages = pipeline_val.as_array().ok_or("aggregate pipeline must be an array")?;
            let pipeline: Vec<Document> = stages.iter().map(|v| json_to_bson_doc(v.clone())).collect::<Result<Vec<_>, _>>()?;
            let mut cursor = coll.aggregate(pipeline).await.map_err(|e| e.to_string())?;
            let mut docs: Vec<Value> = vec![];
            while let Some(d) = cursor.try_next().await.map_err(|e| e.to_string())? {
                docs.push(doc_to_json(d));
            }
            Ok(Value::Array(docs))
        }
        "distinct" => {
            let field = stmt.args.first().ok_or("distinct requires a field name")?
                .trim().trim_matches('"').trim_matches('\'').to_string();
            let filter = stmt.args.get(1)
                .and_then(|r| parse_json_arg(r).and_then(json_to_bson_doc).ok())
                .unwrap_or(doc! {});
            let result = coll.distinct(&field, filter).await.map_err(|e| e.to_string())?;
            Ok(Value::Array(result.iter().map(bson_to_json).collect()))
        }
        "createIndex" => {
            use mongodb::IndexModel;
            let keys = parse_json_arg(stmt.args.first().ok_or("createIndex requires keys document")?).and_then(json_to_bson_doc)?;
            let index = IndexModel::builder().keys(keys).build();
            let result = coll.create_index(index).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "ok": 1, "name": result.index_name }))
        }
        "dropIndex" => {
            let name = stmt.args.first().ok_or("dropIndex requires an index name")?
                .trim().trim_matches('"').trim_matches('\'').to_string();
            coll.drop_index(&name).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "ok": 1 }))
        }
        "drop" => {
            coll.drop().await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "ok": 1 }))
        }
        "bulkWrite" => {
            use mongodb::options::{
                DeleteManyModel, DeleteOneModel, InsertOneModel, ReplaceOneModel,
                UpdateManyModel, UpdateOneModel, WriteModel,
            };
            use mongodb::Namespace;

            let ops_raw = stmt.args.first().ok_or("bulkWrite requires an operations array")?;
            let ops_val = parse_json_arg(ops_raw)?;
            let ops_arr = ops_val.as_array().ok_or("bulkWrite argument must be an array")?;
            let ns = Namespace::new(db_name, &stmt.collection);

            let mut models: Vec<WriteModel> = Vec::with_capacity(ops_arr.len());
            for op in ops_arr {
                let obj = op.as_object().ok_or("each bulkWrite operation must be an object")?;
                if let Some(args) = obj.get("insertOne") {
                    let doc = json_to_bson_doc(args.get("document").ok_or("insertOne requires 'document'")?.clone())?;
                    models.push(WriteModel::InsertOne(
                        InsertOneModel::builder().namespace(ns.clone()).document(doc).build(),
                    ));
                } else if let Some(args) = obj.get("updateOne") {
                    let filter = json_to_bson_doc(args.get("filter").ok_or("updateOne requires 'filter'")?.clone())?;
                    let update_doc = json_to_bson_doc(args.get("update").ok_or("updateOne requires 'update'")?.clone())?;
                    let update = mongodb::options::UpdateModifications::Document(update_doc);
                    let upsert = args.get("upsert").and_then(|v| v.as_bool());
                    let model = match upsert {
                        Some(u) => UpdateOneModel::builder().namespace(ns.clone()).filter(filter).update(update).upsert(u).build(),
                        None => UpdateOneModel::builder().namespace(ns.clone()).filter(filter).update(update).build(),
                    };
                    models.push(WriteModel::UpdateOne(model));
                } else if let Some(args) = obj.get("updateMany") {
                    let filter = json_to_bson_doc(args.get("filter").ok_or("updateMany requires 'filter'")?.clone())?;
                    let update_doc = json_to_bson_doc(args.get("update").ok_or("updateMany requires 'update'")?.clone())?;
                    let update = mongodb::options::UpdateModifications::Document(update_doc);
                    let upsert = args.get("upsert").and_then(|v| v.as_bool());
                    let model = match upsert {
                        Some(u) => UpdateManyModel::builder().namespace(ns.clone()).filter(filter).update(update).upsert(u).build(),
                        None => UpdateManyModel::builder().namespace(ns.clone()).filter(filter).update(update).build(),
                    };
                    models.push(WriteModel::UpdateMany(model));
                } else if let Some(args) = obj.get("replaceOne") {
                    let filter = json_to_bson_doc(args.get("filter").ok_or("replaceOne requires 'filter'")?.clone())?;
                    let replacement = json_to_bson_doc(args.get("replacement").ok_or("replaceOne requires 'replacement'")?.clone())?;
                    let upsert = args.get("upsert").and_then(|v| v.as_bool());
                    let model = match upsert {
                        Some(u) => ReplaceOneModel::builder().namespace(ns.clone()).filter(filter).replacement(replacement).upsert(u).build(),
                        None => ReplaceOneModel::builder().namespace(ns.clone()).filter(filter).replacement(replacement).build(),
                    };
                    models.push(WriteModel::ReplaceOne(model));
                } else if let Some(args) = obj.get("deleteOne") {
                    let filter = json_to_bson_doc(args.get("filter").ok_or("deleteOne requires 'filter'")?.clone())?;
                    models.push(WriteModel::DeleteOne(
                        DeleteOneModel::builder().namespace(ns.clone()).filter(filter).build(),
                    ));
                } else if let Some(args) = obj.get("deleteMany") {
                    let filter = json_to_bson_doc(args.get("filter").ok_or("deleteMany requires 'filter'")?.clone())?;
                    models.push(WriteModel::DeleteMany(
                        DeleteManyModel::builder().namespace(ns.clone()).filter(filter).build(),
                    ));
                } else {
                    return Err(format!("Unknown bulkWrite operation: {:?}", obj.keys().collect::<Vec<_>>()));
                }
            }

            let result = client.bulk_write(models).await.map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "acknowledged": true,
                "insertedCount": result.inserted_count,
                "matchedCount": result.matched_count,
                "modifiedCount": result.modified_count,
                "deletedCount": result.deleted_count,
                "upsertedCount": result.upserted_count,
            }))
        }
        other => Err(format!(
            "Unsupported method '{}'. Supported: find, findOne, countDocuments, estimatedDocumentCount, insertOne, insertMany, updateOne, updateMany, replaceOne, deleteOne, deleteMany, aggregate, distinct, createIndex, dropIndex, drop, bulkWrite",
            other
        )),
    }
}

fn saved_target(
    saved: &Value,
    requested: MongoConnectionConfig,
    revision: Option<&str>,
    route: Option<Value>,
) -> Result<(MongoConnectionConfig, Option<Value>), String> {
    crate::common::safety::verify_revision(saved, revision)?;
    let mut config: MongoConnectionConfig =
        serde_json::from_value(saved.clone()).map_err(|_| "Invalid saved MongoDB configuration")?;
    let tunnel = saved.get("sshTunnel").filter(|t| !t.is_null()).cloned();
    if saved["type"] != "MONGODB"
        || remote_target(&config) != remote_target(&requested)
        || (route.as_ref().is_some_and(|r| r["enabled"] == true) && route != tunnel)
    {
        return Err("MongoDB target changed. Reopen the connection.".into());
    }
    config.database = requested.database;
    Ok((config, tunnel))
}

#[tauri::command]
pub async fn mongo_execute_query<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    connection_id: String,
    revision: Option<String>,
    config: MongoConnectionConfig,
    code: String,
    ssh_tunnel: Option<serde_json::Value>,
) -> Result<crate::common::response::ApiResponse<serde_json::Value>, String> {
    use crate::common::response::ApiResponse;
    use crate::common::ssh_bridge::resolve_ssh_tunnel;

    let saved =
        crate::common::connection_resolver::ConnectionResolver::resolve(&app, &connection_id)?;
    let (config, ssh_tunnel) = saved_target(&saved, config, revision.as_deref(), ssh_tunnel)?;
    let statements = split_statements(&code)
        .iter()
        .map(|s| parse_statement(s))
        .collect::<Result<Vec<_>, _>>()?;
    let read = !statements.is_empty()
        && statements.iter().all(|s| match s.method.as_str() {
            "find" | "findOne" | "countDocuments" | "estimatedDocumentCount" | "distinct" => true,
            "aggregate" => s
                .args
                .first()
                .and_then(|arg| parse_json_arg(arg).ok())
                .is_some_and(|v| crate::common::safety::pipeline_read(&v)),
            _ => false,
        });
    let checked_target = crate::common::safety::guard(
        &app,
        &saved,
        "Editor",
        "MongoDB",
        &serde_json::json!({"database":config.database,"statement":code}),
        read,
    )
    .await?;
    let ssh_tunnel = crate::common::ssh_bridge::effective_ssh_tunnel(&app, ssh_tunnel);
    let (remote_host, remote_port) = remote_target(&config);
    let endpoint =
        resolve_ssh_tunnel(&app, ssh_tunnel.as_ref(), &remote_host, remote_port, false).await?;
    let tp = endpoint
        .local_port
        .filter(|_| endpoint.socks5_port.is_none());
    checked_target.ensure_current(&app)?;
    let client = match build_client_tunneled(&config, tp, endpoint.socks5_port).await {
        Ok(c) => c,
        Err(e) => {
            return Ok(ApiResponse::err(500, e));
        }
    };

    let db_name = config
        .database
        .clone()
        .unwrap_or_else(|| "test".to_string());

    if statements.is_empty() {
        return Ok(ApiResponse::err(400, "No valid statements found"));
    }

    let mut last_result: Value = Value::Null;
    for stmt in statements {
        checked_target.ensure_current(&app)?;
        match execute_statement(&client, &db_name, stmt).await {
            Ok(result) => last_result = result,
            Err(e) => return Ok(ApiResponse::err(400, e)),
        }
    }

    Ok(ApiResponse::ok(last_result))
}

async fn build_client_tunneled(
    config: &MongoConnectionConfig,
    tunnel_port: Option<u16>,
    socks5_port: Option<u16>,
) -> Result<Client, String> {
    // Socks5 mode keeps the real host:port in the URI (the driver tunnels
    // through the local SOCKS5 proxy), so certificate validation stays on.
    let uri = if socks5_port.is_some() {
        build_uri_tunneled(config, None)?
    } else {
        build_uri_tunneled(config, tunnel_port)?
    };
    let mut client_options = ClientOptions::parse(&uri)
        .await
        .map_err(|e| format!("Failed to parse connection options: {}", e))?;
    if socks5_port.is_some() {
        apply_socks5_proxy(&mut client_options, socks5_port);
    }
    Client::with_options(client_options).map_err(|e| format!("Failed to create client: {}", e))
}

#[tauri::command]
pub async fn mongo_export_documents<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    connection_id: String,
    revision: Option<String>,
    config: MongoConnectionConfig,
    collection: String,
    filter: Option<String>,
    batch_size: Option<i64>,
    skip: Option<u64>,
    sort: Option<String>,
    ssh_tunnel: Option<serde_json::Value>,
) -> Result<crate::common::response::ApiResponse<serde_json::Value>, String> {
    use crate::common::response::ApiResponse;
    use crate::common::ssh_bridge::resolve_ssh_tunnel;

    crate::entitlement::ensure_local_ultimate(
        &app.state::<crate::entitlement::EntitlementState>(),
        "Import/Export",
    )?;

    let saved =
        crate::common::connection_resolver::ConnectionResolver::resolve(&app, &connection_id)?;
    let (config, ssh_tunnel) = saved_target(&saved, config, revision.as_deref(), ssh_tunnel)?;
    let ssh_tunnel = crate::common::ssh_bridge::effective_ssh_tunnel(&app, ssh_tunnel);
    let (remote_host, remote_port) = remote_target(&config);
    let endpoint =
        resolve_ssh_tunnel(&app, ssh_tunnel.as_ref(), &remote_host, remote_port, false).await?;
    crate::common::safety::CheckedTarget::new(&saved, Value::Null).ensure_current(&app)?;
    let result = {
        let client = build_client_tunneled(
            &config,
            endpoint
                .local_port
                .filter(|_| endpoint.socks5_port.is_none()),
            endpoint.socks5_port,
        )
        .await;
        let client = match client {
            Ok(c) => c,
            Err(e) => {
                return Ok(ApiResponse::err(500, e));
            }
        };
        let db_name = config.database.unwrap_or_else(|| "test".to_string());
        let db = client.database(&db_name);
        let coll = db.collection::<Document>(&collection);

        let do_export = async {
            let filter_doc = match filter {
                Some(ref f) if !f.trim().is_empty() => {
                    parse_json_arg(f).and_then(json_to_bson_doc)?
                }
                _ => doc! {},
            };

            let batch = batch_size.unwrap_or(1000).min(10000) as u64;
            let skip_val = skip.unwrap_or(0);

            let total = coll
                .count_documents(filter_doc.clone())
                .await
                .map_err(|e| e.to_string())? as i64;

            let mut opts = mongodb::options::FindOptions::default();
            opts.limit = Some(batch as i64);
            opts.skip = Some(skip_val);

            if let Some(ref sort_str) = sort {
                if !sort_str.trim().is_empty() {
                    if let Ok(sort_doc) = parse_json_arg(sort_str).and_then(json_to_bson_doc) {
                        opts.sort = Some(sort_doc);
                    }
                }
            }

            let mut cursor = coll
                .find(filter_doc)
                .with_options(opts)
                .await
                .map_err(|e| e.to_string())?;

            let mut docs: Vec<Value> = vec![];
            while let Some(d) = cursor.try_next().await.map_err(|e| e.to_string())? {
                docs.push(doc_to_json(d));
            }

            let has_more = skip_val + batch < total as u64;
            let data = serde_json::json!({
                "documents": docs,
                "total": total,
                "has_more": has_more,
            });
            Ok::<ApiResponse<serde_json::Value>, String>(ApiResponse::ok(data))
        };
        do_export.await
    };

    match result {
        Ok(response) => Ok(response),
        Err(e) => Ok(ApiResponse::err(500, e)),
    }
}

#[tauri::command]
pub async fn mongo_import_documents<R: tauri::Runtime>(
    import_batch: Option<crate::common::imports::ImportBatch>,
    app: tauri::AppHandle<R>,
    connection_id: String,
    revision: Option<String>,
    config: MongoConnectionConfig,
    collection: String,
    documents: Vec<String>,
    upsert: Option<bool>,
    ssh_tunnel: Option<serde_json::Value>,
) -> Result<crate::common::response::ApiResponse<serde_json::Value>, String> {
    use crate::common::response::ApiResponse;
    use crate::common::ssh_bridge::resolve_ssh_tunnel;

    crate::entitlement::ensure_local_ultimate(
        &app.state::<crate::entitlement::EntitlementState>(),
        "Import/Export",
    )?;

    let saved =
        crate::common::connection_resolver::ConnectionResolver::resolve(&app, &connection_id)?;
    let (config, ssh_tunnel) = saved_target(&saved, config, revision.as_deref(), ssh_tunnel)?;
    let checked_target = if let Some(batch) = import_batch {
        batch.mongo(
            &saved,
            config.database.as_deref().unwrap_or("test"),
            &collection,
            upsert.unwrap_or(false),
            documents.len(),
        )?
    } else {
        let proposal = serde_json::json!({
            "database":config.database,
            "collection":collection,
            "count":documents.len(),
            "upsert":upsert,
            "documents":documents
        });
        crate::common::safety::guard(&app, &saved, "Import", "MongoDB import", &proposal, false)
            .await?
    };
    let ssh_tunnel = crate::common::ssh_bridge::effective_ssh_tunnel(&app, ssh_tunnel);
    let (remote_host, remote_port) = remote_target(&config);
    let endpoint =
        resolve_ssh_tunnel(&app, ssh_tunnel.as_ref(), &remote_host, remote_port, false).await?;
    checked_target.ensure_current(&app)?;
    let client = match build_client_tunneled(
        &config,
        endpoint
            .local_port
            .filter(|_| endpoint.socks5_port.is_none()),
        endpoint.socks5_port,
    )
    .await
    {
        Ok(c) => c,
        Err(e) => {
            return Ok(ApiResponse::err(500, e));
        }
    };
    let db_name = config.database.unwrap_or_else(|| "test".to_string());
    let db = client.database(&db_name);
    let coll = db.collection::<Document>(&collection);

    let upsert_mode = upsert.unwrap_or(false);
    let mut inserted = 0i64;
    let mut updated = 0i64;
    let mut skipped = 0i64;
    let mut errors: Vec<String> = vec![];

    if upsert_mode {
        for (idx, doc_str) in documents.iter().enumerate() {
            let bson_doc = match parse_json_arg(doc_str).and_then(json_to_bson_doc) {
                Ok(d) => d,
                Err(e) => {
                    skipped += 1;
                    errors.push(format!("Doc {}: {}", idx, e));
                    continue;
                }
            };

            let id = bson_doc.get_object_id("_id").ok().map(|id| id.clone());
            if let Some(oid) = id {
                let filter = doc! { "_id": oid };
                let update = doc! { "$set": &bson_doc };
                let opts = mongodb::options::UpdateOptions::builder()
                    .upsert(true)
                    .build();
                match coll.update_one(filter, update).with_options(opts).await {
                    Ok(result) => {
                        if result.upserted_id.is_some() {
                            inserted += 1;
                        } else {
                            updated += 1;
                        }
                    }
                    Err(e) => {
                        skipped += 1;
                        errors.push(format!("Doc {}: {}", idx, e));
                    }
                }
            } else {
                match coll.insert_one(bson_doc).await {
                    Ok(_) => {
                        inserted += 1;
                    }
                    Err(e) => {
                        skipped += 1;
                        errors.push(format!("Doc {}: {}", idx, e));
                    }
                }
            }
        }
    } else {
        let mut docs_vec: Vec<Document> = Vec::new();
        for (idx, doc_str) in documents.iter().enumerate() {
            match parse_json_arg(doc_str).and_then(json_to_bson_doc) {
                Ok(bson_doc) => {
                    docs_vec.push(bson_doc);
                }
                Err(e) => {
                    skipped += 1;
                    errors.push(format!("Doc {}: {}", idx, e));
                }
            }
        }

        if !docs_vec.is_empty() {
            match coll.insert_many(docs_vec).await {
                Ok(result) => {
                    inserted = result.inserted_ids.len() as i64;
                }
                Err(e) => {
                    return Ok(ApiResponse::err(500, format!("Bulk insert failed: {}", e)));
                }
            }
        }
    }

    let data = serde_json::json!({
        "inserted": inserted,
        "updated": updated,
        "skipped": skipped,
        "errors": if errors.is_empty() { serde_json::Value::Null } else { serde_json::json!(errors) },
    });
    Ok(ApiResponse::ok(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn export_and_import_share_the_saved_mongo_target_and_revision() {
        use serde_json::json;
        use tauri_plugin_store::StoreExt;
        let app = crate::common::test_app();
        let handle = || app.handle().clone();
        let saved = json!({"id":1,"type":"MONGODB","revision":"v1","host":"localhost","port":27017,
            "auth":{"kind":"none"},"database":"source","readOnly":true});
        handle()
            .store(".store.dat")
            .unwrap()
            .set("connections", json!([saved]));
        let mut request = saved.clone();
        request["database"] = json!("selected");
        request["tls"] = json!(false);
        request["auth"] = json!({"kind":"scram","username":"draft","password":"ignored"});
        let config = || serde_json::from_value::<MongoConnectionConfig>(request.clone()).unwrap();
        let (actual, route) = saved_target(&saved, config(), Some("v1"), None).unwrap();
        assert!(matches!(actual.auth, MongoAuth::None));
        assert_eq!(actual.database.as_deref(), Some("selected"));
        assert!(actual.tls.is_none() && route.is_none());
        assert!(saved_target(&saved, config(), Some("v1"), Some(json!({"enabled":true}))).is_err());
        for rev in [None, Some("old".into())] {
            assert!(mongo_export_documents(
                handle(),
                "1".into(),
                rev,
                config(),
                "orders".into(),
                None,
                None,
                None,
                None,
                None
            )
            .await
            .is_err());
        }
        let mut moved = config();
        moved.port += 1;
        assert!(mongo_export_documents(
            handle(),
            "1".into(),
            Some("v1".into()),
            moved,
            "orders".into(),
            None,
            None,
            None,
            None,
            None
        )
        .await
        .is_err());
        let error = mongo_import_documents(
            None,
            handle(),
            "1".into(),
            Some("v1".into()),
            config(),
            "orders".into(),
            vec!["{}".into()],
            Some(false),
            None,
        )
        .await
        .err()
        .unwrap();
        assert!(error.contains("READ_ONLY"));
        for code in [
            "db.orders.find({}); db.orders.deleteMany({})",
            r#"db.orders.aggregate([{"$out":"other"}])"#,
        ] {
            let error = mongo_execute_query(
                handle(),
                "1".into(),
                Some("v1".into()),
                config(),
                code.into(),
                None,
            )
            .await
            .err()
            .unwrap();
            assert!(error.contains("READ_ONLY"), "{error}");
        }
    }

    fn uri_config(uri: &str) -> MongoConnectionConfig {
        MongoConnectionConfig {
            host: "mongo.example.com".to_string(),
            port: 27017,
            auth: MongoAuth::Uri {
                uri: uri.to_string(),
            },
            database: None,
            tls: None,
            tunnel_port: None,
        }
    }

    #[test]
    fn uri_auth_keeps_the_original_uri_without_ssh() {
        let uri = "mongodb://user:pass@mongo.example.com:27018/app?tls=true";
        assert_eq!(build_uri_tunneled(&uri_config(uri), None).unwrap(), uri);
    }

    #[test]
    fn uri_auth_replaces_only_the_endpoint_when_ssh_is_enabled() {
        let uri = "mongodb://user:pass@mongo.example.com:27018/app?tls=true";
        assert_eq!(
            build_uri_tunneled(&uri_config(uri), Some(51234)).unwrap(),
            "mongodb://user:pass@127.0.0.1:51234/app?tls=true"
        );
    }

    #[test]
    fn uri_auth_rejects_srv_uris_when_ssh_is_enabled() {
        let error = build_uri_tunneled(
            &uri_config("mongodb+srv://cluster.mongodb.net/app"),
            Some(51234),
        )
        .unwrap_err();
        assert_eq!(
            error,
            "SSH tunneling supports only single-host mongodb:// connection URIs."
        );
    }

    #[test]
    fn uri_auth_rejects_multiple_hosts_when_ssh_is_enabled() {
        let error = build_uri_tunneled(
            &uri_config("mongodb://mongo-1.example.com,mongo-2.example.com/app"),
            Some(51234),
        )
        .unwrap_err();
        assert_eq!(
            error,
            "SSH tunneling supports only single-host mongodb:// connection URIs."
        );
    }

    fn tls_config(tls: Option<bool>) -> MongoConnectionConfig {
        MongoConnectionConfig {
            host: "mongo.example.com".to_string(),
            port: 27017,
            auth: MongoAuth::None,
            database: None,
            tls,
            tunnel_port: None,
        }
    }

    async fn parse_tunneled(tls: Option<bool>, tunnel_port: Option<u16>) -> ClientOptions {
        let uri = build_uri_tunneled(&tls_config(tls), tunnel_port).unwrap();
        ClientOptions::parse(&uri).await.unwrap()
    }

    #[tokio::test]
    async fn local_tunnel_does_not_disable_tls_validation() {
        let options = parse_tunneled(Some(true), Some(51234)).await;
        let Some(mongodb::options::Tls::Enabled(opts)) = options.tls else {
            panic!("expected TLS enabled");
        };
        assert_ne!(opts.allow_invalid_certificates, Some(true));
    }

    /// S2: direct (non-tunnel) TLS connection must keep full validation.
    #[tokio::test]
    async fn direct_tls_no_skip() {
        let options = parse_tunneled(Some(true), None).await;
        match options.tls.unwrap() {
            mongodb::options::Tls::Enabled(opts) => {
                assert_ne!(
                    opts.allow_invalid_certificates,
                    Some(true),
                    "direct TLS must keep certificate validation"
                );
            }
            _ => panic!("expected TLS enabled"),
        }
    }

    /// S3: tunnel without TLS → no skip path is entered.
    #[tokio::test]
    async fn tunnel_tls_disabled_no_skip() {
        let options = parse_tunneled(Some(false), Some(51234)).await;
        assert!(
            !matches!(options.tls, Some(mongodb::options::Tls::Enabled(_))),
            "TLS disabled: no skip should be applied"
        );
    }

    /// S5: Socks5 mode wires the local SOCKS5 proxy, forces direct
    /// connection, and skips NO certificate validation.
    #[tokio::test]
    async fn socks5_mode_wires_proxy_no_tls_skip() {
        let uri = build_uri_tunneled(&tls_config(Some(true)), None).unwrap();
        let mut options = ClientOptions::parse(&uri).await.unwrap();
        apply_socks5_proxy(&mut options, Some(51234));

        let proxy = options.socks5_proxy.expect("socks5_proxy must be set");
        assert_eq!(proxy.host, "127.0.0.1");
        assert_eq!(proxy.port, Some(51234));
        assert_eq!(options.direct_connection, Some(true));
        match options.tls.unwrap() {
            mongodb::options::Tls::Enabled(opts) => {
                assert_ne!(
                    opts.allow_invalid_certificates,
                    Some(true),
                    "Socks5 mode must NOT skip certificate validation"
                );
            }
            _ => panic!("expected TLS enabled"),
        }
    }

    /// S5b: URI-mode SOCKS5 — the original mongodb:// URI host is preserved.
    #[tokio::test]
    async fn socks5_mode_keeps_real_host_in_uri() {
        let config = uri_config("mongodb://user:pass@mongo.example.com:27018/app?tls=true");
        let uri = build_uri_tunneled(&config, None).unwrap();
        assert!(
            uri.contains("mongo.example.com:27018"),
            "Socks5 URI must keep the real host, got: {}",
            uri
        );
    }

    #[test]
    fn remote_target_extracts_host_and_port_from_single_host_uri() {
        let mut config = uri_config("mongodb://user:pass@mongo.internal:27018/app?tls=true");
        config.host = String::new();
        config.port = 0;
        assert_eq!(
            remote_target(&config),
            ("mongo.internal".to_string(), 27018)
        );

        let default_port = uri_config("mongodb://mongo.internal/app");
        assert_eq!(
            remote_target(&default_port),
            ("mongo.internal".to_string(), 27017)
        );

        let multi = uri_config("mongodb://a.internal:27017,b.internal:27017/app");
        assert_eq!(remote_target(&multi), (multi.host.clone(), multi.port));

        let non_uri = tls_config(Some(true));
        assert_eq!(
            remote_target(&non_uri),
            ("mongo.example.com".to_string(), 27017)
        );
    }
}
