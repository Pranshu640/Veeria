//! The tool bridge: a tiny HTTP server on 127.0.0.1 that veeria's OpenCode
//! custom tools call. A call starts with POST /call and is then long-polled with
//! GET /wait/:id until the engine has an answer (usually after the person decides).
//!
//! The same tools are served over MCP (streamable HTTP, JSON responses) at
//! POST /mcp/:token/:session for agent CLIs such as Codex and Claude Code
//! (VEE-064). A tools/call request stays open until the engine answers.

use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};

#[derive(Debug, Clone)]
pub struct ToolCall {
    pub id: String,
    pub tool: String,
    pub session_id: String,
    pub args: Value,
}

#[derive(Clone)]
pub struct Bridge {
    pub url: String,
    pub token: String,
    calls: Arc<Mutex<HashMap<String, watch::Sender<Option<String>>>>>,
}

#[derive(Clone)]
struct AppState {
    bridge: Bridge,
    tx: mpsc::UnboundedSender<ToolCall>,
    cancel_tx: mpsc::UnboundedSender<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CallBody {
    tool: String,
    #[serde(rename = "sessionID")]
    session_id: String,
    #[serde(default)]
    args: Value,
}

impl Bridge {
    /// Starts the bridge. New calls arrive on the returned receiver; cancelled call ids
    /// on the second one.
    pub async fn start() -> anyhow::Result<(
        Bridge,
        mpsc::UnboundedReceiver<ToolCall>,
        mpsc::UnboundedReceiver<String>,
    )> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let bridge = Bridge {
            url: format!("http://{addr}"),
            token: crate::opencode::random_token(),
            calls: Default::default(),
        };
        let (tx, rx) = mpsc::unbounded_channel();
        let (cancel_tx, cancel_rx) = mpsc::unbounded_channel();
        let state = AppState {
            bridge: bridge.clone(),
            tx,
            cancel_tx,
        };
        let app = Router::new()
            .route("/call", post(call))
            .route("/wait/{id}", get(wait))
            .route("/cancel/{id}", post(cancel))
            .route("/mcp/{token}/{session}", post(mcp).get(mcp_get))
            .with_state(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Ok((bridge, rx, cancel_rx))
    }

    /// Delivers the answer to a pending call.
    pub fn resolve(&self, id: &str, output: String) {
        if let Some(tx) = self.calls.lock().unwrap().get(id) {
            // send_replace stores the value even when no poller is currently waiting.
            tx.send_replace(Some(output));
        }
    }

    /// The MCP endpoint for one agent session. The token is in the path because
    /// not every CLI can send custom headers to an MCP server.
    pub fn mcp_url(&self, session_id: &str) -> String {
        format!("{}/mcp/{}/{}", self.url, self.token, session_id)
    }

