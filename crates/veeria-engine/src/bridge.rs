//! The tool bridge: a tiny HTTP server on 127.0.0.1 that veeria's OpenCode
//! custom tools call. A call starts with POST /call and is then long-polled with
//! GET /wait/:id until the engine has an answer (usually after the person decides).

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
    let _ = s.cancel_tx.send(id);
    StatusCode::OK
}
