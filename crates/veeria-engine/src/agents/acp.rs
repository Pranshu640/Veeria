//! Gemini CLI (`gemini --acp`) and Antigravity CLI (`agy acp`) over the Agent
//! Client Protocol, signed in with the person's own Google login.
//!
//! veeria offers no file system or terminal to the agent, passes its tools as an
//! MCP server, and answers permission requests itself: veeria's tools and reads
//! are allowed, edits and commands are refused.

use super::rpc::{Incoming, Peer};
use super::{AgentEvent, Found, Kind, Start};
use crate::attach::FilePart;
use crate::LockExt;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::process::Child;
use veeria_protocol::{AgentCliState, ToolState};

pub struct Acp {
    kind: Kind,
    peer: Arc<Peer>,
    _child: tokio::sync::Mutex<Child>,
    start: Start,
    session: tokio::sync::Mutex<Option<String>>,
    model: Mutex<Option<String>>,
    /// The id of the assistant message being written, per turn.
    message: Arc<Mutex<String>>,
    turns: AtomicU64,
    /// The person pressed Stop for the turn being prepared or run.
    stop: AtomicBool,
    /// The agent's promptCapabilities: (image, embeddedContext).
    caps: (bool, bool),
}

/// How long an ACP agent may take to answer a startup call.
const STARTUP: std::time::Duration = std::time::Duration::from_secs(90);

fn args(kind: Kind) -> &'static [&'static str] {
    match kind {
        Kind::Antigravity => &["acp"],
        _ => &["--acp"],
    }
}

async fn spawn(
    kind: Kind,
    bin: &Path,
    cwd: &Path,
    model: Option<&str>,
) -> Result<(
    Child,
    Arc<Peer>,
    tokio::sync::mpsc::UnboundedReceiver<Incoming>,
    Arc<Mutex<String>>,
    Value,
)> {
    let mut cmd = super::command(bin);
    cmd.args(args(kind)).current_dir(cwd);
    if let (Kind::Gemini, Some(m)) = (kind, model) {
        cmd.args(["--model", m]);
    }
    let mut child = cmd.spawn()?;
    let stderr = super::tail_stderr(child.stderr.take());
    let (peer, rx) = Peer::start(
        child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?,
        child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?,
    );
    let init = peer
        .request_within(
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
            "clientInfo": {"name": "veeria", "version": env!("CARGO_PKG_VERSION")},
        }),
        STARTUP,
    )
    .await
    .map_err(|e| {
        let tail = stderr.lk().clone();
        anyhow!("{} did not start: {e}. {}", kind.name(), tail.trim())
    })?;
    Ok((child, peer, rx, stderr, init))
}

/// True when an error means "sign in first".
pub fn is_auth_error(msg: &str) -> bool {
    let m = msg.to_lowercase();
    [
        "auth",
        "sign in",
        "log in",
        "login",
        "api key",
        "credential",
        "not logged",
    ]
    .iter()
    .any(|w| m.contains(w))
}

pub async fn probe(kind: Kind, bin: &Path) -> Result<Found> {
    let dir = std::env::temp_dir();
    let (_child, peer, _rx, _, _) = spawn(kind, bin, &dir, None).await?;
    match peer
        .request("session/new", json!({"cwd": dir, "mcpServers": []}))
        .await
    {
        Ok(r) => {
            let mut models: Vec<(String, String)> = r["models"]["availableModels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|m| {
                    let id = m["modelId"].as_str()?;
                    Some((id.to_string(), m["name"].as_str().unwrap_or(id).to_string()))
                })
                .collect();
            if models.is_empty() && kind == Kind::Gemini {
                models = list_gemini_models(bin).await;
            }
            if models.is_empty() {
                models.push(("default".into(), format!("{} default model", kind.name())));
            }
            if let Some(s) = r["sessionId"].as_str() {
                let _ = peer.notify("session/cancel", json!({"sessionId": s})).await;
            }
            Ok((AgentCliState::Ready, None, models))
        }
        Err(e) if is_auth_error(&e.to_string()) => Ok((AgentCliState::SignedOut, None, vec![])),
        Err(e) => Err(e),
    }
}

/// `gemini --list-models` prints "id (Name)" lines.
async fn list_gemini_models(bin: &Path) -> Vec<(String, String)> {
    let Ok(out) = super::command(bin)
        .arg("--list-models")
        .stdin(std::process::Stdio::null())
        .output()
        .await
    else {
        return vec![];
    };
    parse_model_list(&String::from_utf8_lossy(&out.stdout))
}