    fn authorised(&self, h: &HeaderMap) -> bool {
        h.get("x-veeria-token").and_then(|v| v.to_str().ok()) == Some(self.token.as_str())
    }
}

async fn call(
    State(s): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CallBody>,
) -> Result<Json<Value>, StatusCode> {
    if !s.bridge.authorised(&headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let id = format!("call_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let (wtx, _) = watch::channel(None);
    s.bridge.calls.lock().unwrap().insert(id.clone(), wtx);
    let _ = s.tx.send(ToolCall {
        id: id.clone(),
        tool: body.tool,
        session_id: body.session_id,
        args: body.args,
    });
    Ok(Json(json!({ "id": id })))
}

async fn wait(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, StatusCode> {
    if !s.bridge.authorised(&headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let rx = s
        .bridge
        .calls
        .lock()
        .unwrap()
        .get(&id)
        .map(|t| t.subscribe());
    let Some(mut rx) = rx else {
        return Err(StatusCode::NOT_FOUND);
    };
    let done = |v: &Option<String>| v.clone();
    if let Some(out) = done(&rx.borrow()) {
        s.bridge.calls.lock().unwrap().remove(&id);
        return Ok(Json(json!({ "done": true, "output": out })));
    }
    match tokio::time::timeout(Duration::from_secs(25), rx.changed()).await {
        Ok(Ok(())) => {
            let out = rx.borrow().clone();
            if out.is_some() {
                s.bridge.calls.lock().unwrap().remove(&id);
            }
            Ok(Json(json!({ "done": out.is_some(), "output": out })))
        }
        _ => Ok(Json(json!({ "done": false }))),
    }
}

async fn cancel(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> StatusCode {
    if !s.bridge.authorised(&headers) {
        return StatusCode::UNAUTHORIZED;
    }
    // The OpenCode tools stop polling /wait once they cancel, so nothing would
    // ever collect this call's entry.
    s.bridge.calls.lock().unwrap().remove(&id);
    let _ = s.cancel_tx.send(id);
    StatusCode::OK
}

/// veeria's tools as MCP tool definitions (kept in step with assets/tools/*.ts).
pub const MCP_TOOLS: &str = include_str!("../assets/mcp/tools.json");
const MCP_PROTOCOL: &str = "2025-06-18";

async fn mcp_get() -> StatusCode {
    // No server-initiated stream: every answer comes back on its POST.
    StatusCode::METHOD_NOT_ALLOWED
}

/// Forgets a tool call once its HTTP request ends, and sends a cancel for it if
/// the request went away before it was answered.
struct CancelOnDrop {
    id: String,
    tx: mpsc::UnboundedSender<String>,
    calls: Arc<Mutex<HashMap<String, watch::Sender<Option<String>>>>>,
    done: bool,
}

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.calls.lock().unwrap().remove(&self.id);
        if !self.done {
            let _ = self.tx.send(self.id.clone());
        }
    }
}

async fn mcp(
    State(s): State<AppState>,
    Path((token, session)): Path<(String, String)>,
    Json(req): Json<Value>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if token != s.bridge.token {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(id) = req.get("id").cloned() else {
        // A notification (e.g. notifications/initialized): nothing to answer.
        return StatusCode::ACCEPTED.into_response();
    };
    let method = req["method"].as_str().unwrap_or("");
    let reply = |result: Value| Json(json!({"jsonrpc": "2.0", "id": id, "result": result}));
    let error = |code: i64, message: &str| {
        Json(json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}))
    };
    match method {
        "initialize" => {
            let version = req["params"]["protocolVersion"]
                .as_str()
                .unwrap_or(MCP_PROTOCOL)
                .to_string();
            reply(json!({
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "veeria", "version": env!("CARGO_PKG_VERSION")},
                "instructions": "veeria's review tools. Change files only with veeria_propose, after veeria_plan is approved. Run commands only with veeria_run."
            }))
            .into_response()
        }
        "ping" => reply(json!({})).into_response(),
        "tools/list" => {
            let tools: Value = serde_json::from_str(MCP_TOOLS).unwrap_or(json!([]));
            reply(json!({"tools": tools})).into_response()
        }
        "tools/call" => {
            let tool = req["params"]["name"].as_str().unwrap_or("").to_string();
            let known: Value = serde_json::from_str(MCP_TOOLS).unwrap_or(json!([]));
            if !known
                .as_array()
                .is_some_and(|t| t.iter().any(|t| t["name"] == tool.as_str()))
            {
                return error(-32602, &format!("unknown tool {tool}")).into_response();
            }
            let args = req["params"]["arguments"].clone();
            let call_id = format!("call_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
            let (wtx, mut rx) = watch::channel(None);
            s.bridge.calls.lock().unwrap().insert(call_id.clone(), wtx);
            let mut guard = CancelOnDrop {
                id: call_id.clone(),
                tx: s.cancel_tx.clone(),
                calls: s.bridge.calls.clone(),
                done: false,
            };
            let _ = s.tx.send(ToolCall {
                id: call_id.clone(),
                tool,
                session_id: session,
                args: if args.is_null() { json!({}) } else { args },
            });
            let out = loop {
                if let Some(out) = rx.borrow().clone() {
                    break out;
                }
                if rx.changed().await.is_err() {
                    break "veeria stopped before answering.".to_string();
                }
            };
            guard.done = true;
            drop(guard);
            reply(json!({"content": [{"type": "text", "text": out}], "isError": false}))
                .into_response()
        }
        _ => error(-32601, &format!("method not found: {method}")).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dropped_mcp_call_is_forgotten_and_cancelled() {
        let calls: Arc<Mutex<HashMap<String, watch::Sender<Option<String>>>>> = Default::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (wtx, _) = watch::channel(None);
        calls.lock().unwrap().insert("call_a".into(), wtx);
        drop(CancelOnDrop {
            id: "call_a".into(),
            tx,
            calls: calls.clone(),
            done: false,
        });
        assert!(calls.lock().unwrap().is_empty());
        assert_eq!(rx.try_recv().unwrap(), "call_a");
    }

    #[test]
    fn mcp_tools_match_the_opencode_tools() {
        let tools: Vec<Value> = serde_json::from_str(MCP_TOOLS).unwrap();
        let mut names: Vec<String> = tools
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect();
        names.sort();
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/tools");
        let mut ts: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .filter_map(|e| {
                e.file_name()
                    .to_string_lossy()
                    .strip_suffix(".ts")
                    .map(String::from)
            })
            .collect();
        ts.sort();
        assert_eq!(names, ts);
        for t in &tools {
            assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
        }
    }

    #[tokio::test]
    async fn mcp_serves_tools_and_waits_for_the_answer() {
        let (bridge, mut calls, mut cancels) = Bridge::start().await.unwrap();
        let http = reqwest::Client::new();
        let url = bridge.mcp_url("sess_1");
        let post = |body: Value| http.post(&url).json(&body).send();

        let r: Value = post(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}))
            .await.unwrap().json().await.unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(r["result"]["serverInfo"]["name"], "veeria");
        let n = post(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await
            .unwrap();
        assert_eq!(n.status(), 202);
        let r: Value = post(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(r["result"]["tools"].as_array().unwrap().len(), 5);

        // A call blocks until the engine resolves it.
        let pending = tokio::spawn(post(json!({"jsonrpc":"2.0","id":3,"method":"tools/call",
            "params":{"name":"veeria_run","arguments":{"command":"ls","reason":"look"}}})));
        let call = calls.recv().await.unwrap();
        assert_eq!(
            (call.tool.as_str(), call.session_id.as_str()),
            ("veeria_run", "sess_1")
        );
        assert_eq!(call.args["command"], "ls");
        bridge.resolve(&call.id, "exit 0".into());
        let r: Value = pending.await.unwrap().unwrap().json().await.unwrap();
        assert_eq!(r["id"], 3);
        assert_eq!(r["result"]["content"][0]["text"], "exit 0");

        // Unknown tools and methods are errors; a wrong token is refused.
        let r: Value =
            post(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"rm"}}))
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
        assert_eq!(r["error"]["code"], -32602);
        let bad = http
            .post(format!("{}/mcp/wrong/sess_1", bridge.url))
            .json(&json!({"jsonrpc":"2.0","id":5,"method":"tools/list"}))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), 401);

