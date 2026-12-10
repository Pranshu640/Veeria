//! A small LSP client run by the core over stdio and bridged to the UI: ty (or
//! basedpyright / pyright) for Python, TypeScript 7's native `tsc --lsp` for
//! JS/TS (VEE-041).
//! veeria positions are 1-based lines and columns (Monaco's); LSP's are 0-based.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::oneshot;
use veeria_protocol::{LspDiagnostic, LspLocation, Severity, TextPos};

/// Which language server a file goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LspLang {
    Python,
    TypeScript,
}

impl LspLang {
    pub fn of(path: &str) -> Option<LspLang> {
        let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase())?;
        match ext.as_str() {
            "py" | "pyi" => Some(LspLang::Python),
            "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => {
                Some(LspLang::TypeScript)
            }
            _ => None,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            LspLang::Python => "Python",
            LspLang::TypeScript => "TypeScript",
        }
    }
}

/// The LSP `languageId` for a file.
pub fn language_id(path: &str) -> &'static str {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "typescriptreact",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "javascriptreact",
        _ => "python",
    }
}

/// npm's platform name for this machine, as in `@typescript/typescript-<platform>`.
fn npm_platform() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        "linux" => "linux",
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

fn tsc_name() -> &'static str {
    if cfg!(windows) {
        "tsc.exe"
    } else {
        "tsc"
    }
}

/// True when `program --version` says TypeScript 7 or later (the native build with `--lsp`).
fn is_native_tsc(program: &Path) -> bool {
    std::process::Command::new(program)
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|v| {
            v.trim()
                .strip_prefix("Version ")
                .and_then(|v| v.split('.').next())
                .and_then(|m| m.parse::<u32>().ok())
        })
        .is_some_and(|major| major >= 7)
}

/// Finds TypeScript 7's native compiler for `tsc --lsp --stdio`: `VEERIA_TS_LSP`, the
/// project's own `node_modules/@typescript/typescript-<platform>` (so the version
/// matches the project), the copy shipped with the app, a dev-fetched copy in debug
/// builds, then a `tsc` on PATH that is version 7 or later.
pub fn find_typescript_server(root: &Path) -> Option<ServerCmd> {
    let cmd = |p: PathBuf| ServerCmd {
        program: p,
        args: vec!["--lsp".into(), "--stdio".into()],
        name: "tsc".into(),
    };
    if let Some(p) = std::env::var_os("VEERIA_TS_LSP").map(PathBuf::from) {
        if p.is_file() {
            return Some(cmd(p));
        }
    }
    let mut candidates: Vec<PathBuf> = vec![];
    if let Some(plat) = npm_platform() {
        candidates.push(
            root.join("node_modules/@typescript")
                .join(format!("typescript-{plat}"))
                .join("lib")
                .join(tsc_name()),
        );
    }
    for dir in shipped_dirs() {
        candidates.push(dir.join("typescript/lib").join(tsc_name()));
    }
    if cfg!(debug_assertions) {
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../apps/desktop/src-tauri/resources/typescript/lib")
                .join(tsc_name()),
        );
    }
    for p in candidates {
        if p.is_file() && is_native_tsc(&p) {
            return Some(cmd(p));
        }
    }
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let p = dir.join(tsc_name());
        if p.is_file() && is_native_tsc(&p) {
            return Some(cmd(p));
        }
    }
    None
}

/// Where a packaged app keeps its resources: next to the binary (Windows, dev),
/// `../Resources` (macOS .app) and `../lib/veeria` (Linux packages).
fn shipped_dirs() -> Vec<PathBuf> {
    let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
    else {
        return vec![];
    };
    vec![
        exe_dir.clone(),
        exe_dir.join("../Resources"),
        exe_dir.join("../lib/veeria"),
    ]
}

/// The server for a file's language.
pub fn find_server(lang: LspLang, root: &Path) -> Option<ServerCmd> {
    match lang {
        LspLang::Python => find_python_server(),
        LspLang::TypeScript => find_typescript_server(root),
    }
}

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
type OnDiagnostics = Arc<dyn Fn(String, Vec<LspDiagnostic>) + Send + Sync>;

/// The most other open files re-checked after a change when the server says
/// diagnostics depend on other files (pull mode).
const PULL_OTHERS: usize = 10;