pub fn parse_model_list(s: &str) -> Vec<(String, String)> {
    s.lines()
        .filter(|l| !l.starts_with(' ') && !l.starts_with('\t'))
        .filter_map(|l| {
            let (id, rest) = l.trim().split_once(" (")?;
            let name = rest.strip_suffix(')')?;
            (!id.is_empty() && !id.contains(' ')).then(|| (id.to_string(), name.to_string()))
        })
        .collect()
}

/// An ACP prompt: the text, then images and PDFs (VEE-068).
pub fn prompt_blocks(text: &str, files: &[FilePart]) -> Value {
    let mut v = vec![json!({"type": "text", "text": text})];
    for f in files {
        if f.is_image() {
            v.push(json!({"type": "image", "mimeType": f.mime, "data": f.base64()}));
        } else if f.is_pdf() {
            v.push(json!({"type": "resource", "resource": {
                "uri": format!("file:///{}", f.filename),
                "mimeType": f.mime,
                "blob": f.base64(),
            }}));
        }
    }
    Value::Array(v)
}

impl Acp {
    pub async fn start(kind: Kind, bin: &Path, start: Start) -> Result<Acp> {
        let model = (start.model != "default").then(|| start.model.clone());
        let (child, peer, rx, stderr, init) =
            spawn(kind, bin, &start.cwd, model.as_deref()).await?;
        let pc = &init["agentCapabilities"]["promptCapabilities"];
        let caps = (
            pc["image"].as_bool().unwrap_or(false),
            pc["embeddedContext"].as_bool().unwrap_or(false),
        );
        // Only Gemini CLI takes the model at start; Antigravity gets it with
        // session/set_model before the first prompt.
        let model = if kind == Kind::Gemini { model } else { None };
        let message: Arc<Mutex<String>> = Default::default();
        tokio::spawn(pump(
            rx,
            peer.clone(),
            start.clone(),
            message.clone(),
            stderr,
        ));
        Ok(Acp {
            kind,
            peer,
            _child: tokio::sync::Mutex::new(child),
            start,
            session: Default::default(),
            model: Mutex::new(model),
            message,
            turns: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            caps,
        })
    }

    pub fn kind(&self) -> Kind {
        self.kind
    }

    /// Images go as image blocks, PDFs as embedded resources, if the agent says it takes them.
    pub fn accepts(&self, f: &FilePart) -> bool {
        (f.is_image() && self.caps.0) || (f.is_pdf() && self.caps.1)
    }

    async fn session_id(&self) -> Result<(String, bool)> {
        let mut s = self.session.lock().await;
        if let Some(id) = &*s {
            return Ok((id.clone(), false));
        }
        let r = self
            .peer
            .request_within(
                "session/new",
                json!({
                    "cwd": self.start.cwd,
                    "mcpServers": [{"type": "http", "name": "veeria", "url": self.start.mcp_url, "headers": []}],
                }),
                STARTUP,
            )
            .await
            .map_err(|e| {
                if is_auth_error(&e.to_string()) {
                    anyhow!("{} is not signed in ({e}). Run `{}` in a terminal, then try again.", self.kind.name(), self.kind.login_hint())
                } else {
                    e
                }
            })?;
        let id = r["sessionId"]
            .as_str()
            .ok_or_else(|| anyhow!("{} started no session", self.kind.name()))?
            .to_string();
        *s = Some(id.clone());
        Ok((id, true))
    }

    /// A new turn is coming: forget an earlier Stop. Called before the turn's task starts.
    pub fn begin(&self) {
        self.stop.store(false, Ordering::SeqCst);
    }

