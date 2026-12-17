//! Claude Code through `claude -p --output-format stream-json`, signed in with
//! the person's own Claude login. One process per turn; later turns resume the
//! same Claude Code session id.
//!
//! Only read and search tools are turned on (`--tools`), MCP servers are only
//! veeria's (`--strict-mcp-config`), and veeria's tools are pre-allowed.

use super::{AgentEvent, Found, Start};
use crate::attach::FilePart;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use veeria_protocol::{AgentCliState, ToolState};

/// Claude Code takes model aliases that always point at the latest of each family.
pub const MODELS: [(&str, &str); 3] = [
    ("opus", "Claude Opus (latest)"),
    ("sonnet", "Claude Sonnet (latest)"),
    ("haiku", "Claude Haiku (latest)"),
];

/// Built-in tools Claude Code gets: reading and searching only.
const TOOLS: &str = "Read,Grep,Glob";

/// Milliseconds a veeria tool call may take (it waits for the person's review).
const TOOL_TIMEOUT_MS: u64 = 24 * 3600 * 1000;

pub struct Claude {
    bin: PathBuf,
    start: Start,
    /// Claude Code's session id, once a turn has started it.
    session: Arc<Mutex<Option<String>>>,
    run: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

pub async fn probe(bin: &Path) -> Result<Found> {
    let out = super::command(bin)
        .args(["auth", "status", "--json"])
        .stdin(std::process::Stdio::null())
        .output()
        .await?;
    let text = String::from_utf8_lossy(&out.stdout);
    let v: Value = serde_json::from_str(text.trim()).map_err(|_| {
        anyhow!(
            "could not read `claude auth status`: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )
    })?;
    // An API key or a cloud provider set up in the environment also works.
    let env_auth = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]
        .iter()
        .any(|k| std::env::var(k).is_ok_and(|v| !v.trim().is_empty()))
        || v["apiProvider"].as_str().is_some_and(|p| p != "firstParty");
    if !v["loggedIn"].as_bool().unwrap_or(false) && !env_auth {
        return Ok((AgentCliState::SignedOut, None, vec![]));
    }
    let detail = match v["authMethod"].as_str().unwrap_or("") {
        "claude.ai" | "oauth" | "claudeai" => v["email"].as_str().map(String::from),
        "" | "none" if env_auth => Some("key from the environment".into()),
        "" | "none" => None,
        m => Some(m.replace(['_', '-'], " ")),
    };
    let models = MODELS
        .iter()
        .map(|(id, name)| (id.to_string(), name.to_string()))
        .collect();
    Ok((AgentCliState::Ready, detail, models))
}

/// The person's message as one stream-json input line: the text, then images
/// and PDFs as base64 content blocks.
pub fn user_message(text: &str, files: &[FilePart]) -> Value {
    let mut content = vec![json!({"type": "text", "text": text})];
    for f in files {
        let kind = if f.is_image() {
            "image"
        } else if f.is_pdf() {
            "document"
        } else {
            continue;
        };
        content.push(json!({
            "type": kind,
            "source": {"type": "base64", "media_type": f.mime, "data": f.base64()},
        }));
    }
    json!({"type": "user", "message": {"role": "user", "content": content}})
}

impl Claude {
    pub fn new(bin: PathBuf, start: Start) -> Claude {
        Claude {
            bin,
            start,
            session: Default::default(),
            run: Mutex::new(None),
        }
    }

