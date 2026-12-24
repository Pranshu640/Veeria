//! Native provider connections (VEE-092): veeria calls a provider's API itself,
//! with the person's key from the keychain, instead of configuring the provider
//! inside OpenCode. OpenCode stays the fallback (its free models and every
//! provider veeria doesn't connect natively).
//!
//! Most providers speak OpenAI's chat completions format; Anthropic gets its
//! own Messages API. The agent loop here streams the reply, runs read-only file
//! tools in-process (scoped to the project) and sends veeria's own tools
//! (plan, propose, run, ...) to the bridge's MCP endpoint, exactly like the
//! agent CLIs do, so every change still goes through veeria's review.

use super::{AgentEvent, Start};
use crate::attach::FilePart;
use crate::LockExt;
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use veeria_protocol::ToolState;

/// A provider veeria connects to directly. Its id is the provider part of a
/// model id ("groq/llama-4-maverick") and the name of its keychain entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Api {
    OpenRouter,
    OpenAi,
    Anthropic,
    Google,
    Groq,
    Gmi,
    FreeAi,
}

pub const APIS: [Api; 7] = [
    Api::FreeAi,
    Api::OpenRouter,
    Api::Groq,
    Api::Google,
    Api::OpenAi,
    Api::Anthropic,
    Api::Gmi,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Style {
    /// OpenAI chat completions (`/chat/completions`, Bearer key).
    OpenAi,
    /// Anthropic Messages (`/messages`, x-api-key).
    Anthropic,
}

impl Api {
    pub fn id(self) -> &'static str {
        match self {
            Api::OpenRouter => "openrouter",
            Api::OpenAi => "openai",
            Api::Anthropic => "anthropic",
            Api::Google => "google",
            Api::Groq => "groq",
            Api::Gmi => "gmi",
            Api::FreeAi => "freeai",
        }
    }

    pub fn from_id(id: &str) -> Option<Api> {
        APIS.into_iter().find(|a| a.id() == id)
    }

    pub fn name(self) -> &'static str {
        match self {
            Api::OpenRouter => "OpenRouter",
            Api::OpenAi => "OpenAI",
            Api::Anthropic => "Anthropic",
            Api::Google => "Google Gemini",
            Api::Groq => "Groq",
            Api::Gmi => "GMI Cloud",
            Api::FreeAi => "Free.ai",
        }
    }

    pub fn style(self) -> Style {
        match self {
            Api::Anthropic => Style::Anthropic,
            _ => Style::OpenAi,
        }
    }

    /// The API root. `VEERIA_API_BASE_<ID>` overrides it (tests, proxies).
    pub fn base_url(self) -> String {
        let var = format!("VEERIA_API_BASE_{}", self.id().to_uppercase());
        if let Ok(v) = std::env::var(var) {
            if !v.trim().is_empty() {
                return v.trim().trim_end_matches('/').to_string();
            }
        }
        match self {
            Api::OpenRouter => "https://openrouter.ai/api/v1",
            Api::OpenAi => "https://api.openai.com/v1",
            Api::Anthropic => "https://api.anthropic.com/v1",
            Api::Google => "https://generativelanguage.googleapis.com/v1beta/openai",
            Api::Groq => "https://api.groq.com/openai/v1",
            Api::Gmi => "https://api.gmi-serving.com/v1",
            Api::FreeAi => "https://api.free.ai/v1",
        }
        .to_string()
    }

    /// Whether the API takes `stream_options.include_usage` (token counts in
    /// the last streamed chunk). Others may still send usage on their own.
    fn streams_usage(self) -> bool {
        matches!(self, Api::OpenAi | Api::OpenRouter)
    }

    fn chat_path(self) -> &'static str {
        match self {
            Api::Anthropic => "/messages",
            // Free.ai serves the chat completions format at /v1/chat/.
            Api::FreeAi => "/chat/",
            _ => "/chat/completions",
        }
    }
}

/// Whether native connections are on. `VEERIA_PROVIDERS_VIA_OPENCODE=1`
/// sends these providers through OpenCode again.
pub fn enabled() -> bool {
    std::env::var("VEERIA_PROVIDERS_VIA_OPENCODE").map_or(true, |v| v.trim() != "1")
}

/// The provider ids OpenCode no longer handles while native connections are on.
pub fn handles(provider: &str) -> bool {
    enabled() && Api::from_id(provider).is_some()
}

fn http() -> reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(20))
            // A redirect could carry x-api-key to another origin: never follow one.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default()
    })
    .clone()
}

fn authed(api: Api, rb: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
    match api.style() {
        Style::Anthropic => rb
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01"),
        Style::OpenAi => {
            let rb = rb.bearer_auth(key);
            if api == Api::OpenRouter {
                rb.header("HTTP-Referer", "https://github.com/Pranshu640/Veeria")
                    .header("X-Title", "veeria")
            } else {
                rb
            }
        }
    }
}

/// The error text in a failed response's body.
fn error_text(status: reqwest::StatusCode, body: &str) -> String {
    let mut v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    // Google wraps its errors in a list.
    if let Some(first) = v.get_mut(0) {
        v = first.take();
    }
    let msg = v["error"]["message"]
        .as_str()
        .or_else(|| v["error"].as_str())
        .or_else(|| v["message"].as_str())
        .or_else(|| v["detail"].as_str())
        .map(String::from)
        .unwrap_or_else(|| body.chars().take(300).collect());
    let msg = msg.trim().trim_end_matches('.');
    // "User not found" is how one provider says that a key has expired.
    if status.as_u16() == 401 || msg.to_ascii_lowercase().contains("api key not valid") {
        return format!("your API key was not accepted ({msg}). Add a new one in Models");
    }
    format!("{msg} ({})", status.as_u16())
}

// ---------------------------------------------------------------- listing models

/// One model a provider offers.
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    pub id: String,
    pub name: String,
    pub free: bool,
}

/// The chat models a key can use, from the provider's own `/models`.
pub async fn list_models(api: Api, key: &str) -> Result<Vec<Listed>> {
    let url = match api.style() {
        Style::Anthropic => format!("{}/models?limit=100", api.base_url()),
        Style::OpenAi => format!("{}/models", api.base_url()),
    };
    let r = authed(api, http().get(url), key)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await?;
    let status = r.status();
    let body = r.text().await?;
    if !status.is_success() {
        return Err(anyhow!("{}: {}", api.name(), error_text(status, &body)));
    }
    let v: Value = serde_json::from_str(&body)?;
    Ok(parse_models(api, &v))
}

