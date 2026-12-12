//! Codex through `codex app-server`: JSON-RPC over stdio, signed in with the
//! person's own `codex login` (a ChatGPT plan or an API key).
//!
//! One app-server per veeria thread. Its sandbox is read-only and every request
//! to change files or run a command outside it is declined: Codex reads with its
//! own tools and changes code only through veeria's MCP tools.

use super::rpc::{Incoming, Peer};
use super::{AgentEvent, Found, Start};
use crate::attach::FilePart;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tokio::process::Child;
use veeria_protocol::{AgentCliState, ToolState};

pub struct Codex {
    peer: Arc<Peer>,
    _child: tokio::sync::Mutex<Child>,
    start: Start,
    thread: tokio::sync::Mutex<Option<String>>,
    turn: Arc<Mutex<TurnState>>,
}

/// How long Codex may take to answer a startup call.
const STARTUP: std::time::Duration = std::time::Duration::from_secs(60);

/// The running turn, and whether the person pressed Stop for it.
#[derive(Default)]
pub struct TurnState {
    id: Option<String>,
    stop: bool,
}

/// Seconds a veeria tool call may take (it waits for the person's review).
const TOOL_TIMEOUT_SEC: u64 = 24 * 3600;

async fn spawn(
    bin: &Path,
) -> Result<(
    Child,
    Arc<Peer>,
    tokio::sync::mpsc::UnboundedReceiver<Incoming>,
    Arc<Mutex<String>>,
)> {
    let mut child = super::command(bin).arg("app-server").spawn()?;
    let stderr = super::tail_stderr(child.stderr.take());
    let (peer, rx) = Peer::start(
        child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?,
        child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?,
    );
    let init = peer
        .request_within(
            "initialize",
            json!({"clientInfo": {"name": "veeria", "title": "veeria", "version": env!("CARGO_PKG_VERSION")}}),
            STARTUP,
        )
        .await
        .map_err(|e| {
            let tail = stderr.lock().unwrap().clone();
            anyhow!("Codex did not start: {e}. {}", tail.trim())
        })?;
    tracing::debug!("codex app-server: {init}");
    peer.notify("initialized", json!({})).await?;
    Ok((child, peer, rx, stderr))
}

/// Signed in? Which models?
pub async fn probe(bin: &Path) -> Result<Found> {
    let (_child, peer, _rx, _) = spawn(bin).await?;
    let acct = peer.request("account/read", json!({})).await?;
    let account = &acct["account"];
    let detail = match account["type"].as_str() {
        Some("chatgpt") => {
            let plan = account["planType"].as_str().unwrap_or("").to_string();
            let email = account["email"].as_str().unwrap_or("").to_string();
            Some(
                [
                    email,
                    if plan.is_empty() {
                        String::new()
                    } else {
                        format!("ChatGPT {plan}")
                    },
                ]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", "),
            )
        }
        Some("apiKey") => Some("OpenAI API key".into()),
        Some(other) => Some(other.to_string()),
        None => None,
    };
    if account.is_null() && acct["requiresOpenaiAuth"].as_bool().unwrap_or(true) {
        return Ok((AgentCliState::SignedOut, None, vec![]));
    }
    let mut items: Vec<Value> = vec![];
    let mut cursor: Option<String> = None;
    // model/list is paginated; hidden models (older or special-purpose) are
    // listed too, after the rest (issue 60).
    for _ in 0..20 {
        let list = peer
            .request(
                "model/list",
                json!({"limit": 100, "includeHidden": true, "cursor": cursor}),
            )
            .await?;
        items.extend(list["data"].as_array().cloned().unwrap_or_default());
        cursor = list["nextCursor"].as_str().map(String::from);
        if cursor.is_none() {
            break;
        }
    }
    let models = model_entries(&items);
    Ok((AgentCliState::Ready, detail, models))
}

/// (id, name) for each model: shown ones first, then hidden ones, marked.
pub fn model_entries(items: &[Value]) -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    let entry = |m: &Value| {
        let id = m["model"].as_str().or_else(|| m["id"].as_str())?;
        let name = m["displayName"].as_str().unwrap_or(id);
        Some((id.to_string(), name.to_string()))
    };
    let hidden = |m: &Value| m["hidden"].as_bool().unwrap_or(false);
    let mut out: Vec<(String, String)> = items
        .iter()
        .filter(|m| !hidden(m))
        .filter_map(entry)
        .collect();
    out.extend(
        items
            .iter()
            .filter(|m| hidden(m))
            .filter_map(entry)
            .map(|(id, name)| (id, format!("{name} (hidden by Codex)"))),
    );
    out.retain(|(id, _)| seen.insert(id.clone()));
    out
}

