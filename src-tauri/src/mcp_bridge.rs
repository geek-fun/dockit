use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::ai_permissions::{
    load_permission_policy, read_permission_config, AiPolicy, PolicyAction, AI_POLICY_LOCK,
};
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use data_studio_agent::capabilities::registry;
use data_studio_agent::capabilities::types::{Capability, RiskLevel, SourceKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::net::Ipv4Addr;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_store::StoreExt;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

// ---------------------------------------------------------------------------
// Managed state (Tauri)
// ---------------------------------------------------------------------------

// Mirrors `data_studio_agent::mcp_bridge_auth`; swap to direct re-use once the crate tag ships.
const DISCOVERY_FILE_NAME: &str = "mcp-discovery.json";
const LEGACY_TOKEN_FILE_NAME: &str = "mcp-token";
const LEGACY_PORT_FILE_NAME: &str = "mcp-port";
const UNAUTHORIZED_MESSAGE: &str =
    "Unauthorized: missing or invalid MCP bridge token. Update @geek-fun/data-studio-mcp and restart your MCP client.";

#[derive(Deserialize, Serialize)]
struct BridgeDiscovery {
    port: u16,
    token: String,
}

fn generate_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn is_valid_token_format(token: &str) -> bool {
    token.len() == 64
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn constant_time_eq(expected: &str, candidate: &str) -> bool {
    let expected = expected.as_bytes();
    let candidate = candidate.as_bytes();
    let mut diff = expected.len() ^ candidate.len();
    for (idx, &byte) in expected.iter().enumerate() {
        let other = candidate.get(idx).copied().unwrap_or(0);
        diff |= usize::from(byte ^ other);
    }
    diff == 0
}

fn is_valid_loopback_host(hosts: &[&str], bound_port: u16) -> bool {
    let [host] = hosts else {
        return false;
    };
    let ipv4 = format!("127.0.0.1:{bound_port}");
    let localhost = format!("localhost:{bound_port}");
    *host == ipv4 || host.eq_ignore_ascii_case(&localhost)
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
}

fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn lock_discovery(dir: &Path) -> io::Result<File> {
    // Keep the lock file in place so all writers lock the same file across replacements.
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let lock = options.open(dir.join(".mcp-discovery.lock"))?;
    lock.lock()?;
    Ok(lock)
}

fn write_discovery_file(app_data_dir: &Path, port: u16, token: &str) -> Result<(), String> {
    if port == 0 || !is_valid_token_format(token) {
        return Err("Failed to write discovery file: invalid port or token".into());
    }
    let contents = serde_json::to_vec(&BridgeDiscovery {
        port,
        token: token.to_owned(),
    })
    .map_err(|e| format!("Failed to serialize discovery record: {e}"))?;
    ensure_private_dir(app_data_dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    let _lock =
        lock_discovery(app_data_dir).map_err(|e| format!("Failed to lock discovery file: {e}"))?;
    let temp = app_data_dir.join(format!(".{DISCOVERY_FILE_NAME}-{}", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&temp)?;
        file.write_all(&contents)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temp, app_data_dir.join(DISCOVERY_FILE_NAME))
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Failed to write discovery file: {e}"));
    }
    // Remove pre-upgrade split files under the lock so shutdown never exposes stale leftovers.
    let _ = std::fs::remove_file(app_data_dir.join(LEGACY_PORT_FILE_NAME));
    let _ = std::fs::remove_file(app_data_dir.join(LEGACY_TOKEN_FILE_NAME));
    Ok(())
}

fn read_discovery_file(app_data_dir: &Path) -> io::Result<BridgeDiscovery> {
    let contents = std::fs::read(app_data_dir.join(DISCOVERY_FILE_NAME))?;
    let discovery: BridgeDiscovery = serde_json::from_slice(&contents)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if discovery.port == 0 || !is_valid_token_format(&discovery.token) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid MCP bridge port or token format",
        ));
    }
    Ok(discovery)
}

fn clear_discovery_file(app_data_dir: &Path, port: u16, token: &str) {
    let Ok(_lock) = lock_discovery(app_data_dir) else {
        return;
    };
    let Ok(saved) = read_discovery_file(app_data_dir) else {
        return;
    };
    if saved.port == port && constant_time_eq(token, &saved.token) {
        let _ = std::fs::remove_file(app_data_dir.join(DISCOVERY_FILE_NAME));
    }
}

fn remove_legacy_discovery_files(app_data_dir: &Path) {
    let _ = std::fs::remove_file(app_data_dir.join(LEGACY_PORT_FILE_NAME));
    let _ = std::fs::remove_file(app_data_dir.join(LEGACY_TOKEN_FILE_NAME));
}

pub struct McpServerHandle {
    pub shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    pub server_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    active_discovery: Mutex<Option<(PathBuf, u16, String)>>,
}

impl McpServerHandle {
    pub fn new() -> Self {
        Self {
            shutdown_tx: Mutex::new(None),
            server_task: Mutex::new(None),
            active_discovery: Mutex::new(None),
        }
    }
}

pub(crate) fn cleanup_on_exit<R: Runtime>(handle: &AppHandle<R>) {
    if let Some(server_handle) = handle.try_state::<McpServerHandle>() {
        if let Some(sender) = server_handle.shutdown_tx.lock().unwrap().take() {
            let _ = sender.send(());
        }
        if let Some((dir, port, token)) = server_handle.active_discovery.lock().unwrap().take() {
            clear_discovery_file(&dir, port, &token);
        }
    }
}

// ---------------------------------------------------------------------------
// Session registry — tray visibility into Data Studio MCP server traffic
// ---------------------------------------------------------------------------

/// data-studio-mcp polls every ~10s, so three missed polls drop a session.
const SESSION_TTL: Duration = Duration::from_secs(30);
/// Upper bound so a misbehaving client cannot grow the map without limit.
const MAX_SESSIONS: usize = 50;
const SESSION_HEADER: &str = "x-data-studio-session";
const CLIENT_HEADER: &str = "x-data-studio-client";

#[derive(Debug, Clone)]
pub struct SessionEntry {
    pub client: Option<String>,
    pub version: Option<String>,
    pub last_seen: Instant,
}

#[derive(Default)]
pub struct McpSessionRegistry {
    sessions: Mutex<HashMap<String, SessionEntry>>,
    anonymous_last_seen: Mutex<Option<Instant>>,
}

/// Why the bridge is not running, when the reason is a gate rather than the
/// user turning `auto_start` off (which shows as a plain "Stopped").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeStopReason {
    SubscriptionRequired,
}

#[derive(Default)]
pub struct BridgeStopStatus {
    pub reason: Mutex<Option<BridgeStopReason>>,
}

impl McpSessionRegistry {
    fn prune(sessions: &mut HashMap<String, SessionEntry>) {
        sessions.retain(|_, entry| entry.last_seen.elapsed() < SESSION_TTL);
    }

    /// Record a request from the Data Studio MCP server. Requests without the
    /// identity headers (older npm releases) still count, as anonymous traffic.
    pub fn note_activity(
        &self,
        session_id: Option<String>,
        client: Option<String>,
        version: Option<String>,
    ) {
        let now = Instant::now();
        match session_id {
            Some(id) if !id.is_empty() => {
                let mut sessions = self.sessions.lock().unwrap();
                Self::prune(&mut sessions);
                if sessions.len() >= MAX_SESSIONS && !sessions.contains_key(&id) {
                    return;
                }
                sessions.insert(
                    id,
                    SessionEntry {
                        client,
                        version,
                        last_seen: now,
                    },
                );
            }
            _ => {
                *self.anonymous_last_seen.lock().unwrap() = Some(now);
            }
        }
    }

    /// Sessions seen within the TTL, ordered by last activity.
    pub fn live_sessions(&self) -> Vec<SessionEntry> {
        let mut sessions = self.sessions.lock().unwrap();
        Self::prune(&mut sessions);
        let mut entries: Vec<SessionEntry> = sessions.values().cloned().collect();
        entries.sort_by_key(|entry| entry.last_seen);
        entries
    }

    /// Seconds since the last header-less request, when within the TTL.
    pub fn anonymous_age_secs(&self) -> Option<u64> {
        let last = *self.anonymous_last_seen.lock().unwrap();
        last.map(|seen| seen.elapsed().as_secs())
            .filter(|age| *age < SESSION_TTL.as_secs())
    }
}

/// Strip control characters and cap the length for tray rendering — the
/// header comes from an external process.
fn sanitize_label(raw: &str, max: usize) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(max)
        .collect()
}