pub fn parse_models(api: Api, v: &Value) -> Vec<Listed> {
    let items = v["data"]
        .as_array()
        .or_else(|| v["models"].as_array())
        .or_else(|| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut out: Vec<Listed> = items
        .iter()
        .filter_map(|m| {
            let raw = m["id"].as_str().or_else(|| m["name"].as_str())?;
            let id = raw.strip_prefix("models/").unwrap_or(raw).to_string();
            if !is_chat_model(api, &id, m) {
                return None;
            }
            let name = m["display_name"]
                .as_str()
                .or_else(|| m["name"].as_str().filter(|n| *n != raw))
                .unwrap_or(&id)
                .to_string();
            let price_zero = |p: &Value| {
                p.as_str()
                    .and_then(|s| s.parse::<f64>().ok())
                    .or_else(|| p.as_f64())
                    == Some(0.0)
            };
            let free = match api {
                Api::OpenRouter => {
                    id.ends_with(":free")
                        || (price_zero(&m["pricing"]["prompt"])
                            && price_zero(&m["pricing"]["completion"]))
                }
                // Free.ai's own models (no vendor prefix) run on its free daily pool.
                Api::FreeAi => {
                    m["free"].as_bool().unwrap_or(false)
                        || m["self_hosted"].as_bool().unwrap_or(false)
                        || !id.contains('/')
                }
                // Groq's free tier covers every model (rate limited). A Google key's
                // tier depends on its project's billing, which veeria can't see,
                // so Google models never count as free.
                Api::Groq => true,
                _ => false,
            };
            Some(Listed { id, name, free })
        })
        .collect();
    out.sort_by(|a, b| b.free.cmp(&a.free).then(a.id.cmp(&b.id)));
    out.dedup_by(|a, b| a.id == b.id);
    out
}

/// Free models worth adding to the free pool, best first, at most `n`.
pub fn pool_picks(models: &[Listed], n: usize) -> Vec<String> {
    const GOOD: [&str; 9] = [
        "coder", "qwen3", "deepseek", "kimi", "glm", "gpt-oss", "llama-4", "flash", "qwen",
    ];
    let mut free: Vec<&Listed> = models.iter().filter(|m| m.free).collect();
    let rank = |m: &Listed| {
        GOOD.iter()
            .position(|g| m.id.to_lowercase().contains(g))
            .unwrap_or(GOOD.len())
    };
    free.sort_by_key(|m| rank(m));
    free.into_iter().take(n).map(|m| m.id.clone()).collect()
}

/// Drops embeddings, speech, image and moderation models from the lists.
fn is_chat_model(api: Api, id: &str, m: &Value) -> bool {
    let l = id.to_lowercase();
    const NOT_CHAT: [&str; 16] = [
        "embed",
        "whisper",
        "tts",
        "transcribe",
        "audio",
        "realtime",
        "dall-e",
        "image",
        "imagen",
        "moderation",
        "guard",
        "playai",
        "veo",
        "sdxl",
        "kokoro",
        "aqa",
    ];
    if NOT_CHAT.iter().any(|w| l.contains(w)) {
        return false;
    }
    if let Some(t) = m["type"].as_str() {
        if !matches!(t, "chat" | "text" | "llm" | "model" | "language") {
            return false;
        }
    }
    match api {
        // veeria needs tool calls; OpenRouter says which models take them.
        Api::OpenRouter => m["supported_parameters"]
            .as_array()
            .is_none_or(|p| p.iter().any(|x| x == "tools")),
        Api::OpenAi => {
            (l.starts_with("gpt-") || l.starts_with('o') || l.starts_with("codex"))
                && !l.contains("instruct")
                && !l.contains("search")
        }
        Api::Google => l.starts_with("gemini") || l.starts_with("gemma"),
        _ => true,
    }
}

// ---------------------------------------------------------------- the agent loop

/// Steps (model calls) one turn may take before veeria stops it.
const MAX_STEPS: usize = 60;
/// The same calls in a row before veeria stops a model that is stuck.
const MAX_REPEATS: usize = 5;
/// Most tool calls one model reply may make.
const MAX_CALLS: usize = 64;
/// Largest file the read tool opens.
const MAX_READ_BYTES: u64 = 4 * 1024 * 1024;
/// Most characters a read-only tool hands back.
const MAX_TOOL_OUTPUT: usize = 60_000;

pub struct Native {
    api: Api,
    key: String,
    start: Start,
    /// The conversation so far, in the provider's own message format.
    history: Arc<Mutex<Vec<Value>>>,
    run: Mutex<Option<tokio::task::AbortHandle>>,
}

impl Native {
    pub fn new(api: Api, s: Start) -> Result<Native> {
        let key = s
            .key
            .clone()
            .filter(|k| !k.trim().is_empty())
            .ok_or_else(|| anyhow!("No {} key saved. Add one in the model picker.", api.name()))?;
        Ok(Native {
            api,
            key,
            start: s,
            history: Arc::new(Mutex::new(vec![])),
            run: Mutex::new(None),
        })
    }

    pub fn api(&self) -> Api {
        self.api
    }

    /// Whether this session was started with `key` (a replaced key needs a new session).
    pub fn uses_key(&self, key: Option<&str>) -> bool {
        key == Some(self.key.as_str())
    }

    pub fn accepts(&self, f: &FilePart) -> bool {
        match self.api {
            Api::Anthropic => f.is_image() || f.is_pdf(),
            Api::FreeAi | Api::Groq | Api::Gmi => false,
            _ => f.is_image(),
        }
    }

    pub async fn prompt(&self, model: &str, text: &str, files: &[FilePart]) -> Result<()> {
        self.abort().await;
        let turn = Turn {
            role: Role::Agent,
            api: self.api,
            key: self.key.clone(),
            model: model.to_string(),
            session: self.start.session.clone(),
            root: self.start.cwd.clone(),
            instructions: self.start.instructions.clone(),
            mcp_url: self.start.mcp_url.clone(),
            events: self.start.events.clone(),
            history: self.history.clone(),
            owed: self.start.owed.clone(),
        };
        self.history
            .lk()
            .push(user_message(self.api.style(), text, files));
        let _ = turn.events.send((turn.session.clone(), AgentEvent::Busy));
        // Held across the spawn so a Stop can't slip in before the handle is stored.
        let mut run = self.run.lk();
        let task = tokio::spawn(async move {
            if let Err(e) = turn.run().await {
                let _ = turn
                    .events
                    .send((turn.session.clone(), AgentEvent::Error(e.to_string())));
            }
            let _ = turn.events.send((turn.session.clone(), AgentEvent::Idle));
        });
        *run = Some(task.abort_handle());
        Ok(())
    }

    pub async fn abort(&self) {
        if let Some(h) = self.run.lk().take() {
            if !h.is_finished() {
                h.abort();
                let _ = self
                    .start
                    .events
                    .send((self.start.session.clone(), AgentEvent::Idle));
            }
        }
    }
}

impl Drop for Native {
    /// A dropped session never keeps calling the provider. A poisoned lock is still
    /// read: a panic here, while already unwinding, would abort the app.
    fn drop(&mut self) {
        let run = self
            .run
            .get_mut()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(h) = run.take() {
            h.abort();
        }
    }
}

/// The person's message: text, then images (and PDFs for Anthropic).
pub fn user_message(style: Style, text: &str, files: &[FilePart]) -> Value {
    if files.is_empty() {
        return json!({"role": "user", "content": text});
    }
    let mut content = vec![json!({"type": "text", "text": text})];
    for f in files {
        content.push(match style {
            Style::OpenAi => json!({"type": "image_url", "image_url": {"url": f.url}}),
            Style::Anthropic => json!({
                "type": if f.is_pdf() { "document" } else { "image" },
                "source": {"type": "base64", "media_type": f.mime, "data": f.base64()},
            }),
        });
    }
    json!({"role": "user", "content": content})
}

/// Tool definitions: veeria's tools (answered by the bridge) and read-only file tools.
pub fn tool_defs(style: Style) -> Vec<Value> {
    let mut tools: Vec<(String, String, Value)> = local_tools();
    let veeria: Value = serde_json::from_str(crate::bridge::MCP_TOOLS).unwrap_or(json!([]));
    for t in veeria.as_array().cloned().unwrap_or_default() {
        tools.push((
            t["name"].as_str().unwrap_or("").to_string(),
            t["description"].as_str().unwrap_or("").to_string(),
            t["inputSchema"].clone(),
        ));
    }
    tools
        .into_iter()
        .map(|(name, description, schema)| match style {
            Style::OpenAi => json!({"type": "function", "function": {
                "name": name, "description": description, "parameters": schema}}),
            Style::Anthropic => {
                json!({"name": name, "description": description, "input_schema": schema})
            }
        })
        .collect()
}

fn local_tools() -> Vec<(String, String, Value)> {
    vec![
        (
            "read".into(),
            "Read a text file in the project. Lines come numbered. Use offset and limit for long files.".into(),
            json!({"type": "object", "properties": {
                "path": {"type": "string", "description": "Project-relative path"},
                "offset": {"type": "integer", "description": "First line, 1-based"},
                "limit": {"type": "integer", "description": "How many lines (default 400)"}
            }, "required": ["path"]}),
        ),
        (
            "list".into(),
            "List the files and folders in a project folder (\".\" for the root).".into(),
            json!({"type": "object", "properties": {
                "path": {"type": "string", "description": "Project-relative folder"}
            }}),
        ),
        (
            "grep".into(),
            "Search the project's files for a regular expression (case-insensitive). Returns path:line: text.".into(),
            json!({"type": "object", "properties": {
                "pattern": {"type": "string"},
                "glob": {"type": "string", "description": "Only files matching this glob, e.g. *.ts"}
            }, "required": ["pattern"]}),
        ),
        (
            EXPLORE.into(),
            "Send a read-only helper to look into one question about the code. It searches and reads in its own context and comes back with a short answer that names files and lines, so your own context stays small. Use it when the answer takes reading many files (how a feature works end to end, every place that must change). Ask for several at once when the questions don't depend on each other. For one or two known files, read them yourself.".into(),
            json!({"type": "object", "properties": {
                "question": {"type": "string", "description": "What to find out, with everything the helper needs to know: it does not see this conversation"}
            }, "required": ["question"]}),
        ),
    ]
}

/// A tool call the model asked for.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub args: String,
    /// Provider extras to send back unchanged (Gemini's thought signatures).
    pub extra: Option<Value>,
}

/// What one streamed model reply amounted to.
#[derive(Debug, Default, PartialEq)]
pub struct Reply {
    pub text: String,
    pub calls: Vec<Call>,
    /// Anthropic thinking blocks, sent back as they came.
    pub thinking: Vec<Value>,
    /// Tokens the call used, when the provider said.
    pub usage: crate::metrics::Tokens,
    /// The model hit its output limit, so the reply stops midway.
    pub cut: bool,
}

/// Whether the reason a provider gives for ending a reply is its output limit.
fn hit_limit(reason: &Value) -> bool {
    matches!(reason.as_str(), Some("length" | "max_tokens"))
}

/// Reads a provider's token counts into `t`. OpenAI-style `prompt_tokens`
/// include cached tokens; Anthropic counts cache reads and writes apart.
pub fn read_usage(style: Style, u: &Value, t: &mut crate::metrics::Tokens) {
    let n = |v: &Value| v.as_u64();
    match style {
        Style::OpenAi => {
            if let Some(i) = n(&u["prompt_tokens"]) {
                t.input = i;
            }
            if let Some(o) = n(&u["completion_tokens"]) {
                t.output = o;
            }
            if let Some(c) = n(&u["prompt_tokens_details"]["cached_tokens"]) {
                t.cached = c;
            }
        }
        Style::Anthropic => {
            if let Some(i) = n(&u["input_tokens"]) {
                let read = n(&u["cache_read_input_tokens"]).unwrap_or(0);
                let write = n(&u["cache_creation_input_tokens"]).unwrap_or(0);
                t.input = i + read + write;
                t.cached = read;
            }
            if let Some(o) = n(&u["output_tokens"]) {
                t.output = o;
            }
        }
    }
}

/// Folds one streamed event (a parsed `data:` line) into the reply. Returns
/// new visible text, if any; `Err` for an error the stream reported.
pub fn fold(
    style: Style,
    r: &mut Reply,
    ev: &Value,
    thinking: &mut bool,
) -> Result<Option<String>> {
    if let Some(e) = ev.get("error").filter(|e| !e.is_null()) {
        let m = e["message"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| e.to_string());
        return Err(anyhow!(m));
    }
    match style {
        Style::OpenAi => {
            for u in [&ev["usage"], &ev["x_groq"]["usage"]] {
                if u.is_object() {
                    read_usage(style, u, &mut r.usage);
                }
            }
            r.cut |= hit_limit(&ev["choices"][0]["finish_reason"]);
            let d = &ev["choices"][0]["delta"];
            if d.is_null() {
                return Ok(None);
            }
            if d["reasoning"].as_str().is_some_and(|s| !s.is_empty())
                || d["reasoning_content"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty())
            {
                *thinking = true;
            }
            for tc in d["tool_calls"].as_array().cloned().unwrap_or_default() {
                let i = tc["index"]
                    .as_u64()
                    .unwrap_or(r.calls.len().saturating_sub(1) as u64)
                    as usize;
                if i >= MAX_CALLS {
                    return Err(anyhow!(
                        "the model sent more than {MAX_CALLS} tool calls at once"
                    ));
                }
                while r.calls.len() <= i {
                    r.calls.push(Call::default());
                }
                let c = &mut r.calls[i];
                if let Some(id) = tc["id"].as_str().filter(|s| !s.is_empty()) {
                    c.id = id.into();
                }
                if let Some(n) = tc["function"]["name"].as_str() {
                    c.name.push_str(n);
                }
                if let Some(a) = tc["function"]["arguments"].as_str() {
                    c.args.push_str(a);
                }
                if let Some(x) = tc.get("extra_content").filter(|x| !x.is_null()) {
                    c.extra = Some(x.clone());
                }
            }
            match d["content"].as_str().filter(|s| !s.is_empty()) {
                Some(t) => {
                    r.text.push_str(t);
                    Ok(Some(t.to_string()))
                }
                None => Ok(None),
            }
        }
        Style::Anthropic => match ev["type"].as_str().unwrap_or("") {
            "message_start" => {
                read_usage(style, &ev["message"]["usage"], &mut r.usage);
                Ok(None)
            }
            "message_delta" => {
                read_usage(style, &ev["usage"], &mut r.usage);
                r.cut |= hit_limit(&ev["delta"]["stop_reason"]);
                Ok(None)
            }
            "content_block_start" => {
                let b = &ev["content_block"];
                match b["type"].as_str() {
                    Some("tool_use") => r.calls.push(Call {
                        id: b["id"].as_str().unwrap_or("").into(),
                        name: b["name"].as_str().unwrap_or("").into(),
                        ..Default::default()
                    }),
                    Some("thinking") | Some("redacted_thinking") => {
                        *thinking = true;
                        r.thinking.push(b.clone());
                    }
                    _ => {}
                }
                Ok(None)
            }
            "content_block_delta" => {
                let d = &ev["delta"];
                match d["type"].as_str() {
                    Some("text_delta") => {
                        let t = d["text"].as_str().unwrap_or("");
                        r.text.push_str(t);
                        Ok(Some(t.to_string()).filter(|t| !t.is_empty()))
                    }
                    Some("input_json_delta") => {
                        if let Some(c) = r.calls.last_mut() {
                            c.args.push_str(d["partial_json"].as_str().unwrap_or(""));
                        }
                        Ok(None)
                    }
                    Some("thinking_delta") | Some("signature_delta") => {
                        *thinking = true;
                        if let Some(b) = r.thinking.last_mut() {
                            for k in ["thinking", "signature"] {
                                if let Some(s) = d[k].as_str() {
                                    let old = b[k].as_str().unwrap_or("").to_string();
                                    b[k] = json!(old + s);
                                }
                            }
                        }
                        Ok(None)
                    }
                    _ => Ok(None),
                }
            }
            _ => Ok(None),
        },
    }
}

