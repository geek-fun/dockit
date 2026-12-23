use data_studio_agent::storage::db::{self, AgentDb};

/// The shared runtime owns the agent schema and its SQLite user_version.
pub(crate) fn initialize_agent_db(db: &AgentDb) -> Result<(), String> {
    db::migrate(db)?;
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

    // SqliteSessionStore::update_session_status also writes updated_at. Status changes
    // must not reorder conversations. Clearing messages therefore records activity in
    // a separate UPDATE. Startup recovery already leaves updated_at untouched.
    conn.execute_batch(
        "CREATE TRIGGER IF NOT EXISTS preserve_agent_session_activity
           AFTER UPDATE OF status ON agent_sessions
           WHEN NEW.updated_at IS NOT OLD.updated_at AND NEW.title IS OLD.title
           BEGIN
             UPDATE agent_sessions SET updated_at = OLD.updated_at WHERE id = NEW.id;
           END;",
    )
    .map_err(|e| e.to_string())?;
    db::recover_stuck_sessions(&conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use data_studio_agent::storage::db as storage_db;

    fn open_temp_db() -> AgentDb {
        storage_db::open(std::path::Path::new(":memory:")).unwrap()
    }

    #[test]
    fn desktop_v2_upgrade_preserves_history_and_recovers_only_unfinished_work() {
        let db = data_studio_agent::storage::db::open(std::path::Path::new(":memory:")).unwrap();
        // Desktop schema v2 had pin/archive metadata but no scope or audit table.
        db.0.lock().unwrap().execute_batch(
            "CREATE TABLE agent_sessions (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                sources TEXT NOT NULL DEFAULT '[]', permissions_mode TEXT NOT NULL DEFAULT 'Ask',
                model_id TEXT, pinned_at INTEGER, archived_at INTEGER, title_customized INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE confirmation_rules (
                id TEXT PRIMARY KEY, session_id TEXT NOT NULL, tool_name TEXT NOT NULL,
                action TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(session_id, tool_name)
             );
             INSERT INTO agent_sessions (id,title,status,created_at,updated_at,pinned_at,title_customized)
                VALUES ('chat','Saved','waiting_confirmation',1,2,3,1);
             INSERT INTO agent_sessions (id,title,status,created_at,updated_at,archived_at)
                VALUES ('past','Archived','idle',1,2,4);
             INSERT INTO confirmation_rules VALUES ('rule','chat','read','allow_always',1);
             PRAGMA user_version = 2;",
        ).unwrap();
        initialize_agent_db(&db).unwrap();
        db.0.lock()
            .unwrap()
            .execute_batch(
                "INSERT INTO agent_messages VALUES ('m','chat','assistant','Previous',5);
             INSERT INTO agent_tool_calls VALUES ('t','m','chat','read','{}','executing',6);
             INSERT INTO agent_tool_calls VALUES ('c','m','chat','read','{}','completed',7);",
            )
            .unwrap();
        initialize_agent_db(&db).unwrap();
        initialize_agent_db(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let count = |sql: &str| conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count("PRAGMA user_version"), 3);
        assert_eq!(count("SELECT COUNT(*) FROM agent_sessions WHERE id='chat' AND scope_id IS NULL
            AND title='Saved' AND title_customized=1 AND pinned_at=3 AND status='idle' AND updated_at=2"), 1);
        assert_eq!(
            count("SELECT COUNT(*) FROM agent_sessions WHERE id='past' AND archived_at=4"),
            1
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM agent_messages WHERE content='Previous'"),
            1
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM agent_tool_calls WHERE id='t' AND status='interrupted'"),
            1
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM agent_tool_calls WHERE id='c' AND status='completed'"),
            1
        );
        assert_eq!(count("SELECT COUNT(*) FROM agent_audit_log"), 0);
        assert_eq!(
            count(
                "SELECT COUNT(*) FROM confirmation_rules WHERE id='rule' AND action='allow_always'"
            ),
            1
        );
    }

    #[test]
    fn startup_preserves_missing_bindings_instead_of_guessing_connection_identity() {
        let db = open_temp_db();
        initialize_agent_db(&db).unwrap();
        db.0.lock().unwrap().execute(
            "INSERT INTO attached_sources (id,kind,name,created_at,updated_at) VALUES ('unbound','database','prod',0,0)", [],
        ).unwrap();
        initialize_agent_db(&db).unwrap();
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
        initialize_agent_db(&db).unwrap();
        initialize_agent_db(&db).unwrap();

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
        initialize_agent_db(&db).unwrap();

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

        initialize_agent_db(&db).unwrap();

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
    fn startup_upgrades_unversioned_sessions() {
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

        initialize_agent_db(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let version: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 3);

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
    fn repeated_startup_preserves_activity_and_creates_conversation_indexes() {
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

        initialize_agent_db(&db).unwrap();
        // Re-running must be a no-op
        initialize_agent_db(&db).unwrap();

        let conn = db.0.lock().unwrap();
        let version: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert!(version >= 3);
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