    /// Runs one turn to its end (the request answers when the turn is over).
    pub async fn prompt(&self, model: &str, text: &str, files: &[FilePart]) {
        let send = |ev: AgentEvent| {
            let _ = self.start.events.send((self.start.session.clone(), ev));
        };
        send(AgentEvent::Busy);
        let (session, fresh) = match self.session_id().await {
            Ok(s) => s,
            Err(e) => {
                send(AgentEvent::Error(e.to_string()));
                send(AgentEvent::Idle);
                return;
            }
        };
        let switch = model != "default" && self.model.lk().as_deref() != Some(model);
        if switch {
            match self
                .peer
                .request(
                    "session/set_model",
                    json!({"sessionId": session, "modelId": model}),
                )
                .await
            {
                Ok(_) => *self.model.lk() = Some(model.to_string()),
                Err(e) => {
                    // Never answer on another model than the one picked.
                    send(AgentEvent::Error(format!(
                        "could not switch to {model}: {e}. Pick another model and send again."
                    )));
                    send(AgentEvent::Idle);
                    return;
                }
            }
        }
        if self.stop.load(Ordering::SeqCst) {
            // Stopped while the turn was being prepared: don't send it.
            send(AgentEvent::Idle);
            return;
        }
        let n = self.turns.fetch_add(1, Ordering::Relaxed);
        let mid = format!("{}-{n}", self.start.session);
        *self.message.lk() = mid.clone();
        // ACP has no system prompt: veeria's instructions lead the first message.
        let text = if fresh {
            format!(
                "<veeria-instructions>\n{}\n</veeria-instructions>\n\n{text}",
                self.start.instructions
            )
        } else {
            text.to_string()
        };
        let r = self
            .peer
            .request(
                "session/prompt",
                json!({"sessionId": session, "prompt": prompt_blocks(&text, files)}),
            )
            .await;
        let used = self
            .model
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| "default".into());
        let error = match r {
            Ok(v) if v["stopReason"] == "refusal" => {
                Some(format!("{} refused this request", self.kind.name()))
            }
            Ok(_) => None,
            Err(e) => Some(e.to_string()),
        };
        // Through the pump, behind the last text chunk the agent sent.
        self.peer
            .inject(json!({"done": mid, "model": used, "error": error}));
    }

    pub async fn abort(&self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(s) = self.session.lock().await.clone() {
            let _ = self
                .peer
                .notify("session/cancel", json!({"sessionId": s}))
                .await;
        }
    }
}

async fn pump(
    mut rx: tokio::sync::mpsc::UnboundedReceiver<Incoming>,
    peer: Arc<Peer>,
    start: Start,
    message: Arc<Mutex<String>>,
    stderr: Arc<Mutex<String>>,
) {
    let send = |ev: AgentEvent| {
        let _ = start.events.send((start.session.clone(), ev));
    };
    let mut labels = HashMap::new();
    while let Some(msg) = rx.recv().await {
        match msg {
            Incoming::Closed => {
                let tail = stderr.lk().clone();
                tracing::debug!("acp agent ended: {}", tail.trim());
                send(AgentEvent::Closed);
                return;
            }
            Incoming::Local(v) => {
                send(AgentEvent::MessageDone {
                    message_id: v["done"].as_str().unwrap_or("").into(),
                    model: v["model"].as_str().unwrap_or("default").into(),
                });
                if let Some(e) = v["error"].as_str() {
                    send(AgentEvent::Error(e.into()));
                }
                send(AgentEvent::Idle);
            }
            Incoming::Request { id, method, params } => {
                let r = match method.as_str() {
                    "session/request_permission" => peer.respond(id, permission(&params)).await,
                    _ => {
                        peer.respond_error(id, -32601, "not supported by veeria")
                            .await
                    }
                };
                if let Err(e) = r {
                    tracing::debug!("answering acp agent: {e}");
                }
            }
            Incoming::Notification { method, params } => {
                if method == "session/update" {
                    let mid = message.lk().clone();
                    for ev in map_update(&params["update"], &mid, &mut labels) {
                        send(ev);
                    }
                }
            }
        }
    }
}

/// veeria's tools and reads are allowed once; anything that edits, deletes,
/// moves or runs is refused.
pub fn permission(p: &Value) -> Value {
    let call = &p["toolCall"];
    let title = call["title"].as_str().unwrap_or("").trim();
    let kind = call["kind"].as_str().unwrap_or("other");
    // Edits, deletes, moves and commands are refused whatever the title says.
    let native_change = matches!(kind, "edit" | "delete" | "move" | "execute");
    let allow = !native_change
        && (is_veeria_tool(title) || matches!(kind, "read" | "search" | "think" | "fetch"));
    let want = if allow {
        ["allow_once", "allow_always"]
    } else {
        ["reject_once", "reject_always"]
    };
    let opts = p["options"].as_array().cloned().unwrap_or_default();
    let pick = want
        .iter()
        .find_map(|w| opts.iter().find(|o| o["kind"] == *w))
        .and_then(|o| o["optionId"].as_str());
    match pick {
        Some(id) => json!({"outcome": {"outcome": "selected", "optionId": id}}),
        None => json!({"outcome": {"outcome": "cancelled"}}),
    }
}