/// The assistant message and tool results to add to the history.
pub fn step_messages(style: Style, r: &Reply, results: &[(Call, String)]) -> Vec<Value> {
    match style {
        Style::OpenAi => {
            let mut a = json!({"role": "assistant", "content": if r.text.is_empty() { Value::Null } else { json!(r.text) }});
            if !r.calls.is_empty() {
                a["tool_calls"] = r
                    .calls
                    .iter()
                    .map(|c| {
                        // Some providers refuse a history with arguments that aren't JSON.
                        let valid = serde_json::from_str::<Value>(&c.args).is_ok();
                        let mut v = json!({"id": c.id, "type": "function",
                            "function": {"name": c.name, "arguments": if valid { &c.args } else { "{}" }}});
                        if let Some(x) = &c.extra {
                            v["extra_content"] = x.clone();
                        }
                        v
                    })
                    .collect();
            }
            let mut out = vec![a];
            for (c, text) in results {
                out.push(json!({"role": "tool", "tool_call_id": c.id, "content": text}));
            }
            out
        }
        Style::Anthropic => {
            let mut content: Vec<Value> = r.thinking.clone();
            if !r.text.is_empty() {
                content.push(json!({"type": "text", "text": r.text}));
            }
            for c in &r.calls {
                let input: Value = serde_json::from_str(&c.args).unwrap_or(json!({}));
                content
                    .push(json!({"type": "tool_use", "id": c.id, "name": c.name, "input": input}));
            }
            let mut out = vec![json!({"role": "assistant", "content": content})];
            if !results.is_empty() {
                out.push(json!({"role": "user", "content": results.iter().map(|(c, t)| json!({
                    "type": "tool_result", "tool_use_id": c.id, "content": t})).collect::<Vec<_>>()}));
            }
            out
        }
    }
}

/// The request body for one model call.
///
/// Prompt caching: providers cache a request's prefix, so the body is built
/// append-only (tools, then instructions, then the history in order, nothing
/// before it ever rewritten) and serialises the same bytes every time.
/// Anthropic needs explicit breakpoints: on the instructions (which also
/// covers the tools ahead of them) and on the last two user messages, so each
/// call reads what the call before it wrote. Claude models behind OpenRouter
/// take the same markers in the OpenAI format.
pub fn request_body(
    style: Style,
    model: &str,
    instructions: &str,
    tools: Vec<Value>,
    history: &[Value],
) -> Value {
    let eph = json!({"type": "ephemeral"});
    match style {
        Style::OpenAi => {
            let claude = model.contains("claude") || model.starts_with("anthropic/");
            let system = if claude {
                json!([{"type": "text", "text": instructions, "cache_control": eph}])
            } else {
                json!(instructions)
            };
            let mut messages = vec![json!({"role": "system", "content": system})];
            messages.extend(history.iter().cloned());
            if claude {
                mark_last_users(&mut messages, 2);
            }
            json!({"model": model, "messages": messages, "tools": tools, "stream": true})
        }
        Style::Anthropic => {
            let mut messages: Vec<Value> = history.to_vec();
            mark_last_users(&mut messages, 2);
            json!({
                "model": model,
                "max_tokens": 16000,
                "system": [{"type": "text", "text": instructions, "cache_control": eph}],
                "messages": messages,
                "tools": tools,
                "stream": true,
            })
        }
    }
}

/// Puts a cache breakpoint on the last block of the last `n` user messages
/// (tool results count: they are user messages to Anthropic).
fn mark_last_users(messages: &mut [Value], n: usize) {
    let eph = json!({"type": "ephemeral"});
    let mut left = n;
    for m in messages.iter_mut().rev() {
        if left == 0 {
            break;
        }
        if m["role"] != "user" {
            continue;
        }
        match &mut m["content"] {
            Value::String(t) => {
                let t = std::mem::take(t);
                m["content"] = json!([{"type": "text", "text": t, "cache_control": eph}]);
            }
            Value::Array(blocks) => match blocks.last_mut() {
                Some(b) => b["cache_control"] = eph.clone(),
                None => continue,
            },
            _ => continue,
        }
        left -= 1;
    }
}

/// How long a reply may go without a byte (providers send keep-alives while a model thinks).
const STREAM_SILENCE: std::time::Duration = std::time::Duration::from_secs(150);

/// A failed call that may well work in a moment.
#[derive(Debug)]
struct Hiccup {
    text: String,
    /// The provider said "too many requests".
    limited: bool,
    /// Seconds it asked to wait.
    after: Option<f64>,
}

impl std::fmt::Display for Hiccup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text)
    }
}

impl std::error::Error for Hiccup {}

impl Hiccup {
    fn new(text: String) -> Hiccup {
        Hiccup {
            text,
            limited: false,
            after: None,
        }
    }

    /// How long to wait before the next try, after `tries` retries. None: give up. `seed`
    /// spreads threads that failed together.
    fn wait(&self, tries: u32, seed: &str) -> Option<std::time::Duration> {
        const MOST: f64 = 30.0;
        let most_tries = if self.limited && self.after.is_none() {
            // It could be the daily limit; the free pool moves on from one of those.
            1
        } else {
            3
        };
        if tries >= most_tries {
            return None;
        }
        let secs = match self.after {
            Some(s) if s > MOST => return None,
            Some(s) => s.max(0.0) + 0.5,
            None => 1.5 * 3f64.powi(tries as i32),
        };
        let spread = seed.bytes().map(u32::from).sum::<u32>() % 100;
        Some(std::time::Duration::from_secs_f64(
            secs * (1.0 + f64::from(spread) / 400.0),
        ))
    }
}

/// Whether a failed request can pass on its own soon.
fn passes(status: u16, text: &str) -> bool {
    let t = text.to_ascii_lowercase();
    let lasting = [
        "quota",
        "insufficient",
        "billing",
        "credit",
        "per day",
        "per-day",
        "daily",
        "free usage limit",
    ];
    matches!(
        status,
        408 | 425 | 429 | 500 | 502 | 503 | 504 | 520..=524 | 529
    ) && !lasting.iter().any(|l| t.contains(l))
        && !super::compact::is_context_error(text)
}

/// Replies in a row that may stop short (empty, or cut at the output limit) before the
/// turn is given up.
const MAX_SHORT: usize = 3;

/// The tool that starts an explorer.
const EXPLORE: &str = "explore";
/// Model calls one explorer may make.
const EXPLORE_STEPS: usize = 16;
/// Explorers of one turn that run at the same time.
const EXPLORERS: usize = 3;
const EXPLORE_INSTRUCTIONS: &str = "You explore a code base for another agent and answer its question. You can only look: read, list, grep and veeria_map (who calls what, file outlines). Start with veeria_map or grep, read only the parts that matter, and make independent calls together. Stop as soon as you can answer.\n\nYour last message is the whole answer the other agent gets, and it has not seen any file. Answer the question first, then the evidence: the files, functions and line numbers that matter, with the few lines of code it will need to copy or change, and how they connect. Say what you did not find or did not check. No plan, no advice beyond the question, at most 60 lines.";

/// What a loop is for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    /// The thread's agent.
    Agent,
    /// A helper with its own history that can only read.
    Explorer,
}

struct Turn {
    role: Role,
    api: Api,
    key: String,
    model: String,
    session: String,
    root: PathBuf,
    instructions: String,
    mcp_url: String,
    events: super::Events,
    history: Arc<Mutex<Vec<Value>>>,
    owed: Option<super::Owed>,
}

impl Turn {
    fn tools(&self) -> Vec<Value> {
        let mut tools = tool_defs(self.api.style());
        if self.role == Role::Explorer {
            tools.retain(|t| {
                let name = t["name"]
                    .as_str()
                    .or_else(|| t["function"]["name"].as_str());
                name.is_some_and(explorer_may)
            });
        }
        tools
    }

    /// Looks into a question in a history of its own and returns the answer.
    // Boxed: this is the loop inside its own tool call.
    fn explore<'a>(
        &'a self,
        args: &'a Value,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String>> + Send + 'a>> {
        Box::pin(async move {
            if self.role == Role::Explorer {
                return Err(anyhow!("a helper can't send another helper: look yourself"));
            }
            let question = args["question"].as_str().unwrap_or("").trim();
            if question.is_empty() {
                return Err(anyhow!("explore needs a question"));
            }
            let helper = Turn {
                role: Role::Explorer,
                api: self.api,
                key: self.key.clone(),
                model: self.model.clone(),
                session: self.session.clone(),
                root: self.root.clone(),
                instructions: EXPLORE_INSTRUCTIONS.into(),
                mcp_url: self.mcp_url.clone(),
                events: self.events.clone(),
                history: Arc::new(Mutex::new(vec![user_message(
                    self.api.style(),
                    question,
                    &[],
                )])),
                owed: None,
            };
            let answer = helper.run().await?;
            if answer.trim().is_empty() {
                return Err(anyhow!("the helper came back without an answer"));
            }
            Ok(cap(answer))
        })
    }