/// `data-studio-mcp/0.1.12 (ZCode)` → `(version, client)`.
fn parse_client_header(raw: &str) -> (Option<String>, Option<String>) {
    let cleaned = sanitize_label(raw, 96);
    let mut parts = cleaned.splitn(2, ' ');
    let product = parts.next().unwrap_or_default();
    let version = product
        .split_once('/')
        .map(|(_, v)| sanitize_label(v, 24))
        .filter(|v| !v.is_empty());
    let client = parts
        .next()
        .map(str::trim)
        .and_then(|rest| rest.strip_prefix('('))
        .and_then(|rest| rest.strip_suffix(')'))
        .map(|name| sanitize_label(name, 48))
        .filter(|name| !name.is_empty());
    (version, client)
}

fn note_bridge_traffic<R: Runtime>(handle: &AppHandle<R>, headers: &HeaderMap) {
    let session_id = headers
        .get(SESSION_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(|value| sanitize_label(value, 64))
        .filter(|value| !value.is_empty());
    let (version, client) = headers
        .get(CLIENT_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(parse_client_header)
        .unwrap_or((None, None));
    if let Some(registry) = handle.try_state::<McpSessionRegistry>() {
        registry.note_activity(session_id, client, version);
    }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpConfig {
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default = "default_auto_start")]
    pub auto_start: bool,
    #[serde(default)]
    pub policy: AiPolicy,
}

fn default_auto_start() -> bool {
    true
}

impl McpConfig {
    pub fn load(app_data_dir: &Path) -> Self {
        let path = app_data_dir.join("mcp-config.json");
        match std::fs::read_to_string(&path) {
            Ok(s) => match serde_json::from_str(&s) {
                Ok(cfg) => cfg,
                Err(e) => {
                    log::warn!(
                        "Failed to parse mcp-config.json (corrupt?): {}. Using defaults.",
                        e
                    );
                    McpConfig::default()
                }
            },
            Err(_) => McpConfig::default(),
        }
    }

    pub fn save(&self, app_data_dir: &Path) -> Result<(), String> {
        let path = app_data_dir.join("mcp-config.json");
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        let temporary = app_data_dir.join(format!("mcp-config-{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&temporary, &json)
            .map_err(|e| format!("Failed to write MCP config: {e}"))?;
        std::fs::rename(&temporary, &path).map_err(|e| {
            let _ = std::fs::remove_file(&temporary);
            format!("Failed to save MCP config: {e}")
        })
    }
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            port: None,
            auto_start: true,
            policy: AiPolicy::default(),
        }
    }
}

// ---------------------------------------------------------------------------
// Request / response types
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct InvokeRequest {
    name: String,
    args: Value,
    connection_id: Option<String>,
}

#[derive(Serialize)]
pub struct InvokeResponse {
    status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

impl InvokeResponse {
    fn ok(data: Value) -> Self {
        Self {
            status: 200,
            data: Some(data),
            message: None,
        }
    }

    fn error(status: u16, message: String) -> Self {
        Self {
            status,
            data: None,
            message: Some(message),
        }
    }
}

// ---------------------------------------------------------------------------
// Axum application state
// ---------------------------------------------------------------------------

struct BridgeState<R: Runtime> {
    handle: AppHandle<R>,
    app_name: &'static str,
    port: u16,
    token: String,
}

fn with_no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn guard_local_request<R: Runtime>(
    State(state): State<Arc<BridgeState<R>>>,
    req: Request,
    next: Next,
) -> Response {
    let hosts: Option<Vec<&str>> = req
        .headers()
        .get_all(header::HOST)
        .iter()
        .map(|value| value.to_str().ok())
        .collect();
    let valid_host = hosts
        .as_deref()
        .is_some_and(|list| is_valid_loopback_host(list, state.port));
    if req.headers().contains_key(header::ORIGIN) || !valid_host {
        return with_no_store(
            (
                StatusCode::FORBIDDEN,
                Json(InvokeResponse::error(
                    403,
                    "Forbidden: invalid Host or browser Origin header".into(),
                )),
            )
                .into_response(),
        );
    }
    with_no_store(next.run(req).await)
}

async fn require_bearer_auth<R: Runtime>(
    State(state): State<Arc<BridgeState<R>>>,
    req: Request,
    next: Next,
) -> Response {
    let authorized = extract_bearer_token(req.headers())
        .is_some_and(|candidate| constant_time_eq(&state.token, candidate));
    if !authorized {
        return with_no_store(
            (
                StatusCode::UNAUTHORIZED,
                Json(InvokeResponse::error(401, UNAUTHORIZED_MESSAGE.into())),
            )
                .into_response(),
        );
    }
    next.run(req).await
}

fn build_router<R: Runtime>(state: Arc<BridgeState<R>>) -> axum::Router {
    let protected = axum::Router::new()
        .route("/tools", post(handle_tools::<R>))
        .route("/invoke", post(handle_invoke::<R>))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_bearer_auth::<R>,
        ));

    axum::Router::new()
        .merge(protected)
        .route("/health", get(handle_health::<R>))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            guard_local_request::<R>,
        ))
        .with_state(state)
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

fn tools_payload(policy: &AiPolicy) -> Value {
    let reg = registry::registry();
    let caps = reg.agent_tools();
    let notice = policy.policy_notice();

    let tools: Vec<Value> = caps
        .iter()
        .filter(|cap| policy.advertises(cap))
        .map(|cap| {
            // Neon-style policy notice: tells the client (LLM) which
            // capabilities are gated and how to lift the gate, without
            // exposing the gated tools themselves.
            let description = match &notice {
                Some(n) => format!("{}\n\n{}", cap.description, n),
                None => cap.description.to_string(),
            };
            json!({
                "name": cap.name,
                "description": description,
                "inputSchema": cap.input_schema,
                "metadata": to_metadata(cap),
            })
        })
        .collect();

    json!({
        "tools": tools,
    })
}

fn entitlement_denied_for(session_confirmed: bool, local_entitled: bool) -> bool {
    !(session_confirmed && local_entitled)
}

fn entitlement_denied<R: Runtime>(state: &BridgeState<R>) -> Option<String> {
    let entitlement: tauri::State<'_, crate::entitlement::EntitlementState> = state.handle.state();
    if entitlement_denied_for(
        entitlement.session_confirmed(),
        entitlement.local_entitled(),
    ) {
        return Some("MCP Server requires an active Ultimate subscription".to_string());
    }
    None
}

async fn handle_tools<R: Runtime>(
    State(state): State<Arc<BridgeState<R>>>,
    headers: HeaderMap,
) -> Response {
    note_bridge_traffic(&state.handle, &headers);
    if let Some(reason) = entitlement_denied(&state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error_type": crate::entitlement::ENTITLEMENT_ERROR_TYPE,
                "message": reason,
            })),
        )
            .into_response();
    }
    let policy = match load_permission_policy(&state.handle) {
        Ok(policy) => policy,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"message": e})),
            )
                .into_response()
        }
    };
    let mut result = tools_payload(&policy);
    result["connections"] = list_connections(&policy);
    Json(result).into_response()
}

/// Gate a capability against the MCP permission policy.
/// /tools advertises connection-agnostically (None), so visibility reflects
/// the global mode + confirm_destructive gate, not per-connection overrides.
#[cfg(test)]
fn check_policy(
    cap: &Capability,
    policy: &AiPolicy,
    connection_id: Option<&str>,
) -> Result<(), String> {
    if policy.allows(cap.risk_level, connection_id) {
        return Ok(());
    }
    let risk = format!("{:?}", cap.risk_level).to_lowercase();
    // Actionable guidance so the agent can relay "how to enable" to the user
    let reason = policy
        .deny_reason(cap.risk_level, connection_id)
        .unwrap_or_else(|| "blocked by MCP policy".to_string());
    Err(format!(
        "Capability '{}' ({}) blocked by MCP policy: {}",
        cap.name, risk, reason
    ))
}

async fn handle_invoke<R: Runtime>(
    State(state): State<Arc<BridgeState<R>>>,
    headers: HeaderMap,
    Json(payload): Json<InvokeRequest>,
) -> Json<InvokeResponse> {
    note_bridge_traffic(&state.handle, &headers);
    if let Some(reason) = entitlement_denied(&state) {
        return Json(InvokeResponse::error(403, reason));
    }
    let policy = match load_permission_policy(&state.handle) {
        Ok(policy) => policy,
        Err(e) => return Json(InvokeResponse::error(500, e)),
    };
    Json(invoke_with_policy(&policy, payload).await)
}

