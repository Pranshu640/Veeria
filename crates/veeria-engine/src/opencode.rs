//! Running and driving a stock OpenCode server (MIT, https://github.com/anomalyco/opencode).
//!
//! veeria has no agent harness of its own. It starts `opencode serve` as a
//! sidecar with a generated config directory (veeria's agent, its custom tools,
//! and permissions that deny OpenCode's own write tools), then talks to it over
//! the HTTP API and follows its SSE event stream.

use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::sync::mpsc;

/// The OpenCode version veeria is tested against. Bump only after the contract tests pass.
pub const PINNED_VERSION: &str = "1.19.6";

const TOOL_PLAN: &str = include_str!("../assets/tools/veeria_plan.ts");
const TOOL_PROPOSE: &str = include_str!("../assets/tools/veeria_propose.ts");
const TOOL_CLARIFY: &str = include_str!("../assets/tools/veeria_clarify.ts");
const TOOL_QUESTIONS: &str = include_str!("../assets/tools/veeria_questions.ts");
const AGENT_PROMPT: &str = include_str!("../assets/agent.md");

/// Finds the OpenCode binary: explicit path, $VEERIA_OPENCODE_BIN, a sidecar next to
/// the running executable, or `opencode` on PATH.
pub fn find_binary(explicit: Option<&Path>) -> Option<PathBuf> {
    if let Some(p) = explicit.filter(|p| p.exists()) {
        return Some(p.to_path_buf());
    }
    if let Ok(p) = std::env::var("VEERIA_OPENCODE_BIN") {
        let p = PathBuf::from(p);
        if p.exists() {
            return Some(p);
        }
    }
    let exe_name = if cfg!(windows) {
        "opencode.exe"
    } else {
        "opencode"
    };
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
    {
        let p = dir.join(exe_name);
        if p.exists() {
            return Some(p);
        }
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|d| d.join(exe_name))
            .find(|p| p.exists())
    })
}

/// Writes the config directory OpenCode loads through OPENCODE_CONFIG_DIR.
pub fn write_config_dir(dir: &Path, guidelines: &str) -> Result<()> {
    std::fs::create_dir_all(dir.join("tools"))?;
    std::fs::create_dir_all(dir.join("agents"))?;
    let config = json!({
        "$schema": "https://opencode.ai/config.json",
        "autoupdate": false,
        "share": "disabled",
        // OpenCode's own write tools are denied: every edit goes through veeria_propose.
        "permission": {
            "edit": "deny",
            "write": "deny",
            "apply_patch": "deny",
            "webfetch": "deny",
            "websearch": "deny",
            "task": "deny",
            "bash": {
                "*": "deny",
                "git status*": "allow",
                "git diff*": "allow",
                "git log*": "allow",
                "git show*": "allow",
                "ls*": "allow",
                "cat *": "allow",
                "pwd": "allow"
            }
        }
    });
    std::fs::write(
        dir.join("opencode.json"),
        serde_json::to_string_pretty(&config)?,
    )?;
    std::fs::write(dir.join("tools/veeria_plan.ts"), TOOL_PLAN)?;
    std::fs::write(dir.join("tools/veeria_propose.ts"), TOOL_PROPOSE)?;
    std::fs::write(dir.join("tools/veeria_clarify.ts"), TOOL_CLARIFY)?;
    std::fs::write(dir.join("tools/veeria_questions.ts"), TOOL_QUESTIONS)?;
    let agent = AGENT_PROMPT.replace("{{GUIDELINES}}", guidelines);
    std::fs::write(dir.join("agents/veeria.md"), agent)?;
    std::fs::write(
        dir.join("agents/veeria-explain.md"),
        "---\ndescription: veeria explainer (answers questions, grades answers, reviews coach-mode code). Read-only.\nmode: primary\ntools:\n  veeria_plan: false\n  veeria_propose: false\n  veeria_clarify: false\n  veeria_questions: false\n  bash: false\n  todowrite: false\n---\nYou are lumi, the reviewer inside veeria, a desktop IDE. You answer short questions about code changes for a professional developer. Be specific and brief: two to four sentences unless asked for more. No exclamation marks, no emoji, no hype. When asked for JSON, reply with JSON only.\n",
    )?;
    Ok(())
}

