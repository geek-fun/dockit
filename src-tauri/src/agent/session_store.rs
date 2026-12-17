use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use data_studio_agent::storage::db::AgentDb;
use data_studio_agent::traits::CancelMap;

#[derive(Default)]
pub(crate) struct SessionRunGate(pub tokio::sync::Mutex<()>);

fn ensure_session_open_inner(conn: &rusqlite::Connection, session_id: &str) -> Result<(), String> {
    let is_open: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_sessions WHERE id = ?1 AND archived_at IS NULL)",
            [session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !is_open {
        return Err("session_unavailable".into());
    }
    Ok(())
}

pub(crate) async fn ensure_session_open(db: &AgentDb, session_id: &str) -> Result<(), String> {
    let db = db.clone();
    let session_id = session_id.to_string();
    tokio::task::spawn_blocking(move || {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        ensure_session_open_inner(&conn, &session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentSession {
    pub id: String,
    pub title: String,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub sources: String,
    pub permissions_mode: String,
    pub model_id: Option<String>,
    pub pinned_at: Option<i64>,
    pub archived_at: Option<i64>,
    pub title_customized: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ConfirmationRuleRow {
    pub id: String,
    pub session_id: String,
    pub tool_name: String,
    pub action: String,
    pub created_at: i64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AttachedSourceRow {
    pub id: String,
    pub kind: String,
    pub alias: Option<String>,
    pub name: Option<String>,
    pub database_type: Option<String>,
    pub file_type: Option<String>,
    pub file_path: Option<String>,
    pub connection_id: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AgentMessage {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<AgentToolCallRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentToolCallRow {
    pub id: String,
    pub tool_name: String,
    pub arguments: String,
    pub status: String,
    pub result: Option<String>,
    pub denial: Option<serde_json::Value>,
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

const SESSION_SELECT_COLS: &str = "id, title, status, created_at, updated_at, sources, permissions_mode, model_id, pinned_at, archived_at, title_customized";
const MAX_TITLE_CHARS: usize = 120;
const MS_PER_DAY: i64 = 86_400_000;

fn row_to_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentSession> {
    Ok(AgentSession {
        id: row.get(0)?,
        title: row.get(1)?,
        status: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
        sources: row.get(5)?,
        permissions_mode: row.get(6)?,
        model_id: row.get(7)?,
        pinned_at: row.get(8)?,
        archived_at: row.get(9)?,
        title_customized: row.get::<_, i64>(10)? != 0,
    })
}

fn load_agent_sessions_inner(conn: &rusqlite::Connection) -> Result<Vec<AgentSession>, String> {
    let sql = format!(
        "SELECT {} FROM agent_sessions ORDER BY updated_at DESC",
        SESSION_SELECT_COLS
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_session)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn create_agent_session_inner(
    conn: &rusqlite::Connection,
    title: String,
    sources: Option<String>,
    permissions_mode: Option<String>,
    model_id: Option<String>,
    title_customized: Option<bool>,
) -> Result<AgentSession, String> {
    let now = now_ms();
    let customized = title_customized.unwrap_or(false);
    let session = AgentSession {
        id: new_id(),
        title,
        status: "idle".to_string(),
        created_at: now,
        updated_at: now,
        sources: sources.unwrap_or_else(|| "[]".to_string()),
        permissions_mode: permissions_mode.unwrap_or_else(|| "Ask".to_string()),
        model_id,
        pinned_at: None,
        archived_at: None,
        title_customized: customized,
    };
    conn.execute(
        "INSERT INTO agent_sessions (id, title, status, created_at, updated_at, sources, permissions_mode, model_id, pinned_at, archived_at, title_customized) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            session.id,
            session.title,
            session.status,
            session.created_at,
            session.updated_at,
            session.sources,
            session.permissions_mode,
            session.model_id,
            session.pinned_at,
            session.archived_at,
            if session.title_customized { 1i64 } else { 0i64 },
        ],
    )
    .map_err(|e| format!("Failed to create session: {}", e))?;
    Ok(session)
}

fn update_session_status_inner(
    conn: &rusqlite::Connection,
    session_id: &str,
    status: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE agent_sessions SET status = ?1 WHERE id = ?2",
        rusqlite::params![status, session_id],
    )
    .map_err(|e| format!("Failed to update status: {}", e))?;
    Ok(())
}

fn clear_agent_session_messages_inner(
    conn: &mut rusqlite::Connection,
    session_id: &str,
) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    ensure_session_open_inner(&tx, session_id)?;
    tx.execute(
        "DELETE FROM tool_result_store WHERE tool_call_id IN (SELECT id FROM agent_tool_calls WHERE session_id = ?1)",
        rusqlite::params![session_id],
    )
    .map_err(|e| format!("Failed to clear tool results: {}", e))?;
    tx.execute(
        "DELETE FROM agent_messages WHERE session_id = ?1",
        rusqlite::params![session_id],
    )
    .map_err(|e| format!("Failed to clear messages: {}", e))?;
    tx.execute(
        "UPDATE agent_sessions SET status = 'idle', title = CASE WHEN title_customized = 0 THEN '' ELSE title END WHERE id = ?1 AND archived_at IS NULL",
        [session_id],
    )
    .map_err(|e| format!("Failed to reset session status: {}", e))?;
    tx.execute(
        "UPDATE agent_sessions SET updated_at=?1 WHERE id=?2",
        rusqlite::params![now_ms(), session_id],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn rename_agent_session_inner(
    conn: &rusqlite::Connection,
    session_id: &str,
    title: &str,
    customized: bool,
) -> Result<(), String> {
    let normalized: String = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect();
    let trimmed = normalized.trim();
    if customized {
        if trimmed.is_empty() {
            return Err("Title cannot be empty".to_string());
        }
        conn.execute(
            "UPDATE agent_sessions SET title = ?1, title_customized = 1 WHERE id = ?2",
            rusqlite::params![trimmed, session_id],
        )
        .map_err(|e| format!("Failed to rename session: {}", e))?;
    } else {
        conn.execute(
            "UPDATE agent_sessions SET title = ?1 WHERE id = ?2 AND title_customized = 0",
            rusqlite::params![trimmed, session_id],
        )
        .map_err(|e| format!("Failed to set auto title: {}", e))?;
    }
    Ok(())
}

fn set_session_pinned_inner(
    conn: &rusqlite::Connection,
    session_id: &str,
    pinned: bool,
    now: i64,
) -> Result<Option<i64>, String> {
    if pinned {
        let archived_at: Option<i64> = conn
            .query_row(
                "SELECT archived_at FROM agent_sessions WHERE id = ?1",
                rusqlite::params![session_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Session not found: {}", e))?;
        if archived_at.is_some() {
            return Err("Cannot pin an archived session".to_string());
        }
        conn.execute(
            "UPDATE agent_sessions SET pinned_at = ?1 WHERE id = ?2",
            rusqlite::params![now, session_id],
        )
        .map_err(|e| format!("Failed to pin session: {}", e))?;
        Ok(Some(now))
    } else {
        conn.execute(
            "UPDATE agent_sessions SET pinned_at = NULL WHERE id = ?1",
            rusqlite::params![session_id],
        )
        .map_err(|e| format!("Failed to unpin session: {}", e))?;
        Ok(None)
    }
}

fn set_session_archived_inner(
    conn: &rusqlite::Connection,
    session_id: &str,
    archived: bool,
    now: i64,
) -> Result<Option<i64>, String> {
    if archived {
        conn.query_row(
            "UPDATE agent_sessions SET archived_at = COALESCE(archived_at, ?1), pinned_at = NULL,
                status = CASE WHEN status IN ('running', 'waiting_confirmation') THEN 'idle' ELSE status END
                WHERE id = ?2 RETURNING archived_at",
            rusqlite::params![now, session_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to archive session: {}", e))
    } else {
        conn.execute(
            "UPDATE agent_sessions SET archived_at = NULL WHERE id = ?1",
            rusqlite::params![session_id],
        )
        .map_err(|e| format!("Failed to unarchive session: {}", e))?;
        Ok(None)
    }
}

fn purge_expired_archived_sessions_inner(
    conn: &mut rusqlite::Connection,
    retention_days: u32,
    now: i64,
) -> Result<Vec<String>, String> {
    if retention_days == 0 {
        return Ok(Vec::new());
    }
    let cutoff = now.saturating_sub((retention_days as i64).saturating_mul(MS_PER_DAY));
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let ids: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT id FROM agent_sessions WHERE archived_at IS NOT NULL AND archived_at <= ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![cutoff], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        out
    };
    if !ids.is_empty() {
        tx.execute(
            "DELETE FROM agent_sessions WHERE archived_at IS NOT NULL AND archived_at <= ?1",
            rusqlite::params![cutoff],
        )
        .map_err(|e| format!("Failed to purge expired archived sessions: {}", e))?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(ids)
}

#[tauri::command]
pub async fn load_agent_sessions(db: State<'_, AgentDb>) -> Result<Vec<AgentSession>, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<AgentSession>, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        load_agent_sessions_inner(&conn)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_agent_session(
    title: String,
    sources: Option<String>,
    permissions_mode: Option<String>,
    model_id: Option<String>,
    title_customized: Option<bool>,
    db: State<'_, AgentDb>,
) -> Result<AgentSession, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<AgentSession, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        create_agent_session_inner(
            &conn,
            title,
            sources,
            permissions_mode,
            model_id,
            title_customized,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_session_status(
    session_id: String,
    status: String,
    db: State<'_, AgentDb>,
) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        update_session_status_inner(&conn, &session_id, &status)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rename_agent_session(
    session_id: String,
    title: String,
    customized: bool,
    db: State<'_, AgentDb>,
) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        rename_agent_session_inner(&conn, &session_id, &title, customized)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_session_pinned(
    session_id: String,
    pinned: bool,
    db: State<'_, AgentDb>,
) -> Result<Option<i64>, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<Option<i64>, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        set_session_pinned_inner(&conn, &session_id, pinned, now_ms())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn set_session_archived(
    session_id: String,
    archived: bool,
    db: State<'_, AgentDb>,
    run_gate: State<'_, SessionRunGate>,
    cancel_map: State<'_, CancelMap>,
) -> Result<Option<i64>, String> {
    let _admission = run_gate.0.lock().await;
    let conn_arc = db.0.clone();
    let id = session_id.clone();
    let archived_at = tokio::task::spawn_blocking(move || -> Result<Option<i64>, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        set_session_archived_inner(&conn, &id, archived, now_ms())
    })
    .await
    .map_err(|e| e.to_string())??;
    if archived {
        if let Err(error) =
            data_studio_agent::loop_runner::cancel_agent_loop(&session_id, &cancel_map)
        {
            log::error!("Failed to cancel archived conversation: {error}");
        }
    }
    Ok(archived_at)
}

#[tauri::command]
pub async fn purge_expired_archived_sessions(
    retention_days: u32,
    db: State<'_, AgentDb>,
) -> Result<Vec<String>, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<String>, String> {
        let mut conn = conn_arc.lock().map_err(|e| e.to_string())?;
        purge_expired_archived_sessions_inner(&mut conn, retention_days, now_ms())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn delete_agent_session(
    session_id: String,
    db: State<'_, AgentDb>,
    run_gate: State<'_, SessionRunGate>,
    cancel_map: State<'_, CancelMap>,
) -> Result<(), String> {
    let _admission = run_gate.0.lock().await;
    data_studio_agent::loop_runner::cancel_agent_loop(&session_id, &cancel_map)?;
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM agent_sessions WHERE id = ?1",
            rusqlite::params![session_id],
        )
        .map_err(|e| format!("Failed to delete session: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clear_agent_session_messages(
    session_id: String,
    db: State<'_, AgentDb>,
) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut conn = conn_arc.lock().map_err(|e| e.to_string())?;
        clear_agent_session_messages_inner(&mut conn, &session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn load_session_messages(
    session_id: String,
    db: State<'_, AgentDb>,
) -> Result<Vec<AgentMessage>, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        load_session_history(&conn, &session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn load_session_history(
    conn: &rusqlite::Connection,
    session_id: &str,
) -> Result<Vec<AgentMessage>, String> {
    let mut stmt = conn
        .prepare("SELECT id, session_id, role, content, created_at FROM agent_messages WHERE session_id = ?1 ORDER BY rowid ASC")
        .map_err(|e| format!("Failed to prepare: {}", e))?;

    let mut messages: Vec<AgentMessage> = stmt
        .query_map(rusqlite::params![session_id], |row| {
            Ok(AgentMessage {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                created_at: row.get(4)?,
                tool_calls: Vec::new(),
            })
        })
        .map_err(|e| format!("Failed to query: {}", e))?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;

    let results: std::collections::HashMap<String, String> = messages
        .iter()
        .filter(|message| message.role == "tool")
        .filter_map(|message| {
            let value: serde_json::Value = serde_json::from_str(&message.content).ok()?;
            Some((
                value["tool_call_id"].as_str()?.to_owned(),
                value["content"].as_str()?.to_owned(),
            ))
        })
        .collect();
    let mut stmt = conn.prepare("SELECT t.message_id, t.id, t.tool_name, t.arguments, t.status, (SELECT full_result FROM tool_result_store r WHERE r.tool_call_id=t.id ORDER BY r.rowid DESC LIMIT 1) FROM agent_tool_calls t WHERE t.session_id=?1 ORDER BY t.rowid ASC").map_err(|e| e.to_string())?;
    let calls = stmt
        .query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                AgentToolCallRow {
                    id: row.get(1)?,
                    tool_name: row.get(2)?,
                    arguments: row.get(3)?,
                    status: row.get(4)?,
                    result: row.get(5)?,
                    denial: None,
                },
            ))
        })
        .map_err(|e| e.to_string())?;
    for call in calls {
        let (message_id, mut call) = call.map_err(|e| e.to_string())?;
        call.result = if call.status == "completed" {
            call.result.or_else(|| results.get(&call.id).cloned())
        } else {
            results.get(&call.id).cloned().or(call.result)
        };
        if call.status == "failed" && call.result.as_deref() == Some("Tool call was cancelled.") {
            call.status = "interrupted".into();
        }
        if call.status == "denied" {
            let denial = crate::ai_permissions::AccessDenial::from_message(
                call.result.as_deref().unwrap_or("Access denied"),
            );
            if matches!(denial.kind.as_str(), "unavailable" | "invalid_input") {
                call.status = "failed".into();
            }
            call.result = Some(denial.message.clone());
            call.denial = Some(serde_json::to_value(denial).map_err(|e| e.to_string())?);
        }
        if let Some(message) = messages.iter_mut().find(|message| message.id == message_id) {
            message.tool_calls.push(call);
        }
    }

    Ok(messages)
}

fn export_agent_session_inner(
    conn: &rusqlite::Connection,
    session_id: &str,
) -> Result<Value, String> {
    let sql = format!(
        "SELECT {} FROM agent_sessions WHERE id = ?1",
        SESSION_SELECT_COLS
    );
    let session: AgentSession = conn
        .query_row(&sql, rusqlite::params![session_id], row_to_session)
        .map_err(|e| format!("Session not found: {}", e))?;

    let messages = load_session_history(conn, session_id)?;
    Ok(json!({"session": session, "messages": messages}))
}

fn import_agent_session_inner(
    conn: &mut rusqlite::Connection,
    data: &Value,
) -> Result<AgentSession, String> {
    let session_in = data.get("session").ok_or("Missing session")?;
    let messages_in = data
        .get("messages")
        .and_then(|m| m.as_array())
        .cloned()
        .unwrap_or_default();

    let title = session_in
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Imported")
        .to_string();
    let sources = session_in
        .get("sources")
        .and_then(|v| v.as_str())
        .unwrap_or("[]")
        .to_string();
    let permissions_mode = session_in
        .get("permissions_mode")
        .and_then(|v| v.as_str())
        .unwrap_or("Ask")
        .to_string();
    let model_id = session_in
        .get("model_id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let archived_at = session_in.get("archived_at").and_then(|v| v.as_i64());
    let pinned_at = if archived_at.is_some() {
        None
    } else {
        session_in.get("pinned_at").and_then(|v| v.as_i64())
    };
    let title_customized = session_in
        .get("title_customized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let now = now_ms();
    let new_session = AgentSession {
        id: new_id(),
        title,
        status: "idle".to_string(),
        created_at: now,
        updated_at: now,
        sources,
        permissions_mode,
        model_id,
        pinned_at,
        archived_at,
        title_customized,
    };

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO agent_sessions (id, title, status, created_at, updated_at, sources, permissions_mode, model_id, pinned_at, archived_at, title_customized) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            new_session.id,
            new_session.title,
            new_session.status,
            new_session.created_at,
            new_session.updated_at,
            new_session.sources,
            new_session.permissions_mode,
            new_session.model_id,
            new_session.pinned_at,
            new_session.archived_at,
            if new_session.title_customized { 1i64 } else { 0i64 },
        ],
    )
    .map_err(|e| format!("Failed to insert session: {}", e))?;

    for msg in &messages_in {
        let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("user");
        let content = msg.get("content").and_then(|v| v.as_str()).unwrap_or("");
        let created_at = msg
            .get("created_at")
            .and_then(|v| v.as_i64())
            .unwrap_or_else(now_ms);
        tx.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![new_id(), new_session.id, role, content, created_at],
        )
        .map_err(|e| format!("Failed to insert message: {}", e))?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(new_session)
}

fn update_session_meta_inner(
    conn: &rusqlite::Connection,
    session_id: &str,
    sources: Option<String>,
    permissions_mode: Option<String>,
    model_id: Option<String>,
) -> Result<(), String> {
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    let mut set_clauses: Vec<String> = Vec::new();

    if let Some(ref val) = sources {
        set_clauses.push(format!("sources = ?{}", params.len() + 1));
        params.push(Box::new(val.clone()));
    }
    if let Some(ref val) = permissions_mode {
        set_clauses.push(format!("permissions_mode = ?{}", params.len() + 1));
        params.push(Box::new(val.clone()));
    }
    if let Some(ref val) = model_id {
        set_clauses.push(format!("model_id = ?{}", params.len() + 1));
        params.push(Box::new(val.clone()));
    }

    if !set_clauses.is_empty() {
        params.push(Box::new(session_id.to_string()));
        let sql = format!(
            "UPDATE agent_sessions SET {} WHERE id = ?{}",
            set_clauses.join(", "),
            params.len()
        );
        conn.execute(
            &sql,
            rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
        )
        .map_err(|e| format!("Failed to update session meta: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn export_agent_session(
    session_id: String,
    db: State<'_, AgentDb>,
) -> Result<Value, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        export_agent_session_inner(&conn, &session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_agent_session(
    data: Value,
    db: State<'_, AgentDb>,
) -> Result<AgentSession, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<AgentSession, String> {
        let mut conn = conn_arc.lock().map_err(|e| e.to_string())?;
        import_agent_session_inner(&mut conn, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_session_meta(
    session_id: String,
    sources: Option<String>,
    permissions_mode: Option<String>,
    model_id: Option<String>,
    db: State<'_, AgentDb>,
) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        update_session_meta_inner(&conn, &session_id, sources, permissions_mode, model_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn load_confirmation_rules(
    session_id: String,
    db: State<'_, AgentDb>,
) -> Result<Vec<ConfirmationRuleRow>, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<ConfirmationRuleRow>, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, tool_name, action, created_at FROM confirmation_rules WHERE session_id = ?1 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![session_id], |row| {
                Ok(ConfirmationRuleRow {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    tool_name: row.get(2)?,
                    action: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_confirmation_rule(
    session_id: String,
    tool_name: String,
    action: String,
    db: State<'_, AgentDb>,
) -> Result<ConfirmationRuleRow, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<ConfirmationRuleRow, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        let row = ConfirmationRuleRow {
            id: new_id(),
            session_id,
            tool_name,
            action,
            created_at: now_ms(),
        };
        conn.execute(
            "INSERT OR REPLACE INTO confirmation_rules (id, session_id, tool_name, action, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![row.id, row.session_id, row.tool_name, row.action, row.created_at],
        )
        .map_err(|e| format!("Failed to save confirmation rule: {}", e))?;
        Ok(row)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_confirmation_rule(id: String, db: State<'_, AgentDb>) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM confirmation_rules WHERE id = ?1",
            rusqlite::params![id],
        )
        .map_err(|e| format!("Failed to delete confirmation rule: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clear_session_confirmation_rules(
    session_id: String,
    db: State<'_, AgentDb>,
) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM confirmation_rules WHERE session_id = ?1",
            rusqlite::params![session_id],
        )
        .map_err(|e| format!("Failed to clear confirmation rules: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn load_attached_sources(
    db: State<'_, AgentDb>,
) -> Result<Vec<AttachedSourceRow>, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<AttachedSourceRow>, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, alias, name, database_type, file_type, file_path, connection_id, created_at, updated_at FROM attached_sources ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AttachedSourceRow {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    alias: row.get(2)?,
                    name: row.get(3)?,
                    database_type: row.get(4)?,
                    file_type: row.get(5)?,
                    file_path: row.get(6)?,
                    connection_id: row.get(7)?,
                    created_at: row.get(8)?,
                    updated_at: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_attached_source(
    id: String,
    kind: String,
    alias: Option<String>,
    name: Option<String>,
    database_type: Option<String>,
    file_type: Option<String>,
    file_path: Option<String>,
    connection_id: Option<i64>,
    created_at: Option<i64>,
    updated_at: Option<i64>,
    db: State<'_, AgentDb>,
) -> Result<AttachedSourceRow, String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<AttachedSourceRow, String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        let now = now_ms();
        // If created_at is not provided, preserve the existing value from DB
        // (for updates) or use current time for genuinely new rows.
        let resolved_created_at = if created_at.is_none() {
            conn.query_row(
                "SELECT created_at FROM attached_sources WHERE id = ?1",
                rusqlite::params![&id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(now)
        } else {
            created_at.unwrap()
        };
        let row = AttachedSourceRow {
            id,
            kind,
            alias,
            name,
            database_type,
            file_type,
            file_path,
            connection_id,
            created_at: resolved_created_at,
            updated_at: updated_at.unwrap_or(now),
        };
        conn.execute(
            "INSERT OR REPLACE INTO attached_sources (id, kind, alias, name, database_type, file_type, file_path, connection_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![row.id, row.kind, row.alias, row.name, row.database_type, row.file_type, row.file_path, row.connection_id, row.created_at, row.updated_at],
        )
        .map_err(|e| format!("Failed to save attached source: {}", e))?;
        Ok(row)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_attached_source(id: String, db: State<'_, AgentDb>) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = conn_arc.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM attached_sources WHERE id = ?1",
            rusqlite::params![id],
        )
        .map_err(|e| format!("Failed to delete attached source: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn migrate_session_metadata(
    session_meta: String,
    confirmation_rules: String,
    attached_sources: String,
    db: State<'_, AgentDb>,
) -> Result<(), String> {
    let conn_arc = db.0.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut conn = conn_arc.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        // Parse session_meta — Record<string, {sources, permissionsMode, maxIterations, title, updatedAt, modelId}>
        let meta: Value = serde_json::from_str(&session_meta).map_err(|e| e.to_string())?;
        if let Value::Object(map) = &meta {
            for (session_id, fields) in map {
                if let Value::Object(field_map) = fields {
                    let sources = field_map.get("sources").and_then(|v| v.as_str()).unwrap_or("[]");
                    let permissions_mode = field_map.get("permissionsMode").and_then(|v| v.as_str()).unwrap_or("Ask");
                    let model_id = field_map.get("modelId").and_then(|v| v.as_str());

                    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
                    let mut set_clauses: Vec<String> = Vec::new();

                    set_clauses.push(format!("sources = ?{}", params.len() + 1));
                    params.push(Box::new(sources.to_string()));
                    set_clauses.push(format!("permissions_mode = ?{}", params.len() + 1));
                    params.push(Box::new(permissions_mode.to_string()));

                    if let Some(mid) = model_id {
                        set_clauses.push(format!("model_id = ?{}", params.len() + 1));
                        params.push(Box::new(mid.to_string()));
                    } else {
                        set_clauses.push("model_id = NULL".to_string());
                    }

                    let sid = session_id.clone();
                    let sql = format!(
                        "UPDATE agent_sessions SET {} WHERE id = ?{}",
                        set_clauses.join(", "),
                        params.len() + 1
                    );
                    params.push(Box::new(sid));
                    tx.execute(&sql, rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())))
                        .map_err(|e| e.to_string())?;
                }
            }
        }

        // Parse confirmation_rules — Array<{sessionId, toolName, action}>
        let rules: Value = serde_json::from_str(&confirmation_rules).map_err(|e| e.to_string())?;
        if let Value::Array(arr) = &rules {
            for entry in arr {
                if let Value::Object(obj) = entry {
                    let sid = obj.get("sessionId").and_then(|v| v.as_str()).unwrap_or("");
                    let tool = obj.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
                    let action = obj.get("action").and_then(|v| v.as_str()).unwrap_or("");
                    tx.execute(
                        "INSERT INTO confirmation_rules (id, session_id, tool_name, action, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                        rusqlite::params![new_id(), sid, tool, action, now_ms()],
                    )
                    .map_err(|e| format!("Failed to insert confirmation rule: {}", e))?;
                }
            }
        }

        // Parse attached_sources — Array<{id, kind, alias, name, databaseType, fileType, filePath, connectionId}>
        let sources_val: Value = serde_json::from_str(&attached_sources).map_err(|e| e.to_string())?;
        if let Value::Array(arr) = &sources_val {
            for entry in arr {
                if let Value::Object(obj) = entry {
                    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let kind = obj.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let alias = obj.get("alias").and_then(|v| v.as_str());
                    let name = obj.get("name").and_then(|v| v.as_str());
                    let database_type = obj.get("databaseType").and_then(|v| v.as_str());
                    let file_type = obj.get("fileType").and_then(|v| v.as_str());
                    let file_path = obj.get("filePath").and_then(|v| v.as_str());
                    let connection_id = obj.get("connectionId").and_then(|v| v.as_i64());
                    let now = now_ms();
                    tx.execute(
                        "INSERT OR REPLACE INTO attached_sources (id, kind, alias, name, database_type, file_type, file_path, connection_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        rusqlite::params![id, kind, alias, name, database_type, file_type, file_path, connection_id, now, now],
                    )
                    .map_err(|e| format!("Failed to insert attached source: {}", e))?;
                }
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod history_tests {
    use super::*;
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    #[test]
    fn history_preserves_full_success_results_and_does_not_replace_errors_with_old_results() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        let db = AgentDb(Arc::new(Mutex::new(conn)));
        data_studio_agent::storage::db::migrate(&db).unwrap();
        let conn = db.0.lock().unwrap();
        conn.execute("INSERT INTO agent_sessions (id,title,created_at,updated_at) VALUES ('chat','Chat',0,0)", []).unwrap();
        conn.execute("INSERT INTO agent_messages (id,session_id,role,content,created_at) VALUES ('assistant','chat','assistant','{}',0)", []).unwrap();
        let full = "Full result ".repeat(1000);
        for (id, status, summary) in [
            ("success", "completed", "Summary".to_owned()),
            ("failed", "failed", "Latest failure".to_owned()),
            (
                "environment",
                "denied",
                crate::ai_permissions::AccessDenial::other(
                    "unavailable",
                    "unknown",
                    "Cannot read policy",
                )
                .encode(),
            ),
            (
                "input",
                "denied",
                crate::ai_permissions::AccessDenial::other(
                    "invalid_input",
                    "unknown",
                    "Missing argument",
                )
                .encode(),
            ),
        ] {
            conn.execute("INSERT INTO agent_tool_calls (id,message_id,session_id,tool_name,arguments,status,created_at) VALUES (?1,'assistant','chat','test','{}',?2,0)", rusqlite::params![id,status]).unwrap();
            conn.execute("INSERT INTO tool_result_store (id,tool_call_id,full_result,created_at) VALUES (?1,?1,?2,0)", rusqlite::params![id,full]).unwrap();
            conn.execute("INSERT INTO agent_messages (id,session_id,role,content,created_at) VALUES (?1,'chat','tool',?2,0)", rusqlite::params![id,json!({"tool_call_id":id,"content":summary}).to_string()]).unwrap();
        }
        let messages = load_session_history(&conn, "chat").unwrap();
        let calls = &messages[0].tool_calls;
        assert_eq!(calls[0].result.as_deref(), Some(full.as_str()));
        assert_eq!(calls[1].result.as_deref(), Some("Latest failure"));
        assert_eq!(calls[2].status, "failed");
        assert_eq!(calls[2].result.as_deref(), Some("Cannot read policy"));
        assert_eq!(calls[3].status, "failed");
        assert_eq!(calls[3].result.as_deref(), Some("Missing argument"));
    }

    #[test]
    fn history_restores_outcomes_results_and_denial_context_without_promoting_pending_calls() {
        let db = AgentDb(Arc::new(Mutex::new(
            rusqlite::Connection::open_in_memory().unwrap(),
        )));
        data_studio_agent::storage::db::migrate(&db).unwrap();
        let conn = db.0.lock().unwrap();
        conn.execute("INSERT INTO agent_sessions (id,title,created_at,updated_at) VALUES ('chat','Chat',0,0)", []).unwrap();
        conn.execute("INSERT INTO agent_messages (id,session_id,role,content,created_at) VALUES ('assistant','chat','assistant',?1,0)", [json!({"content":"","tool_calls":[]}).to_string()]).unwrap();
        let denied = crate::ai_permissions::AccessDenial::permission(
            crate::ai_permissions::Permission::Manage,
            "db",
            "connection",
        );
        let outcomes = [
            ("completed", "completed", "Created example".to_owned()),
            ("failed", "failed", "Database execution failed".to_owned()),
            ("blocked", "denied", denied.encode()),
            (
                "rejected",
                "denied",
                "Tool call 'ddl' was denied by the user. Try an alternative approach.".to_owned(),
            ),
        ];
        for (id, status, result) in outcomes {
            conn.execute("INSERT INTO agent_tool_calls (id,message_id,session_id,tool_name,arguments,status,created_at) VALUES (?1,'assistant','chat','ddl','{}',?2,0)", rusqlite::params![id,status]).unwrap();
            conn.execute("INSERT INTO agent_messages (id,session_id,role,content,created_at) VALUES (?1,'chat','tool',?2,0)", rusqlite::params![format!("result-{id}"), json!({"tool_call_id":id,"content":result}).to_string()]).unwrap();
        }
        conn.execute("INSERT INTO agent_tool_calls (id,message_id,session_id,tool_name,arguments,status,created_at) VALUES ('unfinished','assistant','chat','ddl','{}','approved',0)", []).unwrap();
        let messages = load_session_history(&conn, "chat").unwrap();
        let calls = &messages[0].tool_calls;
        assert_eq!(calls.len(), 5);
        assert_eq!(calls[0].status, "completed");
        assert_eq!(calls[0].result.as_deref(), Some("Created example"));
        assert_eq!(calls[1].status, "failed");
        assert_eq!(calls[2].status, "denied");
        assert_eq!(calls[2].denial.as_ref().unwrap()["source"], "connection");
        assert_eq!(calls[2].denial.as_ref().unwrap()["action"], "manage");
        assert_eq!(calls[2].result.as_deref(), Some(denied.message.as_str()));
        assert_eq!(calls[3].denial.as_ref().unwrap()["kind"], "user");
        assert_eq!(calls[4].status, "approved");
        assert!(calls[4].result.is_none());
        assert_eq!(messages[1].id, "result-completed");
    }

    fn setup_v2_conn() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        let db = AgentDb(Arc::new(Mutex::new(conn)));
        data_studio_agent::storage::db::migrate(&db).unwrap();
        crate::db::ensure_query_history(&db).unwrap();
        Arc::try_unwrap(db.0).unwrap().into_inner().unwrap()
    }

    #[test]
    fn session_run_requires_an_existing_unarchived_conversation() {
        let conn = setup_v2_conn();
        conn.execute(
            "INSERT INTO agent_sessions (id, title, status, created_at, updated_at)
             VALUES ('s1', '', 'running', 1000, 2000)",
            [],
        )
        .unwrap();

        assert_eq!(ensure_session_open_inner(&conn, "s1"), Ok(()));
        set_session_archived_inner(&conn, "s1", true, 3000).unwrap();
        assert_eq!(
            ensure_session_open_inner(&conn, "s1"),
            Err("session_unavailable".into())
        );
        assert_eq!(load_agent_sessions_inner(&conn).unwrap()[0].status, "idle");

        set_session_archived_inner(&conn, "s1", false, 4000).unwrap();
        assert_eq!(ensure_session_open_inner(&conn, "s1"), Ok(()));
        conn.execute("DELETE FROM agent_sessions WHERE id = 's1'", [])
            .unwrap();
        assert_eq!(
            ensure_session_open_inner(&conn, "s1"),
            Err("session_unavailable".into())
        );
    }

    #[test]
    fn metadata_and_lifecycle_mutations_preserve_updated_at() {
        let mut conn = setup_v2_conn();
        conn.execute(
            "INSERT INTO agent_sessions (id, title, status, created_at, updated_at, sources, permissions_mode) VALUES ('s1', '', 'idle', 1000, 2000, '[]', 'Ask')",
            [],
        )
        .unwrap();

        update_session_status_inner(&conn, "s1", "running").unwrap();
        update_session_meta_inner(
            &conn,
            "s1",
            Some("[{\"alias\":\"es\"}]".into()),
            Some("Auto".into()),
            Some("gpt-4.1".into()),
        )
        .unwrap();
        rename_agent_session_inner(&conn, "s1", "Auto title", false).unwrap();
        let pinned_at = set_session_pinned_inner(&conn, "s1", true, 5000).unwrap();
        assert_eq!(pinned_at, Some(5000));
        rename_agent_session_inner(&conn, "s1", "Custom title", true).unwrap();
        // Auto-title must not overwrite customized title
        rename_agent_session_inner(&conn, "s1", "Should not overwrite", false).unwrap();
        let archived_at = set_session_archived_inner(&conn, "s1", true, 6000).unwrap();
        assert_eq!(archived_at, Some(6000));
        assert_eq!(
            set_session_archived_inner(&conn, "s1", true, 7000).unwrap(),
            Some(6000)
        );
        assert_eq!(
            clear_agent_session_messages_inner(&mut conn, "s1").unwrap_err(),
            "session_unavailable"
        );

        let sessions = load_agent_sessions_inner(&conn).unwrap();
        assert_eq!(sessions.len(), 1);
        let s = &sessions[0];
        assert_eq!(s.updated_at, 2000);
        assert_eq!(s.title, "Custom title");
        assert!(s.title_customized);
        // Archiving clears pinned_at
        assert_eq!(s.pinned_at, None);
        assert_eq!(s.archived_at, Some(6000));

        // Pinning an archived session is rejected
        assert!(set_session_pinned_inner(&conn, "s1", true, 7000).is_err());

        // Unarchiving preserves updated_at
        let unarchived = set_session_archived_inner(&conn, "s1", false, 8000).unwrap();
        assert_eq!(unarchived, None);
        let after = load_agent_sessions_inner(&conn).unwrap();
        assert_eq!(after[0].updated_at, 2000);
        assert_eq!(after[0].archived_at, None);
    }

    #[test]
    fn rename_rejects_empty_custom_title_and_caps_length() {
        let conn = setup_v2_conn();
        let s = create_agent_session_inner(&conn, "".into(), None, None, None, None).unwrap();
        assert!(rename_agent_session_inner(&conn, &s.id, "   \n\t  ", true).is_err());

        let long_title = "a".repeat(200);
        rename_agent_session_inner(&conn, &s.id, &long_title, true).unwrap();
        let loaded = load_agent_sessions_inner(&conn).unwrap();
        assert_eq!(loaded[0].title.chars().count(), 120);
        assert!(loaded[0].title_customized);
    }

    #[test]
    fn clear_messages_resets_auto_title_and_preserves_custom_title() {
        let mut conn = setup_v2_conn();
        let auto_s =
            create_agent_session_inner(&conn, "Auto derived".into(), None, None, None, Some(false))
                .unwrap();
        let custom_s =
            create_agent_session_inner(&conn, "My Custom".into(), None, None, None, Some(true))
                .unwrap();

        clear_agent_session_messages_inner(&mut conn, &auto_s.id).unwrap();
        clear_agent_session_messages_inner(&mut conn, &custom_s.id).unwrap();

        let sessions = load_agent_sessions_inner(&conn).unwrap();
        let auto_after = sessions.iter().find(|s| s.id == auto_s.id).unwrap();
        let custom_after = sessions.iter().find(|s| s.id == custom_s.id).unwrap();
        assert_eq!(auto_after.title, "");
        assert!(!auto_after.title_customized);
        assert_eq!(custom_after.title, "My Custom");
        assert!(custom_after.title_customized);
    }

    #[test]
    fn purge_expired_archived_sessions_cascades_and_respects_retention_zero() {
        let mut conn = setup_v2_conn();
        let now = 100 * MS_PER_DAY;

        // Expired archived (archived 31 days ago)
        conn.execute(
            "INSERT INTO agent_sessions (id, title, status, created_at, updated_at, archived_at) VALUES ('expired', 'Old', 'idle', 1, 1, ?1)",
            rusqlite::params![now - 31 * MS_PER_DAY],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, created_at) VALUES ('m1', 'expired', 'assistant', '{}', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agent_tool_calls (id, message_id, session_id, tool_name, arguments, status, created_at) VALUES ('tc1', 'm1', 'expired', 'es__search', '{}', 'completed', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tool_result_store (id, tool_call_id, full_result, created_at) VALUES ('tr1', 'tc1', 'data', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO confirmation_rules (id, session_id, tool_name, action, created_at) VALUES ('cr1', 'expired', 'es__delete', 'allow_always', 1)",
            [],
        )
        .unwrap();

        // Recent archived (archived 5 days ago)
        conn.execute(
            "INSERT INTO agent_sessions (id, title, status, created_at, updated_at, archived_at) VALUES ('recent_archived', 'Recent', 'idle', 1, 1, ?1)",
            rusqlite::params![now - 5 * MS_PER_DAY],
        )
        .unwrap();

        // Active & pinned sessions (very old updated_at, never archived)
        conn.execute(
            "INSERT INTO agent_sessions (id, title, status, created_at, updated_at, pinned_at) VALUES ('pinned', 'Pinned', 'idle', 1, 1, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agent_sessions (id, title, status, created_at, updated_at) VALUES ('active', 'Active', 'idle', 1, 1)",
            [],
        )
        .unwrap();

        // retention_days = 0 is a no-op
        let none = purge_expired_archived_sessions_inner(&mut conn, 0, now).unwrap();
        assert!(none.is_empty());
        assert_eq!(load_agent_sessions_inner(&conn).unwrap().len(), 4);

        // retention_days = 30 purges only 'expired' and cascades child rows
        let purged = purge_expired_archived_sessions_inner(&mut conn, 30, now).unwrap();
        assert_eq!(purged, vec!["expired".to_string()]);

        let remaining_ids: Vec<String> = load_agent_sessions_inner(&conn)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(remaining_ids.len(), 3);
        assert!(!remaining_ids.contains(&"expired".to_string()));
        assert!(remaining_ids.contains(&"recent_archived".to_string()));
        assert!(remaining_ids.contains(&"pinned".to_string()));
        assert!(remaining_ids.contains(&"active".to_string()));

        for table in [
            "agent_messages",
            "agent_tool_calls",
            "tool_result_store",
            "confirmation_rules",
        ] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0, "expected {} to cascade delete", table);
        }
    }

    #[test]
    fn export_and_import_support_v2_and_legacy_v1_payloads() {
        let mut conn = setup_v2_conn();
        let created = create_agent_session_inner(
            &conn,
            "Cluster debug".into(),
            Some("[]".into()),
            Some("Auto".into()),
            Some("gpt-4.1".into()),
            Some(true),
        )
        .unwrap();
        set_session_pinned_inner(&conn, &created.id, true, 12345).unwrap();

        let exported = export_agent_session_inner(&conn, &created.id).unwrap();
        assert_eq!(exported["session"]["pinned_at"], json!(12345));
        assert_eq!(exported["session"]["archived_at"], Value::Null);
        assert_eq!(exported["session"]["title_customized"], json!(true));

        let imported = import_agent_session_inner(&mut conn, &exported).unwrap();
        assert_eq!(imported.title, "Cluster debug");
        assert_eq!(imported.pinned_at, Some(12345));
        assert_eq!(imported.archived_at, None);
        assert!(imported.title_customized);

        // Legacy v1 export without pinned_at / archived_at / title_customized
        let legacy = json!({
            "session": {
                "title": "Legacy export",
                "sources": "[]",
                "permissions_mode": "Ask"
            },
            "messages": [
                { "role": "user", "content": "hello", "created_at": 100 }
            ]
        });
        let legacy_imported = import_agent_session_inner(&mut conn, &legacy).unwrap();
        assert_eq!(legacy_imported.title, "Legacy export");
        assert_eq!(legacy_imported.pinned_at, None);
        assert_eq!(legacy_imported.archived_at, None);
        assert!(!legacy_imported.title_customized);
    }
}
