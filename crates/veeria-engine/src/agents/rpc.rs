//! Newline-delimited JSON-RPC 2.0 over a child's stdin and stdout, as spoken by
//! `codex app-server` and by ACP agents (`gemini --acp`, `agy acp`).

use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::sync::{mpsc, oneshot};

/// A message the other side started.
#[derive(Debug)]
pub enum Incoming {
    Notification {
        method: String,
        params: Value,
    },
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    /// Its stdout closed: the process ended.
    Closed,
    /// Put in by our own side with [`Peer::inject`], after everything read so far.
    Local(Value),
}

/// Callers waiting on an answer, by request id. `None` once stdout has closed:
/// nobody is left to answer, so later requests fail at once instead of waiting.
type Pending = Arc<Mutex<Option<HashMap<u64, oneshot::Sender<Result<Value, Value>>>>>>;

pub struct Peer {
    stdin: tokio::sync::Mutex<ChildStdin>,
    tx: mpsc::UnboundedSender<Incoming>,
    next: AtomicU64,
    pending: Pending,
}

impl Peer {
    /// Starts reading `stdout`. Responses go to their callers; everything else
    /// comes out of the returned channel, ending with [`Incoming::Closed`].
    pub fn start(
        stdin: ChildStdin,
        stdout: ChildStdout,
    ) -> (Arc<Peer>, mpsc::UnboundedReceiver<Incoming>) {
        let pending: Pending = Arc::new(Mutex::new(Some(HashMap::new())));
        let (tx, rx) = mpsc::unbounded_channel();
        let peer = Arc::new(Peer {
            stdin: tokio::sync::Mutex::new(stdin),
            tx: tx.clone(),
            next: AtomicU64::new(1),
            pending: pending.clone(),
        });
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
                    if !line.trim().is_empty() {
                        tracing::debug!("agent stdout (not JSON): {line}");
                    }
                    continue;
                };
                let method = v["method"].as_str().map(String::from);
                match (method, v.get("id").filter(|i| !i.is_null())) {
                    (Some(method), Some(id)) => {
                        let _ = tx.send(Incoming::Request {
                            id: id.clone(),
                            method,
                            params: v["params"].clone(),
                        });
                    }
                    (Some(method), None) => {
                        let _ = tx.send(Incoming::Notification {
                            method,
                            params: v["params"].clone(),
                        });
                    }
                    (None, Some(id)) => {
                        let waiter = id.as_u64().and_then(|n| {
                            pending.lock().unwrap().as_mut().and_then(|m| m.remove(&n))
                        });
                        if let Some(w) = waiter {
                            let r = match v.get("error").filter(|e| !e.is_null()) {
                                Some(e) => Err(e.clone()),
                                None => Ok(v["result"].clone()),
                            };
                            let _ = w.send(r);
                        }
                    }
                    (None, None) => {}
                }
            }
            // Fail whatever still waits, and whatever asks later: the process is gone.
            pending.lock().unwrap().take();
            let _ = tx.send(Incoming::Closed);
        });
        (peer, rx)
    }

    async fn write(&self, v: Value) -> Result<()> {
        let mut line = serde_json::to_vec(&v)?;
        line.push(b'\n');
        let mut w = self.stdin.lock().await;
        w.write_all(&line).await?;
        w.flush().await?;
        Ok(())
    }

    /// Sends a request and waits for its answer, however long that takes
    /// (an ACP `session/prompt` answers only when the turn ends).
    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        match self.pending.lock().unwrap().as_mut() {
            Some(m) => m.insert(id, tx),
            None => return Err(anyhow!("the agent stopped before answering {method}")),
        };
        if let Err(e) = self
            .write(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await
        {
            if let Some(m) = self.pending.lock().unwrap().as_mut() {
                m.remove(&id);
            }
            return Err(e);
        }
        match rx.await {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => Err(anyhow!(error_text(&e))),
            Err(_) => Err(anyhow!("the agent stopped before answering {method}")),
        }
    }

    /// Like [`Peer::request`], but gives up after `limit`. For startup calls only,
    /// never for calls that wait on the person.
    pub async fn request_within(
        &self,
        method: &str,
        params: Value,
        limit: std::time::Duration,
    ) -> Result<Value> {
        tokio::time::timeout(limit, self.request(method, params))
            .await
            .map_err(|_| anyhow!("no answer to {method} within {} s", limit.as_secs()))?
    }

    /// Queues a message of our own behind everything the other side sent so
    /// far, so the pump handles it in order with them.
    pub fn inject(&self, v: Value) {
        let _ = self.tx.send(Incoming::Local(v));
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.write(json!({"jsonrpc": "2.0", "method": method, "params": params}))
            .await
    }

    pub async fn respond(&self, id: Value, result: Value) -> Result<()> {
        self.write(json!({"jsonrpc": "2.0", "id": id, "result": result}))
            .await
    }

    pub async fn respond_error(&self, id: Value, code: i64, message: &str) -> Result<()> {
        self.write(json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}))
            .await
    }
}

