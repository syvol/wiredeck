//! Local SQLite persistence for recent projects, working drafts (zero Git pollution),
//! ephemeral runtime variables, execution history, stream frames, and UI state.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, OptionalExtension, params};

use crate::model::{
    GlobalSettings, HistoryEntry, ImportHistoryEntry, ProtocolKind, RecentProject, WireFrame,
};

static GLOBAL_DB: OnceLock<Mutex<Storage>> = OnceLock::new();

/// Resolves the persistent data directory safely from any thread (never touches NSH engine-thread TLS).
pub fn app_base_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("WIREDECK_DATA_DIR") {
        let p = PathBuf::from(override_dir);
        if std::fs::create_dir_all(&p).is_ok() {
            return p;
        }
    }
    #[cfg(test)]
    {
        let dir = std::env::temp_dir().join(format!("wiredeck-unit-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    #[cfg(not(test))]
    {
        let candidate = if cfg!(target_os = "macos") {
            std::env::var_os("HOME")
                .map(|h| PathBuf::from(h).join("Library/Application Support/Wiredeck"))
        } else if cfg!(target_os = "windows") {
            std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("Wiredeck"))
        } else {
            std::env::var_os("XDG_DATA_HOME")
                .map(|x| PathBuf::from(x).join("wiredeck"))
                .or_else(|| {
                    std::env::var_os("HOME")
                        .map(|h| PathBuf::from(h).join(".local/share/wiredeck"))
                })
        };
        if let Some(dir) = candidate {
            if std::fs::create_dir_all(&dir).is_ok() {
                return dir;
            }
        }
        let fallback = std::env::temp_dir().join(format!("wiredeck-data-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&fallback);
        fallback
    }
}

/// Returns current Unix timestamp in milliseconds.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Loads persisted global application settings (falling back to defaults).
pub fn load_global_settings() -> GlobalSettings {
    with_storage(|db| db.get_global_settings()).unwrap_or_default()
}
/// Accesses the shared process-wide SQLite store.
pub fn with_storage<T>(f: impl FnOnce(&Storage) -> Result<T, String>) -> Result<T, String> {
    let lock = GLOBAL_DB.get_or_init(|| {
        let db_path = app_base_dir().join("wiredeck.db");
        let storage = Storage::open(&db_path).expect("failed to initialize wiredeck.db");
        Mutex::new(storage)
    });
    let guard = lock.lock().map_err(|e| format!("storage lock poisoned: {e}"))?;
    f(&guard)
}

/// SQLite-backed local state storage.
pub struct Storage {
    conn: Connection,
}

impl Storage {
    /// Opens or initializes a Wiredeck SQLite database at `path`.
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS projects_recent (
                id              TEXT PRIMARY KEY,
                name            TEXT NOT NULL,
                root_path       TEXT NOT NULL UNIQUE,
                active_env      TEXT NOT NULL DEFAULT '',
                last_opened_at  INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS working_drafts (
                project_id      TEXT NOT NULL,
                asset_rel_path  TEXT NOT NULL,
                case_id         TEXT NOT NULL,
                draft_json      TEXT NOT NULL,
                updated_at      INTEGER NOT NULL,
                PRIMARY KEY (project_id, asset_rel_path, case_id)
            );

            CREATE TABLE IF NOT EXISTS runtime_variables (
                project_id      TEXT NOT NULL,
                env_name        TEXT NOT NULL,
                var_key         TEXT NOT NULL,
                var_value       TEXT NOT NULL,
                source_asset    TEXT NOT NULL DEFAULT '',
                updated_at      INTEGER NOT NULL,
                PRIMARY KEY (project_id, env_name, var_key)
            );

            CREATE TABLE IF NOT EXISTS execution_history (
                id              TEXT PRIMARY KEY,
                project_id      TEXT NOT NULL DEFAULT '',
                asset_rel_path  TEXT NOT NULL DEFAULT '',
                protocol        TEXT NOT NULL,
                method_or_rpc   TEXT NOT NULL,
                target_url      TEXT NOT NULL,
                env_name        TEXT NOT NULL DEFAULT '',
                status_code     INTEGER NOT NULL DEFAULT 0,
                status_text     TEXT NOT NULL DEFAULT '',
                duration_ms     INTEGER NOT NULL DEFAULT 0,
                ttft_ms         INTEGER NOT NULL DEFAULT 0,
                tokens_total    INTEGER NOT NULL DEFAULT 0,
                request_blob    TEXT NOT NULL DEFAULT '{}',
                response_blob   TEXT NOT NULL DEFAULT '{}',
                created_at      INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_project_time
                ON execution_history(project_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS execution_frames (
                history_id      TEXT NOT NULL,
                seq             INTEGER NOT NULL,
                timestamp_us    INTEGER NOT NULL,
                delta_us        INTEGER NOT NULL,
                direction       TEXT NOT NULL,
                channel         TEXT NOT NULL,
                summary         TEXT NOT NULL,
                payload_text    TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (history_id, seq),
                FOREIGN KEY (history_id) REFERENCES execution_history(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS ui_state (
                project_id      TEXT PRIMARY KEY,
                dock_layout     TEXT NOT NULL DEFAULT '{}',
                open_tabs       TEXT NOT NULL DEFAULT '[]',
                window_bounds   TEXT NOT NULL DEFAULT '',
                updated_at      INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                setting_key     TEXT PRIMARY KEY,
                value_json      TEXT NOT NULL,
                updated_at      INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS import_history (
                id                  TEXT PRIMARY KEY,
                project_id          TEXT NOT NULL,
                format              TEXT NOT NULL,
                source_mode         TEXT NOT NULL,
                source_label        TEXT NOT NULL DEFAULT '',
                source_url          TEXT NOT NULL DEFAULT '',
                source_headers_json TEXT NOT NULL DEFAULT '[]',
                insecure_tls        INTEGER NOT NULL DEFAULT 0,
                target_folder       TEXT NOT NULL DEFAULT 'collections',
                raw_payload         TEXT NOT NULL DEFAULT '',
                added_count         INTEGER NOT NULL DEFAULT 0,
                modified_count      INTEGER NOT NULL DEFAULT 0,
                unchanged_count     INTEGER NOT NULL DEFAULT 0,
                schema_count        INTEGER NOT NULL DEFAULT 0,
                created_at          INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_import_history_project_time
                ON import_history(project_id, created_at DESC);
            ",
        )
        .map_err(|e| e.to_string())?;
        Ok(Self { conn })
    }

    /// Upserts a recent project record.
    pub fn record_recent_project(
        &self,
        id: &str,
        name: &str,
        root_path: &str,
        active_env: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO projects_recent (id, name, root_path, active_env, last_opened_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(root_path) DO UPDATE SET
                   name = excluded.name,
                   active_env = CASE WHEN excluded.active_env != '' THEN excluded.active_env ELSE projects_recent.active_env END,
                   last_opened_at = excluded.last_opened_at",
                params![id, name, root_path, active_env, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Lists recently opened projects ordered by recency.
    pub fn list_recent_projects(&self) -> Result<Vec<RecentProject>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, root_path, active_env, last_opened_at
                 FROM projects_recent
                 ORDER BY last_opened_at DESC
                 LIMIT 20",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(RecentProject {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    root_path: row.get(2)?,
                    active_env: row.get(3)?,
                    last_opened_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Returns the stored active environment for a project root if known.
    pub fn get_active_env(&self, root_path: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT active_env FROM projects_recent WHERE root_path = ?1",
                params![root_path],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
            .map(|opt| opt.filter(|s| !s.is_empty()))
    }

    /// Updates the remembered active environment for a project root.
    pub fn set_active_env(&self, root_path: &str, env_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE projects_recent SET active_env = ?1, last_opened_at = ?2 WHERE root_path = ?3",
                params![env_id, now_ms(), root_path],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Saves a local working draft in SQLite (leaves disk YAML completely untouched).
    pub fn save_working_draft(
        &self,
        project_id: &str,
        asset_rel_path: &str,
        case_id: &str,
        draft_json: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO working_drafts (project_id, asset_rel_path, case_id, draft_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(project_id, asset_rel_path, case_id) DO UPDATE SET
                   draft_json = excluded.draft_json,
                   updated_at = excluded.updated_at",
                params![project_id, asset_rel_path, case_id, draft_json, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Loads a saved working draft if one exists.
    pub fn get_working_draft(
        &self,
        project_id: &str,
        asset_rel_path: &str,
        case_id: &str,
    ) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT draft_json FROM working_drafts
                 WHERE project_id = ?1 AND asset_rel_path = ?2 AND case_id = ?3",
                params![project_id, asset_rel_path, case_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// A path change affects drafts for all cases, even when their tabs are closed.
    pub fn endpoint_draft_paths(
        &self,
        project_id: &str,
    ) -> Result<std::collections::HashSet<String>, String> {
        let mut query = self
            .conn
            .prepare("SELECT DISTINCT asset_rel_path FROM working_drafts WHERE project_id = ?1")
            .map_err(|e| e.to_string())?;
        query
            .query_map([project_id], |row| row.get(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())
    }

    /// Deletes a working draft (e.g. after saving case or resetting draft).
    pub fn delete_working_draft(
        &self,
        project_id: &str,
        asset_rel_path: &str,
        case_id: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM working_drafts
                 WHERE project_id = ?1 AND asset_rel_path = ?2 AND case_id = ?3",
                params![project_id, asset_rel_path, case_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Loads all ephemeral runtime variables for `(project_id, env_name)`.
    pub fn get_runtime_vars(
        &self,
        project_id: &str,
        env_name: &str,
    ) -> Result<BTreeMap<String, String>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT var_key, var_value FROM runtime_variables
                 WHERE project_id = ?1 AND env_name = ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id, env_name], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut map = BTreeMap::new();
        for row in rows {
            let (k, v) = row.map_err(|e| e.to_string())?;
            map.insert(k, v);
        }
        Ok(map)
    }

    /// Sets a runtime variable extracted during execution.
    pub fn set_runtime_var(
        &self,
        project_id: &str,
        env_name: &str,
        key: &str,
        value: &str,
        source_asset: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO runtime_variables (project_id, env_name, var_key, var_value, source_asset, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(project_id, env_name, var_key) DO UPDATE SET
                   var_value = excluded.var_value,
                   source_asset = excluded.source_asset,
                   updated_at = excluded.updated_at",
                params![project_id, env_name, key, value, source_asset, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Deletes a single runtime variable or clears all when `key` is empty.
    pub fn delete_runtime_var(
        &self,
        project_id: &str,
        env_name: &str,
        key: &str,
    ) -> Result<(), String> {
        if key.is_empty() {
            self.conn
                .execute(
                    "DELETE FROM runtime_variables WHERE project_id = ?1 AND env_name = ?2",
                    params![project_id, env_name],
                )
                .map_err(|e| e.to_string())?;
        } else {
            self.conn
                .execute(
                    "DELETE FROM runtime_variables WHERE project_id = ?1 AND env_name = ?2 AND var_key = ?3",
                    params![project_id, env_name, key],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Inserts an execution history record.
    pub fn record_history(&self, entry: &HistoryEntry) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO execution_history
                 (id, project_id, asset_rel_path, protocol, method_or_rpc, target_url,
                  env_name, status_code, status_text, duration_ms, ttft_ms,
                  request_blob, response_blob, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    entry.id,
                    entry.project_id,
                    entry.asset_rel_path,
                    entry.protocol.as_str(),
                    entry.method_or_rpc,
                    entry.target_url,
                    entry.env_name,
                    entry.status_code,
                    entry.status_text,
                    entry.duration_ms,
                    entry.ttft_ms,
                    entry.request_json,
                    entry.response_json,
                    entry.created_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Appends stream frames linked to a history record.
    pub fn record_frames(&self, history_id: &str, frames: &[WireFrame]) -> Result<(), String> {
        let mut stmt = self
            .conn
            .prepare(
                "INSERT OR REPLACE INTO execution_frames
                 (history_id, seq, timestamp_us, delta_us, direction, channel, summary, payload_text)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(|e| e.to_string())?;
        for f in frames {
            stmt.execute(params![
                history_id,
                f.seq as i64,
                f.timestamp_us as i64,
                f.delta_us as i64,
                f.direction,
                f.channel,
                f.summary,
                f.payload,
            ])
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Lists recent execution history records for a project (or all when `project_id` is empty).
    pub fn list_history(&self, project_id: &str, limit: u32) -> Result<Vec<HistoryEntry>, String> {
        let limit = limit.clamp(1, 500) as i64;
        let sql = if project_id.is_empty() {
            "SELECT id, project_id, asset_rel_path, protocol, method_or_rpc, target_url,
                    env_name, status_code, status_text, duration_ms, ttft_ms,
                    request_blob, response_blob, created_at
             FROM execution_history
             ORDER BY created_at DESC LIMIT ?1"
        } else {
            "SELECT id, project_id, asset_rel_path, protocol, method_or_rpc, target_url,
                    env_name, status_code, status_text, duration_ms, ttft_ms,
                    request_blob, response_blob, created_at
             FROM execution_history
             WHERE project_id = ?1 OR project_id = ''
             ORDER BY created_at DESC LIMIT ?2"
        };
        let mut stmt = self.conn.prepare(sql).map_err(|e| e.to_string())?;
        let mapper = |row: &rusqlite::Row<'_>| {
            let proto: String = row.get(3)?;
            Ok(HistoryEntry {
                id: row.get(0)?,
                project_id: row.get(1)?,
                asset_rel_path: row.get(2)?,
                protocol: ProtocolKind::from_str_lossy(&proto),
                method_or_rpc: row.get(4)?,
                target_url: row.get(5)?,
                env_name: row.get(6)?,
                status_code: row.get(7)?,
                status_text: row.get(8)?,
                duration_ms: row.get(9)?,
                ttft_ms: row.get(10)?,
                request_json: row.get(11)?,
                response_json: row.get(12)?,
                created_at: row.get(13)?,
            })
        };
        let mut out = Vec::new();
        if project_id.is_empty() {
            let rows = stmt.query_map(params![limit], mapper).map_err(|e| e.to_string())?;
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let rows = stmt
                .query_map(params![project_id, limit], mapper)
                .map_err(|e| e.to_string())?;
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    /// Clears execution history for a project (or all when empty).
    pub fn clear_history(&self, project_id: &str) -> Result<(), String> {
        if project_id.is_empty() {
            self.conn
                .execute("DELETE FROM execution_history", [])
                .map_err(|e| e.to_string())?;
        } else {
            self.conn
                .execute(
                    "DELETE FROM execution_history WHERE project_id = ?1",
                    params![project_id],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Persists open tabs and UI state JSON for a project.
    pub fn save_ui_state(&self, project_id: &str, open_tabs_json: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO ui_state (project_id, open_tabs, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(project_id) DO UPDATE SET
                   open_tabs = excluded.open_tabs,
                   updated_at = excluded.updated_at",
                params![project_id, open_tabs_json, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Loads saved UI state JSON for a project.
    pub fn get_ui_state(&self, project_id: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT open_tabs FROM ui_state WHERE project_id = ?1",
                params![project_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// Loads persisted global settings from SQLite, returning defaults when absent.
    pub fn get_global_settings(&self) -> Result<GlobalSettings, String> {
        let raw = self
            .conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE setting_key = 'global_settings'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match raw {
            Some(json) => serde_json::from_str::<GlobalSettings>(&json)
                .map(GlobalSettings::normalized)
                .map_err(|e| format!("Failed to parse global settings: {e}")),
            None => Ok(GlobalSettings::default()),
        }
    }

    /// Saves global settings to SQLite and returns the normalized copy.
    pub fn save_global_settings(&self, settings: &GlobalSettings) -> Result<GlobalSettings, String> {
        let normalized = settings.clone().normalized();
        let json = serde_json::to_string(&normalized).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT INTO app_settings (setting_key, value_json, updated_at)
                 VALUES ('global_settings', ?1, ?2)
                 ON CONFLICT(setting_key) DO UPDATE SET
                   value_json = excluded.value_json,
                   updated_at = excluded.updated_at",
                params![json, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        Ok(normalized)
    }

    /// Inserts an import history record (capping payload at 8 MiB and retaining latest 50 per project).
    pub fn record_import_history(
        &self,
        entry: &ImportHistoryEntry,
        raw_payload: &str,
    ) -> Result<(), String> {
        let id = if entry.id.is_empty() {
            format!("imp_{}", uuid::Uuid::new_v4().simple())
        } else {
            entry.id.clone()
        };
        let created_at = if entry.created_at > 0 {
            entry.created_at
        } else {
            now_ms()
        };
        let stored_payload = if raw_payload.len() <= 8 * 1024 * 1024 {
            raw_payload
        } else {
            ""
        };
        self.conn
            .execute(
                "INSERT OR REPLACE INTO import_history
                 (id, project_id, format, source_mode, source_label, source_url,
                  source_headers_json, insecure_tls, target_folder, raw_payload,
                  added_count, modified_count, unchanged_count, schema_count, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    id,
                    entry.project_id,
                    entry.format,
                    entry.source_mode,
                    entry.source_label,
                    entry.source_url,
                    entry.source_headers_json,
                    if entry.insecure_tls { 1 } else { 0 },
                    entry.target_folder,
                    stored_payload,
                    entry.added_count,
                    entry.modified_count,
                    entry.unchanged_count,
                    entry.schema_count,
                    created_at,
                ],
            )
            .map_err(|e| e.to_string())?;

        // Retain latest 50 import history entries per project.
        let _ = self.conn.execute(
            "DELETE FROM import_history
             WHERE project_id = ?1
               AND id NOT IN (
                 SELECT id FROM import_history
                 WHERE project_id = ?1
                 ORDER BY created_at DESC
                 LIMIT 50
               )",
            params![entry.project_id],
        );
        Ok(())
    }

    /// Lists import history metadata for a project (newest first, omitting bulky `raw_payload`).
    pub fn list_import_history(
        &self,
        project_id: &str,
        limit: u32,
    ) -> Result<Vec<ImportHistoryEntry>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, project_id, format, source_mode, source_label, source_url,
                        source_headers_json, insecure_tls, target_folder,
                        LENGTH(raw_payload) > 0, added_count, modified_count,
                        unchanged_count, schema_count, created_at
                 FROM import_history
                 WHERE project_id = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id, limit.max(1)], |row| {
                Ok(ImportHistoryEntry {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    format: row.get(2)?,
                    source_mode: row.get(3)?,
                    source_label: row.get(4)?,
                    source_url: row.get(5)?,
                    source_headers_json: row.get(6)?,
                    insecure_tls: row.get::<_, i64>(7)? != 0,
                    target_folder: row.get(8)?,
                    has_payload: row.get::<_, i64>(9)? != 0,
                    added_count: row.get(10)?,
                    modified_count: row.get(11)?,
                    unchanged_count: row.get(12)?,
                    schema_count: row.get(13)?,
                    created_at: row.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Loads the stored raw text snapshot for a single import history record.
    pub fn get_import_history_payload(&self, id: &str) -> Result<String, String> {
        self.conn
            .query_row(
                "SELECT raw_payload FROM import_history WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Import history record not found: {id}"))
    }

    /// Deletes a single import history record.
    pub fn delete_import_history_item(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM import_history WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Clears all import history records for a project.
    pub fn clear_import_history(&self, project_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM import_history WHERE project_id = ?1",
                params![project_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}