impl Codex {
    pub async fn start(bin: &Path, start: Start) -> Result<Codex> {
        let (child, peer, rx, stderr) = spawn(bin).await?;
        let turn: Arc<Mutex<TurnState>> = Default::default();
        tokio::spawn(pump(rx, peer.clone(), start.clone(), turn.clone(), stderr));
        Ok(Codex {
            peer,
            _child: tokio::sync::Mutex::new(child),
            start,
            thread: Default::default(),
            turn,
        })
    }

    async fn thread_id(&self, model: &str) -> Result<String> {
        let mut t = self.thread.lock().await;
        if let Some(id) = &*t {
            return Ok(id.clone());
        }
        let r = self
            .peer
            .request_within(
                "thread/start",
                json!({
                    "model": model,
                    "cwd": self.start.cwd,
                    "approvalPolicy": "on-request",
                    "sandbox": "read-only",
                    "developerInstructions": self.start.instructions,
                    // veeria keeps the transcript; Codex need not save this thread.
                    "ephemeral": true,
                    "config": {
                        "mcp_servers": {
                            "veeria": {
                                "url": self.start.mcp_url,
                                "tool_timeout_sec": TOOL_TIMEOUT_SEC,
                                "startup_timeout_sec": 30,
                            }
                        }
                    },
                }),
                STARTUP,
            )
            .await?;
        let id = r["thread"]["id"]
            .as_str()
            .ok_or_else(|| anyhow!("Codex started no thread: {r}"))?
            .to_string();
        *t = Some(id.clone());
        Ok(id)
    }

    pub async fn prompt(&self, model: &str, text: &str, files: &[FilePart]) -> Result<()> {
        *self.turn.lock().unwrap() = TurnState::default();
        let thread = self.thread_id(model).await?;
        if self.turn.lock().unwrap().stop {
            // Stopped before Codex had the turn: don't start it.
            return Ok(());
        }
        let r = self
            .peer
            .request(
                "turn/start",
                json!({
                    "threadId": thread,
                    "model": model,
                    "input": input(text, files),
                }),
            )
            .await?;
        if let Some(id) = r["turn"]["id"].as_str() {
            let stop = {
                let mut t = self.turn.lock().unwrap();
                t.id = Some(id.to_string());
                t.stop
            };
            if stop {
                interrupt(&self.peer, &thread, id).await;
            }
        }
        Ok(())
    }

    /// Stops the running turn, or the one being started (as soon as it has an id).
    pub async fn abort(&self) {
        let id = {
            let mut t = self.turn.lock().unwrap();
            t.stop = true;
            t.id.clone()
        };
        let thread = self.thread.try_lock().ok().and_then(|t| t.clone());
        if let (Some(thread), Some(id)) = (thread, id) {
            interrupt(&self.peer, &thread, &id).await;
        }
    }
}

async fn interrupt(peer: &Peer, thread: &str, turn: &str) {
    if let Err(e) = peer
        .request_within(
            "turn/interrupt",
            json!({"threadId": thread, "turnId": turn}),
            STARTUP,
        )
        .await
    {
        tracing::debug!("codex interrupt: {e}");
    }
}

/// Reads Codex's notifications and requests for the life of the process.
async fn pump(
    mut rx: tokio::sync::mpsc::UnboundedReceiver<Incoming>,
    peer: Arc<Peer>,
    start: Start,
    turn: Arc<Mutex<TurnState>>,
    stderr: Arc<Mutex<String>>,
) {
    let send = |ev: AgentEvent| {
        let _ = start.events.send((start.session.clone(), ev));
    };
    let mut model = start.model.clone();
    let mut busy = false;
    while let Some(msg) = rx.recv().await {
        match msg {
            Incoming::Closed => {
                if busy {
                    let tail = stderr.lock().unwrap().clone();
                    send(AgentEvent::Error(format!("Codex stopped. {}", tail.trim())));
                    send(AgentEvent::Idle);
                }
                send(AgentEvent::Closed);
                return;
            }
            Incoming::Local(_) => {}
            Incoming::Request { id, method, params } => {
                let answer = answer_request(&method, &params);
                let r = match answer {
                    Some(v) => peer.respond(id, v).await,
                    None => {
                        peer.respond_error(id, -32601, "not supported by veeria")
                            .await
                    }
                };
                if let Err(e) = r {
                    tracing::debug!("answering codex: {e}");
                }
            }
            Incoming::Notification { method, params } => {
                for ev in map_notification(&method, &params, &mut model) {
                    match ev {
                        AgentEvent::Busy => {
                            busy = true;
                            if let Some(id) = params["turn"]["id"].as_str() {
                                let stop = {
                                    let mut t = turn.lock().unwrap();
                                    t.id = Some(id.to_string());
                                    t.stop
                                };
                                if stop {
                                    let thread =
                                        params["threadId"].as_str().unwrap_or("").to_string();
                                    let (p, id) = (peer.clone(), id.to_string());
                                    tokio::spawn(async move { interrupt(&p, &thread, &id).await });
                                }
                            }
                        }
                        AgentEvent::Idle => {
                            busy = false;
                            turn.lock().unwrap().id = None;
                        }
                        _ => {}
                    }
                    send(ev);
                }
            }
        }
    }
}