// Split from handle_invoke so policy tests can run without a bridge.
async fn invoke_with_policy(policy: &AiPolicy, payload: InvokeRequest) -> InvokeResponse {
    if let (Some(envelope), Some(argument)) = (
        payload.connection_id.as_deref(),
        payload.args.get("connection_id").and_then(Value::as_str),
    ) {
        if envelope != argument {
            return InvokeResponse::error(400, "Conflicting connection identifiers".into());
        }
    }
    let payload = InvokeRequest {
        connection_id: payload.connection_id.or_else(|| {
            payload
                .args
                .get("connection_id")
                .and_then(Value::as_str)
                .map(str::to_owned)
        }),
        ..payload
    };

    let cap = match registry::registry().get(&payload.name) {
        Some(c) => c,
        None => return InvokeResponse::error(404, format!("Unknown capability: {}", payload.name)),
    };

    invoke_capability_with_policy(policy, payload, cap).await
}

async fn invoke_capability_with_policy(
    policy: &AiPolicy,
    payload: InvokeRequest,
    cap: &Capability,
) -> InvokeResponse {
    if policy.permission_defaults.is_none() {
        return InvokeResponse::error(
            500,
            "AI permissions must be migrated before tool execution".into(),
        );
    }
    match policy.authorize(cap, &payload.args, payload.connection_id.as_deref(), None) {
        // External MCP clients own per-call confirmation prompts via destructiveHint annotations;
        // delete and manage remain denied by default under the 5-action per-connection policy.
        Ok(PolicyAction::Allow | PolicyAction::Ask) => {}
        Ok(PolicyAction::Deny) => {
            return InvokeResponse::error(403, "Access denied by AI permission policy".into());
        }
        Err(msg) => {
            let status = if crate::ai_permissions::AccessDenial::decode(&msg)
                .is_some_and(|denial| matches!(denial.kind.as_str(), "permission" | "rule"))
            {
                403
            } else {
                400
            };
            return InvokeResponse::error(status, crate::ai_permissions::display_denial(&msg));
        }
    }

    // Connection resolution is handled server-side via the configured connection;
    // AppLocal capabilities are connection-unrelated and ignore connection_id.
    let config = if matches!(cap.source_kind, SourceKind::AppLocal) {
        Value::Null
    } else {
        payload
            .connection_id
            .as_ref()
            .map(|id| json!({"connectionId": id}))
            .unwrap_or(Value::Null)
    };
    match crate::ai_permissions::invoke_ai(&payload.name, &payload.args, &config, None).await {
        Ok(data) => match serde_json::from_str::<Value>(&data) {
            Ok(parsed) => InvokeResponse::ok(parsed),
            Err(_) => InvokeResponse::ok(json!({"result": data})),
        },
        Err(data_studio_agent::tool_executor::ToolExecutionError::Denied(msg)) => {
            InvokeResponse::error(403, msg)
        }
        Err(error) => InvokeResponse::error(400, error.to_string()),
    }
}

fn health_payload(app_name: &str) -> Value {
    json!({
        "status": "ok",
        "app": app_name,
    })
}

async fn handle_health<R: Runtime>(State(state): State<Arc<BridgeState<R>>>) -> Json<Value> {
    Json(health_payload(state.app_name))
}

// ---------------------------------------------------------------------------
// Bridge startup
// ---------------------------------------------------------------------------

fn get_default_port() -> u16 {
    9120
}

fn is_port_alive(port: u16) -> bool {
    let addr = std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    std::net::TcpStream::connect_timeout(
        &std::net::SocketAddr::V4(addr),
        std::time::Duration::from_millis(200),
    )
    .is_ok()
}

/// Read the actual port from the atomic discovery record (or legacy port file) with a liveness check.
/// If nothing is listening on the discovered port, cleans up the stale record and returns None.
pub(crate) fn get_actual_port(app_data_dir: &Path) -> Option<u16> {
    match read_discovery_file(app_data_dir) {
        Ok(saved) => {
            if is_port_alive(saved.port) {
                Some(saved.port)
            } else {
                clear_discovery_file(app_data_dir, saved.port, &saved.token);
                None
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let legacy_port = std::fs::read_to_string(app_data_dir.join(LEGACY_PORT_FILE_NAME))
                .ok()
                .and_then(|s| s.trim().parse::<u16>().ok())?;
            if is_port_alive(legacy_port) {
                Some(legacy_port)
            } else {
                remove_legacy_discovery_files(app_data_dir);
                None
            }
        }
        Err(_) => None,
    }
}

/// Shut down the bridge if it's running.
/// Returns the JoinHandle for the old server task, if any, so the caller can
/// await its full completion (including port file cleanup) before starting a new one.
async fn send_shutdown<R: Runtime>(handle: &AppHandle<R>) -> Option<tokio::task::JoinHandle<()>> {
    let server_handle: tauri::State<'_, McpServerHandle> = handle.state();
    let old_tx = {
        let mut tx = server_handle.shutdown_tx.lock().unwrap();
        tx.take()
    };
    if let Some(sender) = old_tx {
        let _ = sender.send(());
    }
    let mut task = server_handle.server_task.lock().unwrap();
    task.take()
}

/// The bridge only runs for a session confirmed in this app run.
pub fn sync_with_entitlement<R: Runtime + 'static>(handle: &AppHandle<R>) {
    use tauri::Manager;

    let entitled = {
        let entitlement: tauri::State<'_, crate::entitlement::EntitlementState> = handle.state();
        entitlement.session_confirmed() && entitlement.local_entitled()
    };
    if entitled {
        auto_start_if_entitled(handle);
        return;
    }
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        // Record why the bridge went away so the tray can say more than "Stopped".
        if let Some(status) = handle.try_state::<BridgeStopStatus>() {
            *status.reason.lock().unwrap() = Some(BridgeStopReason::SubscriptionRequired);
        }
        shutdown_if_running(&handle).await;
    });
}

fn auto_start_if_entitled<R: Runtime + 'static>(handle: &AppHandle<R>) {
    let Ok(app_data_dir) = handle.path().app_data_dir() else {
        return;
    };
    auto_start_from_dir(handle, app_data_dir);
}

fn auto_start_from_dir<R: Runtime + 'static>(handle: &AppHandle<R>, app_data_dir: PathBuf) {
    let config = McpConfig::load(&app_data_dir);
    if !config.auto_start {
        return;
    }
    {
        let entitlement: tauri::State<'_, crate::entitlement::EntitlementState> = handle.state();
        if !entitlement.session_confirmed() || !entitlement.local_entitled() {
            return;
        }
    }

    // Claiming the slot is what keeps concurrent triggers from double-starting.
    let shutdown_rx = {
        let server_handle: tauri::State<'_, McpServerHandle> = handle.state();
        let mut tx = server_handle.shutdown_tx.lock().unwrap();
        if tx.is_some() {
            return;
        }
        let (sender, receiver) = tokio::sync::oneshot::channel();
        *tx = Some(sender);
        receiver
    };

    let bridge_handle = handle.clone();
    let retry_handle = handle.clone();
    let preferred = config.port.unwrap_or(get_default_port());
    tauri::async_runtime::spawn(async move {
        if let Err(e) = start(bridge_handle, app_data_dir, preferred, shutdown_rx).await {
            log::error!("MCP bridge failed to start: {}", e);
            let _ = send_shutdown(&retry_handle).await;
        }
    });
}

async fn shutdown_if_running<R: Runtime>(handle: &AppHandle<R>) {
    if let Some(task) = send_shutdown(handle).await {
        let _ = task.await;
    }
}

