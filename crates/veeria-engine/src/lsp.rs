//! A small LSP client for the Python language server (ty, or basedpyright /
//! pyright as fallbacks), run by the core over stdio and bridged to the UI.
//! veeria positions are 1-based lines and columns (Monaco's); LSP's are 0-based.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::oneshot;
use veeria_protocol::{LspDiagnostic, LspLocation, Severity, TextPos};

/// How the Python server is started: binary plus arguments.
#[derive(Debug, Clone, PartialEq)]
pub struct ServerCmd {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub name: String,
}

/// Finds a Python language server: `VEERIA_PY_LSP` (a path to ty or
/// basedpyright-langserver), a `ty` bundled next to the app, then PATH
/// (ty, basedpyright-langserver, pyright-langserver).
pub fn find_python_server() -> Option<ServerCmd> {
    let for_bin = |p: PathBuf| -> ServerCmd {
        let name = p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let args = if name.starts_with("ty") {
            vec!["server".to_string()]
        } else {
            vec!["--stdio".to_string()]
        };
        ServerCmd {
            program: p,
            args,
            name,
        }
    };
    if let Some(p) = std::env::var_os("VEERIA_PY_LSP").map(PathBuf::from) {
        if p.exists() {
            return Some(for_bin(p));
        }
    }
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
    {
        for n in ["ty", "ty.exe"] {
            let p = dir.join(n);
            if p.exists() {
                return Some(for_bin(p));
            }
        }
    }
    let path = std::env::var_os("PATH")?;
    for name in ["ty", "basedpyright-langserver", "pyright-langserver"] {
        for dir in std::env::split_paths(&path) {
            let p = dir.join(name);
            if p.is_file() {
                return Some(for_bin(p));
            }
        }
    }
    None
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

/// One running language server for one project.
pub struct LspClient {
    pub server: String,
    root: PathBuf,
    stdin: tokio::sync::Mutex<ChildStdin>,
    pending: Pending,
    next_id: AtomicU64,
    versions: Mutex<HashMap<String, i64>>,
    _child: Child,
}

impl LspClient {
    /// Starts the server, runs `initialize`, and calls `on_diagnostics` with
    /// project-relative paths whenever the server publishes diagnostics.
    pub async fn start(
        cmd: &ServerCmd,
        root: &Path,
        on_diagnostics: impl Fn(String, Vec<LspDiagnostic>) + Send + Sync + 'static,
    ) -> Result<Arc<LspClient>> {
        let mut child = Command::new(&cmd.program)
            .args(&cmd.args)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("starting {}", cmd.program.display()))?;
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
        let pending: Pending = Arc::default();
        let client = Arc::new(LspClient {
            server: cmd.name.clone(),
            root: root.to_path_buf(),
            stdin: tokio::sync::Mutex::new(stdin),
            pending: pending.clone(),
            next_id: AtomicU64::new(1),
            versions: Mutex::default(),
            _child: child,
        });
        let root2 = root.to_path_buf();
        let weak = Arc::downgrade(&client);
        tokio::spawn(async move {
            let mut rd = BufReader::new(stdout);
            while let Ok(Some(msg)) = read_message(&mut rd).await {
                if let Some(id) = msg
                    .get("id")
                    .and_then(Value::as_u64)
                    .filter(|_| msg.get("method").is_none())
                {
                    if let Some(tx) = pending.lock().unwrap().remove(&id) {
                        let r = match msg.get("error") {
                            Some(e) => Err(e["message"].as_str().unwrap_or("error").to_string()),
                            None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                        };
                        let _ = tx.send(r);
                    }
                    continue;
                }
                match msg["method"].as_str() {
                    Some("textDocument/publishDiagnostics") => {
                        let p = &msg["params"];
                        if let Some(rel) = p["uri"].as_str().and_then(|u| rel_from_uri(&root2, u)) {
                            let diags = p["diagnostics"]
                                .as_array()
                                .map(|a| a.iter().map(to_diagnostic).collect())
                                .unwrap_or_default();
                            on_diagnostics(rel, diags);
                        }
                    }
                    // Server-to-client requests: answer so the server doesn't wait.
                    Some(_) if msg.get("id").is_some() => {
                        if let Some(c) = weak.upgrade() {
                            let reply = match msg["method"].as_str() {
                                Some("workspace/configuration") => {
                                    let n = msg["params"]["items"]
                                        .as_array()
                                        .map(|a| a.len())
                                        .unwrap_or(1);
                                    Value::Array(vec![Value::Null; n])
                                }
                                _ => Value::Null,
                            };
                            let _ = c
                                .write(
                                    &json!({ "jsonrpc": "2.0", "id": msg["id"], "result": reply }),
                                )
                                .await;
                        }
                    }
                    _ => {}
                }
            }
            // Server gone: fail whatever is still waiting.
            for (_, tx) in pending.lock().unwrap().drain() {
                let _ = tx.send(Err("the language server stopped".into()));
            }
        });
        let root_uri = uri_for(root);
        client
            .request(
                "initialize",
                json!({
                    "processId": std::process::id(),
                    "rootUri": root_uri,
                    "workspaceFolders": [{ "uri": root_uri, "name": "project" }],
                    "capabilities": {
                        "textDocument": {
                            "synchronization": { "didSave": false },
                            "hover": { "contentFormat": ["markdown", "plaintext"] },
                            "definition": { "linkSupport": false },
                            "publishDiagnostics": { "relatedInformation": false }
                        },
                        "workspace": { "configuration": true, "workspaceFolders": true },
                        "general": { "positionEncodings": ["utf-16"] }
                    }
                }),
            )
            .await?;
        client.notify("initialized", json!({})).await?;
        Ok(client)
    }

    async fn write(&self, msg: &Value) -> Result<()> {
        let body = msg.to_string();
        let mut w = self.stdin.lock().await;
        w.write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes())
            .await?;
        w.write_all(body.as_bytes()).await?;
        w.flush().await?;
        Ok(())
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
            .await
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await?;
        match tokio::time::timeout(Duration::from_secs(20), rx).await {
            Ok(Ok(Ok(v))) => Ok(v),
            Ok(Ok(Err(e))) => bail!("{method}: {e}"),
            Ok(Err(_)) => bail!("{method}: the language server stopped"),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                bail!("{method}: no answer within 20 s")
            }
        }
    }

    fn doc_uri(&self, rel: &str) -> String {
        uri_for(&self.root.join(rel))
    }

    /// Opens or replaces a document's whole text (full sync).
    pub async fn set_text(&self, rel: &str, text: &str) -> Result<()> {
        let uri = self.doc_uri(rel);
        let version = {
            let mut v = self.versions.lock().unwrap();
            let e = v.entry(rel.to_string()).or_insert(0);
            *e += 1;
            *e
        };
        if version == 1 {
            self.notify(
                "textDocument/didOpen",
                json!({ "textDocument": { "uri": uri, "languageId": "python", "version": version, "text": text } }),
            )
            .await
        } else {
            self.notify(
                "textDocument/didChange",
                json!({ "textDocument": { "uri": uri, "version": version }, "contentChanges": [{ "text": text }] }),
            )
            .await
        }
    }

    pub async fn close(&self, rel: &str) -> Result<()> {
        if self.versions.lock().unwrap().remove(rel).is_some() {
            self.notify(
                "textDocument/didClose",
                json!({ "textDocument": { "uri": self.doc_uri(rel) } }),
            )
            .await?;
        }
        Ok(())
    }

    fn position(&self, rel: &str, line: u32, col: u32) -> Value {
        json!({
            "textDocument": { "uri": self.doc_uri(rel) },
            "position": { "line": line.saturating_sub(1), "character": col.saturating_sub(1) }
        })
    }

    /// Hover text as markdown, if any.
    pub async fn hover(&self, rel: &str, line: u32, col: u32) -> Result<Option<String>> {
        let v = self
            .request("textDocument/hover", self.position(rel, line, col))
            .await?;
        Ok(hover_text(&v["contents"]).filter(|s| !s.trim().is_empty()))
    }

    pub async fn definition(&self, rel: &str, line: u32, col: u32) -> Result<Vec<LspLocation>> {
        let v = self
            .request("textDocument/definition", self.position(rel, line, col))
            .await?;
        let items = match v {
            Value::Array(a) => a,
            Value::Null => vec![],
            one => vec![one],
        };
        Ok(items
            .iter()
            .filter_map(|l| {
                let uri = l["uri"].as_str().or(l["targetUri"].as_str())?;
                let range = if l.get("range").is_some() {
                    &l["range"]
                } else {
                    &l["targetSelectionRange"]
                };
                let (start, end) = to_range(range);
                Some(LspLocation {
                    path: rel_from_uri(&self.root, uri).unwrap_or_else(|| path_from_uri(uri)),
                    start,
                    end,
                })
            })
            .collect())
    }
}