    pub async fn prompt(&self, model: &str, text: &str, files: &[FilePart]) -> Result<()> {
        let mcp = json!({"mcpServers": {"veeria": {"type": "http", "url": self.start.mcp_url}}});
        let mut cmd = super::command(&self.bin);
        cmd.current_dir(&self.start.cwd)
            .env("MCP_TOOL_TIMEOUT", TOOL_TIMEOUT_MS.to_string())
            .args([
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                // The message goes in as JSON so images and PDFs can ride along (VEE-068).
                "--input-format",
                "stream-json",
            ])
            .args(["--model", model])
            .args(["--tools", TOOLS])
            .args(["--mcp-config", &mcp.to_string(), "--strict-mcp-config"])
            .args(["--allowedTools", "mcp__veeria"])
            .args(["--append-system-prompt", &self.start.instructions]);
        let resume = self.session.lock().unwrap().clone();
        // A new session id counts only once Claude Code has started that session.
        let mut fresh_id = None;
        match &resume {
            Some(s) => {
                cmd.args(["--resume", s]);
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                cmd.args(["--session-id", &id]);
                fresh_id = Some(id);
            }
        }
        // Stop works from here on, also while the prompt is still being written.
        let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
        *self.run.lock().unwrap() = Some(stop_tx);
        let mut child = cmd.spawn()?;
        let stderr = super::tail_stderr(child.stderr.take());
        let mut stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
        let start = self.start.clone();
        let session = self.session.clone();
        let fallback_model = model.to_string();
        let text = user_message(text, files).to_string() + "\n";
        tokio::spawn(async move {
            let send = |ev: AgentEvent| {
                let _ = start.events.send((start.session.clone(), ev));
            };
            send(AgentEvent::Busy);
            let write = async {
                stdin.write_all(text.as_bytes()).await?;
                drop(stdin);
                Ok::<(), std::io::Error>(())
            };
            let mut stopped = tokio::select! {
                r = write => {
                    if let Err(e) = r {
                        tracing::debug!("writing the prompt to Claude Code: {e}");
                    }
                    false
                }
                _ = &mut stop_rx => true,
            };
            let mut lines = BufReader::new(stdout).lines();
            let mut turn = Turn::new(fallback_model);
            while !stopped {
                tokio::select! {
                    line = lines.next_line() => match line {
                        Ok(Some(line)) => {
                            let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
                            if let (Some(id), Some(seen)) = (&fresh_id, v["session_id"].as_str()) {
                                if id == seen {
                                    *session.lock().unwrap() = Some(id.clone());
                                }
                            }
                            for ev in turn.map(&v) {
                                send(ev);
                            }
                        }
                        _ => break,
                    },
                    _ = &mut stop_rx => stopped = true,
                }
            }
            // Its output can end (or fail to read) while Claude Code still runs,
            // so a stop must still be heard while waiting for it to exit.
            if !stopped {
                stopped = tokio::select! {
                    _ = child.wait() => false,
                    _ = &mut stop_rx => true,
                };
            }
            if stopped {
                let _ = child.start_kill();
            }
            let status = child.wait().await.ok();
            if !stopped && !turn.finished {
                let tail = stderr.lock().unwrap().clone();
                let code = status
                    .and_then(|s| s.code())
                    .map(|c| format!(" (exit {c})"))
                    .unwrap_or_default();
                send(AgentEvent::Error(format!(
                    "Claude Code stopped{code}. {}",
                    tail.trim()
                )));
            }
            send(AgentEvent::Idle);
        });
        Ok(())
    }

    pub async fn abort(&self) {
        if let Some(tx) = self.run.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }
}

/// Turns Claude Code's stream-json lines into veeria events.
pub struct Turn {
    model: String,
    message: String,
    tools: HashMap<String, String>,
    pub finished: bool,
}

impl Turn {
    pub fn new(model: String) -> Turn {
        Turn {
            model,
            message: String::new(),
            tools: HashMap::new(),
            finished: false,
        }
    }

