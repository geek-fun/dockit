use data_studio_agent::storage::db::AgentDb;

/// Ensures DocKit-owned `query_history` exists on the shared agent.sqlite.
/// Called after `data_studio_agent::storage::db::migrate`, which does not create this table.
///
/// Also re-applies the agent schema v1 migration (idempotent) as a safety net for
/// databases that may predate the move of those migrations into `data_studio_agent`.
pub fn ensure_query_history(db: &AgentDb) -> Result<(), String> {
    let conn =
        db.0.lock()
            .map_err(|e| format!("Failed to lock db: {}", e))?;

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS query_history (
            id TEXT PRIMARY KEY,
            timestamp INTEGER NOT NULL,
            database_type TEXT,
            method TEXT NOT NULL,
            path TEXT NOT NULL DEFAULT '',
            index_name TEXT,
            qdsl TEXT,
            connection_name TEXT NOT NULL,
            connection_id TEXT,
            mongo_operation TEXT,
            mongo_collection TEXT,
            mongo_database TEXT,
            mongo_duration INTEGER,
            mongo_result_count INTEGER,
            starred INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_query_history_connection ON query_history(connection_id, timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_query_history_starred ON query_history(starred) WHERE starred = 1;
        DELETE FROM query_history WHERE connection_id IS NULL;
        "#,
    )
    .map_err(|e| format!("Failed to ensure query_history table: {}", e))?;

    ensure_agent_schema_v1(&conn)?;
    ensure_agent_schema_v2(&conn)?;

    Ok(())
}

/// Agent schema v1: session columns + confirmation_rules + attached_sources.
/// Safe to run after `storage::db::migrate` — skipped when `user_version >= 1`.
fn ensure_agent_schema_v1(conn: &rusqlite::Connection) -> Result<(), String> {
    let current_version: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| format!("Failed to read user_version: {}", e))?;

    if current_version >= 1 {
        return Ok(());
    }

    // Individual ALTER TABLE calls so a partially-applied migration
    // (column already exists) does not abort the whole batch.
    let alter_statements = [
        "ALTER TABLE agent_sessions ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE agent_sessions ADD COLUMN permissions_mode TEXT NOT NULL DEFAULT 'Ask'",
        "ALTER TABLE agent_sessions ADD COLUMN model_id TEXT",
    ];

    for stmt in &alter_statements {
        if let Err(e) = conn.execute(stmt, []) {
            // Likely "duplicate column" — the column was already added
            // by a previous partial migration. Log and continue.
            log::warn!("[db/migrate] column may already exist: {e}");
        }
    }

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS confirmation_rules (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            action TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE,
            UNIQUE(session_id, tool_name)
        );
        CREATE TABLE IF NOT EXISTS attached_sources (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            alias TEXT,
            name TEXT,
            database_type TEXT,
            file_type TEXT,
            file_path TEXT,
            connection_id INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        "#,
    )
    .map_err(|e| format!("Failed to create version-1 tables: {e}"))?;

    conn.execute_batch("PRAGMA user_version = 1;")
        .map_err(|e| format!("Failed to set user_version: {e}"))?;

    Ok(())
}