/// The readable part of a JSON-RPC error object.
pub fn error_text(e: &Value) -> String {
    let msg = e["message"].as_str().unwrap_or("").to_string();
    let detail = e["data"]["message"]
        .as_str()
        .or_else(|| e["data"]["details"].as_str())
        .or_else(|| e["data"].as_str())
        .unwrap_or("");
    match (msg.is_empty(), detail.is_empty() || msg.contains(detail)) {
        (true, true) => e.to_string(),
        (true, false) => detail.to_string(),
        (false, true) => msg,
        (false, false) => format!("{msg}: {detail}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn requests_get_their_answers_and_the_rest_is_streamed() {
        // `cat` answers whatever we send: our own request comes back as a request.
        let mut child = tokio::process::Command::new("cat")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (peer, mut rx) = Peer::start(child.stdin.take().unwrap(), child.stdout.take().unwrap());
        peer.notify("hello", json!({"a": 1})).await.unwrap();
        match rx.recv().await.unwrap() {
            Incoming::Notification { method, params } => {
                assert_eq!(method, "hello");
                assert_eq!(params["a"], 1);
            }
            other => panic!("{other:?}"),
        }
        let p = peer.clone();
        let call = tokio::spawn(async move { p.request("ping", json!({})).await });
        let Incoming::Request { id, method, .. } = rx.recv().await.unwrap() else {
            panic!()
        };
        assert_eq!(method, "ping");
        // Echoed back through cat, our answer resolves our own request.
        peer.respond(id, json!({"pong": true})).await.unwrap();
        assert_eq!(call.await.unwrap().unwrap()["pong"], true);
        let p = peer.clone();
        let call = tokio::spawn(async move { p.request("fail", json!({})).await });
        let Incoming::Request { id, .. } = rx.recv().await.unwrap() else {
            panic!()
        };
        peer.respond_error(id, -32000, "Not signed in")
            .await
            .unwrap();
        assert_eq!(
            call.await.unwrap().unwrap_err().to_string(),
            "Not signed in"
        );
        drop(peer);
        child.kill().await.unwrap();
        loop {
            if let Incoming::Closed = rx.recv().await.unwrap() {
                break;
            }
        }
    }

    #[tokio::test]
    async fn a_request_after_stdout_closed_fails_at_once() {
        // Closes its stdout but keeps reading stdin, so writes still succeed.
        let mut child = tokio::process::Command::new("sh")
            .args(["-c", "exec >&-; cat >/dev/null"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (peer, mut rx) = Peer::start(child.stdin.take().unwrap(), child.stdout.take().unwrap());
        assert!(matches!(rx.recv().await.unwrap(), Incoming::Closed));
        let r = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            peer.request("ping", json!({})),
        )
        .await
        .expect("request after close must not hang");
        assert!(r.is_err());
    }
}