async fn read_message<R: tokio::io::AsyncBufRead + Unpin>(rd: &mut R) -> Result<Option<Value>> {
    let mut len = None;
    loop {
        let mut line = String::new();
        if rd.read_line(&mut line).await? == 0 {
            return Ok(None);
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(v) = line.strip_prefix("Content-Length:") {
            len = v.trim().parse::<usize>().ok();
        }
    }
    let len = len.ok_or_else(|| anyhow!("LSP message without Content-Length"))?;
    let mut buf = vec![0; len];
    rd.read_exact(&mut buf).await?;
    Ok(Some(serde_json::from_slice(&buf)?))
}

fn hover_text(c: &Value) -> Option<String> {
    match c {
        Value::String(s) => Some(s.clone()),
        Value::Array(a) => {
            let parts: Vec<String> = a.iter().filter_map(hover_text).collect();
            (!parts.is_empty()).then(|| parts.join("\n\n"))
        }
        Value::Object(o) => {
            let v = o.get("value")?.as_str()?;
            match o.get("language").and_then(Value::as_str) {
                Some(lang) => Some(format!("```{lang}\n{v}\n```")),
                None => Some(v.to_string()),
            }
        }
        _ => None,
    }
}

/// 1-based positions from an LSP range.
fn to_range(r: &Value) -> (TextPos, TextPos) {
    let p = |v: &Value| TextPos {
        line: v["line"].as_u64().unwrap_or(0) as u32 + 1,
        col: v["character"].as_u64().unwrap_or(0) as u32 + 1,
    };
    (p(&r["start"]), p(&r["end"]))
}

fn to_diagnostic(d: &Value) -> LspDiagnostic {
    let (start, end) = to_range(&d["range"]);
    LspDiagnostic {
        start,
        end,
        severity: match d["severity"].as_u64() {
            Some(1) => Severity::Error,
            Some(2) => Severity::Warning,
            _ => Severity::Info,
        },
        message: d["message"].as_str().unwrap_or("").to_string(),
        code: match &d["code"] {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        },
        source: d["source"].as_str().map(String::from),
    }
}

fn uri_for(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let s = if s.starts_with('/') {
        s
    } else {
        format!("/{s}")
    };
    let mut out = String::from("file://");
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' | b':' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn path_from_uri(u: &str) -> String {
    let raw = u.strip_prefix("file://").unwrap_or(u);
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&raw[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn rel_from_uri(root: &Path, u: &str) -> Option<String> {
    let p = PathBuf::from(path_from_uri(u));
    let root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let p = std::fs::canonicalize(&p).unwrap_or(p);
    p.strip_prefix(&root)
        .ok()
        .map(|r| r.to_string_lossy().replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uris_round_trip() {
        let p = Path::new("/tmp/my project/a#b.py");
        let u = uri_for(p);
        assert_eq!(u, "file:///tmp/my%20project/a%23b.py");
        assert_eq!(path_from_uri(&u), "/tmp/my project/a#b.py");
    }

    #[test]
    fn hover_contents_shapes() {
        assert_eq!(
            hover_text(&json!({"kind": "markdown", "value": "**x**"})).unwrap(),
            "**x**"
        );
        assert_eq!(
            hover_text(&json!({"language": "python", "value": "def f()"})).unwrap(),
            "```python\ndef f()\n```"
        );
        assert_eq!(hover_text(&json!(["a", "b"])).unwrap(), "a\n\nb");
    }

    /// Runs against a real server when one is installed (ty or basedpyright).
    #[tokio::test]
    async fn python_server_diagnostics_hover_definition() {
        let Some(cmd) = find_python_server() else {
            eprintln!("no Python language server installed; skipping");
            return;
        };
        let d = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(d.path()).unwrap();
        std::fs::write(
            root.join("lib.py"),
            "def total(n: int) -> int:\n    return n * 2\n",
        )
        .unwrap();
        let main = "from lib import total\n\nx: int = total(2)\ny: int = \"oops\"\n";
        std::fs::write(root.join("main.py"), main).unwrap();
        type Seen = Arc<Mutex<Vec<(String, Vec<LspDiagnostic>)>>>;
        let got: Seen = Arc::default();
        let g2 = got.clone();
        let c = LspClient::start(&cmd, &root, move |p, d| g2.lock().unwrap().push((p, d)))
            .await
            .unwrap();
        c.set_text("main.py", main).await.unwrap();
        // Definition of `total` on line 3, column 10.
        let defs = c.definition("main.py", 3, 10).await.unwrap();
        assert!(
            defs.iter().any(|l| l.path == "lib.py" && l.start.line == 1),
            "{defs:?}"
        );
        let h = c.hover("main.py", 3, 10).await.unwrap().unwrap_or_default();
        assert!(h.contains("total"), "{h}");
        for _ in 0..50 {
            if got
                .lock()
                .unwrap()
                .iter()
                .any(|(p, d)| p == "main.py" && !d.is_empty())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let all = got.lock().unwrap().clone();
        let diags: Vec<_> = all
            .iter()
            .filter(|(p, _)| p == "main.py")
            .flat_map(|(_, d)| d.clone())
            .collect();
        assert!(
            diags
                .iter()
                .any(|d| d.start.line == 4 && d.severity == Severity::Error),
            "{all:?}"
        );
    }
}