        // A client that gives up on a call cancels it.
        let pending = tokio::spawn(post(json!({"jsonrpc":"2.0","id":6,"method":"tools/call",
            "params":{"name":"veeria_clarify","arguments":{"questions":[]}}})));
        let call = calls.recv().await.unwrap();
        pending.abort();
        let cancelled = tokio::time::timeout(Duration::from_secs(5), cancels.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(cancelled, call.id);
    }

    #[tokio::test]
    async fn a_cancelled_call_is_forgotten() {
        let (bridge, mut calls, mut cancels) = Bridge::start().await.unwrap();
        let http = reqwest::Client::new();
        let r: Value = http
            .post(format!("{}/call", bridge.url))
            .header("x-veeria-token", &bridge.token)
            .json(&json!({"tool": "veeria_run", "sessionID": "sess_1", "args": {}}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = r["id"].as_str().unwrap().to_string();
        assert_eq!(calls.recv().await.unwrap().id, id);
        let c = http
            .post(format!("{}/cancel/{id}", bridge.url))
            .header("x-veeria-token", &bridge.token)
            .send()
            .await
            .unwrap();
        assert_eq!(c.status(), 200);
        assert_eq!(cancels.recv().await.unwrap(), id);
        assert!(bridge.calls.lock().unwrap().is_empty());
    }
}
