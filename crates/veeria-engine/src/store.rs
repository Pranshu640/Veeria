//! veeria's own local database (SQLite, one file in the app data dir).
//!
//! Everything a person would expect to find again lives here: projects and their
//! settings, threads, chat messages, plans, proposals with every hunk decision,
//! checkpoints, comprehension questions, usage, and the event log. OpenCode is
//! run as inference only and keeps nothing between runs (see opencode::Isolation).

use crate::knowledge::{How, Known};
use crate::LockExt;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use std::path::Path;
use std::sync::Mutex;
use veeria_protocol::*;

/// Forward-only migrations. Entry N takes the database from version N to N+1.
/// Never edit a released entry: add a new one.
const MIGRATIONS: &[&str] = &[
    // v1, 2026-12-09
    r#"
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, root_path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    settings TEXT NOT NULL, opened_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, mode TEXT NOT NULL,
    status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS threads_project ON threads(project_id, updated_at);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL,
    model TEXT, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, at);
CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, project_id TEXT NOT NULL, body TEXT NOT NULL,
    updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS proposals (
    step_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS checkpoints (
    step_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, before_ref TEXT NOT NULL,
    after_ref TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS question_sets (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, project_id TEXT NOT NULL, body TEXT NOT NULL,
    attempts TEXT NOT NULL, cleared INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, at INTEGER NOT NULL,
    type TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_thread ON events(thread_id, seq);
CREATE TABLE IF NOT EXISTS usage (
    model TEXT NOT NULL, day INTEGER NOT NULL, requests INTEGER NOT NULL,
    PRIMARY KEY (model, day));
CREATE TABLE IF NOT EXISTS tier_corrections (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL);
"#,
    // v2, 2026-12-10: walkthroughs (VEE-029)
    r#"
CREATE TABLE walkthroughs (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX walkthroughs_project ON walkthroughs(project_id, created_at);
"#,
    // v3, 2026-12-10: rewinds can be undone (VEE-027)
    r#"
CREATE TABLE rewinds (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, step_id TEXT NOT NULL,
    snapshot_ref TEXT NOT NULL, files TEXT NOT NULL, plan TEXT NOT NULL,
    at INTEGER NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
CREATE INDEX rewinds_step ON rewinds(step_id, at);
"#,
    // v4, 2026-12-10: a project can be forgotten from the recent list (VEE-052)
    r#"
ALTER TABLE projects ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
"#,
    // v5, 2026-12-11: what a rewind left, so undo can spot later edits (VEE-080)
    r#"
ALTER TABLE rewinds ADD COLUMN after_ref TEXT;
"#,
    // v6: agent metrics per model and harness version (VEE-099, see metrics.rs).
    // Kept apart from `events` so deleting a thread's chat keeps the measurements.
    r#"
CREATE TABLE agent_metrics (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, thread_id TEXT NOT NULL,
    step_id TEXT, model TEXT NOT NULL, harness TEXT NOT NULL, kind TEXT NOT NULL,
    detail TEXT);
CREATE INDEX agent_metrics_thread ON agent_metrics(thread_id, seq);
"#,
    // v7: what you know per function and the exact code you knew (see knowledge.rs), and
    // the briefs written for it. `hash` is of the function's text without whitespace.
    r#"
CREATE TABLE knowledge (
    project_id TEXT NOT NULL, file TEXT NOT NULL, symbol TEXT NOT NULL, hash TEXT NOT NULL,
    how TEXT NOT NULL, at INTEGER NOT NULL, step_id TEXT,
    PRIMARY KEY (project_id, file, symbol, hash, how));
CREATE TABLE briefs (
    project_id TEXT NOT NULL, node TEXT NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (project_id, node));
"#,
    // v8: the last version of each function you knew, to show a later change against.
    r#"
CREATE TABLE known_code (
    project_id TEXT NOT NULL, file TEXT NOT NULL, symbol TEXT NOT NULL, text TEXT NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (project_id, file, symbol));
"#,
];

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS schema_migrations (
             version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
    )?;
    let current: i64 = db.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |r| r.get(0),
    )?;
    if current > SCHEMA_VERSION {
        // Written by a newer veeria: refuse rather than guess.
        return Err(rusqlite::Error::InvalidQuery);
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let tx = db.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO schema_migrations(version, applied_at) VALUES (?1, strftime('%s','now') * 1000)",
            params![i as i64 + 1],
        )?;
        tx.commit()?;
    }
    Ok(())
}

pub struct Store {
    db: Mutex<Connection>,
}

fn j<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

fn uj<T: DeserializeOwned>(s: &str) -> Option<T> {
    serde_json::from_str(s).ok()
}

fn enum_str<T: Serialize>(v: &T) -> String {
    serde_json::to_value(v)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_default()
}

fn enum_parse<T: DeserializeOwned>(s: &str) -> Option<T> {
    serde_json::from_value(serde_json::Value::String(s.to_string())).ok()
}

/// A project row for the Home screen.
#[derive(Debug, Clone)]
pub struct ProjectRow {
    pub id: Id,
    pub root_path: String,
    pub name: String,
    pub settings: ProjectSettings,
    pub opened_at: u64,
}

impl Store {
    pub fn open(path: &Path) -> Result<Store> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut db = Connection::open(path)?;
        migrate(&mut db).map_err(|e| match e {
            rusqlite::Error::InvalidQuery => anyhow::anyhow!(
                "{} was written by a newer veeria; update veeria to open it",
                path.display()
            ),
            e => e.into(),
        })?;
        Ok(Store { db: Mutex::new(db) })
    }

    pub fn memory() -> Result<Store> {
        let mut db = Connection::open_in_memory()?;
        migrate(&mut db)?;
        Ok(Store { db: Mutex::new(db) })
    }

    pub fn schema_version(&self) -> Result<i64> {
        self.with(|db| {
            db.query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
        })
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
        let db = self.db.lk();
        Ok(f(&db)?)
    }

    // ---- projects

    /// Records that a project was opened. Its own settings are left as they are
    /// (a new project has none: "null").
    pub fn upsert_project(&self, p: &Project, at: u64) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO projects(id, root_path, name, settings, opened_at) VALUES (?1, ?2, ?3, 'null', ?4)
                 ON CONFLICT(id) DO UPDATE SET name = ?3, root_path = ?2, opened_at = ?4, hidden = 0",
                params![p.id, p.root_path, p.name, at as i64],
            )
        })?;
        Ok(())
    }

    pub fn project_root(&self, project_id: &str) -> Result<Option<String>> {
        self.with(|db| {
            db.query_row(
                "SELECT root_path FROM projects WHERE id = ?1",
                params![project_id],
                |r| r.get(0),
            )
            .optional()
        })
    }

    /// A small non-secret value in the meta table.
    pub fn meta_get(&self, key: &str) -> Result<Option<String>> {
        self.with(|db| {
            db.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
        })
    }

    pub fn meta_set(&self, key: &str, value: &str) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO meta(key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = ?2",
                params![key, value],
            )
        })?;
        Ok(())
    }

    pub fn app_settings(&self) -> Result<AppSettings> {
        let s: Option<String> = self.with(|db| {
            db.query_row(
                "SELECT value FROM meta WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
        })?;
        Ok(s.and_then(|s| uj(&s)).unwrap_or_default())
    }

    pub fn set_app_settings(&self, settings: &AppSettings) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO meta(key, value) VALUES ('app_settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = ?1",
                params![j(settings)],
            )
        })?;
        Ok(())
    }

    pub fn project_settings(&self, project_id: &str) -> Result<Option<ProjectSettings>> {
        let s: Option<String> = self.with(|db| {
            db.query_row(
                "SELECT settings FROM projects WHERE id = ?1",
                params![project_id],
                |r| r.get(0),
            )
            .optional()
        })?;
        Ok(s.and_then(|s| uj(&s)))
    }

    pub fn set_project_settings(&self, project_id: &str, settings: &ProjectSettings) -> Result<()> {
        self.with(|db| {
            db.execute(
                "UPDATE projects SET settings = ?2 WHERE id = ?1",
                params![project_id, j(settings)],
            )
        })?;
        Ok(())
    }

    pub fn recent_projects(&self, limit: u32) -> Result<Vec<ProjectRow>> {
        self.with(|db| {
            let mut st = db.prepare("SELECT id, root_path, name, settings, opened_at FROM projects WHERE hidden = 0 ORDER BY opened_at DESC LIMIT ?1")?;
            let rows = st.query_map(params![limit], |r| {
                Ok(ProjectRow {
                    id: r.get(0)?,
                    root_path: r.get(1)?,
                    name: r.get(2)?,
                    settings: uj(&r.get::<_, String>(3)?).unwrap_or_default(),
                    opened_at: r.get::<_, i64>(4)? as u64,
                })
            })?;
            rows.collect()
        })
    }

    /// Leave a project out of the recent list until it's opened again. Its threads
    /// and history stay. Returns false for an unknown project.
    pub fn hide_project(&self, project_id: &str) -> Result<bool> {
        let n = self.with(|db| {
            db.execute(
                "UPDATE projects SET hidden = 1 WHERE id = ?1",
                params![project_id],
            )
        })?;
        Ok(n > 0)
    }

    // ---- threads and messages

    pub fn rename_thread(&self, id: &str, title: &str, at: u64) -> Result<bool> {
        let n = self.with(|db| {
            db.execute(
                "UPDATE threads SET title = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, title, at as i64],
            )
        })?;
        Ok(n > 0)
    }

    /// Delete a thread's conversation: the thread, its messages and its events.
    /// Plans, proposals, question sets and checkpoints stay, because they are the
    /// project's record of who wrote and reviewed what (ownership, walkthroughs).
    pub fn delete_thread(&self, id: &str) -> Result<bool> {
        let n = self.with(|db| {
            let tx = db.unchecked_transaction()?;
            tx.execute("DELETE FROM messages WHERE thread_id = ?1", params![id])?;
            tx.execute("DELETE FROM events WHERE thread_id = ?1", params![id])?;
            let n = tx.execute("DELETE FROM threads WHERE id = ?1", params![id])?;
            tx.commit()?;
            Ok(n)
        })?;
        Ok(n > 0)
    }

    pub fn upsert_thread(&self, t: &Thread, at: u64) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO threads(id, project_id, title, mode, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                 ON CONFLICT(id) DO UPDATE SET title = ?3, mode = ?4, status = ?5, updated_at = ?6",
                params![t.id, t.project_id, t.title, enum_str(&t.mode), enum_str(&t.status), at as i64],
            )
        })?;
        Ok(())
    }

    pub fn thread(&self, id: &str) -> Result<Option<ThreadSummary>> {
        self.with(|db| {
            db.query_row(
                "SELECT id, project_id, title, mode, status, created_at, updated_at, (SELECT COUNT(*) FROM messages m WHERE m.thread_id = threads.id) FROM threads WHERE id = ?1",
                params![id],
                row_thread,
            )
            .optional()
        })
    }

    pub fn threads(&self, project_id: &str) -> Result<Vec<ThreadSummary>> {
        self.with(|db| {
            let mut st = db.prepare(
                "SELECT id, project_id, title, mode, status, created_at, updated_at, (SELECT COUNT(*) FROM messages m WHERE m.thread_id = threads.id) FROM threads WHERE project_id = ?1 ORDER BY updated_at DESC",
            )?;
            let rows = st.query_map(params![project_id], row_thread)?;
            rows.collect()
        })
    }

    pub fn touch_thread(&self, id: &str, at: u64) -> Result<()> {
        self.with(|db| {
            db.execute(
                "UPDATE threads SET updated_at = ?2 WHERE id = ?1",
                params![id, at as i64],
            )
        })?;
        Ok(())
    }

    pub fn add_message(
        &self,
        id: &str,
        thread_id: &str,
        role: &str,
        text: &str,
        model: Option<&str>,
        at: u64,
    ) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO messages(id, thread_id, role, text, model, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET text = ?4, model = ?5",
                params![id, thread_id, role, text, model, at as i64],
            )
        })?;
        self.touch_thread(thread_id, at)
    }

    pub fn messages(&self, thread_id: &str) -> Result<Vec<(String, String, u64)>> {
        self.with(|db| {
            let mut st = db.prepare(
                "SELECT role, text, at FROM messages WHERE thread_id = ?1 ORDER BY at, rowid",
            )?;
            let rows = st.query_map(params![thread_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? as u64))
            })?;
            rows.collect()
        })
    }

    // ---- plans, proposals, checkpoints, questions

    pub fn save_plan(&self, project_id: &str, plan: &Plan, at: u64) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO plans(id, thread_id, project_id, body, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET body = ?4, updated_at = ?5",
                params![plan.id, plan.thread_id, project_id, j(plan), at as i64],
            )
        })?;
        Ok(())
    }

    pub fn plans(&self, project_id: &str) -> Result<Vec<Plan>> {
        let rows: Vec<String> = self.with(|db| {
            let mut st =
                db.prepare("SELECT body FROM plans WHERE project_id = ?1 ORDER BY updated_at")?;
            let rows = st.query_map(params![project_id], |r| r.get(0))?;
            rows.collect()
        })?;
        Ok(rows.iter().filter_map(|s| uj(s)).collect())
    }

    /// Everything Learn scores from: plans with their last update, their proposals
    /// (hunks with decisions), and the project's question sets with `cleared`.
    pub fn learning(&self, project_id: &str) -> Result<LearningRows> {
        let plans: Vec<(String, i64)> = self.with(|db| {
            let mut st = db.prepare(
                "SELECT body, updated_at FROM plans WHERE project_id = ?1 ORDER BY updated_at",
            )?;
            let rows = st.query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect()
        })?;
        let plans: Vec<(Plan, u64)> = plans
            .iter()
            .filter_map(|(b, at)| Some((uj::<Plan>(b)?, *at as u64)))
            .collect();
        let ids: Vec<String> = plans.iter().map(|(p, _)| p.id.clone()).collect();
        let proposals = self.proposals(&ids)?;
        let sets: Vec<(String, i64)> = self.with(|db| {
            let mut st =
                db.prepare("SELECT body, cleared FROM question_sets WHERE project_id = ?1")?;
            let rows = st.query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect()
        })?;
        let sets = sets
            .iter()
            .filter_map(|(b, c)| Some((uj::<QuestionSet>(b)?, *c != 0)))
            .collect();
        Ok(LearningRows {
            plans,
            proposals,
            question_sets: sets,
            known: self.knowledge(project_id)?,
        })
    }

    /// Everything recorded about what the person knows in a project, oldest first.
    pub fn knowledge(&self, project_id: &str) -> Result<Vec<Known>> {
        self.with(|db| {
            let mut st = db.prepare(
                "SELECT file, symbol, hash, how, at, step_id FROM knowledge WHERE project_id = ?1 ORDER BY at, rowid",
            )?;
            let rows = st.query_map(params![project_id], |r| {
                Ok((
                    r.get::<_, String>(3)?,
                    Known {
                        file: r.get(0)?,
                        symbol: r.get(1)?,
                        hash: r.get(2)?,
                        how: How::Later,
                        at: r.get::<_, i64>(4)? as u64,
                        step_id: r.get(5)?,
                        text: None,
                    },
                ))
            })?;
            Ok(rows
                .collect::<rusqlite::Result<Vec<_>>>()?
                .into_iter()
                // A `how` this version does not know is left out, not guessed.
                .filter_map(|(how, k)| Some(Known { how: enum_parse(&how)?, ..k }))
                .collect())
        })
    }

    pub fn save_knowledge(&self, project_id: &str, rows: &[Known]) -> Result<()> {
        self.with(|db| {
            let tx = db.unchecked_transaction()?;
            for k in rows {
                tx.execute(
                    "INSERT INTO knowledge(project_id, file, symbol, hash, how, at, step_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(project_id, file, symbol, hash, how)
                     DO UPDATE SET at = MAX(at, ?6), step_id = COALESCE(?7, step_id)",
                    params![
                        project_id,
                        k.file,
                        k.symbol,
                        k.hash,
                        enum_str(&k.how),
                        k.at as i64,
                        k.step_id
                    ],
                )?;
                if let Some(text) = &k.text {
                    tx.execute(
                        "INSERT INTO known_code(project_id, file, symbol, text, at)
                         VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(project_id, file, symbol)
                         DO UPDATE SET text = ?4, at = ?5 WHERE at <= ?5",
                        params![project_id, k.file, k.symbol, text, k.at as i64],
                    )?;
                }
            }
            tx.commit()
        })
    }

    /// The last version of a function the person knew, and when.
    pub fn known_code(
        &self,
        project_id: &str,
        file: &str,
        symbol: &str,
    ) -> Result<Option<(String, u64)>> {
        self.with(|db| {
            db.query_row(
                "SELECT text, at FROM known_code WHERE project_id = ?1 AND file = ?2 AND symbol = ?3",
                params![project_id, file, symbol],
                |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as u64)),
            )
            .optional()
        })
    }

    /// The saved brief for a function, if it was written for exactly this code.
    pub fn brief(&self, project_id: &str, node: &str, hash: &str) -> Result<Option<LearnBrief>> {
        let b: Option<String> = self.with(|db| {
            db.query_row(
                "SELECT body FROM briefs WHERE project_id = ?1 AND node = ?2 AND hash = ?3",
                params![project_id, node, hash],
                |r| r.get(0),
            )
            .optional()
        })?;
        Ok(b.and_then(|b| uj(&b)))
    }

    /// Keeps one brief per function: a new version replaces the old one.
    pub fn save_brief(
        &self,
        project_id: &str,
        node: &str,
        hash: &str,
        b: &LearnBrief,
        at: u64,
    ) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT OR REPLACE INTO briefs(project_id, node, hash, body, at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![project_id, node, hash, j(b), at as i64],
            )
        })?;
        Ok(())
    }

    pub fn save_proposal(&self, plan_id: &str, p: &StoredProposal, at: u64) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO proposals(step_id, plan_id, body, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(step_id) DO UPDATE SET body = ?3, updated_at = ?4",
                params![p.step.id, plan_id, j(p), at as i64],
            )
        })?;
        Ok(())
    }

    pub fn proposals(&self, plan_ids: &[String]) -> Result<Vec<StoredProposal>> {
        let mut out = vec![];
        for pid in plan_ids {
            let rows: Vec<String> = self.with(|db| {
                let mut st = db.prepare("SELECT body FROM proposals WHERE plan_id = ?1")?;
                let rows = st.query_map(params![pid], |r| r.get(0))?;
                rows.collect()
            })?;
            out.extend(rows.iter().filter_map(|s| uj::<StoredProposal>(s)));
        }
        Ok(out)
    }

    pub fn save_checkpoint(
        &self,
        project_id: &str,
        step_id: &str,
        before: &str,
        after: &str,
        at: u64,
    ) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT OR REPLACE INTO checkpoints(step_id, project_id, before_ref, after_ref, at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![step_id, project_id, before, after, at as i64],
            )
        })?;
        Ok(())
    }

    pub fn checkpoint(&self, step_id: &str) -> Result<Option<(String, String)>> {
        self.with(|db| {
            db.query_row(
                "SELECT before_ref, after_ref FROM checkpoints WHERE step_id = ?1",
                params![step_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
        })
    }

    pub fn save_question_set(
        &self,
        project_id: &str,
        set: &QuestionSet,
        attempts: &std::collections::HashMap<Id, u32>,
        cleared: bool,
    ) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO question_sets(id, thread_id, project_id, body, attempts, cleared) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET attempts = ?5, cleared = ?6",
                params![set.id, set.thread_id, project_id, j(set), j(attempts), cleared as i64],
            )
        })?;
        Ok(())
    }

    /// (set, project id, attempts, cleared)
    #[allow(clippy::type_complexity)]
    pub fn question_sets(
        &self,
    ) -> Result<
        Vec<(
            QuestionSet,
            String,
            std::collections::HashMap<Id, u32>,
            bool,
        )>,
    > {
        let rows: Vec<(String, String, String, i64)> = self.with(|db| {
            let mut st =
                db.prepare("SELECT body, project_id, attempts, cleared FROM question_sets")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            rows.collect()
        })?;
        Ok(rows
            .into_iter()
            .filter_map(|(b, p, a, c)| Some((uj(&b)?, p, uj(&a).unwrap_or_default(), c != 0)))
            .collect())
    }

    // ---- events, usage, tuning log

    pub fn add_event(&self, thread_id: Option<&str>, at: u64, ev: &ServerEvent) -> Result<()> {
        let body = serde_json::to_value(ev)?;
        let ty = body["type"].as_str().unwrap_or("").to_string();
        self.with(|db| {
            db.execute(
                "INSERT INTO events(thread_id, at, type, body) VALUES (?1, ?2, ?3, ?4)",
                params![thread_id, at as i64, ty, body.to_string()],
            )
        })?;
        Ok(())
    }

    pub fn events(&self, thread_id: &str) -> Result<Vec<(u64, ServerEvent)>> {
        let rows: Vec<(i64, String)> = self.with(|db| {
            let mut st =
                db.prepare("SELECT at, body FROM events WHERE thread_id = ?1 ORDER BY seq")?;
            let rows = st.query_map(params![thread_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect()
        })?;
        Ok(rows
            .into_iter()
            .filter_map(|(at, b)| Some((at as u64, uj(&b)?)))
            .collect())
    }

    pub fn bump_usage(&self, model: &str, day: u64) -> Result<u32> {
        self.with(|db| {
            db.execute(
                "INSERT INTO usage(model, day, requests) VALUES (?1, ?2, 1) ON CONFLICT(model, day) DO UPDATE SET requests = requests + 1",
                params![model, day as i64],
            )?;
            db.query_row("SELECT requests FROM usage WHERE model = ?1 AND day = ?2", params![model, day as i64], |r| r.get::<_, i64>(0))
                .map(|n| n as u32)
        })
    }

    /// When each step's checkpoint was taken.
    pub fn checkpoint_times(&self, step_ids: &[String]) -> Result<Vec<(String, u64)>> {
        let mut out = vec![];
        for id in step_ids {
            let at: Option<i64> = self.with(|db| {
                db.query_row(
                    "SELECT at FROM checkpoints WHERE step_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
            })?;
            if let Some(at) = at {
                out.push((id.clone(), at as u64));
            }
        }
        Ok(out)
    }

    /// Remembers what a rewind replaced, so it can be undone.
    pub fn save_rewind(&self, r: &Rewind) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO rewinds(id, project_id, step_id, snapshot_ref, files, plan, at, after_ref) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![r.id, r.project_id, r.step_id, r.snapshot_ref, j(&r.files), j(&r.plan), r.at as i64, r.after_ref],
            )
        })?;
        Ok(())
    }

    /// The latest rewind to this step that has not been undone.
    pub fn open_rewind(&self, step_id: &str) -> Result<Option<Rewind>> {
        type Row = (String, String, String, String, String, i64, Option<String>);
        let row: Option<Row> = self.with(|db| {
            db.query_row(
                "SELECT id, project_id, snapshot_ref, files, plan, at, after_ref FROM rewinds WHERE step_id = ?1 AND undone = 0 ORDER BY at DESC LIMIT 1",
                params![step_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .optional()
        })?;
        Ok(row.and_then(
            |(id, project_id, snapshot_ref, files, plan, at, after_ref)| {
                Some(Rewind {
                    id,
                    project_id,
                    step_id: step_id.into(),
                    snapshot_ref,
                    after_ref,
                    files: uj(&files)?,
                    plan: uj(&plan)?,
                    at: at as u64,
                })
            },
        ))
    }

    /// Records the snapshot taken right after a rewind.
    pub fn set_rewind_after(&self, id: &str, after_ref: &str) -> Result<()> {
        self.with(|db| {
            db.execute(
                "UPDATE rewinds SET after_ref = ?2 WHERE id = ?1",
                params![id, after_ref],
            )
        })?;
        Ok(())
    }

    pub fn mark_rewind_undone(&self, id: &str) -> Result<()> {
        self.with(|db| db.execute("UPDATE rewinds SET undone = 1 WHERE id = ?1", params![id]))?;
        Ok(())
    }

    pub fn save_walkthrough(&self, w: &Walkthrough) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO walkthroughs(id, project_id, body, created_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET body = ?3",
                params![w.id, w.project_id, j(w), w.created_at as i64],
            )
        })?;
        Ok(())
    }

    pub fn walkthrough(&self, id: &str) -> Result<Option<Walkthrough>> {
        let s: Option<String> = self.with(|db| {
            db.query_row(
                "SELECT body FROM walkthroughs WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
        })?;
        Ok(s.and_then(|s| uj(&s)))
    }

    /// Newest first.
    pub fn walkthroughs(&self, project_id: &str) -> Result<Vec<Walkthrough>> {
        let rows: Vec<String> = self.with(|db| {
            let mut st = db.prepare(
                "SELECT body FROM walkthroughs WHERE project_id = ?1 ORDER BY created_at DESC",
            )?;
            let rows = st.query_map(params![project_id], |r| r.get(0))?;
            rows.collect()
        })?;
        Ok(rows.iter().filter_map(|s| uj(s)).collect())
    }

    /// Requests per model per day since `from_day` (days since the Unix epoch).
    pub fn usage_since(&self, from_day: u64) -> Result<Vec<UsageDay>> {
        self.with(|db| {
            let mut st = db.prepare(
                "SELECT model, day, requests FROM usage WHERE day >= ?1 ORDER BY day DESC, model",
            )?;
            let rows = st.query_map(params![from_day as i64], |r| {
                Ok(UsageDay {
                    model: r.get(0)?,
                    day: r.get::<_, i64>(1)? as u64,
                    requests: r.get::<_, i64>(2)? as u32,
                })
            })?;
            rows.collect()
        })
    }

    /// One-time import of the JSONL logs the engine wrote before the store
    /// existed. Each file is renamed to `*.imported` afterwards.
    pub fn import_legacy(&self, data_dir: &Path) -> Result<usize> {
        let mut n = 0;
        let events = data_dir.join("events.jsonl");
        if let Ok(text) = std::fs::read_to_string(&events) {
            for line in text.lines() {
                let Some(ev) = uj::<ServerEvent>(line) else {
                    continue;
                };
                let v = serde_json::to_value(&ev).unwrap_or_default();
                let thread = v["threadId"]
                    .as_str()
                    .or(v["plan"]["threadId"].as_str())
                    .or(v["thread"]["id"].as_str())
                    .or(v["set"]["threadId"].as_str())
                    .map(String::from);
                self.add_event(thread.as_deref(), 0, &ev)?;
                n += 1;
            }
            std::fs::rename(&events, data_dir.join("events.jsonl.imported"))?;
        }
        let tuning = data_dir.join("tier-corrections.jsonl");
        if let Ok(text) = std::fs::read_to_string(&tuning) {
            for line in text.lines() {
                let Some(v) = uj::<serde_json::Value>(line) else {
                    continue;
                };
                let at = v["at"].as_u64().unwrap_or(0);
                let kind = v["kind"].as_str().unwrap_or("unknown").to_string();
                self.log_tuning(at, &kind, &v)?;
                n += 1;
            }
            std::fs::rename(&tuning, data_dir.join("tier-corrections.jsonl.imported"))?;
        }
        Ok(n)
    }

    // ---- agent metrics (metrics.rs)

    pub fn add_metric(&self, m: &MetricRow) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO agent_metrics(at, thread_id, step_id, model, harness, kind, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![m.at as i64, m.thread_id, m.step_id, m.model, m.harness, m.kind, m.detail],
            )
        })?;
        Ok(())
    }

    /// Metric rows since `since` (ms), oldest first.
    pub fn metrics_since(&self, since: u64) -> Result<Vec<MetricRow>> {
        self.with(|db| {
            let mut st = db.prepare(
                "SELECT at, thread_id, step_id, model, harness, kind, detail FROM agent_metrics WHERE at >= ?1 ORDER BY seq",
            )?;
            let rows = st.query_map(params![since as i64], |r| {
                Ok(MetricRow {
                    at: r.get::<_, i64>(0)? as u64,
                    thread_id: r.get(1)?,
                    step_id: r.get(2)?,
                    model: r.get(3)?,
                    harness: r.get(4)?,
                    kind: r.get(5)?,
                    detail: r.get(6)?,
                })
            })?;
            rows.collect()
        })
    }

    /// The model and harness of a thread's latest `message` metric.
    pub fn metric_thread_model(&self, thread_id: &str) -> Result<Option<(String, String)>> {
        self.with(|db| {
            db.query_row(
                "SELECT model, harness FROM agent_metrics WHERE thread_id = ?1 AND kind = 'message' ORDER BY seq DESC LIMIT 1",
                params![thread_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
        })
    }

    /// Stored proposals for these steps (hunks with their decisions).
    pub fn proposals_for_steps(&self, step_ids: &[String]) -> Result<Vec<StoredProposal>> {
        let mut out = vec![];
        for id in step_ids {
            let body: Option<String> = self.with(|db| {
                db.query_row(
                    "SELECT body FROM proposals WHERE step_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
            })?;
            out.extend(body.and_then(|b| uj::<StoredProposal>(&b)));
        }
        Ok(out)
    }

    pub fn log_tuning(&self, at: u64, kind: &str, body: &serde_json::Value) -> Result<()> {
        self.with(|db| {
            db.execute(
                "INSERT INTO tier_corrections(at, kind, body) VALUES (?1, ?2, ?3)",
                params![at as i64, kind, body.to_string()],
            )
        })?;
        Ok(())
    }
}

/// A rewind veeria can reverse: the working tree before it (a git ref) and the
/// plan as it was.
#[derive(Debug, Clone)]
pub struct Rewind {
    pub id: String,
    pub project_id: String,
    pub step_id: String,
    pub snapshot_ref: String,
    /// The working tree right after the rewind (None for rewinds before VEE-080).
    pub after_ref: Option<String>,
    pub files: Vec<String>,
    pub plan: Plan,
    pub at: u64,
}

/// A thread row with timestamps (for threads_list).
pub type ThreadSummary = veeria_protocol::ThreadSummary;

fn row_thread(r: &rusqlite::Row) -> rusqlite::Result<ThreadSummary> {
    Ok(ThreadSummary {
        thread: Thread {
            id: r.get(0)?,
            project_id: r.get(1)?,
            title: r.get(2)?,
            mode: enum_parse(&r.get::<_, String>(3)?).unwrap_or(ThreadMode::Review),
            status: enum_parse(&r.get::<_, String>(4)?).unwrap_or(ThreadStatus::Idle),
        },
        created_at: r.get::<_, i64>(5)? as u64,
        updated_at: r.get::<_, i64>(6)? as u64,
        message_count: r.get::<_, i64>(7)? as u32,
    })
}

/// One measurement of an agent run (see metrics.rs for the kinds).
#[derive(Debug, Clone, PartialEq)]
pub struct MetricRow {
    pub at: u64,
    pub thread_id: String,
    pub step_id: Option<String>,
    pub model: String,
    pub harness: String,
    pub kind: String,
    pub detail: Option<String>,
}

/// See [`Store::learning`].
pub struct LearningRows {
    pub plans: Vec<(Plan, u64)>,
    pub proposals: Vec<StoredProposal>,
    pub question_sets: Vec<(QuestionSet, bool)>,
    pub known: Vec<Known>,
}

/// What the gate keeps per step, in a form that survives restarts.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProposal {
    pub step: Step,
    pub before: String,
    pub after: String,
    pub hunks: Vec<Hunk>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rename_delete_and_forget() {
        let s = Store::memory().unwrap();
        let p = Project {
            id: "proj_1".into(),
            name: "shop".into(),
            root_path: "/x/shop".into(),
            languages: vec![],
            branch: "main".into(),
            worktree_of: None,
        };
        s.upsert_project(&p, 1).unwrap();
        let t = |id: &str| Thread {
            id: id.into(),
            project_id: "proj_1".into(),
            title: "chat".into(),
            mode: ThreadMode::Review,
            status: ThreadStatus::Idle,
        };
        s.upsert_thread(&t("thr_1"), 2).unwrap();
        s.upsert_thread(&t("thr_2"), 2).unwrap();
        for th in ["thr_1", "thr_2"] {
            s.add_message(&format!("m_{th}"), th, "user", "hi", None, 3)
                .unwrap();
            s.add_event(
                Some(th),
                4,
                &ServerEvent::AgentError {
                    thread_id: th.into(),
                    message: "x".into(),
                },
            )
            .unwrap();
        }

        assert!(s.rename_thread("thr_1", "Fix the cart total", 5).unwrap());
        let got = s.thread("thr_1").unwrap().unwrap();
        assert_eq!(got.thread.title, "Fix the cart total");
        assert_eq!(got.updated_at, 5);
        assert!(!s.rename_thread("nope", "x", 5).unwrap());

        assert!(s.delete_thread("thr_1").unwrap());
        assert!(s.thread("thr_1").unwrap().is_none());
        assert!(s.messages("thr_1").unwrap().is_empty());
        assert!(s.events("thr_1").unwrap().is_empty());
        assert!(!s.delete_thread("thr_1").unwrap());
        // The other thread is untouched.
        assert_eq!(s.messages("thr_2").unwrap().len(), 1);
        assert_eq!(s.events("thr_2").unwrap().len(), 1);
        assert_eq!(s.threads("proj_1").unwrap().len(), 1);

        assert!(s.hide_project("proj_1").unwrap());
        assert!(s.recent_projects(10).unwrap().is_empty());
        assert!(!s.hide_project("nope").unwrap());
        // Opening it again brings it back, threads and all.
        s.upsert_project(&p, 6).unwrap();
        assert_eq!(s.recent_projects(10).unwrap().len(), 1);
        assert_eq!(s.threads("proj_1").unwrap().len(), 1);
    }

    #[test]
    fn roundtrip() {
        let s = Store::memory().unwrap();
        let p = Project {
            id: "proj_1".into(),
            name: "shop".into(),
            root_path: "/x/shop".into(),
            languages: vec![],
            branch: "main".into(),
            worktree_of: None,
        };
        s.upsert_project(&p, 1).unwrap();
        assert_eq!(s.project_settings("proj_1").unwrap(), None);
        let ps = ProjectSettings {
            review_everything: true,
            ..Default::default()
        };
        s.set_project_settings("proj_1", &ps).unwrap();
        s.upsert_project(&p, 2).unwrap();
        assert_eq!(s.project_settings("proj_1").unwrap(), Some(ps));
        assert_eq!(s.app_settings().unwrap(), AppSettings::default());
        let a = AppSettings {
            minimap: true,
            ..Default::default()
        };
        s.set_app_settings(&a).unwrap();
        assert!(s.app_settings().unwrap().minimap);
        assert_eq!(s.recent_projects(10).unwrap()[0].name, "shop");
        let t = Thread {
            id: "thr_1".into(),
            project_id: "proj_1".into(),
            title: "login".into(),
            mode: ThreadMode::Review,
            status: ThreadStatus::Idle,
        };
        s.upsert_thread(&t, 2).unwrap();
        s.add_message("m1", "thr_1", "user", "add login", None, 3)
            .unwrap();
        s.add_message(
            "m2",
            "thr_1",
            "assistant",
            "done",
            Some("opencode/big-pickle"),
            4,
        )
        .unwrap();
        assert_eq!(s.messages("thr_1").unwrap().len(), 2);
        let th = s.threads("proj_1").unwrap();
        assert_eq!(th[0].updated_at, 4);
        assert_eq!(th[0].message_count, 2);
        s.add_event(
            Some("thr_1"),
            5,
            &ServerEvent::AgentError {
                thread_id: "thr_1".into(),
                message: "x".into(),
            },
        )
        .unwrap();
        assert_eq!(s.events("thr_1").unwrap().len(), 1);
        assert_eq!(s.bump_usage("m", 1).unwrap(), 1);
        assert_eq!(s.bump_usage("m", 1).unwrap(), 2);
        assert_eq!(s.usage_since(0).unwrap()[0].requests, 2);
        let w = Walkthrough {
            id: "wt_1".into(),
            project_id: "proj_1".into(),
            title: "t".into(),
            entry: "f".into(),
            stops: vec![],
            notes_ready: false,
            created_at: 9,
        };
        s.save_walkthrough(&w).unwrap();
        s.save_walkthrough(&Walkthrough {
            notes_ready: true,
            ..w.clone()
        })
        .unwrap();
        assert!(s.walkthrough("wt_1").unwrap().unwrap().notes_ready);
        assert_eq!(s.walkthroughs("proj_1").unwrap().len(), 1);
    }

    /// A veeria.db as an older veeria left it: migrations 1 to `version` applied.
    fn db_at_version(path: &Path, version: usize) -> Connection {
        let db = Connection::open(path).unwrap();
        db.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
        )
        .unwrap();
        for (i, sql) in MIGRATIONS[..version].iter().enumerate() {
            db.execute_batch(sql).unwrap();
            db.execute(
                "INSERT INTO schema_migrations VALUES (?1, 0)",
                params![i as i64 + 1],
            )
            .unwrap();
        }
        db
    }

    #[test]
    fn every_past_schema_upgrades_with_its_data() {
        let plan = Plan {
            id: "plan_1".into(),
            thread_id: "thr_1".into(),
            goal: "g".into(),
            entry_symbol: "f".into(),
            steps: vec![],
            status: PlanStatus::Done,
        };
        let ev = ServerEvent::AgentError {
            thread_id: "thr_1".into(),
            message: "old event".into(),
        };
        for version in 1..MIGRATIONS.len() {
            let d = tempfile::tempdir().unwrap();
            let path = d.path().join("veeria.db");
            {
                let db = db_at_version(&path, version);
                // Rows written with the columns that existed at that version.
                db.execute_batch(&format!(
                    "INSERT INTO projects(id, root_path, name, settings, opened_at) VALUES ('proj_1', '/x/shop', 'shop', 'null', 10);
                     INSERT INTO projects(id, root_path, name, settings, opened_at) VALUES ('proj_2', '/x/old', 'old', 'null', 5);
                     INSERT INTO threads VALUES ('thr_1', 'proj_1', 'Fix the cart', 'review', 'idle', 1, 2);
                     INSERT INTO messages VALUES ('m1', 'thr_1', 'user', 'hello', NULL, 3);
                     INSERT INTO plans VALUES ('plan_1', 'thr_1', 'proj_1', '{plan}', 4);
                     INSERT INTO checkpoints VALUES ('step_1', 'proj_1', 'refs/before', 'refs/after', 5);
                     INSERT INTO events(thread_id, at, type, body) VALUES ('thr_1', 6, 'agent.error', '{ev}');
                     INSERT INTO usage VALUES ('opencode/big-pickle', 20000, 7);",
                    plan = j(&plan).replace('\'', "''"),
                    ev = j(&ev).replace('\'', "''"),
                ))
                .unwrap();
                if version >= 3 {
                    db.execute(
                        "INSERT INTO rewinds(id, project_id, step_id, snapshot_ref, files, plan, at) VALUES ('rw_1', 'proj_1', 'step_1', 'refs/snap', ?1, ?2, 8)",
                        params![j(&vec!["a.py".to_string()]), j(&plan)],
                    )
                    .unwrap();
                }
                if version >= 4 {
                    db.execute("UPDATE projects SET hidden = 1 WHERE id = 'proj_2'", [])
                        .unwrap();
                }
            }

            let s =
                Store::open(&path).unwrap_or_else(|e| panic!("opening a v{version} file: {e:#}"));
            assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION, "v{version}");
            let recent: Vec<_> = s
                .recent_projects(10)
                .unwrap()
                .into_iter()
                .map(|p| p.id)
                .collect();
            if version >= 4 {
                assert_eq!(
                    recent,
                    vec!["proj_1"],
                    "v{version}: a hidden project stays hidden"
                );
            } else {
                assert_eq!(recent, vec!["proj_1", "proj_2"], "v{version}");
            }
            assert_eq!(
                s.project_root("proj_1").unwrap().as_deref(),
                Some("/x/shop")
            );
            let threads = s.threads("proj_1").unwrap();
            assert_eq!(threads.len(), 1, "v{version}");
            assert_eq!(threads[0].thread.title, "Fix the cart");
            assert_eq!(s.messages("thr_1").unwrap().len(), 1, "v{version}");
            assert_eq!(s.events("thr_1").unwrap().len(), 1, "v{version}");
            assert_eq!(s.plans("proj_1").unwrap().len(), 1, "v{version}");
            assert_eq!(
                s.checkpoint("step_1").unwrap(),
                Some(("refs/before".into(), "refs/after".into()))
            );
            assert_eq!(s.usage_since(0).unwrap().len(), 1, "v{version}");
            let rw = s.open_rewind("step_1").unwrap();
            if version >= 3 {
                let rw = rw.expect("the rewind survives the upgrade");
                assert_eq!(rw.files, vec!["a.py".to_string()]);
                assert_eq!(
                    rw.after_ref, None,
                    "v{version}: no after snapshot before v5"
                );
            } else {
                assert!(rw.is_none());
            }
            // The upgraded file takes new writes from every later migration.
            assert!(s.hide_project("proj_1").unwrap());
            s.set_rewind_after("rw_1", "refs/after2").unwrap();
            drop(s);
            // And opening it again changes nothing.
            let s = Store::open(&path).unwrap();
            assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
            assert!(s
                .recent_projects(10)
                .unwrap()
                .iter()
                .all(|p| p.id != "proj_1"));
        }
    }

    #[test]
    fn a_failing_migration_leaves_the_file_at_its_old_version() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("veeria.db");
        let last = MIGRATIONS.len();
        {
            let db = db_at_version(&path, last - 1);
            db.execute_batch(
                "INSERT INTO projects(id, root_path, name, settings, opened_at) VALUES ('proj_1', '/x/shop', 'shop', 'null', 10);",
            )
            .unwrap();
            // Something the last migration does not expect (here: what it adds already exists).
            let sql = MIGRATIONS[last - 1];
            db.execute_batch(sql).unwrap();
        }
        assert!(Store::open(&path).is_err());
        let db = Connection::open(&path).unwrap();
        let v: i64 = db
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(v, last as i64 - 1, "the failed step is not recorded");
        let n: i64 = db
            .query_row("SELECT COUNT(*) FROM projects", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1, "the data is untouched");
    }

    #[test]
    fn migrations_run_once_and_refuse_newer_files() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("veeria.db");
        let s = Store::open(&path).unwrap();
        assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
        drop(s);
        // Reopening applies nothing new.
        let s = Store::open(&path).unwrap();
        let n: i64 = s
            .with(|db| db.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0)))
            .unwrap();
        assert_eq!(n, SCHEMA_VERSION);
        s.with(|db| db.execute("INSERT INTO schema_migrations VALUES (999, 0)", []))
            .unwrap();
        drop(s);
        let err = Store::open(&path).err().unwrap().to_string();
        assert!(err.contains("newer veeria"), "{err}");
    }

    #[test]
    fn imports_legacy_jsonl_once() {
        let d = tempfile::tempdir().unwrap();
        let ev = ServerEvent::AgentError {
            thread_id: "thr_9".into(),
            message: "x".into(),
        };
        std::fs::write(
            d.path().join("events.jsonl"),
            format!("{}\nnot json\n", serde_json::to_string(&ev).unwrap()),
        )
        .unwrap();
        std::fs::write(
            d.path().join("tier-corrections.jsonl"),
            "{\"kind\":\"rejected-routine\",\"at\":5}\n",
        )
        .unwrap();
        let s = Store::memory().unwrap();
        assert_eq!(s.import_legacy(d.path()).unwrap(), 2);
        assert_eq!(s.events("thr_9").unwrap().len(), 1);
        assert!(d.path().join("events.jsonl.imported").exists());
        assert_eq!(s.import_legacy(d.path()).unwrap(), 0);
    }

    #[test]
    fn a_long_thread_loads_fast() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(&d.path().join("veeria.db")).unwrap();
        let t = Thread {
            id: "thr_1".into(),
            project_id: "p".into(),
            title: "big".into(),
            mode: ThreadMode::Review,
            status: ThreadStatus::Idle,
        };
        s.upsert_thread(&t, 1).unwrap();
        let text = "a fairly ordinary agent reply about a function and why it changed. ".repeat(8);
        s.with(|db| {
            let tx = db.unchecked_transaction()?;
            for i in 0..1000u64 {
                tx.execute("INSERT INTO messages(id, thread_id, role, text, model, at) VALUES (?1, 'thr_1', 'assistant', ?2, NULL, ?3)", params![format!("m{i}"), text, i as i64])?;
                let ev = ServerEvent::AgentTool { thread_id: "thr_1".into(), activity: ToolActivity { id: format!("t{i}"), label: "read app/cart.py".into(), state: ToolState::Done } };
                tx.execute("INSERT INTO events(thread_id, at, type, body) VALUES ('thr_1', ?1, 'agent.tool', ?2)", params![i as i64, serde_json::to_string(&ev).unwrap()])?;
            }
            tx.commit()
        })
        .unwrap();
        let t0 = std::time::Instant::now();
        let m = s.messages("thr_1").unwrap();
        let e = s.events("thr_1").unwrap();
        let took = t0.elapsed();
        assert_eq!((m.len(), e.len()), (1000, 1000));
        assert!(took.as_millis() < 200, "took {took:?}");
    }
}