/// Codex asks before anything outside its read-only sandbox. veeria says no:
/// edits go through veeria_propose and commands through veeria_run. veeria's own
/// MCP tools are allowed.
pub fn answer_request(method: &str, params: &Value) -> Option<Value> {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            Some(json!({"decision": "decline"}))
        }
        "execCommandApproval" | "applyPatchApproval" => Some(json!({"decision": "denied"})),
        "item/permissions/requestApproval" => Some(json!({"permissions": {}, "scope": "turn"})),
        "mcpServer/elicitation/request" => {
            if params["serverName"].as_str() == Some("veeria") {
                Some(json!({"action": "accept", "content": {}}))
            } else {
                Some(json!({"action": "decline"}))
            }
        }
        _ => None,
    }
}

/// A turn's input: the text, then each image as a data URL (VEE-068).
pub fn input(text: &str, files: &[FilePart]) -> Value {
    let mut v = vec![json!({"type": "text", "text": text})];
    for f in files.iter().filter(|f| f.is_image()) {
        v.push(json!({"type": "image", "url": f.url}));
    }
    Value::Array(v)
}

/// Codex notifications as veeria events. `model` tracks the model in use.
pub fn map_notification(method: &str, p: &Value, model: &mut String) -> Vec<AgentEvent> {
    match method {
        "turn/started" => vec![AgentEvent::Busy],
        "item/agentMessage/delta" => vec![AgentEvent::Delta {
            message_id: p["itemId"].as_str().unwrap_or("").into(),
            text: p["delta"].as_str().unwrap_or("").into(),
        }],
        "item/reasoning/summaryTextDelta"
        | "item/reasoning/textDelta"
        | "item/commandExecution/outputDelta"
        | "item/mcpToolCall/progress"
        | "thread/tokenUsage/updated" => vec![AgentEvent::Thinking],
        "model/rerouted" => {
            if let Some(m) = p["toModel"].as_str().or_else(|| p["model"].as_str()) {
                *model = m.to_string();
            }
            vec![]
        }
        "item/started" | "item/completed" => {
            let item = &p["item"];
            let done = method == "item/completed";
            let id = item["id"].as_str().unwrap_or("").to_string();
            match item["type"].as_str().unwrap_or("") {
                "agentMessage" if done => vec![AgentEvent::MessageDone {
                    message_id: id,
                    model: model.clone(),
                }],
                ty @ ("commandExecution" | "mcpToolCall" | "webSearch" | "fileChange"
                | "dynamicToolCall") => {
                    let state = if !done {
                        ToolState::Run
                    } else {
                        match item["status"].as_str().unwrap_or("") {
                            "failed" | "declined" => ToolState::Error,
                            _ if item["success"] == json!(false) => ToolState::Error,
                            _ => ToolState::Done,
                        }
                    };
                    vec![AgentEvent::Tool {
                        id,
                        label: label(ty, item),
                        state,
                    }]
                }
                _ => vec![],
            }
        }
        "error" => {
            if p["willRetry"].as_bool().unwrap_or(false) {
                vec![AgentEvent::Thinking]
            } else {
                vec![AgentEvent::Error(error_message(&p["error"]))]
            }
        }
        "turn/completed" => {
            let t = &p["turn"];
            let mut out = vec![];
            if t["status"] == "failed" {
                out.push(AgentEvent::Error(error_message(&t["error"])));
            }
            out.push(AgentEvent::Idle);
            out
        }
        _ => vec![],
    }
}

fn error_message(e: &Value) -> String {
    let msg = e["message"].as_str().unwrap_or("Codex failed");
    match e["additionalDetails"].as_str() {
        Some(d) if !d.is_empty() => format!("{msg} ({d})"),
        _ => msg.to_string(),
    }
}

fn label(ty: &str, item: &Value) -> String {
    match ty {
        "commandExecution" => {
            let cmd = unwrap_shell(item["command"].as_str().unwrap_or(""));
            let cmd: String = cmd.chars().take(80).collect();
            format!("ran {cmd}")
        }
        "mcpToolCall" => {
            let tool = item["tool"].as_str().unwrap_or("");
            super::claude::veeria_tool_label(tool)
        }
        "webSearch" => format!(
            "searched the web for {}",
            item["query"].as_str().unwrap_or("")
        ),
        "fileChange" => "tried to edit files directly (refused)".into(),
        _ => item["tool"].as_str().unwrap_or("tool").into(),
    }
}