    pub fn map(&mut self, v: &Value) -> Vec<AgentEvent> {
        match v["type"].as_str().unwrap_or("") {
            "system" if v["subtype"] == "init" => {
                if let Some(m) = v["model"].as_str() {
                    self.model = m.to_string();
                }
                vec![]
            }
            "stream_event" => {
                let e = &v["event"];
                match e["type"].as_str().unwrap_or("") {
                    "message_start" => {
                        self.message = e["message"]["id"].as_str().unwrap_or("").to_string();
                        if let Some(m) = e["message"]["model"].as_str() {
                            self.model = m.to_string();
                        }
                        vec![AgentEvent::Thinking]
                    }
                    "content_block_delta" => match e["delta"]["type"].as_str() {
                        Some("text_delta") => vec![AgentEvent::Delta {
                            message_id: self.message.clone(),
                            text: e["delta"]["text"].as_str().unwrap_or("").into(),
                        }],
                        _ => vec![AgentEvent::Thinking],
                    },
                    "message_stop" if !self.message.is_empty() => vec![AgentEvent::MessageDone {
                        message_id: self.message.clone(),
                        model: self.model.clone(),
                    }],
                    _ => vec![],
                }
            }
            "assistant" => {
                let mut out = vec![];
                for c in v["message"]["content"].as_array().into_iter().flatten() {
                    if c["type"] == "tool_use" {
                        let id = c["id"].as_str().unwrap_or("").to_string();
                        let label = tool_label(c["name"].as_str().unwrap_or(""), &c["input"]);
                        if self.tools.insert(id.clone(), label.clone()).is_none() {
                            out.push(AgentEvent::Tool {
                                id,
                                label,
                                state: ToolState::Run,
                            });
                        }
                    }
                }
                out
            }
            "user" => {
                let mut out = vec![];
                for c in v["message"]["content"].as_array().into_iter().flatten() {
                    if c["type"] == "tool_result" {
                        let id = c["tool_use_id"].as_str().unwrap_or("").to_string();
                        let label = self
                            .tools
                            .get(&id)
                            .cloned()
                            .unwrap_or_else(|| "tool".into());
                        out.push(AgentEvent::Tool {
                            id,
                            label,
                            state: if c["is_error"].as_bool().unwrap_or(false) {
                                ToolState::Error
                            } else {
                                ToolState::Done
                            },
                        });
                    }
                }
                out
            }
            "result" => {
                self.finished = true;
                if v["is_error"].as_bool().unwrap_or(false)
                    || v["subtype"]
                        .as_str()
                        .is_some_and(|s| s.starts_with("error"))
                {
                    let msg = v["result"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .or_else(|| {
                            v["errors"].as_array().map(|e| {
                                e.iter()
                                    .filter_map(|x| x.as_str())
                                    .collect::<Vec<_>>()
                                    .join("; ")
                            })
                        })
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| {
                            format!(
                                "Claude Code failed ({})",
                                v["subtype"].as_str().unwrap_or("error")
                            )
                        });
                    vec![AgentEvent::Error(msg)]
                } else {
                    vec![]
                }
            }
            _ => vec![],
        }
    }
}

/// A short line for a veeria MCP tool, the same words for every CLI.
pub fn veeria_tool_label(tool: &str) -> String {
    let t = tool.rsplit("__").next().unwrap_or(tool);
    match t {
        "veeria_plan" => "proposed a plan".into(),
        "veeria_propose" => "proposed a change".into(),
        "veeria_clarify" => "asked you a question".into(),
        "veeria_questions" => "asked comprehension questions".into(),
        "veeria_run" => "asked to run a command".into(),
        other => other.to_string(),
    }
}

fn tool_label(name: &str, input: &Value) -> String {
    let path = input["file_path"]
        .as_str()
        .or_else(|| input["path"].as_str())
        .unwrap_or("");
    match name {
        "Read" => format!("read {path}"),
        "Grep" => format!("searched for {}", input["pattern"].as_str().unwrap_or("")),
        "Glob" => format!("listed {}", input["pattern"].as_str().unwrap_or("")),
        n if n.starts_with("mcp__") => veeria_tool_label(n),
        n => n.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_json_maps_to_veeria_events() {
        let mut t = Turn::new("sonnet".into());
        let lines = [
            json!({"type": "system", "subtype": "init", "model": "claude-sonnet-5-5"}),
            json!({"type": "stream_event", "event": {"type": "message_start", "message": {"id": "msg_1", "model": "claude-sonnet-5-5"}}}),
            json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Reading"}}}),
            json!({"type": "stream_event", "event": {"type": "message_stop"}}),
            json!({"type": "assistant", "message": {"id": "msg_1", "content": [{"type": "tool_use", "id": "tu1", "name": "mcp__veeria__veeria_plan", "input": {}}]}}),
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "tu1", "is_error": false}]}}),
            json!({"type": "result", "subtype": "success", "is_error": false, "result": "done"}),
        ];
        let evs: Vec<AgentEvent> = lines.iter().flat_map(|l| t.map(l)).collect();
        assert_eq!(
            evs,
            vec![
                AgentEvent::Thinking,
                AgentEvent::Delta {
                    message_id: "msg_1".into(),
                    text: "Reading".into()
                },
                AgentEvent::MessageDone {
                    message_id: "msg_1".into(),
                    model: "claude-sonnet-5-5".into()
                },
                AgentEvent::Tool {
                    id: "tu1".into(),
                    label: "proposed a plan".into(),
                    state: ToolState::Run
                },
                AgentEvent::Tool {
                    id: "tu1".into(),
                    label: "proposed a plan".into(),
                    state: ToolState::Done
                },
            ]
        );
        assert!(t.finished);
        let mut t = Turn::new("opus".into());
        assert_eq!(
            t.map(&json!({"type": "result", "subtype": "success", "is_error": true, "result": "Claude AI usage limit reached"})),
            vec![AgentEvent::Error("Claude AI usage limit reached".into())]
        );
    }

    /// Output Claude Code cannot be read from (here: not UTF-8) must not leave
    /// the turn deaf to a stop while the process keeps running.
    #[cfg(unix)]
    #[tokio::test]
    async fn abort_kills_the_process_after_its_output_fails_to_read() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("fake-claude");
        std::fs::write(&bin, "#!/bin/sh\nprintf '\\377\\n'\nexec sleep 30\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let start = Start {
            session: "cli_1".into(),
            cwd: dir.path().into(),
            model: "sonnet".into(),
            instructions: String::new(),
            mcp_url: "http://127.0.0.1:1/mcp/t/cli_1".into(),
            events: tx,
            key: None,
        };
        let c = Claude::new(bin, start);
        c.prompt("sonnet", "hi", &[]).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        c.abort().await;
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while let Some((_, ev)) = rx.recv().await {
                if ev == AgentEvent::Idle {
                    return;
                }
            }
        })
        .await
        .expect("a stop must end the turn");
    }
}