pub async fn start<R: Runtime>(
    handle: AppHandle<R>,
    app_data_dir: PathBuf,
    preferred_port: u16,
    shutdown_rx: oneshot::Receiver<()>,
) -> Result<u16, String> {
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, preferred_port)).await {
        Ok(listener) => listener,
        Err(_) => {
            log::warn!(
                "MCP bridge port {} is in use, picking ephemeral port",
                preferred_port
            );
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .await
                .map_err(|e| format!("Failed to bind bridge: {e}"))?
        }
    };
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to resolve bridge port: {e}"))?
        .port();
    let token = generate_token();

    // Write atomic discovery record BEFORE spawning to avoid an orphaned server on write failure.
    write_discovery_file(&app_data_dir, port, &token)?;

    let state = Arc::new(BridgeState {
        handle: handle.clone(),
        app_name: "dockit",
        port,
        token: token.clone(),
    });
    let app = build_router(state);

    let data_dir = app_data_dir.clone();
    let cleanup_token = token.clone();
    let cleanup_handle = handle.clone();
    let join_handle = tokio::spawn(async move {
        log::info!("MCP bridge listening on 127.0.0.1:{port}");
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                shutdown_rx.await.ok();
                log::info!("MCP bridge shutting down");
            })
            .await
            .ok();
        clear_discovery_file(&data_dir, port, &cleanup_token);
        if let Some(mcp_handle) = cleanup_handle.try_state::<McpServerHandle>() {
            let mut active = mcp_handle.active_discovery.lock().unwrap();
            if active
                .as_ref()
                .is_some_and(|(_, active_port, active_token)| {
                    *active_port == port && constant_time_eq(active_token, &cleanup_token)
                })
            {
                *active = None;
            }
        }
    });
    {
        let mcp_handle: tauri::State<'_, McpServerHandle> = handle.state();
        *mcp_handle.server_task.lock().unwrap() = Some(join_handle);
        *mcp_handle.active_discovery.lock().unwrap() = Some((app_data_dir, port, token));
    }

    // A successful start supersedes whatever gate previously blocked the bridge.
    if let Some(status) = handle.try_state::<BridgeStopStatus>() {
        *status.reason.lock().unwrap() = None;
    }

    Ok(port)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn to_metadata(cap: &Capability) -> Value {
    json!({
        "riskLevel": advertised_risk_level(cap),
        "requiredPermission": cap.required_permission
    })
}

/// MCP clients approve a tool per call or session and cannot inspect the
/// payload, so the advertised risk must cover every action the tool can take.
fn advertised_risk_level(cap: &Capability) -> RiskLevel {
    if crate::ai_permissions::may_require_confirmation(cap) {
        RiskLevel::Destructive
    } else {
        cap.risk_level
    }
}

fn to_safe_connection_summary(connection: &Value) -> Value {
    json!({
        "id": connection.get("id"),
        "name": connection.get("name"),
        "type": connection.get("type"),
        // Credentials (password, apiKey, auth) must stay out of this whitelist.
        "prompt": connection.get("prompt").and_then(Value::as_str),
        // First discovery tool an agent should call for this connection type
        // to learn its objects before querying.
        "discover": json!(discover_tool_for(&type_str(connection))),
    })
}

pub(crate) fn connection_id_str(connection: &Value) -> Option<String> {
    match connection.get("id") {
        Some(Value::String(id)) if !id.is_empty() => Some(id.clone()),
        Some(Value::Number(id)) => Some(id.to_string()),
        _ => None,
    }
}

fn filter_visible_connections(connections: &[Value], policy: &AiPolicy) -> Vec<Value> {
    connections
        .iter()
        .filter(|connection| {
            connection_id_str(connection).is_some_and(|id| policy.is_connection_allowed(&id))
        })
        .map(to_safe_connection_summary)
        .collect()
}

fn list_connections(policy: &AiPolicy) -> Value {
    let handle = match crate::APP_HANDLE.get() {
        Some(h) => h,
        None => return json!([]),
    };
    let store = match handle.store(".store.dat") {
        Ok(s) => s,
        Err(_) => return json!([]),
    };

    let connections = store.get("connections").unwrap_or(json!([]));
    let safe_list: Vec<Value> = connections
        .as_array()
        .map(|arr| filter_visible_connections(arr, policy))
        .unwrap_or_default();

    json!(safe_list)
}

/// The NoSQL discovery entry point per connection type: list the top-level
/// objects first (indices, databases, or tables), then drill into structure.
fn discover_tool_for(conn_type: &str) -> &'static str {
    match conn_type.to_ascii_lowercase().as_str() {
        t if t.contains("elastic") || t.contains("open") || t.contains("easy") => "es__cat_indices",
        t if t.contains("mongo") => "mongo__list_databases",
        t if t.contains("dynamo") => "dynamo__list_tables",
        _ => "dockit__list_connections",
    }
}