    fn send(&self, ev: AgentEvent) {
        // An explorer's words are for the agent; the person sees what it looks at.
        if self.role == Role::Explorer
            && matches!(
                ev,
                AgentEvent::Delta { .. } | AgentEvent::MessageDone { .. }
            )
        {
            return;
        }
        let _ = self.events.send((self.session.clone(), ev));
    }

    /// Compacts the history when it is past the budget (or, `force`d after a
    /// context error, whenever anything can go). True when it changed.
    fn compact(&self, budget: &super::compact::Budget, force: bool) -> bool {
        use super::compact::{compact, history_tokens, Budget};
        let mut h = self.history.lk();
        let before = history_tokens(&h);
        let b = if force {
            Budget {
                compact_at: 0,
                keep_recent: budget.keep_recent.min(before / 4),
            }
        } else {
            *budget
        };
        let Some(c) = compact(self.api.style(), &h, &b) else {
            return false;
        };
        let after = history_tokens(&c);
        *h = c;
        drop(h);
        self.send(AgentEvent::Note(format!(
            "compacted the conversation for {}: about {before} to {after} tokens",
            self.model
        )));
        true
    }

    /// Runs until the model answers without a tool call. Returns that last message.
    async fn run(&self) -> Result<String> {
        let style = self.api.style();
        let budget = super::compact::Budget::from_env();
        let mut last_calls: Vec<(String, String)> = vec![];
        let mut repeats = 0;
        // Replies in a row that stopped short, and whether the plan was brought up.
        let mut short = 0;
        let mut reminded = false;
        let mut acted = false;
        let steps = match self.role {
            Role::Agent => MAX_STEPS,
            Role::Explorer => EXPLORE_STEPS,
        };
        for step in 1..=steps {
            let message_id = format!("msg_{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);
            self.compact(&budget, false);
            let reply = match self.call_with_retries(&message_id).await {
                // Too large for the model after all: compact harder, try once more.
                Err(e)
                    if super::compact::is_context_error(&e.to_string())
                        && self.compact(&budget, true) =>
                {
                    self.call_with_retries(&message_id).await?
                }
                r => r?,
            };
            if !reply.usage.is_empty() {
                self.send(AgentEvent::Usage(reply.usage));
            }
            if !reply.text.trim().is_empty() {
                self.send(AgentEvent::MessageDone {
                    message_id: message_id.clone(),
                    model: self.model.clone(),
                });
            }
            let mut calls = reply.calls.clone();
            for (i, c) in calls.iter_mut().enumerate() {
                if c.id.is_empty() {
                    c.id = format!("call_{i}_{}", &message_id[4..]);
                }
                *c = familiar(std::mem::take(c));
            }
            let reply = Reply {
                calls: calls.clone(),
                ..reply
            };
            if calls.is_empty() {
                let empty = reply.text.trim().is_empty();
                let note = if reply.cut || empty {
                    short += 1;
                    if short > MAX_SHORT {
                        return Err(anyhow!(
                            "{} {}",
                            self.model,
                            if empty {
                                "answered with nothing. Send the message again, or pick another model"
                            } else {
                                "keeps hitting its output limit. Ask for less at once, or pick another model"
                            }
                        ));
                    }
                    Some(match (reply.cut, empty) {
                        (true, true) => "Your whole reply went into thinking and hit the output limit. Think less and act: make the next tool call or answer now.",
                        (true, false) => "Your reply hit the output limit and stopped midway. Go on from exactly where it stopped, without repeating any of it.",
                        _ => "Your reply was empty. Make the next tool call or answer now.",
                    }.to_string())
                } else if acted && !reminded && !reply.text.trim_end().ends_with('?') {
                    // Weaker models announce the next step and stop there.
                    reminded = true;
                    self.owed.as_ref().and_then(|owed| owed())
                } else {
                    None
                };
                let mut h = self.history.lk();
                if !empty {
                    h.extend(step_messages(style, &reply, &[]));
                }
                let Some(note) = note else {
                    return Ok(reply.text);
                };
                h.push(user_message(style, &format!("[veeria] {note}"), &[]));
                continue;
            }
            short = 0;
            acted |= calls.iter().any(|c| c.name.starts_with("veeria_"));
            let same: Vec<(String, String)> = calls
                .iter()
                .map(|c| (c.name.clone(), c.args.clone()))
                .collect();
            repeats = if same == last_calls { repeats + 1 } else { 1 };
            last_calls = same;
            if repeats > MAX_REPEATS {
                return Err(anyhow!(
                    "stopped: {} asked for the same thing {repeats} times in a row",
                    self.model
                ));
            }
            let mut results = self.run_calls(calls).await;
            if repeats >= 3 {
                if let Some((_, text)) = results.last_mut() {
                    text.push_str(&format!("\n[veeria] You have made this exact call {repeats} times in a row and the answer is the same. Do something else: use what you have, read other lines, or go on to the next step."));
                }
            }
            if self.role == Role::Explorer && step + 1 == steps {
                if let Some((_, text)) = results.last_mut() {
                    text.push_str("\n[veeria] Your next message is the last one: answer now with what you found, without another tool call.");
                }
            }
            // A step goes into the history only once all its tools answered, so an
            // aborted turn never leaves a call without its result.
            self.history
                .lk()
                .extend(step_messages(style, &reply, &results));
        }
        Err(anyhow!("stopped after {steps} steps without finishing"))
    }

    /// Runs one reply's tool calls, results in call order. Runs of read-only
    /// calls, explorers included, go in parallel; veeria's tools, which wait for the person, run one
    /// at a time in the order the model asked.
    async fn run_calls(&self, calls: Vec<Call>) -> Vec<(Call, String)> {
        let mut results = Vec::with_capacity(calls.len());
        let mut i = 0;
        while i < calls.len() {
            let end = (i..calls.len())
                .find(|&k| !side_by_side(&calls[k].name))
                .unwrap_or(calls.len());
            if end == i {
                let c = calls[i].clone();
                let args = parse_args(&c);
                let label = label(&c.name, args.as_ref().unwrap_or(&json!({})));
                self.tool_state(&c, &label, ToolState::Run);
                let out = match &args {
                    Err(e) => Err(anyhow!("{e}")),
                    Ok(a) => self.tool(&c.name, a).await,
                };
                results.push(self.finish_call(c, &label, out));
                i += 1;
                continue;
            }
            let batch: Vec<Call> = calls[i..end].to_vec();
            let labels: Vec<String> = batch
                .iter()
                .map(|c| label(&c.name, parse_args(c).as_ref().unwrap_or(&json!({}))))
                .collect();
            for (c, l) in batch.iter().zip(&labels) {
                self.tool_state(c, l, ToolState::Run);
            }
            let free = tokio::sync::Semaphore::new(EXPLORERS);
            let runs = batch.iter().map(|c| {
                let free = &free;
                async move {
                    let args = parse_args(c)?;
                    if c.name == EXPLORE {
                        let _turn = free.acquire().await?;
                        return self.explore(&args).await;
                    }
                    if !is_read_only(&c.name) {
                        return self.tool(&c.name, &args).await;
                    }
                    let (root, name) = (self.root.clone(), c.name.clone());
                    tokio::task::spawn_blocking(move || local_tool(&root, &name, &args))
                        .await
                        .unwrap_or_else(|e| Err(anyhow!("the tool stopped: {e}")))
                }
            });
            let outs = futures_util::future::join_all(runs).await;
            for ((c, l), out) in batch.into_iter().zip(&labels).zip(outs) {
                results.push(self.finish_call(c, l, out));
            }
            i = end;
        }
        results
    }

    fn tool_state(&self, c: &Call, label: &str, state: ToolState) {
        self.send(AgentEvent::Tool {
            id: c.id.clone(),
            label: label.to_string(),
            state,
        });
    }

    fn finish_call(&self, c: Call, label: &str, out: Result<String>) -> (Call, String) {
        let (text, state) = match out {
            Ok(o) => (o, ToolState::Done),
            Err(e) => (format!("error: {e}"), ToolState::Error),
        };
        self.tool_state(&c, label, state);
        (c, text)
    }

    /// `call_model`, tried again when the provider had a hiccup: a busy or failing
    /// server, a lost connection, a short rate limit. Real errors (a bad key, no credit,
    /// a daily limit) come back at once.
    async fn call_with_retries(&self, message_id: &str) -> Result<Reply> {
        let mut tries = 0;
        loop {
            let e = match self.call_model(message_id).await {
                Ok(r) => return Ok(r),
                Err(e) => e,
            };
            let Some(wait) = e
                .downcast_ref::<Hiccup>()
                .and_then(|h| h.wait(tries, message_id))
            else {
                return Err(e);
            };
            tries += 1;
            self.send(AgentEvent::Note(format!(
                "{}: {e}; trying again in {:.0} s",
                self.api.name(),
                wait.as_secs_f64().ceil()
            )));
            tokio::time::sleep(wait).await;
        }
    }

    async fn call_model(&self, message_id: &str) -> Result<Reply> {
        let style = self.api.style();
        let mut body = {
            let h = self.history.lk();
            request_body(style, &self.model, &self.instructions, self.tools(), &h)
        };
        if self.api.streams_usage() {
            body["stream_options"] = json!({"include_usage": true});
        }
        let url = format!("{}{}", self.api.base_url(), self.api.chat_path());
        let r = authed(self.api, http().post(url), &self.key)
            .json(&body)
            .send()
            .await
            .map_err(|e| Hiccup::new(format!("could not reach it ({})", e.without_url())))?;
        let status = r.status();
        if !status.is_success() {
            let after = r
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok()?.trim().parse::<f64>().ok());
            let text = r.text().await.unwrap_or_default();
            let text = error_text(status, &text);
            if !passes(status.as_u16(), &text) {
                return Err(anyhow!("{text}"));
            }
            return Err(Hiccup {
                text,
                limited: status.as_u16() == 429,
                after,
            }
            .into());
        }
        let is_sse = r
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|c| c.contains("event-stream"));
        let mut reply = Reply::default();
        let mut thinking = false;
        if !is_sse {
            // A provider that ignored "stream": one JSON answer.
            let v: Value = r.json().await?;
            fold_whole(style, &mut reply, &v)?;
            if !reply.text.is_empty() {
                self.send(AgentEvent::Delta {
                    message_id: message_id.into(),
                    text: reply.text.clone(),
                });
            }
            return Ok(reply);
        }
        let mut stream = r.bytes_stream();
        // Bytes until a whole line is in: a chunk can end inside a UTF-8 character.
        let mut buf: Vec<u8> = vec![];
        let mut finished = false;
        // Text the person has seen already must not come twice, so a reply that breaks
        // off after some is not asked for again.
        let broke = |reply: &Reply, why: String| -> anyhow::Error {
            if reply.text.is_empty() {
                Hiccup::new(why).into()
            } else {
                anyhow!("{why}")
            }
        };
        loop {
            let chunk = match tokio::time::timeout(STREAM_SILENCE, stream.next()).await {
                Ok(Some(Ok(c))) => c,
                Ok(None) => break,
                Ok(Some(Err(_))) => break,
                Err(_) => {
                    return Err(broke(
                        &reply,
                        format!("no answer for {} s", STREAM_SILENCE.as_secs()),
                    ))
                }
            };
            buf.extend_from_slice(&chunk);
            while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
                let raw: Vec<u8> = buf.drain(..=nl).collect();
                let line = String::from_utf8_lossy(&raw);
                let Some(data) = line.trim_end().strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data == "[DONE]" {
                    finished = true;
                    continue;
                }
                if data.is_empty() {
                    continue;
                }
                let Ok(ev) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                if is_end(style, &ev) {
                    finished = true;
                }
                let before = thinking;
                if let Some(t) = fold(style, &mut reply, &ev, &mut thinking)? {
                    self.send(AgentEvent::Delta {
                        message_id: message_id.into(),
                        text: t,
                    });
                }
                if thinking && !before {
                    self.send(AgentEvent::Thinking);
                }
            }
        }
        if !finished {
            return Err(broke(
                &reply,
                "the connection closed before the reply was complete".into(),
            ));
        }
        Ok(reply)
    }

    async fn tool(&self, name: &str, args: &Value) -> Result<String> {
        if self.role == Role::Explorer && !explorer_may(name) {
            return Err(anyhow!(
                "a helper can only look: read, list, grep and veeria_map"
            ));
        }
        match name {
            n if n.starts_with("veeria_") => self.veeria_tool(n, args).await,
            n => local_tool(&self.root, n, args),
        }
    }

    /// veeria's own tools go to the bridge, which waits for the person.
    async fn veeria_tool(&self, name: &str, args: &Value) -> Result<String> {
        let r: Value = http()
            .post(&self.mcp_url)
            .json(&json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": name, "arguments": args}}))
            .send()
            .await?
            .json()
            .await?;
        if let Some(e) = r.get("error") {
            return Err(anyhow!(
                "{}",
                e["message"].as_str().unwrap_or("tool failed")
            ));
        }
        Ok(r["result"]["content"]
            .as_array()
            .map(|c| {
                c.iter()
                    .filter_map(|p| p["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default())
    }
}

/// The read-only file tools, safe to run side by side.
pub fn is_read_only(name: &str) -> bool {
    matches!(name, "read" | "list" | "grep")
}

/// Calls that wait for nobody and change nothing, so one reply's can run together.
fn side_by_side(name: &str) -> bool {
    is_read_only(name) || matches!(name, EXPLORE | "veeria_map")
}

fn explorer_may(name: &str) -> bool {
    is_read_only(name) || name == "veeria_map"
}

fn local_tool(root: &Path, name: &str, args: &Value) -> Result<String> {
    match name {
        "read" => read_file(root, args),
        "list" => list_dir(root, args),
        "grep" => grep(root, args),
        "edit" | "write" | "write_file" | "edit_file" | "str_replace" | "apply_patch"
        | "create_file" => Err(anyhow!("there is no {name} tool: files change only through veeria_propose, for a step of an approved plan")),
        "bash" | "shell" | "run" | "execute" | "terminal" => {
            Err(anyhow!("there is no {name} tool: ask with veeria_run"))
        }
        n => Err(anyhow!("there is no {n} tool. The file tools are read, list and grep; the rest start with veeria_")),
    }
}

/// A call's arguments as JSON; an empty string means no arguments.
fn parse_args(c: &Call) -> Result<Value> {
    let raw = if c.args.trim().is_empty() {
        "{}"
    } else {
        &c.args
    };
    serde_json::from_str(raw).or_else(|e| {
        mended(raw).ok_or_else(|| {
            anyhow!("the arguments are not valid JSON ({e}). Send the call again. If it was cut off because it was long, make it smaller: use edits instead of the whole content")
        })
    })
}

/// Arguments with the slips weaker models make: a code fence around them, raw line breaks
/// inside strings, a comma before a closing bracket, the whole object quoted once more.
/// Nothing is guessed: a call that was cut off stays an error.
fn mended(raw: &str) -> Option<Value> {
    let t = raw.trim();
    let t = t
        .strip_prefix("```json")
        .or_else(|| t.strip_prefix("```"))
        .and_then(|t| t.strip_suffix("```"))
        .unwrap_or(t)
        .trim();
    let mut out = String::with_capacity(t.len() + 16);
    let (mut quoted, mut escaped) = (false, false);
    for (i, c) in t.char_indices() {
        if quoted {
            match c {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => quoted = false,
                '\n' => {
                    out.push_str("\\n");
                    continue;
                }
                '\r' => {
                    out.push_str("\\r");
                    continue;
                }
                '\t' => {
                    out.push_str("\\t");
                    continue;
                }
                _ => {}
            }
        } else if c == '"' {
            quoted = true;
        } else if c == ',' && t[i + 1..].trim_start().starts_with(['}', ']']) {
            continue;
        }
        out.push(c);
    }
    match serde_json::from_str(&out).ok()? {
        Value::String(inner) => serde_json::from_str(&inner).ok().filter(Value::is_object),
        v @ Value::Object(_) => Some(v),
        _ => None,
    }
}

/// The call with the names this harness uses, for models that reach for the tools and
/// argument names of other ones.
fn familiar(mut c: Call) -> Call {
    if !serde_json::from_str(&c.args).is_ok_and(|v: Value| v.is_object()) {
        if let Some(v) = mended(&c.args) {
            c.args = v.to_string();
        }
    }
    let name = match c.name.as_str() {
        "read_file" | "view" | "view_file" | "cat" | "open_file" | "Read" => "read",
        "list_files" | "list_dir" | "list_directory" | "ls" | "LS" => "list",
        "search" | "search_files" | "grep_search" | "ripgrep" | "rg" | "Grep" => "grep",
        _ => return with_path(c),
    };
    c.name = name.into();
    with_path(c)
}

fn with_path(mut c: Call) -> Call {
    if !is_read_only(&c.name) {
        return c;
    }
    let Ok(Value::Object(mut a)) = parse_args(&c) else {
        return c;
    };
    let takes = |a: &mut serde_json::Map<String, Value>, to: &str, from: &[&str]| {
        if a.contains_key(to) {
            return false;
        }
        let v = from.iter().find_map(|k| a.remove(*k));
        v.map(|v| a.insert(to.into(), v)).is_some()
    };
    let paths = [
        "filePath",
        "file_path",
        "file",
        "filename",
        "dir",
        "directory",
        "target_file",
    ];
    let changed = if c.name == "grep" {
        takes(&mut a, "pattern", &["query", "regex", "text"])
    } else {
        takes(&mut a, "path", &paths)
    };
    if changed {
        c.args = Value::Object(a).to_string();
    }
    c
}

/// Whether a streamed event marks the end of the reply.
pub fn is_end(style: Style, ev: &Value) -> bool {
    match style {
        Style::OpenAi => ev["choices"][0]["finish_reason"]
            .as_str()
            .is_some_and(|r| !r.is_empty()),
        Style::Anthropic => ev["type"] == "message_stop",
    }
}

/// A whole (non-streamed) answer.
fn fold_whole(style: Style, r: &mut Reply, v: &Value) -> Result<()> {
    if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
        return Err(anyhow!(
            "{}",
            e["message"].as_str().unwrap_or("request failed")
        ));
    }
    read_usage(style, &v["usage"], &mut r.usage);
    match style {
        Style::OpenAi => {
            r.cut = hit_limit(&v["choices"][0]["finish_reason"]);
            let m = &v["choices"][0]["message"];
            r.text = m["content"].as_str().unwrap_or("").to_string();
            for c in m["tool_calls"].as_array().cloned().unwrap_or_default() {
                r.calls.push(Call {
                    id: c["id"].as_str().unwrap_or("").into(),
                    name: c["function"]["name"].as_str().unwrap_or("").into(),
                    args: match &c["function"]["arguments"] {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    },
                    extra: c.get("extra_content").cloned(),
                });
            }
        }
        Style::Anthropic => {
            r.cut = hit_limit(&v["stop_reason"]);
            for b in v["content"].as_array().cloned().unwrap_or_default() {
                match b["type"].as_str() {
                    Some("text") => r.text.push_str(b["text"].as_str().unwrap_or("")),
                    Some("tool_use") => r.calls.push(Call {
                        id: b["id"].as_str().unwrap_or("").into(),
                        name: b["name"].as_str().unwrap_or("").into(),
                        args: b["input"].to_string(),
                        extra: None,
                    }),
                    Some("thinking") | Some("redacted_thinking") => r.thinking.push(b),
                    _ => {}
                }
            }
        }
    }
    Ok(())
}

fn label(name: &str, args: &Value) -> String {
    let s = |k: &str| args[k].as_str().unwrap_or("").to_string();
    match name {
        "read" => format!("read {}", s("path")),
        "list" => format!(
            "listed {}",
            if s("path").is_empty() {
                ".".into()
            } else {
                s("path")
            }
        ),
        "grep" => format!("searched for {}", s("pattern")),
        EXPLORE => {
            let q = s("question");
            let short: String = q.chars().take(80).collect();
            let dots = if short.len() < q.len() { "…" } else { "" };
            format!("looked into: {short}{dots}")
        }
        n => super::claude::veeria_tool_label(n),
    }
}

// ---------------------------------------------------------------- read-only file tools

/// A project-relative path, refused when it leaves the project.
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf> {
    let rel = rel.trim().trim_start_matches("./");
    let root = root.canonicalize()?;
    let p = if rel.is_empty() || rel == "." {
        root.clone()
    } else {
        root.join(rel)
    };
    let p = p
        .canonicalize()
        .map_err(|_| anyhow!("{rel} does not exist"))?;
    if !p.starts_with(&root) {
        return Err(anyhow!("{rel} is outside the project"));
    }
    if p.components().any(|c| c.as_os_str() == ".git") {
        return Err(anyhow!("{rel} is inside .git"));
    }
    Ok(p)
}

fn cap(mut s: String) -> String {
    if s.len() > MAX_TOOL_OUTPUT {
        let mut cut = MAX_TOOL_OUTPUT;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n[cut: output too long]");
    }
    s
}

pub fn read_file(root: &Path, args: &Value) -> Result<String> {
    let p = inside(root, args["path"].as_str().unwrap_or(""))?;
    let meta = std::fs::metadata(&p)?;
    if !meta.is_file() {
        return Err(anyhow!("not a file"));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(anyhow!(
            "the file is {} MB, too large to read; use grep to find what you need",
            meta.len() / (1024 * 1024)
        ));
    }
    let bytes = std::fs::read(&p)?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err(anyhow!("binary file"));
    }
    let text = String::from_utf8_lossy(&bytes);
    let total = text.lines().count();
    let offset = args["offset"].as_u64().unwrap_or(1).max(1);
    if offset as usize > total.max(1) {
        return Err(anyhow!("offset {offset} is past the end ({total} lines)"));
    }
    let offset = offset as usize;
    let limit = args["limit"].as_u64().unwrap_or(400).clamp(1, 2000) as usize;
    let mut out = String::new();
    let mut last = offset - 1;
    for (i, l) in text.lines().enumerate().skip(offset - 1).take(limit) {
        let l: String = l.chars().take(2000).collect();
        out.push_str(&format!("{:>5}  {l}\n", i + 1));
        last = i + 1;
        if out.len() > MAX_TOOL_OUTPUT {
            break;
        }
    }
    if last < total {
        out.push_str(&format!(
            "[{total} lines in all; read on with offset {}]\n",
            last + 1
        ));
    }
    Ok(cap(out))
}

pub fn list_dir(root: &Path, args: &Value) -> Result<String> {
    let p = inside(root, args["path"].as_str().unwrap_or("."))?;
    let mut names: Vec<String> = ignore::WalkBuilder::new(&p)
        .max_depth(Some(1))
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build()
        .filter_map(|e| e.ok())
        .filter(|e| e.depth() == 1)
        .map(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            if e.file_type().is_some_and(|t| t.is_dir()) {
                n + "/"
            } else {
                n
            }
        })
        .collect();
    names.sort();
    Ok(cap(names.join("\n")))
}

pub fn grep(root: &Path, args: &Value) -> Result<String> {
    let pattern = args["pattern"].as_str().unwrap_or("");
    let r = crate::search::run(root, pattern, true, false, args["glob"].as_str(), 200)?;
    if r.hits.is_empty() {
        return Ok("no matches".into());
    }
    let mut out: String = r
        .hits
        .iter()
        .map(|h| format!("{}:{}: {}\n", h.path, h.line, h.text.trim()))
        .collect();
    if r.truncated {
        out.push_str("[more matches not shown]\n");
    }
    Ok(cap(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_round_trip() {
        for a in APIS {
            assert_eq!(Api::from_id(a.id()), Some(a));
        }
        assert_eq!(Api::from_id("opencode"), None);
        // A provider whose address no test overrides.
        assert_eq!(Api::OpenRouter.base_url(), "https://openrouter.ai/api/v1");
    }

    #[test]
    fn a_refused_key_says_what_to_do() {
        let says =
            |code: u16, body: &str| error_text(reqwest::StatusCode::from_u16(code).unwrap(), body);
        let expired = says(
            401,
            r#"{"error": {"message": "User not found.", "code": 401}}"#,
        );
        assert_eq!(
            expired,
            "your API key was not accepted (User not found). Add a new one in Models"
        );
        // It is no limit, so a free model is not blamed for it.
        assert!(!crate::opencode::is_limit_error(&expired));
        let google = says(
            400,
            r#"[{"error": {"code": 400, "message": "API key not valid. Please pass a valid API key."}}]"#,
        );
        assert!(google.contains("Add a new one in Models"), "{google}");
        assert_eq!(says(402, r#"{"error": "No credit"}"#), "No credit (402)");
    }

    #[test]
    fn model_lists_keep_chat_models_only() {
        let v = json!({"data": [
            {"id": "qwen/qwen3-coder:free", "name": "Qwen3 Coder (free)", "pricing": {"prompt": "0", "completion": "0"}, "supported_parameters": ["tools"]},
            {"id": "x/no-tools", "supported_parameters": ["temperature"]},
            {"id": "anthropic/claude-sonnet", "pricing": {"prompt": "0.000003", "completion": "0.000015"}, "supported_parameters": ["tools"]},
        ]});
        let m = parse_models(Api::OpenRouter, &v);
        assert_eq!(m.len(), 2);
        assert!(
            m[0].free && m[0].id == "qwen/qwen3-coder:free" && m[0].name == "Qwen3 Coder (free)"
        );
        assert!(!m[1].free);

        let v = json!({"data": [{"id": "gpt-6"}, {"id": "text-embedding-3"}, {"id": "whisper-1"}, {"id": "o5-mini"}]});
        let ids: Vec<_> = parse_models(Api::OpenAi, &v)
            .into_iter()
            .map(|m| m.id)
            .collect();
        assert_eq!(ids, ["gpt-6", "o5-mini"]);

        let v = json!({"data": [{"id": "models/gemini-3-pro"}, {"id": "models/imagen-4"}]});
        assert_eq!(parse_models(Api::Google, &v)[0].id, "gemini-3-pro");

        let v = json!({"data": [{"id": "qwen7b"}, {"id": "openai/gpt-4o"}, {"id": "sdxl"}]});
        let m = parse_models(Api::FreeAi, &v);
        assert_eq!(m.len(), 2);
        assert!(m[0].free && m[0].id == "qwen7b" && !m[1].free);
    }

    #[test]
    fn openai_stream_builds_text_and_tool_calls() {
        let mut r = Reply::default();
        let mut th = false;
        let evs = [
            json!({"choices": [{"delta": {"reasoning": "hmm"}}]}),
            json!({"choices": [{"delta": {"content": "Looking"}}]}),
            json!({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "read", "arguments": "{\"pa"}}]}}]}),
            json!({"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": "th\":\"a.py\"}"}}]}}]}),
        ];
        let mut text = String::new();
        for e in &evs {
            if let Some(t) = fold(Style::OpenAi, &mut r, e, &mut th).unwrap() {
                text += &t;
            }
        }
        assert!(th);
        assert_eq!(text, "Looking");
        assert_eq!(
            r.calls,
            vec![Call {
                id: "c1".into(),
                name: "read".into(),
                args: "{\"path\":\"a.py\"}".into(),
                extra: None
            }]
        );
        let msgs = step_messages(Style::OpenAi, &r, &[(r.calls[0].clone(), "1 x".into())]);
        assert_eq!(msgs[0]["tool_calls"][0]["function"]["name"], "read");
        assert_eq!(msgs[1]["role"], "tool");
        assert_eq!(msgs[1]["tool_call_id"], "c1");
        assert!(fold(
            Style::OpenAi,
            &mut r,
            &json!({"error": {"message": "rate limited"}}),
            &mut th
        )
        .is_err());
    }

    #[test]
    fn anthropic_stream_builds_text_and_tool_use() {
        let mut r = Reply::default();
        let mut th = false;
        let evs = [
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            json!({"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Plan"}}),
            json!({"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": "tu1", "name": "veeria_plan"}}),
            json!({"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": "{\"summary\":"}}),
            json!({"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": "\"x\"}"}}),
        ];
        for e in &evs {
            fold(Style::Anthropic, &mut r, e, &mut th).unwrap();
        }
        assert_eq!(r.text, "Plan");
        let msgs = step_messages(
            Style::Anthropic,
            &r,
            &[(r.calls[0].clone(), "approved".into())],
        );
        assert_eq!(msgs[0]["content"][1]["input"]["summary"], "x");
        assert_eq!(msgs[1]["content"][0]["tool_use_id"], "tu1");
        let body = request_body(
            Style::Anthropic,
            "claude-x",
            "be careful",
            tool_defs(Style::Anthropic),
            &msgs,
        );
        assert_eq!(body["system"][0]["text"], "be careful");
        assert_eq!(body["system"][0]["cache_control"]["type"], "ephemeral");
        assert!(body["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "veeria_propose"));
    }

    #[test]
    fn token_usage_is_read_from_both_styles() {
        let mut r = Reply::default();
        let mut th = false;
        fold(Style::OpenAi, &mut r, &json!({"choices": [], "usage": {"prompt_tokens": 1200, "completion_tokens": 80, "prompt_tokens_details": {"cached_tokens": 1000}}}), &mut th).unwrap();
        assert_eq!(
            (r.usage.input, r.usage.output, r.usage.cached),
            (1200, 80, 1000)
        );
        let mut r = Reply::default();
        fold(Style::OpenAi, &mut r, &json!({"choices": [{"delta": {}, "finish_reason": "stop"}], "x_groq": {"usage": {"prompt_tokens": 9, "completion_tokens": 3}}}), &mut th).unwrap();
        assert_eq!((r.usage.input, r.usage.output), (9, 3));
        let mut r = Reply::default();
        fold(Style::Anthropic, &mut r, &json!({"type": "message_start", "message": {"usage": {"input_tokens": 50, "cache_read_input_tokens": 900, "cache_creation_input_tokens": 50, "output_tokens": 1}}}), &mut th).unwrap();
        fold(
            Style::Anthropic,
            &mut r,
            &json!({"type": "message_delta", "usage": {"output_tokens": 42}}),
            &mut th,
        )
        .unwrap();
        assert_eq!(
            (r.usage.input, r.usage.output, r.usage.cached),
            (1000, 42, 900)
        );
    }

    /// Anthropic's prompt cache, simulated: a breakpoint writes the prefix up
    /// to it; a later request reads the longest written prefix that ends at
    /// one of its breakpoints or up to 20 blocks before one. cache_control
    /// itself is not part of the cached bytes.
    struct CacheSim {
        written: std::collections::HashSet<String>,
    }

    impl CacheSim {
        fn blocks(body: &Value) -> Vec<(String, bool)> {
            let strip = |v: &Value| {
                let mut v = v.clone();
                if let Some(o) = v.as_object_mut() {
                    o.remove("cache_control");
                }
                v.to_string()
            };
            let mut out = vec![(body["tools"].to_string(), false)];
            for b in body["system"].as_array().unwrap() {
                out.push((strip(b), b.get("cache_control").is_some()));
            }
            for m in body["messages"].as_array().unwrap() {
                let role = m["role"].as_str().unwrap().to_string();
                match &m["content"] {
                    Value::Array(bs) => {
                        for b in bs {
                            out.push((role.clone() + &strip(b), b.get("cache_control").is_some()))
                        }
                    }
                    c => out.push((role.clone() + &c.to_string(), false)),
                }
            }
            out
        }

        /// (prompt tokens, cached tokens) for one request.
        fn request(&mut self, body: &Value) -> (usize, usize) {
            let blocks = Self::blocks(body);
            let mut prefix = vec![];
            let mut acc = String::new();
            for (b, _) in &blocks {
                acc.push_str(b);
                acc.push('\u{1}');
                prefix.push(acc.clone());
            }
            let breaks: Vec<usize> = blocks
                .iter()
                .enumerate()
                .filter(|(_, (_, c))| *c)
                .map(|(i, _)| i)
                .collect();
            let mut hit = 0;
            for &b in &breaks {
                for p in (b.saturating_sub(20)..=b).rev() {
                    if self.written.contains(&prefix[p]) {
                        hit = hit.max(prefix[p].len());
                        break;
                    }
                }
            }
            for &b in &breaks {
                self.written.insert(prefix[b].clone());
            }
            (acc.len() / 3, hit / 3)
        }
    }

    #[test]
    fn anthropic_cache_hits_most_of_the_prompt_after_turn_three() {
        let mut sim = CacheSim {
            written: Default::default(),
        };
        let instructions = "You are veeria's agent. ".repeat(400);
        let mut history: Vec<Value> = vec![];
        let (mut input, mut cached) = (0, 0);
        for turn in 0..8 {
            history.push(user_message(
                Style::Anthropic,
                &format!("turn {turn}: fix the cart"),
                &[],
            ));
            for step in 0..3 {
                let body = request_body(
                    Style::Anthropic,
                    "claude-x",
                    &instructions,
                    tool_defs(Style::Anthropic),
                    &history,
                );
                let (i, c) = sim.request(&body);
                if turn >= 3 {
                    input += i;
                    cached += c;
                }
                let r = Reply {
                    text: format!("step {step}"),
                    calls: vec![Call {
                        id: format!("c{turn}{step}"),
                        name: "read".into(),
                        args: "{\"path\":\"a.py\"}".into(),
                        extra: None,
                    }],
                    ..Default::default()
                };
                let out = "def f():\n    return 1\n".repeat(100);
                history.extend(step_messages(
                    Style::Anthropic,
                    &r,
                    &[(r.calls[0].clone(), out)],
                ));
            }
            history
                .push(json!({"role": "assistant", "content": [{"type": "text", "text": "done"}]}));
        }
        let share = cached as f64 / input as f64;
        assert!(share > 0.5, "cached share {share:.2}");
        // The person's history is never changed by the markers.
        assert!(history
            .iter()
            .all(|m| !m.to_string().contains("cache_control")));
    }

    #[test]
    fn openai_requests_are_append_only() {
        let mut history = vec![user_message(Style::OpenAi, "hi", &[])];
        let mut last: Option<Vec<String>> = None;
        for step in 0..5 {
            let body = request_body(
                Style::OpenAi,
                "gpt-x",
                "rules",
                tool_defs(Style::OpenAi),
                &history,
            );
            let msgs: Vec<String> = body["messages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| m.to_string())
                .collect();
            if let Some(prev) = &last {
                assert_eq!(
                    &msgs[..prev.len()],
                    &prev[..],
                    "step {step} rewrote the prefix"
                );
            }
            last = Some(msgs);
            let r = Reply {
                calls: vec![Call {
                    id: format!("c{step}"),
                    name: "list".into(),
                    ..Default::default()
                }],
                ..Default::default()
            };
            history.extend(step_messages(
                Style::OpenAi,
                &r,
                &[(r.calls[0].clone(), "a.py".into())],
            ));
        }
        let a = request_body(
            Style::OpenAi,
            "gpt-x",
            "rules",
            tool_defs(Style::OpenAi),
            &history,
        )
        .to_string();
        let b = request_body(
            Style::OpenAi,
            "gpt-x",
            "rules",
            tool_defs(Style::OpenAi),
            &history,
        )
        .to_string();
        assert_eq!(a, b);
    }

    /// A fake OpenAI-style provider with a 128k window: every turn the model
    /// reads three files at once (one large), then answers. Past 128k
    /// estimated tokens it answers like a real provider does.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_long_chat_never_overflows_a_128k_model() {
        use axum::{routing::post, Json, Router};
        let app = Router::new().route(
            "/chat/completions",
            post(|Json(body): Json<Value>| async move {
                let tokens = body.to_string().len() / 3;
                if tokens > 128_000 {
                    return (
                        axum::http::StatusCode::BAD_REQUEST,
                        Json(json!({"error": {"message": format!("This model's maximum context length is 128000 tokens, you sent {tokens}")}})),
                    );
                }
                let msgs = body["messages"].as_array().cloned().unwrap_or_default();
                let last = msgs.last().cloned().unwrap_or_default();
                let reply = if last["role"] == "tool" {
                    json!({"role": "assistant", "content": "Read them."})
                } else {
                    let calls: Vec<Value> = ["big.txt", "a.txt", "b.txt"]
                        .iter()
                        .enumerate()
                        .map(|(i, f)| {
                            json!({"id": format!("call_{}_{i}", msgs.len()), "type": "function",
                                "function": {"name": "read", "arguments": json!({"path": f}).to_string()}})
                        })
                        .collect();
                    json!({"role": "assistant", "content": null, "tool_calls": calls})
                };
                (
                    axum::http::StatusCode::OK,
                    Json(json!({"choices": [{"message": reply, "finish_reason": "stop"}], "usage": {"prompt_tokens": tokens, "completion_tokens": 10}})),
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        // Groq's base URL is only overridden by this test.
        std::env::set_var("VEERIA_API_BASE_GROQ", format!("http://{addr}"));

        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join("big.txt"),
            format!("{}\n", "x".repeat(90)).repeat(400),
        )
        .unwrap();
        std::fs::write(d.path().join("a.txt"), "alpha\n").unwrap();
        std::fs::write(d.path().join("b.txt"), "beta\n").unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let n = Native::new(
            Api::Groq,
            Start {
                session: "s".into(),
                cwd: d.path().to_path_buf(),
                model: "m".into(),
                instructions: "rules".into(),
                mcp_url: String::new(),
                events: tx,
                key: Some("k".into()),
                owed: None,
            },
        )
        .unwrap();
        let (mut notes, mut errors, mut prompt_max) = (0, vec![], 0u64);
        for turn in 0..45 {
            n.prompt("m", &format!("turn {turn}: read the files"), &[])
                .await
                .unwrap();
            let mut order = vec![];
            // A new prompt stops the last turn's task if it has not quite ended,
            // which reports Idle once more before this turn's Busy.
            let mut busy = false;
            loop {
                let (_, ev) = tokio::time::timeout(std::time::Duration::from_secs(20), rx.recv())
                    .await
                    .expect("an event")
                    .unwrap();
                match ev {
                    AgentEvent::Busy => busy = true,
                    AgentEvent::Idle if busy => break,
                    AgentEvent::Error(e) => errors.push(format!("turn {turn}: {e}")),
                    AgentEvent::Note(_) => notes += 1,
                    AgentEvent::Usage(u) => prompt_max = prompt_max.max(u.input),
                    AgentEvent::Tool { label, state, .. } => order.push((label, state)),
                    _ => {}
                }
            }
            // All three reads start before any finishes, results in call order.
            let states: Vec<ToolState> = order.iter().map(|o| o.1).collect();
            assert!(states.len() >= 3, "turn {turn}: {order:?} {errors:?}");
            assert_eq!(&states[..3], &[ToolState::Run; 3], "turn {turn}: {order:?}");
        }
        assert!(errors.is_empty(), "{errors:?}");
        assert!(notes >= 1, "never compacted");
        assert!(prompt_max < 128_000, "{prompt_max}");
        let h = n.history.lk();
        assert!(super::super::compact::history_tokens(&h) < 128_000);
        assert!(h[0]["content"]
            .as_str()
            .unwrap()
            .starts_with(super::super::compact::BOUNDARY));
        // Every tool result still follows its call.
        for (i, m) in h.iter().enumerate() {
            if m["role"] == "tool" {
                let id = m["tool_call_id"].as_str().unwrap();
                assert!(h[..i].iter().rev().any(|a| a["tool_calls"]
                    .as_array()
                    .is_some_and(|c| c.iter().any(|c| c["id"] == id))));
            }
        }
    }

    #[test]
    fn end_markers_and_bounds() {
        assert!(is_end(
            Style::OpenAi,
            &json!({"choices": [{"delta": {}, "finish_reason": "stop"}]})
        ));
        assert!(!is_end(
            Style::OpenAi,
            &json!({"choices": [{"delta": {"content": "a"}, "finish_reason": null}]})
        ));
        assert!(is_end(Style::Anthropic, &json!({"type": "message_stop"})));
        let mut r = Reply::default();
        let mut th = false;
        let far = json!({"choices": [{"delta": {"tool_calls": [{"index": 1_000_000, "function": {"name": "x"}}]}}]});
        assert!(fold(Style::OpenAi, &mut r, &far, &mut th).is_err());
        assert!(r.calls.is_empty());
    }

    #[test]
    fn file_tools_stay_in_the_project() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.py"), "one\ntwo\nthree\n").unwrap();
        std::fs::create_dir(d.path().join("src")).unwrap();
        let out = read_file(d.path(), &json!({"path": "a.py", "offset": 2, "limit": 1})).unwrap();
        assert!(out.starts_with("    2  two\n") && out.contains("offset 3"));
        assert_eq!(list_dir(d.path(), &json!({})).unwrap(), "a.py\nsrc/");
        assert!(read_file(d.path(), &json!({"path": "../etc/passwd"})).is_err());
        assert!(read_file(d.path(), &json!({"path": "a.py", "offset": u64::MAX})).is_err());
        assert!(read_file(d.path(), &json!({"path": "src"})).is_err());
        assert!(grep(d.path(), &json!({"pattern": "tw."}))
            .unwrap()
            .contains("a.py:2: two"));
    }

    #[test]
    fn only_passing_failures_are_tried_again() {
        assert!(passes(503, "overloaded (503)"));
        assert!(passes(
            429,
            "Rate limit reached, 30 requests per minute (429)"
        ));
        assert!(!passes(429, "You exceeded your current quota (429)"));
        assert!(!passes(401, "bad key (401)"));
        assert!(!passes(402, "Insufficient credits (402)"));

        let h = |limited, after| Hiccup {
            text: String::new(),
            limited,
            after,
        };
        assert!(h(false, None).wait(2, "a").is_some());
        assert!(h(false, None).wait(3, "a").is_none());
        // A limit with no end in sight goes to the next free model soon.
        assert!(h(true, None).wait(1, "a").is_none());
        assert!(h(true, Some(7.0)).wait(2, "a").unwrap().as_secs() >= 7);
        assert!(h(true, Some(3600.0)).wait(0, "a").is_none());
    }

    /// A provider that is busy, then drops the connection, then answers.
    #[tokio::test]
    async fn a_turn_survives_a_flaky_provider() {
        use axum::{http::StatusCode, response::IntoResponse, routing::post, Router};
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let app = Router::new().route(
            "/chat/completions",
            post(move || {
                let n = seen.fetch_add(1, Ordering::SeqCst);
                async move {
                    let sse = [("content-type", "text/event-stream")];
                    match n {
                        0 => (StatusCode::SERVICE_UNAVAILABLE, [("retry-after", "0")], "busy")
                            .into_response(),
                        1 => (sse, ": keep-alive\n\n").into_response(),
                        _ => (
                            sse,
                            "data: {\"choices\":[{\"delta\":{\"content\":\"Done.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
                        )
                            .into_response(),
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        // OpenAI's base URL is only overridden by this test.
        std::env::set_var("VEERIA_API_BASE_OPENAI", format!("http://{addr}"));
        let d = tempfile::tempdir().unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let n = Native::new(
            Api::OpenAi,
            Start {
                session: "s".into(),
                cwd: d.path().to_path_buf(),
                model: "m".into(),
                instructions: "rules".into(),
                mcp_url: String::new(),
                events: tx,
                key: Some("k".into()),
                owed: None,
            },
        )
        .unwrap();
        n.prompt("m", "hello", &[]).await.unwrap();
        let (mut text, mut notes) = (String::new(), 0);
        loop {
            let (_, ev) = tokio::time::timeout(std::time::Duration::from_secs(30), rx.recv())
                .await
                .expect("an event")
                .unwrap();
            match ev {
                AgentEvent::Delta { text: t, .. } => text.push_str(&t),
                AgentEvent::Note(_) => notes += 1,
                AgentEvent::Error(e) => panic!("{e}"),
                AgentEvent::Idle => break,
                _ => {}
            }
        }
        assert_eq!((text.as_str(), notes), ("Done.", 2));
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn slips_in_tool_calls_are_mended() {
        let call = |name: &str, args: &str| {
            familiar(Call {
                name: name.into(),
                args: args.into(),
                ..Default::default()
            })
        };
        let c = call("read_file", "{\"file_path\": \"a.ts\", \"limit\": 5,}");
        assert_eq!(c.name, "read");
        assert_eq!(parse_args(&c).unwrap(), json!({"path": "a.ts", "limit": 5}));
        let c = call("Grep", "{\"query\": \"x\"}");
        assert_eq!(parse_args(&c).unwrap(), json!({"pattern": "x"}));
        // A raw line break in a string, inside a fence.
        let c = call(
            "veeria_propose",
            "```json\n{\"content\": \"a, }\nb\\n\"}\n```",
        );
        assert_eq!(parse_args(&c).unwrap(), json!({"content": "a, }\nb\n"}));
        let c = call("list", "\"{\\\"path\\\": \\\"src\\\"}\"");
        assert_eq!(parse_args(&c).unwrap(), json!({"path": "src"}));
        // Cut off: said so, never guessed.
        let c = call("veeria_propose", "{\"content\": \"abc");
        let e = parse_args(&c).unwrap_err().to_string();
        assert!(e.contains("cut off"), "{e}");
        let e = local_tool(Path::new("/"), "write_file", &json!({})).unwrap_err();
        assert!(e.to_string().contains("veeria_propose"), "{e}");
    }

    /// The agent sends two explorers; each reads in its own history and only their
    /// answers come back.
    #[tokio::test]
    async fn explorers_read_in_their_own_context() {
        use axum::{routing::post, Json, Router};
        let app = Router::new().route(
            "/chat/completions",
            post(|Json(body): Json<Value>| async move {
                let msgs = body["messages"].as_array().cloned().unwrap_or_default();
                let tools: Vec<String> = body["tools"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|t| t["function"]["name"].as_str().map(String::from))
                    .collect();
                let helper = msgs[0]["content"].as_str().unwrap_or("").starts_with("You explore");
                let last = msgs.last().cloned().unwrap_or_default();
                let call = |id: &str, name: &str, args: Value| {
                    json!({"id": id, "type": "function",
                        "function": {"name": name, "arguments": args.to_string()}})
                };
                let reply = match (helper, last["role"] == "tool") {
                    (false, false) => json!({"tool_calls": [
                        call("e1", "explore", json!({"question": "what is in a.txt?"})),
                        call("e2", "explore", json!({"question": "what is in b.txt?"})),
                    ]}),
                    (false, true) => {
                        let got: Vec<&str> = msgs
                            .iter()
                            .filter(|m| m["role"] == "tool")
                            .filter_map(|m| m["content"].as_str())
                            .collect();
                        json!({"content": format!("{} | {} messages", got.join(" + "), msgs.len())})
                    }
                    (true, false) => {
                        assert_eq!(tools, ["read", "list", "grep", "veeria_map"]);
                        let file = if last["content"].as_str().unwrap().contains("a.txt") { "a.txt" } else { "b.txt" };
                        json!({"tool_calls": [
                            call("r", "read", json!({"path": file})),
                            call("w", "veeria_run", json!({"command": "ls"})),
                        ]})
                    }
                    (true, true) => {
                        assert!(last["content"].as_str().unwrap().contains("can only look"));
                        let read = msgs[msgs.len() - 2]["content"].as_str().unwrap();
                        json!({"content": format!("found {}", read.split_whitespace().last().unwrap())})
                    }
                };
                Json(json!({"choices": [{"message": reply, "finish_reason": "stop"}]}))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        // Google's base URL is only overridden by this test.
        std::env::set_var("VEERIA_API_BASE_GOOGLE", format!("http://{addr}"));
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.txt"), "alpha\n").unwrap();
        std::fs::write(d.path().join("b.txt"), "beta\n").unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let n = Native::new(
            Api::Google,
            Start {
                session: "s".into(),
                cwd: d.path().to_path_buf(),
                model: "m".into(),
                instructions: "rules".into(),
                mcp_url: String::new(),
                events: tx,
                key: Some("k".into()),
                owed: None,
            },
        )
        .unwrap();
        n.prompt("m", "compare them", &[]).await.unwrap();
        let (mut text, mut labels) = (String::new(), vec![]);
        loop {
            let (_, ev) = tokio::time::timeout(std::time::Duration::from_secs(20), rx.recv())
                .await
                .expect("an event")
                .unwrap();
            match ev {
                AgentEvent::Delta { text: t, .. } => text.push_str(&t),
                AgentEvent::Tool { label, .. } => labels.push(label),
                AgentEvent::Error(e) => panic!("{e}"),
                AgentEvent::Idle => break,
                _ => {}
            }
        }
        // Only the answers reached the agent, in the order it asked: 5 messages in all.
        assert_eq!(text, "found alpha + found beta | 5 messages");
        assert!(
            labels.contains(&"looked into: what is in a.txt?".into()),
            "{labels:?}"
        );
        assert!(labels.contains(&"read a.txt".into()), "{labels:?}");
    }

    /// A reply cut at the output limit goes on, an empty one is asked for again, and a
    /// model that stops with the plan unfinished is told what is next, once.
    #[tokio::test]
    async fn a_turn_does_not_end_halfway() {
        use axum::{routing::post, Json, Router};
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let app = Router::new().route(
            "/chat/",
            post(move |Json(body): Json<Value>| {
                let last = body["messages"].as_array().unwrap().last().unwrap().clone();
                let n = {
                    let mut l = log.lk();
                    l.push(last["content"].as_str().unwrap_or("").to_string());
                    l.len()
                };
                async move {
                    let say = |text: &str, why: &str| {
                        json!({"choices": [{"message": {"content": text}, "finish_reason": why}]})
                    };
                    Json(match n {
                        1 => say("First half, ", "length"),
                        2 => say("second half.", "stop"),
                        3 => say("", "stop"),
                        4 => json!({"choices": [{"message": {"tool_calls": [{"id": "c", "type": "function",
                            "function": {"name": "veeria_map", "arguments": "{}"}}]}, "finish_reason": "tool_calls"}]}),
                        5 => say("Next I will change b.ts.", "stop"),
                        6 => say("All done.", "stop"),
                        _ => say("", "length"),
                    })
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        // Free.ai's base URL is only overridden by this test.
        std::env::set_var("VEERIA_API_BASE_FREEAI", format!("http://{addr}"));
        let d = tempfile::tempdir().unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let n = Native::new(
            Api::FreeAi,
            Start {
                session: "s".into(),
                cwd: d.path().to_path_buf(),
                model: "m".into(),
                instructions: "rules".into(),
                mcp_url: String::new(),
                events: tx,
                key: Some("k".into()),
                owed: Some(Arc::new(|| Some("step 2 is next".into()))),
            },
        )
        .unwrap();
        let mut turn = async |text: &str| {
            n.prompt("m", text, &[]).await.unwrap();
            let (mut said, mut error) = (String::new(), None);
            loop {
                let (_, ev) = tokio::time::timeout(std::time::Duration::from_secs(20), rx.recv())
                    .await
                    .expect("an event")
                    .unwrap();
                match ev {
                    AgentEvent::Delta { text, .. } => said.push_str(&text),
                    AgentEvent::Error(e) => error = Some(e),
                    AgentEvent::Idle => return (said, error),
                    _ => {}
                }
            }
        };
        let (said, error) = turn("explain").await;
        assert_eq!((said.as_str(), error), ("First half, second half.", None));
        let (said, error) = turn("go").await;
        assert_eq!(
            (said.as_str(), error),
            ("Next I will change b.ts.All done.", None)
        );
        let (said, error) = turn("more").await;
        assert_eq!(said, "");
        assert!(error.unwrap().contains("answered with nothing"));
        let seen = seen.lk();
        assert!(seen[1].contains("stopped midway"), "{}", seen[1]);
        assert!(seen[3].contains("was empty"), "{}", seen[3]);
        assert_eq!(seen[5], "[veeria] step 2 is next");
        assert!(seen[7].contains("went into thinking"), "{}", seen[7]);
        assert_eq!(seen.len(), 10);
    }
}