pub struct Spawned {
    pub child: Child,
    pub client: Client,
}

/// Starts `opencode serve` for a project and waits until it is healthy.
pub async fn spawn(
    bin: &Path,
    project_root: &Path,
    config_dir: &Path,
    bridge_url: &str,
    bridge_token: &str,
) -> Result<Spawned> {
    let port = free_port()?;
    let password = random_token();
    let mut child = Command::new(bin)
        .args([
            "serve",
            "--port",
            &port.to_string(),
            "--hostname",
            "127.0.0.1",
        ])
        .current_dir(project_root)
        .env("OPENCODE_CONFIG_DIR", config_dir)
        .env("OPENCODE_SERVER_PASSWORD", &password)
        .env("VEERIA_BRIDGE_URL", bridge_url)
        .env("VEERIA_BRIDGE_TOKEN", bridge_token)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("starting {}", bin.display()))?;
    let client = Client::new(format!("http://127.0.0.1:{port}"), password);
    for _ in 0..150 {
        if let Ok(Some(status)) = child.try_wait() {
            let mut err = String::new();
            if let Some(mut e) = child.stderr.take() {
                use tokio::io::AsyncReadExt;
                let _ = e.read_to_string(&mut err).await;
            }
            bail!("opencode exited early ({status}): {}", err.trim());
        }
        if client.health().await.is_ok() {
            return Ok(Spawned { child, client });
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    bail!("opencode did not become healthy within 30 s")
}

fn free_port() -> Result<u16> {
    Ok(std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port())
}

pub fn random_token() -> String {
    use rand::Rng;
    let mut r = rand::thread_rng();
    (0..32)
        .map(|_| format!("{:x}", r.gen::<u8>() % 16))
        .collect()
}

/// Thin client for the parts of the OpenCode HTTP API veeria uses. All OpenCode
/// specifics live in this module (the single adapter the spec asks for).
#[derive(Clone)]
pub struct Client {
    base: String,
    password: String,
    http: reqwest::Client,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ModelRef {
    pub provider: String,
    pub model: String,
}

impl ModelRef {
    pub fn parse(s: &str) -> ModelRef {
        match s.split_once('/') {
            Some((p, m)) => ModelRef {
                provider: p.into(),
                model: m.into(),
            },
            None => ModelRef {
                provider: "opencode".into(),
                model: s.into(),
            },
        }
    }
    pub fn id(&self) -> String {
        format!("{}/{}", self.provider, self.model)
    }
}

impl Client {
    pub fn new(base: String, password: String) -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("http client");
        Self {
            base,
            password,
            http,
        }
    }

    fn req(&self, m: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.http
            .request(m, format!("{}{}", self.base, path))
            .basic_auth("opencode", Some(&self.password))
    }

    async fn json(&self, rb: reqwest::RequestBuilder) -> Result<Value> {
        let r = rb.send().await?;
        let status = r.status();
        let text = r.text().await?;
        if !status.is_success() {
            bail!(
                "opencode {status}: {}",
                text.chars().take(400).collect::<String>()
            );
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_str(&text)?)
    }

    pub async fn health(&self) -> Result<Value> {
        self.json(
            self.req(reqwest::Method::GET, "/global/health")
                .timeout(Duration::from_secs(2)),
        )
        .await
    }

    pub async fn create_session(&self, title: &str) -> Result<String> {
        let v = self
            .json(
                self.req(reqwest::Method::POST, "/session")
                    .json(&json!({ "title": title })),
            )
            .await?;
        v["id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| anyhow!("no session id"))
    }

    /// Starts a prompt and returns immediately; progress arrives on the event stream.
    pub async fn prompt_async(
        &self,
        session: &str,
        agent: &str,
        model: &ModelRef,
        text: &str,
    ) -> Result<()> {
        let body = json!({
            "agent": agent,
            "model": { "providerID": model.provider, "modelID": model.model },
            "parts": [{ "type": "text", "text": text }],
        });
        self.json(
            self.req(
                reqwest::Method::POST,
                &format!("/session/{session}/prompt_async"),
            )
            .json(&body),
        )
        .await?;
        Ok(())
    }

    /// Runs a prompt to completion and returns the assistant's text. Errors carry the
    /// provider's message (rate limits, unavailable models).
    pub async fn prompt_sync(
        &self,
        session: &str,
        agent: &str,
        model: &ModelRef,
        text: &str,
    ) -> Result<String> {
        let body = json!({
            "agent": agent,
            "model": { "providerID": model.provider, "modelID": model.model },
            "parts": [{ "type": "text", "text": text }],
        });
        let v = self
            .json(
                self.req(
                    reqwest::Method::POST,
                    &format!("/session/{session}/message"),
                )
                .json(&body)
                .timeout(Duration::from_secs(180)),
            )
            .await?;
        if let Some(e) = v["info"].get("error").filter(|e| !e.is_null()) {
            bail!(
                "{}",
                e["data"]["message"].as_str().unwrap_or(&e.to_string())
            );
        }
        let text: String = v["parts"]
            .as_array()
            .map(|ps| {
                ps.iter()
                    .filter(|p| p["type"] == "text")
                    .filter_map(|p| p["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();
        Ok(text)
    }

    /// The raw messages of a session (diagnostics).
    pub async fn messages(&self, session: &str) -> Result<Value> {
        self.json(self.req(reqwest::Method::GET, &format!("/session/{session}/message")))
            .await
    }

    pub async fn abort(&self, session: &str) -> Result<()> {
        self.json(self.req(reqwest::Method::POST, &format!("/session/{session}/abort")))
            .await?;
        Ok(())
    }

    /// Providers and models OpenCode can use right now.
    pub async fn providers(&self) -> Result<Value> {
        self.json(self.req(reqwest::Method::GET, "/config/providers"))
            .await
    }

    /// Stores an API key for a provider (OpenRouter, Groq, ...).
    pub async fn set_key(&self, provider: &str, key: &str) -> Result<()> {
        self.json(
            self.req(reqwest::Method::PUT, &format!("/auth/{provider}"))
                .json(&json!({ "type": "api", "key": key })),
        )
        .await?;
        Ok(())
    }

    /// Follows the SSE event stream until it ends, sending each event's JSON.
    pub async fn follow_events(&self, tx: mpsc::UnboundedSender<Value>) -> Result<()> {
        let r = self
            .req(reqwest::Method::GET, "/event")
            .header("accept", "text/event-stream")
            .send()
            .await?;
        if !r.status().is_success() {
            bail!("event stream: {}", r.status());
        }
        let mut stream = r.bytes_stream();
        let mut buf = String::new();
        while let Some(chunk) = stream.next().await {
            buf.push_str(&String::from_utf8_lossy(&chunk?));
            while let Some(pos) = buf.find("\n\n") {
                let block: String = buf.drain(..pos + 2).collect();
                let data: String = block
                    .lines()
                    .filter_map(|l| l.strip_prefix("data:"))
                    .map(str::trim_start)
                    .collect::<Vec<_>>()
                    .join("\n");
                if data.is_empty() {
                    continue;
                }
                if let Ok(v) = serde_json::from_str::<Value>(&data) {
                    if tx.send(v).is_err() {
                        return Ok(());
                    }
                }
            }
        }
        Ok(())
    }
}

/// The OpenCode zero-setup free models veeria prefers, strongest first
/// (checked 2026-12-09; the list changes, so the router also reads it live).
pub const FREE_CHAIN: &[&str] = &[
    "opencode/big-pickle",
    "opencode/deepseek-v4.1-flash-free",
    "opencode/mimo-v2.6-flash-free",
];

/// True when an error message means "try another provider/model".
pub fn is_limit_error(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    [
        "429",
        "rate limit",
        "rate-limit",
        "quota",
        "unavailable",
        "overloaded",
        "too many requests",
        "capacity",
        "exhausted",
        "insufficient",
    ]
    .iter()
    .any(|k| m.contains(k))
}

/// OpenCode's anonymous free tier is one budget for all its free models: when it says
/// "Free usage limit reached", switching to another opencode/* model does not help.
pub fn is_provider_wide_limit(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("free usage limit") || m.contains("opencode go")
}