/// Agent schema v2: session pin, archive, and title_customized columns + partial indexes.
/// Safe and idempotent to run after `storage::db::migrate` — skipped when `user_version >= 2`.
pub(crate) fn ensure_agent_schema_v2(conn: &rusqlite::Connection) -> Result<(), String> {
    let current_version: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| format!("Failed to read user_version: {e}"))?;

    let has_sessions_table: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_sessions')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to inspect sqlite_master: {e}"))?;

    if !has_sessions_table {
        return Ok(());
    }

    conn.execute_batch(
        "CREATE TRIGGER IF NOT EXISTS preserve_agent_session_activity
           AFTER UPDATE OF status ON agent_sessions
           WHEN NEW.updated_at IS NOT OLD.updated_at AND NEW.title IS OLD.title
           BEGIN
             UPDATE agent_sessions SET updated_at = OLD.updated_at WHERE id = NEW.id;
           END;",
    )
    .map_err(|e| e.to_string())?;

    if current_version >= 2 {
        return Ok(());
    }

    let alter_statements = [
        "ALTER TABLE agent_sessions ADD COLUMN pinned_at INTEGER",
        "ALTER TABLE agent_sessions ADD COLUMN archived_at INTEGER",
        "ALTER TABLE agent_sessions ADD COLUMN title_customized INTEGER NOT NULL DEFAULT 0",
    ];

    for stmt in &alter_statements {
        if let Err(e) = conn.execute(stmt, []) {
            log::warn!("[db/migrate] v2 column may already exist: {e}");
        }
    }

    conn.execute_batch(
        r#"
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_pinned
            ON agent_sessions(pinned_at) WHERE pinned_at IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_archived
            ON agent_sessions(archived_at) WHERE archived_at IS NOT NULL;
        PRAGMA user_version = 2;
        "#,
    )
    .map_err(|e| format!("Failed to complete version-2 migration: {e}"))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use data_studio_agent::storage::db as storage_db;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn open_temp_db() -> AgentDb {
        let path = std::env::temp_dir().join(format!(
            "dockit-qh-{}.sqlite",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&path);
        storage_db::open(&path).expect("open db")
    }

    #[test]
    fn startup_preserves_missing_bindings_instead_of_guessing_connection_identity() {
        let db = open_temp_db();
        ensure_query_history(&db).unwrap();
        db.0.lock().unwrap().execute(
            "INSERT INTO attached_sources (id,kind,name,created_at,updated_at) VALUES ('unbound','database','prod',0,0)", [],
        ).unwrap();
        ensure_query_history(&db).unwrap();
        let unbound: bool =
            db.0.lock()
                .unwrap()
                .query_row(
                    "SELECT connection_id IS NULL FROM attached_sources WHERE id='unbound'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
        assert!(unbound);
    }

    #[test]
    fn ensure_query_history_creates_table_and_is_idempotent() {
        let db = open_temp_db();
        ensure_query_history(&db).unwrap();
        ensure_query_history(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='query_history'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn ensure_query_history_deletes_null_connection_rows() {
        let db = open_temp_db();
        ensure_query_history(&db).unwrap();

        {
            let conn = db.0.lock().unwrap();
            conn.execute(
                "INSERT INTO query_history (id, timestamp, method, connection_name, connection_id)
                 VALUES ('a', 1, 'GET', 'c', NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO query_history (id, timestamp, method, connection_name, connection_id)
                 VALUES ('b', 2, 'GET', 'c', 'conn-1')",
                [],
            )
            .unwrap();
        }

        ensure_query_history(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM query_history", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);

        let remaining_id: String = conn
            .query_row("SELECT id FROM query_history", [], |r| r.get(0))
            .unwrap();
        assert_eq!(remaining_id, "b");
    }

    #[test]
    fn ensure_query_history_applies_agent_schema_v1_and_v2_when_needed() {
        let db = open_temp_db();
        // Create base agent_sessions without v1/v2 columns so both migrations run.
        {
            let conn = db.0.lock().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE agent_sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'idle',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                PRAGMA user_version = 0;
                "#,
            )
            .unwrap();
        }

        ensure_query_history(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let version: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 2);

        let rules: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='confirmation_rules'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rules, 1);
    }

    #[test]
    fn ensure_agent_schema_v2_migrates_from_v1_idempotently() {
        let db = open_temp_db();
        storage_db::migrate(&db).unwrap();

        {
            let conn = db.0.lock().unwrap();
            conn.execute(
                "INSERT INTO agent_sessions (id, title, status, created_at, updated_at) VALUES ('s1', 'Legacy', 'idle', 100, 200)",
                [],
            )
            .unwrap();
        }

        ensure_query_history(&db).unwrap();
        // Re-running must be a no-op
        ensure_query_history(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let version: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert!(version >= 2);
        conn.execute(
            "UPDATE agent_sessions SET status='running', updated_at=500 WHERE id='s1'",
            [],
        )
        .unwrap();
        let updated: i64 = conn
            .query_row(
                "SELECT updated_at FROM agent_sessions WHERE id='s1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(updated, 200);

        let (pinned, archived, customized): (Option<i64>, Option<i64>, i64) = conn
            .query_row(
                "SELECT pinned_at, archived_at, title_customized FROM agent_sessions WHERE id = 's1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(pinned, None);
        assert_eq!(archived, None);
        assert_eq!(customized, 0);

        let idx_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_agent_sessions_pinned', 'idx_agent_sessions_archived')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(idx_count, 2);
    }
}