/// The five veeria MCP tools, as an ACP agent titles their calls:
/// the exact tool name, alone or followed by the server ("veeria_plan (veeria MCP Server)").
pub fn is_veeria_tool(title: &str) -> bool {
    const TOOLS: [&str; 5] = [
        "veeria_clarify",
        "veeria_plan",
        "veeria_propose",
        "veeria_questions",
        "veeria_run",
    ];
    let name = title.split([' ', '(']).next().unwrap_or("");
    let rest = title[name.len()..].trim();
    TOOLS.contains(&name) && (rest.is_empty() || rest.starts_with("(veeria"))
}

/// `labels` remembers each tool call's line: updates usually carry no title.
pub fn map_update(
    u: &Value,
    message_id: &str,
    labels: &mut HashMap<String, String>,
) -> Vec<AgentEvent> {
    match u["sessionUpdate"].as_str().unwrap_or("") {
        "agent_message_chunk" => match u["content"]["text"].as_str() {
            Some(t) => vec![AgentEvent::Delta {
                message_id: message_id.into(),
                text: t.into(),
            }],
            None => vec![],
        },
        "agent_thought_chunk" | "plan" => vec![AgentEvent::Thinking],
        "tool_call" | "tool_call_update" => {
            let state = match u["status"].as_str().unwrap_or("") {
                "completed" => ToolState::Done,
                "failed" => ToolState::Error,
                "" if u["sessionUpdate"] == "tool_call_update" => {
                    return vec![AgentEvent::Thinking]
                }
                _ => ToolState::Run,
            };
            let id = u["toolCallId"].as_str().unwrap_or("").to_string();
            let title = u["title"].as_str().unwrap_or("");
            let label = if title.is_empty() && labels.contains_key(&id) {
                labels[&id].clone()
            } else if title.contains("veeria_") {
                let tool = title
                    .split_whitespace()
                    .find(|w| w.contains("veeria_"))
                    .unwrap_or(title);
                super::claude::veeria_tool_label(
                    tool.trim_matches(|c: char| !c.is_alphanumeric() && c != '_'),
                )
            } else if title.is_empty() {
                u["kind"].as_str().unwrap_or("tool").to_string()
            } else {
                title.chars().take(80).collect()
            };
            labels.insert(id.clone(), label.clone());
            vec![AgentEvent::Tool { id, label, state }]
        }
        _ => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_map_to_veeria_events() {
        let mut l = HashMap::new();
        let mut map_update = |u: &Value, m: &str| map_update(u, m, &mut l);
        assert_eq!(
            map_update(
                &json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Hi"}}),
                "m"
            ),
            vec![AgentEvent::Delta {
                message_id: "m".into(),
                text: "Hi".into()
            }]
        );
        assert_eq!(
            map_update(
                &json!({"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "veeria_plan (veeria MCP Server)", "kind": "other", "status": "pending"}),
                "m"
            ),
            vec![AgentEvent::Tool {
                id: "t1".into(),
                label: "proposed a plan".into(),
                state: ToolState::Run
            }]
        );
        assert_eq!(
            map_update(
                &json!({"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed"}),
                "m"
            ),
            vec![AgentEvent::Tool {
                id: "t1".into(),
                label: "proposed a plan".into(),
                state: ToolState::Done
            }]
        );
        assert_eq!(
            map_update(&json!({"sessionUpdate": "agent_thought_chunk"}), "m"),
            vec![AgentEvent::Thinking]
        );
    }

    #[test]
    fn edits_are_refused_reads_and_veeria_allowed() {
        let opts = json!([
            {"optionId": "a", "kind": "allow_once", "name": "Allow"},
            {"optionId": "aa", "kind": "allow_always", "name": "Always"},
            {"optionId": "r", "kind": "reject_once", "name": "Reject"}
        ]);
        let ask = |title: &str, kind: &str| {
            permission(&json!({"toolCall": {"title": title, "kind": kind}, "options": opts}))
        };
        assert_eq!(
            ask("WriteFile src/a.ts", "edit")["outcome"]["optionId"],
            "r"
        );
        assert_eq!(ask("Shell rm -rf", "execute")["outcome"]["optionId"], "r");
        assert_eq!(ask("ReadFile src/a.ts", "read")["outcome"]["optionId"], "a");
        // A native write whose title mentions veeria is still refused.
        assert_eq!(
            ask("Writing to veeria_notes.txt", "edit")["outcome"]["optionId"],
            "r"
        );
        assert_eq!(
            ask("veeria_plan (veeria MCP Server)", "execute")["outcome"]["optionId"],
            "r"
        );
        assert_eq!(
            ask("veeria_planner (other MCP Server)", "other")["outcome"]["optionId"],
            "r"
        );
        assert_eq!(
            ask("veeria_propose (veeria MCP Server)", "other")["outcome"]["optionId"],
            "a"
        );
        let none = permission(
            &json!({"toolCall": {"title": "x", "kind": "edit"}, "options": [{"optionId": "a", "kind": "allow_once"}]}),
        );
        assert_eq!(none["outcome"]["outcome"], "cancelled");
    }

    /// A whole turn against a fake ACP agent (tests/fixtures/fake_acp.py).
    #[cfg(unix)]
    #[tokio::test]
    async fn a_turn_runs_against_an_acp_agent() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("fake-agy");
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake_acp.py");
        std::fs::write(&bin, format!("#!/bin/sh\nexec python3 {script}\n")).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (state, _, models) = probe(Kind::Antigravity, &bin).await.unwrap();
        assert_eq!(state, AgentCliState::Ready);
        assert_eq!(
            models,
            vec![("fake-pro".to_string(), "Fake Pro".to_string())]
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let start = Start {
            session: "cli_1".into(),
            cwd: dir.path().into(),
            model: "fake-pro".into(),
            instructions: "be careful".into(),
            mcp_url: "http://127.0.0.1:1/mcp/t/cli_1".into(),
            events: tx,
            key: None,
        };
        let s = Arc::new(super::super::Session::Acp(
            Acp::start(Kind::Antigravity, &bin, start).await.unwrap(),
        ));
        s.prompt("fake-pro", "add a test", &[]).await.unwrap();
        let mut evs = vec![];
        loop {
            let (sid, ev) = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(sid, "cli_1");
            let idle = ev == AgentEvent::Idle;
            evs.push(ev);
            if idle {
                break;
            }
        }
        let text: String = evs
            .iter()
            .filter_map(|e| match e {
                AgentEvent::Delta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "instructions:True edit:no");
        assert!(evs.contains(&AgentEvent::Tool {
            id: "t1".into(),
            label: "proposed a plan".into(),
            state: ToolState::Done
        }));
        assert!(evs
            .iter()
            .any(|e| matches!(e, AgentEvent::MessageDone { model, .. } if model == "fake-pro")));
        assert_eq!(evs.first(), Some(&AgentEvent::Busy));
    }

    // The fake CLI is a shell script.
    #[cfg(unix)]
    #[tokio::test]
    async fn ask_once_returns_the_answer_on_a_cli() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("fake-agy");
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake_acp.py");
        std::fs::write(&bin, format!("#!/bin/sh\nexec python3 {script}\n")).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        // Gemini's override: no other test touches it (tests share the environment).
        std::env::set_var("VEERIA_GEMINI_BIN", &bin);
        let answer = super::super::ask_once(
            Kind::Gemini,
            dir.path().into(),
            "fake-pro",
            "http://127.0.0.1:1/mcp/t/cli_2".into(),
            "cli_2".into(),
            None,
            "grade this",
            std::time::Duration::from_secs(20),
        )
        .await
        .unwrap();
        std::env::remove_var("VEERIA_GEMINI_BIN");
        assert_eq!(answer, "instructions:True edit:no");
    }

    #[test]
    fn gemini_model_list_is_parsed() {
        let out = "Available Gemini Models:\n\nauto (Auto)\n  Description:   Let Gemini CLI decide\n  Context limit: 1\n\ngemini-2.5-pro (gemini-2.5-pro)\n  Context limit: 1\n";
        assert_eq!(
            parse_model_list(out),
            vec![
                ("auto".into(), "Auto".into()),
                ("gemini-2.5-pro".into(), "gemini-2.5-pro".into())
            ]
        );
        assert!(is_auth_error(
            "Gemini API key is missing or not configured."
        ));
        assert!(is_auth_error("Authentication required"));
        assert!(!is_auth_error("rate limited"));
    }
}