/// `/bin/bash -lc 'cat a.py'` reads better as `cat a.py`.
fn unwrap_shell(cmd: &str) -> &str {
    for pre in [
        "/bin/bash -lc ",
        "bash -lc ",
        "/bin/zsh -lc ",
        "zsh -lc ",
        "/bin/sh -c ",
        "sh -c ",
    ] {
        if let Some(rest) = cmd.strip_prefix(pre) {
            let rest = rest.trim();
            for q in ['\'', '"'] {
                if let Some(inner) = rest.strip_prefix(q).and_then(|r| r.strip_suffix(q)) {
                    return inner;
                }
            }
            return rest;
        }
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_list_keeps_shown_models_first_and_marks_hidden_ones() {
        let items = vec![
            json!({"model": "gpt-6.2-sol", "displayName": "GPT-6.2-Sol", "hidden": false}),
            json!({"model": "gpt-5-old", "displayName": "GPT-5", "hidden": true}),
            json!({"id": "codex-mini", "hidden": false}),
            json!({"model": "gpt-6.2-sol", "hidden": false}),
        ];
        assert_eq!(
            model_entries(&items),
            vec![
                ("gpt-6.2-sol".into(), "GPT-6.2-Sol".into()),
                ("codex-mini".into(), "codex-mini".into()),
                ("gpt-5-old".into(), "GPT-5 (hidden by Codex)".into()),
            ]
        );
    }

    #[test]
    fn a_turn_maps_to_veeria_events() {
        let mut model = "gpt-6.2-sol".to_string();
        let n = |m: &str, p: Value, model: &mut String| map_notification(m, &p, model);
        assert_eq!(
            n("turn/started", json!({"turn": {"id": "t1"}}), &mut model),
            vec![AgentEvent::Busy]
        );
        assert_eq!(
            n(
                "item/agentMessage/delta",
                json!({"itemId": "m1", "delta": "Hi"}),
                &mut model
            ),
            vec![AgentEvent::Delta {
                message_id: "m1".into(),
                text: "Hi".into()
            }]
        );
        assert_eq!(
            n(
                "item/started",
                json!({"item": {"type": "mcpToolCall", "id": "c1", "server": "veeria", "tool": "veeria_plan", "status": "inProgress"}}),
                &mut model
            ),
            vec![AgentEvent::Tool {
                id: "c1".into(),
                label: "proposed a plan".into(),
                state: ToolState::Run
            }]
        );
        assert_eq!(
            n(
                "item/completed",
                json!({"item": {"type": "commandExecution", "id": "x", "command": "/bin/bash -lc 'rg foo'", "status": "declined"}}),
                &mut model
            ),
            vec![AgentEvent::Tool {
                id: "x".into(),
                label: "ran rg foo".into(),
                state: ToolState::Error
            }]
        );
        assert_eq!(
            n(
                "item/completed",
                json!({"item": {"type": "agentMessage", "id": "m1", "text": "Hi"}}),
                &mut model
            ),
            vec![AgentEvent::MessageDone {
                message_id: "m1".into(),
                model: "gpt-6.2-sol".into()
            }]
        );
        assert_eq!(
            n(
                "turn/completed",
                json!({"turn": {"id": "t1", "status": "failed", "error": {"message": "Usage limit reached"}}}),
                &mut model
            ),
            vec![
                AgentEvent::Error("Usage limit reached".into()),
                AgentEvent::Idle
            ]
        );
        assert_eq!(
            n(
                "error",
                json!({"willRetry": true, "error": {"message": "reconnecting"}}),
                &mut model
            ),
            vec![AgentEvent::Thinking]
        );
    }

    #[test]
    fn edits_and_commands_are_declined_veeria_tools_allowed() {
        assert_eq!(
            answer_request("item/fileChange/requestApproval", &json!({})).unwrap()["decision"],
            "decline"
        );
        assert_eq!(
            answer_request("item/commandExecution/requestApproval", &json!({})).unwrap()
                ["decision"],
            "decline"
        );
        assert_eq!(
            answer_request("applyPatchApproval", &json!({})).unwrap()["decision"],
            "denied"
        );
        assert_eq!(
            answer_request(
                "mcpServer/elicitation/request",
                &json!({"serverName": "veeria"})
            )
            .unwrap()["action"],
            "accept"
        );
        assert_eq!(
            answer_request(
                "mcpServer/elicitation/request",
                &json!({"serverName": "other"})
            )
            .unwrap()["action"],
            "decline"
        );
        assert!(answer_request("item/tool/call", &json!({})).is_none());
    }
}