fn type_str(c: &serde_json::Value) -> String {
    c.get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_mcp_status(app: AppHandle) -> Result<String, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?;

    let config = read_permission_config(&app_data_dir)?;
    let running_port = get_actual_port(&app_data_dir);

    let stop_reason = app.try_state::<BridgeStopStatus>().and_then(|status| {
        (*status.reason.lock().unwrap()).map(|reason| match reason {
            BridgeStopReason::SubscriptionRequired => "subscriptionRequired",
        })
    });
    let sessions: Vec<Value> = app
        .try_state::<McpSessionRegistry>()
        .map(|registry| {
            registry
                .live_sessions()
                .iter()
                .map(|entry| {
                    json!({
                        "client": entry.client,
                        "version": entry.version,
                        "lastSeenSecs": entry.last_seen.elapsed().as_secs(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let status = json!({
        "running": running_port.is_some(),
        "port": running_port,
        "configuredPort": config.port,
        "autoStart": config.auto_start,
        "stopReason": stop_reason,
        "sessions": sessions,
        "policy": serde_json::to_value(&config.policy).map_err(|e| e.to_string())?,
    });

    serde_json::to_string(&status).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_mcp_config(
    port: Option<u16>,
    auto_start: bool,
    restart: Option<bool>,
    policy: Option<AiPolicy>,
    app: AppHandle,
) -> Result<String, String> {
    let entitlement: tauri::State<'_, crate::entitlement::EntitlementState> = app.state();
    crate::entitlement::ensure_local_ultimate(&entitlement, "MCP Server")?;
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?
        .to_path_buf();
    save_mcp_config_in_dir(
        &app,
        port,
        auto_start,
        policy,
        &app_data_dir,
        restart.unwrap_or(false),
    )
    .await
}

async fn save_mcp_config_in_dir<R: Runtime>(
    app: &AppHandle<R>,
    port: Option<u16>,
    auto_start: bool,
    policy: Option<AiPolicy>,
    app_data_dir: &Path,
    restart: bool,
) -> Result<String, String> {
    let entitlement: tauri::State<'_, crate::entitlement::EntitlementState> = app.state();
    crate::entitlement::ensure_local_ultimate(&entitlement, "MCP Server")?;

    {
        let _guard = AI_POLICY_LOCK.lock().map_err(|e| e.to_string())?;
        // Load first so a None policy from older clients keeps the stored policy.
        let mut config = read_permission_config(app_data_dir)?;
        config.port = port;
        config.auto_start = auto_start;
        if let Some(p) = policy {
            config.policy = p;
        }
        config.save(app_data_dir)?;
    }

    // Always shut down the current server first and await its full exit
    // (including port file cleanup) to prevent the new server's port file
    // from being deleted by stale cleanup.
    let old_task = send_shutdown(app).await;
    if let Some(h) = old_task {
        let _ = h.await;
    }

    if auto_start || restart {
        if !entitlement.session_confirmed() {
            return Err(crate::entitlement::entitlement_required_error("MCP Server"));
        }
        let (new_shutdown_tx, new_shutdown_rx) = oneshot::channel();
        {
            let server_handle: tauri::State<'_, McpServerHandle> = app.state();
            let mut tx = server_handle.shutdown_tx.lock().unwrap();
            *tx = Some(new_shutdown_tx);
        }

        let preferred = port.unwrap_or(get_default_port());
        start(
            app.clone(),
            app_data_dir.to_path_buf(),
            preferred,
            new_shutdown_rx,
        )
        .await?;
    }

    Ok(serde_json::to_string(&json!({"status": "ok"})).map_err(|e| e.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_permissions::McpPermissionMode;
    use data_studio_agent::capabilities::types::RiskLevel;
    use std::net::TcpListener as StdTcpListener;
    use tauri::Manager;

    fn temp_data_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("dockit-mcp-test-{}-{}", std::process::id(), name));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn init_registry_for_tests() {
        // OnceLock set-once: subsequent calls are no-ops, safe to call in every test
        data_studio_agent::capabilities::registry::init_registry(&[
            crate::capabilities::es::register_all,
            crate::capabilities::mongo::register_all,
            crate::capabilities::dynamo::register_all,
            crate::capabilities::dockit::register_all,
        ]);
    }

    #[test]
    fn test_mcp_config_default() {
        let cfg = McpConfig::default();
        assert_eq!(cfg.port, None);
        assert!(cfg.auto_start);
        assert_eq!(cfg.policy, AiPolicy::default());
    }

    #[test]
    fn test_requests_are_denied_unless_a_session_and_a_plan_are_both_present() {
        assert!(!entitlement_denied_for(true, true));
        assert!(entitlement_denied_for(true, false));
        assert!(entitlement_denied_for(false, true));
        assert!(entitlement_denied_for(false, false));
    }

    #[test]
    fn test_mcp_config_save_and_load_roundtrip() {
        let dir = temp_data_dir("config-roundtrip");
        let cfg = McpConfig {
            port: Some(9333),
            auto_start: false,
            policy: AiPolicy {
                mode: McpPermissionMode::DataReadWrite,
                confirm_destructive: false,
                ..AiPolicy::default()
            },
        };
        cfg.save(&dir).unwrap();

        let loaded = McpConfig::load(&dir);
        assert_eq!(loaded.port, Some(9333));
        assert!(!loaded.auto_start);
        assert_eq!(loaded.policy, cfg.policy);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_mcp_config_load_missing_file_uses_default() {
        let dir = temp_data_dir("config-missing");
        let cfg = McpConfig::load(&dir);
        assert_eq!(cfg.port, None);
        assert!(cfg.auto_start);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_mcp_config_load_corrupt_file_uses_default() {
        let dir = temp_data_dir("config-corrupt");
        std::fs::write(dir.join("mcp-config.json"), "{ not valid json").unwrap();
        let cfg = McpConfig::load(&dir);
        assert_eq!(cfg.port, None);
        assert!(cfg.auto_start);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_invoke_response_ok_serialization() {
        let resp = InvokeResponse::ok(json!({"hits": 1}));
        let v = serde_json::to_value(&resp).unwrap();
        assert_eq!(v["status"], 200);
        assert_eq!(v["data"]["hits"], 1);
        assert!(v.get("message").is_none());
    }

    #[test]
    fn test_invoke_response_error_serialization() {
        let resp = InvokeResponse::error(403, "forbidden".into());
        let v = serde_json::to_value(&resp).unwrap();
        assert_eq!(v["status"], 403);
        assert_eq!(v["message"], "forbidden");
        assert!(v.get("data").is_none());
    }

    #[test]
    fn test_get_actual_port_no_file() {
        let dir = temp_data_dir("port-none");
        assert_eq!(get_actual_port(&dir), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_get_actual_port_stale_file_is_removed() {
        let dir = temp_data_dir("port-stale");
        // Port 1 is reserved — nothing will be listening on it
        write_discovery_file(&dir, 1, &generate_token()).unwrap();
        assert_eq!(get_actual_port(&dir), None);
        assert!(
            !dir.join(DISCOVERY_FILE_NAME).exists(),
            "stale discovery file should be cleaned up"
        );

        // Legacy split files from pre-upgrade runs are also cleaned up when stale.
        std::fs::write(dir.join(LEGACY_PORT_FILE_NAME), "1").unwrap();
        std::fs::write(dir.join(LEGACY_TOKEN_FILE_NAME), generate_token()).unwrap();
        assert_eq!(get_actual_port(&dir), None);
        assert!(!dir.join(LEGACY_PORT_FILE_NAME).exists());
        assert!(!dir.join(LEGACY_TOKEN_FILE_NAME).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_get_actual_port_live_port() {
        let dir = temp_data_dir("port-live");
        let listener = StdTcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        write_discovery_file(&dir, port, &generate_token()).unwrap();

        assert_eq!(get_actual_port(&dir), Some(port));
        assert!(dir.join(DISCOVERY_FILE_NAME).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_write_and_remove_discovery_files() {
        let dir = temp_data_dir("port-write-remove");
        let token = generate_token();
        assert!(is_valid_token_format(&token));

        std::fs::write(dir.join(LEGACY_PORT_FILE_NAME), "9120").unwrap();
        std::fs::write(dir.join(LEGACY_TOKEN_FILE_NAME), generate_token()).unwrap();

        write_discovery_file(&dir, 9120, &token).unwrap();
        assert!(!dir.join(LEGACY_PORT_FILE_NAME).exists());
        assert!(!dir.join(LEGACY_TOKEN_FILE_NAME).exists());
        let saved = read_discovery_file(&dir).unwrap();
        assert_eq!(saved.port, 9120);
        assert_eq!(saved.token, token);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            let record_mode = std::fs::metadata(dir.join(DISCOVERY_FILE_NAME))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(record_mode, 0o600);
        }

        // Cleanup from a mismatched instance must leave the active discovery record alone.
        clear_discovery_file(&dir, 9120, &generate_token());
        assert!(dir.join(DISCOVERY_FILE_NAME).exists());

        // Concurrent stale cleanup and replacement must preserve the replacement record.
        let replacement = generate_token();
        let ready = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                ready.wait();
                clear_discovery_file(&dir, 9120, &token);
            });
            ready.wait();
            write_discovery_file(&dir, 9120, &replacement).unwrap();
        });
        let after = read_discovery_file(&dir).unwrap();
        assert_eq!(after.port, 9120);
        assert_eq!(after.token, replacement);

        clear_discovery_file(&dir, 9120, &replacement);
        assert!(!dir.join(DISCOVERY_FILE_NAME).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_default_port_is_9120() {
        assert_eq!(get_default_port(), 9120);
    }

    #[test]
    fn test_to_metadata_shape() {
        init_registry_for_tests();
        let reg = registry::registry();
        let caps = reg.agent_tools();
        assert!(!caps.is_empty(), "registry should have agent tools");
        let cap = &caps[0];

        let meta = to_metadata(cap);
        assert_eq!(
            meta["riskLevel"],
            serde_json::to_value(advertised_risk_level(cap)).unwrap(),
            "riskLevel should use the lowercase serde name"
        );
        assert_eq!(meta["requiredPermission"], cap.required_permission);
    }

    struct NoopHandler;

    #[async_trait::async_trait]
    impl data_studio_agent::capabilities::types::CapabilityHandler for NoopHandler {
        async fn handle(&self, _: &Value, _: Option<&Value>) -> Result<String, String> {
            Ok(String::new())
        }
    }

    fn test_capability(
        name: &'static str,
        risk: RiskLevel,
        required_permission: &'static str,
    ) -> Capability {
        Capability {
            name,
            description: "",
            input_schema: json!({}),
            risk_level: risk,
            required_permission,
            source_kind: data_studio_agent::capabilities::types::SourceKind::Database("TEST"),
            handler: Arc::new(NoopHandler),
            tags: &["agent"],
            parallel_ok: false,
        }
    }

    #[test]
    fn test_mcp_advertises_worst_case_risk_so_clients_can_confirm() {
        assert_eq!(
            to_metadata(&test_capability(
                "es__delete_document",
                RiskLevel::Destructive,
                "delete"
            ))["riskLevel"],
            json!("destructive")
        );
        for name in [
            "es__bulk",
            "es__update_document",
            "es__reindex",
            "es__create_index",
            "es__put_mapping",
            "es__restore_snapshot",
            "mongo__bulk_write",
            "mongo__aggregate",
            "dynamo__execute_write",
            "dynamo__transact_write_items",
        ] {
            assert_eq!(
                to_metadata(&test_capability(name, RiskLevel::Elevated, "create"))["riskLevel"],
                json!("destructive"),
                "{name} can delete or manage data and must be advertised as destructive"
            );
        }
        for name in [
            "es__search",
            "es__index_document",
            "mongo__insert_one",
            "mongo__update_many",
            "dynamo__create_item",
            "dynamo__batch_write_items",
            "dockit__list_connections",
        ] {
            assert_ne!(
                to_metadata(&test_capability(name, RiskLevel::Elevated, "create"))["riskLevel"],
                json!("destructive"),
                "{name} cannot delete data or manage structure on its own"
            );
        }
    }

    #[test]
    fn test_tools_payload_contains_tools_and_metadata() {
        init_registry_for_tests();
        let v = tools_payload(&AiPolicy::default());
        let tools = v["tools"].as_array().unwrap();
        assert!(!tools.is_empty());
        for t in tools {
            assert!(t["name"].is_string());
            assert!(t["description"].is_string());
            assert!(t["inputSchema"].is_object());
            assert!(t["metadata"]["riskLevel"].is_string());
            assert!(t["metadata"]["requiredPermission"].is_string());
            let name = t["name"].as_str().unwrap();
            if registry::registry()
                .get(name)
                .is_some_and(|cap| matches!(cap.risk_level, RiskLevel::Safe))
            {
                assert_eq!(
                    t["metadata"]["riskLevel"],
                    json!("safe"),
                    "read-only tool '{name}' must stay safe"
                );
            }
        }
    }

    #[test]
    fn test_tools_payload_filters_by_policy() {
        init_registry_for_tests();
        let reg = registry::registry();
        let caps = reg.agent_tools();
        if caps.iter().all(|c| matches!(c.risk_level, RiskLevel::Safe)) {
            return;
        }

        // ReadOnly default exposes only Safe capabilities
        let v = tools_payload(&AiPolicy::default());
        let names: std::collections::HashSet<&str> = v["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        for cap in caps.iter() {
            let exposed = names.contains(cap.name);
            assert_eq!(
                exposed,
                matches!(cap.risk_level, RiskLevel::Safe | RiskLevel::Elevated),
                "capability '{}' exposure should follow the DataReadWrite default policy",
                cap.name
            );
        }

        // FullAccess exposes every capability (confirm_destructive stays on)
        let full = AiPolicy {
            mode: McpPermissionMode::FullAccess,
            ..AiPolicy::default()
        };
        let v_full = tools_payload(&full);
        assert_eq!(v_full["tools"].as_array().unwrap().len(), caps.len());
    }

    #[test]
    fn test_tools_payload_appends_policy_notice_when_gated() {
        init_registry_for_tests();
        // Default DataReadWrite gates Destructive → notice appended
        let v = tools_payload(&AiPolicy::default());
        let tools = v["tools"].as_array().unwrap();
        assert!(!tools.is_empty());
        for t in tools {
            let desc = t["description"].as_str().unwrap();
            assert!(
                desc.contains("MCP policy notice"),
                "surviving tool descriptions must carry the policy notice"
            );
            assert!(desc.contains("destructive operations"));
        }
        // FullAccess + confirm on → no gate → no notice
        let full = AiPolicy {
            mode: McpPermissionMode::FullAccess,
            ..AiPolicy::default()
        };
        let v_full = tools_payload(&full);
        for t in v_full["tools"].as_array().unwrap() {
            let desc = t["description"].as_str().unwrap();
            assert!(!desc.contains("MCP policy notice"));
        }
    }

    #[test]
    fn test_list_connections_empty_without_app_handle() {
        assert_eq!(list_connections(&AiPolicy::default()), json!([]));
    }

    #[test]
    fn test_to_safe_connection_summary_exposes_prompt_only() {
        let conn = json!({
            "id": 42,
            "name": "prod-cluster",
            "type": "ELASTICSEARCH",
            "prompt": "Orders cluster. Field meanings: ...",
            "password": "super-secret",
            "apiKey": "sk-abc",
            "auth": { "uri": "mongodb://user:pass@host" },
        });
        let summary = to_safe_connection_summary(&conn);
        assert_eq!(summary["id"], 42);
        assert_eq!(summary["name"], "prod-cluster");
        assert_eq!(summary["type"], "ELASTICSEARCH");
        assert_eq!(summary["prompt"], "Orders cluster. Field meanings: ...");
        assert!(summary.get("password").is_none());
        assert!(summary.get("apiKey").is_none());
        assert!(summary.get("auth").is_none());
    }

    #[test]
    fn test_to_safe_connection_summary_prompt_absent_yields_null() {
        let conn = json!({
            "id": 7,
            "name": "no-prompt",
            "type": "MONGODB",
            "password": "secret",
        });
        let summary = to_safe_connection_summary(&conn);
        assert_eq!(summary["prompt"], Value::Null);
        assert!(summary.get("password").is_none());
    }

    #[test]
    fn test_health_payload_shape() {
        let v = health_payload("dockit");
        assert_eq!(v, json!({"status": "ok", "app": "dockit"}));
    }

    #[test]
    fn test_check_policy_allows_safe_by_default() {
        init_registry_for_tests();
        let cap = registry::registry().get("es__search").unwrap();
        assert!(check_policy(cap, &AiPolicy::default(), None).is_ok());
    }

    #[test]
    fn test_check_policy_blocks_destructive_by_default() {
        init_registry_for_tests();
        let caps = registry::registry().agent_tools();
        let Some(destructive) = caps
            .iter()
            .find(|c| matches!(c.risk_level, RiskLevel::Destructive))
        else {
            return;
        };
        // Default mode is DataReadWrite — Destructive must be blocked
        let err = check_policy(destructive, &AiPolicy::default(), None).unwrap_err();
        assert!(err.contains("blocked by MCP policy"));
        // Error carries actionable guidance for the agent to relay
        assert!(err.contains("requires FullAccess permission mode"));
    }

    #[test]
    fn test_check_policy_full_access_allows_destructive() {
        init_registry_for_tests();
        let caps = registry::registry().agent_tools();
        let Some(destructive) = caps
            .iter()
            .find(|c| matches!(c.risk_level, RiskLevel::Destructive))
        else {
            return;
        };
        let policy = AiPolicy {
            mode: McpPermissionMode::FullAccess,
            ..AiPolicy::default()
        };
        assert!(check_policy(destructive, &policy, None).is_ok());
    }

    #[test]
    fn test_check_policy_confirm_off_blocks_destructive_even_in_full_access() {
        init_registry_for_tests();
        let caps = registry::registry().agent_tools();
        let Some(destructive) = caps
            .iter()
            .find(|c| matches!(c.risk_level, RiskLevel::Destructive))
        else {
            return;
        };
        let policy = AiPolicy {
            mode: McpPermissionMode::FullAccess,
            confirm_destructive: false,
            ..AiPolicy::default()
        };
        assert!(check_policy(destructive, &policy, None).is_err());
    }

    #[test]
    fn test_check_policy_respects_connection_read_only_override() {
        init_registry_for_tests();
        let caps = registry::registry().agent_tools();
        let Some(elevated) = caps
            .iter()
            .find(|c| matches!(c.risk_level, RiskLevel::Elevated))
        else {
            return;
        };
        let policy = AiPolicy {
            mode: McpPermissionMode::FullAccess,
            connection_overrides: std::collections::HashMap::from([(
                "prod".into(),
                crate::ai_permissions::ConnectionMcpOverride {
                    read_only: true,
                    allowed_actions: None,
                },
            )]),
            ..AiPolicy::default()
        };
        // Global mode allows Elevated, but the per-connection override blocks it
        assert!(check_policy(elevated, &policy, None).is_ok());
        assert!(check_policy(elevated, &policy, Some("prod")).is_err());
        assert!(check_policy(elevated, &policy, Some("staging")).is_ok());
    }

    #[test]
    fn test_handle_invoke_unknown_capability_returns_404() {
        init_registry_for_tests();
        let req = InvokeRequest {
            name: "definitely__not_a_real_capability".into(),
            args: json!({}),
            connection_id: None,
        };

        let rt = tokio::runtime::Runtime::new().unwrap();
        let resp = rt.block_on(invoke_with_policy(&AiPolicy::default(), req));

        assert_eq!(resp.status, 404);
        assert!(resp.message.unwrap().contains("Unknown capability"));
    }

    #[test]
    fn test_handle_invoke_rejects_destructive_before_dispatch() {
        let cap = test_capability("test__delete", RiskLevel::Destructive, "delete");
        let mut policy = AiPolicy::default();
        policy.migrate_permissions(&[]);
        let req = InvokeRequest {
            name: cap.name.into(),
            args: json!({}),
            connection_id: Some("42".into()),
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let resp = rt.block_on(invoke_capability_with_policy(&policy, req, &cap));
        assert_eq!(resp.status, 403);
        assert!(resp.message.unwrap().contains("access denied"));
    }

    #[test]
    fn test_handle_invoke_safe_capability_without_app_handle() {
        let cap = test_capability("test__read", RiskLevel::Safe, "read");
        let mut policy = AiPolicy::default();
        policy.migrate_permissions(&[]);
        let req = InvokeRequest {
            name: cap.name.into(),
            args: json!({}),
            connection_id: Some("42".into()),
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let resp = rt.block_on(invoke_capability_with_policy(&policy, req, &cap));
        assert_eq!(resp.status, 400);
        assert_eq!(resp.message.as_deref(), Some("App not initialized"));
    }

    #[test]
    fn test_invalid_tool_input_is_not_reported_as_permission_denial() {
        let cap = test_capability("es__bulk", RiskLevel::Elevated, "create");
        let mut policy = AiPolicy::default();
        policy.migrate_permissions(&[]);
        let req = InvokeRequest {
            name: cap.name.into(),
            args: json!({}),
            connection_id: Some("42".into()),
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let resp = rt.block_on(invoke_capability_with_policy(&policy, req, &cap));
        assert_eq!(resp.status, 400);
        assert_eq!(resp.message.as_deref(), Some("Missing bulk body"));
    }

    #[test]
    fn test_invoke_refuses_an_unmigrated_policy() {
        let cap = test_capability("test__read", RiskLevel::Safe, "read");
        let req = InvokeRequest {
            name: cap.name.into(),
            args: json!({}),
            connection_id: Some("42".into()),
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let resp = rt.block_on(invoke_capability_with_policy(
            &AiPolicy::default(),
            req,
            &cap,
        ));
        assert_eq!(resp.status, 500);
    }

    fn mock_app(
        state: crate::entitlement::EntitlementState,
    ) -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .manage(state)
            .manage(McpServerHandle::new())
            .manage(McpSessionRegistry::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app")
    }

    fn paid_state() -> crate::entitlement::EntitlementState {
        let state = crate::entitlement::EntitlementState::load(None);
        state.confirm_session();
        state.grant_active_plan_for_test();
        state
    }

    fn bridge_state(
        app: &tauri::App<tauri::test::MockRuntime>,
        _dir: PathBuf,
    ) -> Arc<BridgeState<tauri::test::MockRuntime>> {
        Arc::new(BridgeState {
            handle: app.handle().clone(),
            app_name: "dockit",
            port: 9120,
            token: "a".repeat(64),
        })
    }

    async fn tools_body(response: Response) -> Value {
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("tools body");
        serde_json::from_slice(&bytes).expect("tools json")
    }

    #[tokio::test]
    async fn tools_and_invoke_are_forbidden_until_a_session_and_a_plan_exist() {
        init_registry_for_tests();
        let dir = temp_data_dir("gate-denied");
        let cached = crate::entitlement::EntitlementState::load(None);
        cached.grant_active_plan_for_test();
        let app = mock_app(cached);
        let state = bridge_state(&app, dir.clone());

        let denied = handle_tools(State(state.clone()), HeaderMap::new()).await;
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        let body = tools_body(denied).await;
        assert_eq!(
            body["error_type"],
            crate::entitlement::ENTITLEMENT_ERROR_TYPE
        );

        let Json(invoked) = handle_invoke(
            State(state),
            HeaderMap::new(),
            Json(InvokeRequest {
                name: "es__search".into(),
                args: json!({}),
                connection_id: None,
            }),
        )
        .await;
        assert_eq!(invoked.status, 403);
        assert!(invoked.message.unwrap().contains("Ultimate"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn tools_and_invoke_proceed_when_the_session_and_plan_are_both_live() {
        init_registry_for_tests();
        let dir = temp_data_dir("gate-open");
        let app = mock_app(paid_state());
        let state = bridge_state(&app, dir.clone());

        let ok = handle_tools(State(state.clone()), HeaderMap::new()).await;
        assert_eq!(ok.status(), StatusCode::OK);
        let body = tools_body(ok).await;
        assert!(body["tools"]
            .as_array()
            .is_some_and(|tools| !tools.is_empty()));
        assert_eq!(body["connections"], json!([]));

        let Json(invoked) = handle_invoke(
            State(state),
            HeaderMap::new(),
            Json(InvokeRequest {
                name: "definitely__not_a_real_capability".into(),
                args: json!({}),
                connection_id: None,
            }),
        )
        .await;
        assert_eq!(invoked.status, 404);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn the_bridge_stays_down_without_a_plan_and_stops_when_the_plan_is_gone() {
        let dir = temp_data_dir("bridge-lifecycle");
        let cached = crate::entitlement::EntitlementState::load(None);
        cached.grant_active_plan_for_test();
        let cached_app = mock_app(cached);
        McpConfig {
            port: Some(1),
            auto_start: true,
            ..McpConfig::default()
        }
        .save(&dir)
        .unwrap();
        auto_start_from_dir(cached_app.handle(), dir.clone());
        assert!(cached_app
            .state::<McpServerHandle>()
            .shutdown_tx
            .lock()
            .unwrap()
            .is_none());

        let idle = McpConfig {
            auto_start: false,
            ..McpConfig::default()
        };
        idle.save(&dir).unwrap();

        let app = mock_app(paid_state());
        auto_start_from_dir(app.handle(), dir.clone());
        let slot = app.state::<McpServerHandle>();
        assert!(slot.shutdown_tx.lock().unwrap().is_none());

        let port = portpicker::pick_unused_port().expect("free port");
        McpConfig {
            port: Some(port),
            auto_start: true,
            ..McpConfig::default()
        }
        .save(&dir)
        .unwrap();
        auto_start_from_dir(app.handle(), dir.clone());
        let started = wait_for_port_file(&dir).await;
        assert!(started, "bridge should bind once the plan is live");

        auto_start_from_dir(app.handle(), dir.clone());
        assert!(dir.join(DISCOVERY_FILE_NAME).exists());

        app.state::<crate::entitlement::EntitlementState>().clear();
        sync_with_entitlement(app.handle());
        let stopped = wait_for_port_file_gone(&dir).await;
        assert!(stopped, "logout must stop the bridge");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn saving_mcp_config_refuses_to_start_without_a_confirmed_session() {
        let dir = temp_data_dir("save-config");
        let plan_only = crate::entitlement::EntitlementState::load(None);
        plan_only.grant_active_plan_for_test();
        let app = mock_app(plan_only);
        let err = save_mcp_config_in_dir(app.handle(), Some(0), true, None, &dir, false)
            .await
            .expect_err("autostart without a session");
        assert!(err.contains(crate::entitlement::ENTITLEMENT_ERROR_TYPE));
        assert!(!dir.join(DISCOVERY_FILE_NAME).exists());

        let unsigned = mock_app(crate::entitlement::EntitlementState::load(None));
        let err = save_mcp_config_in_dir(unsigned.handle(), None, false, None, &dir, false)
            .await
            .expect_err("a free plan cannot save MCP config");
        assert!(err.contains(crate::entitlement::ENTITLEMENT_ERROR_TYPE));

        let app = mock_app(paid_state());
        let ok = save_mcp_config_in_dir(app.handle(), None, false, None, &dir, false)
            .await
            .expect("a live plan can store config without starting");
        assert!(ok.contains("ok"));
        let stored = McpConfig::load(&dir);
        assert!(!stored.auto_start);

        let port = portpicker::pick_unused_port().expect("free port");
        save_mcp_config_in_dir(app.handle(), Some(port), true, None, &dir, false)
            .await
            .expect("a live plan can start the bridge");
        assert!(wait_for_port_file(&dir).await);
        shutdown_if_running(app.handle()).await;
        assert!(wait_for_port_file_gone(&dir).await);

        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn wait_for_port_file(dir: &Path) -> bool {
        for _ in 0..50 {
            if let Ok(saved) = read_discovery_file(dir) {
                let addr = std::net::SocketAddr::from(([127, 0, 0, 1], saved.port));
                if std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(50))
                    .is_ok()
                {
                    return true;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        false
    }

    async fn wait_for_port_file_gone(dir: &Path) -> bool {
        for _ in 0..50 {
            if !dir.join(DISCOVERY_FILE_NAME).exists() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        false
    }
    #[test]
    fn ai_permission_roundtrip_preserves_partial_decisions_and_service_settings() {
        use crate::ai_permissions::PermissionRules;
        let dir = std::env::temp_dir().join(format!("dockit-ai-chain-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut policy = AiPolicy {
            permission_defaults: Some(PermissionRules::explicit(true, false, false, false, false)),
            ..Default::default()
        };
        policy.connection_permissions.insert(
            "42".into(),
            PermissionRules {
                update: Some(true),
                delete: Some(false),
                ..Default::default()
            },
        );
        let config = McpConfig {
            port: Some(9432),
            auto_start: false,
            policy: policy.clone(),
        };
        config.save(&dir).unwrap();
        let loaded = read_permission_config(&dir).unwrap();
        assert_eq!(loaded.policy, policy);
        assert_eq!(loaded.port, Some(9432));
        assert!(!loaded.auto_start);
        assert_eq!(loaded.policy.effective_permissions("42").update, Some(true));
        assert_eq!(
            loaded.policy.effective_permissions("42").delete,
            Some(false)
        );
        std::fs::write(dir.join("mcp-config.json"), "invalid").unwrap();
        assert!(read_permission_config(&dir).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn safe_connection_summary_strips_credentials_and_sets_discover_tool() {
        let es = to_safe_connection_summary(&json!({
            "id": 42,
            "name": "Prod EasySearch",
            "type": "EASYSEARCH",
            "password": "secret",
            "apiKey": "tok",
            "prompt": "Read-only prod"
        }));
        assert_eq!(es["id"], 42);
        assert_eq!(es["name"], "Prod EasySearch");
        assert_eq!(es["type"], "EASYSEARCH");
        assert_eq!(es["prompt"], "Read-only prod");
        assert_eq!(es["discover"], "es__cat_indices");
        assert!(es.get("password").is_none());
        assert!(es.get("apiKey").is_none());
    }

    #[test]
    fn sanitize_label_strips_control_chars_and_caps_length() {
        assert_eq!(sanitize_label("ZCode\u{7}x", 48), "ZCodex");
        assert_eq!(sanitize_label("abcdefghij", 4), "abcd");
        assert_eq!(sanitize_label("  spaced  ", 48), "spaced");
    }

    #[test]
    fn parse_client_header_extracts_version_and_client() {
        let (version, client) = parse_client_header("data-studio-mcp/0.1.12 (ZCode)");
        assert_eq!(version.as_deref(), Some("0.1.12"));
        assert_eq!(client.as_deref(), Some("ZCode"));
    }

    #[test]
    fn parse_client_header_allows_missing_client() {
        let (version, client) = parse_client_header("data-studio-mcp/0.1.12");
        assert_eq!(version.as_deref(), Some("0.1.12"));
        assert_eq!(client, None);
    }

    #[test]
    fn parse_client_header_tolerates_garbage() {
        let (version, client) = parse_client_header("\u{1}not-a-product");
        assert_eq!(version, None);
        assert_eq!(client, None);
    }

    #[test]
    fn registry_tracks_sessions_and_anonymous_traffic() {
        let registry = McpSessionRegistry::default();
        assert!(registry.live_sessions().is_empty());
        assert_eq!(registry.anonymous_age_secs(), None);

        registry.note_activity(
            Some("session-a".to_string()),
            Some("ZCode".to_string()),
            Some("0.1.12".to_string()),
        );
        registry.note_activity(None, None, None);

        let sessions = registry.live_sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].client.as_deref(), Some("ZCode"));
        assert!(registry.anonymous_age_secs().is_some());

        // Re-activity refreshes the entry instead of duplicating it.
        registry.note_activity(
            Some("session-a".to_string()),
            Some("ZCode".to_string()),
            Some("0.1.12".to_string()),
        );
        assert_eq!(registry.live_sessions().len(), 1);
    }

    #[test]
    fn registry_caps_tracked_sessions() {
        let registry = McpSessionRegistry::default();
        for i in 0..(MAX_SESSIONS + 10) {
            registry.note_activity(Some(format!("session-{i}")), None, None);
        }
        assert_eq!(registry.live_sessions().len(), MAX_SESSIONS);
    }

    #[test]
    fn note_bridge_traffic_maps_client_and_version_fields_correctly() {
        let app = mock_app(paid_state());
        let mut headers = HeaderMap::new();
        headers.insert(SESSION_HEADER, HeaderValue::from_static("sess-1"));
        headers.insert(
            CLIENT_HEADER,
            HeaderValue::from_static("data-studio-mcp/0.1.15 (Claude Code)"),
        );
        note_bridge_traffic(app.handle(), &headers);
        let sessions = app.state::<McpSessionRegistry>().live_sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].client.as_deref(), Some("Claude Code"));
        assert_eq!(sessions[0].version.as_deref(), Some("0.1.15"));
    }

    #[test]
    fn filter_visible_connections_hides_no_access_entries() {
        use crate::ai_permissions::PermissionRules;
        let mut policy = AiPolicy {
            permission_defaults: Some(PermissionRules::explicit(true, false, false, false, false)),
            ..Default::default()
        };
        policy.connection_permissions.insert(
            "2".into(),
            PermissionRules::explicit(false, false, false, false, false),
        );
        let visible = filter_visible_connections(
            &[
                json!({"id": 1, "name": "dev-es", "type": "ELASTICSEARCH"}),
                json!({"id": 2, "name": "prod-es", "type": "ELASTICSEARCH"}),
                json!({"id": null, "name": "invalid", "type": "ELASTICSEARCH"}),
            ],
            &policy,
        );
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0]["id"], 1);
    }

    #[tokio::test]
    async fn router_enforces_host_origin_and_bearer_token() {
        init_registry_for_tests();
        let dir = temp_data_dir("router-auth");
        let app = mock_app(paid_state());
        let (tx, rx) = oneshot::channel();
        let port = start(app.handle().clone(), dir.clone(), 0, rx)
            .await
            .expect("bridge start");
        let token = read_discovery_file(&dir).expect("discovery file").token;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let base = format!("http://127.0.0.1:{port}");

        // Valid /health passes without token and omits version/port.
        let health = client.get(format!("{base}/health")).send().await.unwrap();
        assert_eq!(health.status(), StatusCode::OK);
        assert_eq!(
            health.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        assert_eq!(
            health.json::<Value>().await.unwrap(),
            json!({"status": "ok", "app": "dockit"})
        );

        // Missing or wrong bearer tokens return 401 JSON and do not populate session registry.
        for auth in [
            None,
            Some("Basic dXNlcjpwYXNz".to_string()),
            Some(format!("Bearer {}", "0".repeat(64))),
            Some("Bearer short".to_string()),
        ] {
            let mut req = client
                .post(format!("{base}/invoke"))
                .header(SESSION_HEADER, "attacker-session")
                .json(&json!({"name": "es__search", "args": {}}));
            if let Some(value) = auth {
                req = req.header(header::AUTHORIZATION, value);
            }
            let res = req.send().await.unwrap();
            assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
            let body: Value = res.json().await.unwrap();
            assert_eq!(body["status"], 401);
        }
        assert!(app.state::<McpSessionRegistry>().live_sessions().is_empty());

        // Browser Origin header is rejected with 403 even with a valid token.
        for origin in [
            format!("http://127.0.0.1:{port}"),
            "http://evil.test".to_string(),
            "null".to_string(),
        ] {
            let res = client
                .post(format!("{base}/tools"))
                .bearer_auth(&token)
                .header(header::ORIGIN, origin)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::FORBIDDEN);
        }

        // Rebound Host header is rejected on /health and /tools even with a valid token.
        for bad_host in [
            format!("a1.rebind.test:{port}"),
            format!("127.0.0.1.evil.test:{port}"),
            "127.0.0.1:9999".to_string(),
        ] {
            let health_res = client
                .get(format!("{base}/health"))
                .header(header::HOST, &bad_host)
                .send()
                .await
                .unwrap();
            assert_eq!(health_res.status(), StatusCode::FORBIDDEN);

            let tools_res = client
                .post(format!("{base}/tools"))
                .header(header::HOST, &bad_host)
                .bearer_auth(&token)
                .send()
                .await
                .unwrap();
            assert_eq!(tools_res.status(), StatusCode::FORBIDDEN);
        }

        // Case-insensitive localhost:<port> with valid token succeeds.
        let ok = client
            .post(format!("{base}/tools"))
            .header(header::HOST, format!("LOCALHOST:{port}"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);

        // Shut down and verify the discovery record is removed, and restart rotates token.
        let _ = tx.send(());
        assert!(wait_for_port_file_gone(&dir).await);
        assert!(!dir.join(DISCOVERY_FILE_NAME).exists());

        let (tx2, rx2) = oneshot::channel();
        let port2 = start(app.handle().clone(), dir.clone(), 0, rx2)
            .await
            .expect("bridge restart");
        let token2 = read_discovery_file(&dir).expect("rotated discovery").token;
        assert_ne!(token, token2);
        let stale_res = client
            .post(format!("http://127.0.0.1:{port2}/tools"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(stale_res.status(), StatusCode::UNAUTHORIZED);
        let fresh_res = client
            .post(format!("http://127.0.0.1:{port2}/tools"))
            .bearer_auth(&token2)
            .send()
            .await
            .unwrap();
        assert_eq!(fresh_res.status(), StatusCode::OK);

        let _ = tx2.send(());
        assert!(wait_for_port_file_gone(&dir).await);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn unauthenticated_request_does_not_leak_entitlement_status() {
        let dir = temp_data_dir("router-no-leak");
        let app = mock_app(crate::entitlement::EntitlementState::load(None));
        let (tx, rx) = oneshot::channel();
        let port = start(app.handle().clone(), dir.clone(), 0, rx)
            .await
            .expect("bridge start");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let res = client
            .post(format!("http://127.0.0.1:{port}/tools"))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
        let body: Value = res.json().await.unwrap();
        assert!(body.get("error_type").is_none());

        let _ = tx.send(());
        assert!(wait_for_port_file_gone(&dir).await);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