/// One running language server for one project.
pub struct LspClient {
    pub server: String,
    root: PathBuf,
    stdin: tokio::sync::Mutex<ChildStdin>,
    pending: Pending,
    next_id: AtomicU64,
    versions: Mutex<HashMap<String, i64>>,
    on_diagnostics: OnDiagnostics,
    /// The server wants `textDocument/diagnostic` requests (pull) instead of, or as
    /// well as, pushing `publishDiagnostics`. TypeScript 7 only pulls.
    pull: AtomicBool,
    inter_file: AtomicBool,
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
        let on_diagnostics: OnDiagnostics = Arc::new(on_diagnostics);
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
            on_diagnostics: on_diagnostics.clone(),
            pull: AtomicBool::new(false),
            inter_file: AtomicBool::new(false),
            _child: child,
        });
        let root2 = root.to_path_buf();
        let weak = Arc::downgrade(&client);
        let push = on_diagnostics.clone();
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
                            push(rel, diags);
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
        let init = client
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
                            "publishDiagnostics": { "relatedInformation": false },
                            "diagnostic": { "dynamicRegistration": false, "relatedDocumentSupport": false }
                        },
                        "workspace": { "configuration": true, "workspaceFolders": true },
                        "general": { "positionEncodings": ["utf-16"] }
                    }
                }),
            )
            .await?;
        let provider = &init["capabilities"]["diagnosticProvider"];
        if provider.is_object() {
            client.pull.store(true, Ordering::Relaxed);
            client.inter_file.store(
                provider["interFileDependencies"].as_bool().unwrap_or(false),
                Ordering::Relaxed,
            );
        }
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
    pub async fn set_text(self: &Arc<Self>, rel: &str, text: &str) -> Result<()> {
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
                json!({ "textDocument": { "uri": uri, "languageId": language_id(rel), "version": version, "text": text } }),
            )
            .await?;
        } else {
            self.notify(
                "textDocument/didChange",
                json!({ "textDocument": { "uri": uri, "version": version }, "contentChanges": [{ "text": text }] }),
            )
            .await?;
        }
        if self.pull.load(Ordering::Relaxed) {
            self.schedule_pull(rel, version);
        }
        Ok(())
    }

    /// Pull mode: asks for the file's diagnostics a moment after the change (dropped if
    /// another change came in meanwhile), then re-checks other open files when the
    /// server says diagnostics cross files. Results go to `on_diagnostics` like pushed ones.
    fn schedule_pull(self: &Arc<Self>, rel: &str, version: i64) {
        let me = Arc::downgrade(self);
        let rel = rel.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let Some(c) = me.upgrade() else { return };
            if c.versions.lock().unwrap().get(&rel) != Some(&version) {
                return;
            }
            let mut files = vec![rel.clone()];
            if c.inter_file.load(Ordering::Relaxed) {
                let v = c.versions.lock().unwrap();
                files.extend(v.keys().filter(|k| **k != rel).take(PULL_OTHERS).cloned());
            }
            for f in files {
                if let Ok(d) = c.pull_diagnostics(&f).await {
                    (c.on_diagnostics)(f, d);
                }
            }
        });
    }

    /// `textDocument/diagnostic` for one open file.
    pub async fn pull_diagnostics(&self, rel: &str) -> Result<Vec<LspDiagnostic>> {
        let r = self
            .request(
                "textDocument/diagnostic",
                json!({ "textDocument": { "uri": self.doc_uri(rel) } }),
            )
            .await?;
        Ok(r["items"]
            .as_array()
            .map(|a| a.iter().map(to_diagnostic).collect())
            .unwrap_or_default())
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

    #[test]
    fn routes_files_by_language() {
        assert_eq!(LspLang::of("a/b.py"), Some(LspLang::Python));
        assert_eq!(LspLang::of("x.TSX"), Some(LspLang::TypeScript));
        assert_eq!(LspLang::of("x.mjs"), Some(LspLang::TypeScript));
        assert_eq!(LspLang::of("README.md"), None);
        assert_eq!(LspLang::of("Makefile"), None);
        assert_eq!(language_id("a.tsx"), "typescriptreact");
        assert_eq!(language_id("a.cjs"), "javascript");
        assert_eq!(language_id("a.py"), "python");
    }

    /// Runs against TypeScript 7's native server when one is found (VEERIA_TS_LSP etc.).
    #[tokio::test]
    async fn typescript_server_diagnostics_hover_definition() {
        let d = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(d.path()).unwrap();
        let Some(cmd) = find_typescript_server(&root) else {
            eprintln!("no TypeScript 7 language server found; skipping");
            return;
        };
        std::fs::write(
            root.join("tsconfig.json"),
            r#"{"compilerOptions":{"strict":true,"target":"es2022","module":"nodenext"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("lib.ts"),
            "export function total(n: number): number {\n  return n * 2;\n}\n",
        )
        .unwrap();
        let main = "import { total } from \"./lib.js\";\n\nconst x: number = total(2);\nconst y: number = \"oops\";\nexport { x, y };\n";
        std::fs::write(root.join("main.ts"), main).unwrap();
        type Seen = Arc<Mutex<Vec<(String, Vec<LspDiagnostic>)>>>;
        let got: Seen = Arc::default();
        let g2 = got.clone();
        let c = LspClient::start(&cmd, &root, move |p, d| g2.lock().unwrap().push((p, d)))
            .await
            .unwrap();
        c.set_text("main.ts", main).await.unwrap();
        // `total` on line 3, column 20.
        let defs = c.definition("main.ts", 3, 20).await.unwrap();
        assert!(
            defs.iter().any(|l| l.path == "lib.ts" && l.start.line == 1),
            "{defs:?}"
        );
        let h = c.hover("main.ts", 3, 20).await.unwrap().unwrap_or_default();
        assert!(h.contains("total") && h.contains("number"), "{h}");
        for _ in 0..100 {
            if got
                .lock()
                .unwrap()
                .iter()
                .any(|(p, d)| p == "main.ts" && !d.is_empty())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let all = got.lock().unwrap().clone();
        let diags: Vec<_> = all
            .iter()
            .filter(|(p, _)| p == "main.ts")
            .flat_map(|(_, d)| d.clone())
            .collect();
        assert!(
            diags
                .iter()
                .any(|d| d.start.line == 4 && d.severity == Severity::Error),
            "{all:?}"
        );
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
