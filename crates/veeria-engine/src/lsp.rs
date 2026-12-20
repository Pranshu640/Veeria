//! A small LSP client run by the core over stdio and bridged to the UI: ty (or
//! basedpyright / pyright) for Python, TypeScript 7's native `tsc --lsp` for
//! JS/TS (VEE-041).
//! veeria positions are 1-based lines and columns (Monaco's); LSP's are 0-based.

use crate::LockExt;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::oneshot;
use veeria_protocol::{
    LspCodeAction, LspCompletion, LspCompletionKind, LspCompletionList, LspDiagnostic, LspFileEdit,
    LspLocation, LspParameter, LspRenameResult, LspSignature, LspSignatureHelp, LspSymbol,
    LspSymbolKind, LspTextEdit, Severity, TextPos,
};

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
    crate::proc::std_command(program)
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

type Answer = oneshot::Sender<Result<Value, String>>;
type Pending = Arc<Mutex<Waiters>>;

/// Callers waiting on an answer, by request id. Once the server's output has
/// ended nobody is left to answer, so a later `insert` drops the sender at once
/// and the request fails as "the language server stopped" instead of waiting
/// out its timeout.
#[derive(Default)]
struct Waiters {
    map: HashMap<u64, Answer>,
    closed: bool,
}

impl Waiters {
    fn insert(&mut self, id: u64, tx: Answer) {
        if !self.closed {
            self.map.insert(id, tx);
        }
    }

    fn remove(&mut self, id: &u64) -> Option<Answer> {
        self.map.remove(id)
    }

    /// Refuses later requests and hands back the ones still waiting.
    fn close(&mut self) -> Vec<Answer> {
        self.closed = true;
        self.map.drain().map(|(_, tx)| tx).collect()
    }
}
type OnDiagnostics = Arc<dyn Fn(String, Vec<LspDiagnostic>) + Send + Sync>;
/// The server's own diagnostics per file, as sent, for code action requests.
type RawDiagnostics = Arc<Mutex<HashMap<String, Vec<Value>>>>;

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
    resolve_completions: AtomicBool,
    raw_diagnostics: RawDiagnostics,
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
        let mut child = crate::proc::command(&cmd.program)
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
        let raw_diagnostics: RawDiagnostics = Arc::default();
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
            resolve_completions: AtomicBool::new(false),
            raw_diagnostics: raw_diagnostics.clone(),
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
                    if let Some(tx) = pending.lk().remove(&id) {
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
                            raw_diagnostics.lk().insert(
                                rel.clone(),
                                p["diagnostics"].as_array().cloned().unwrap_or_default(),
                            );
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
                                Some("workspace/configuration") => Value::Array(
                                    msg["params"]["items"]
                                        .as_array()
                                        .map(|a| {
                                            a.iter()
                                                .map(|i| settings_for(i["section"].as_str()))
                                                .collect()
                                        })
                                        .unwrap_or_else(|| vec![Value::Null]),
                                ),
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
            // Server gone: fail whatever is still waiting, and whatever asks later.
            for tx in pending.lk().close() {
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
                            "completion": {
                                "completionItem": {
                                    "snippetSupport": true,
                                    "documentationFormat": ["markdown", "plaintext"],
                                    "insertReplaceSupport": false,
                                    "labelDetailsSupport": false,
                                    "resolveSupport": { "properties": ["detail", "documentation", "additionalTextEdits"] }
                                },
                                "contextSupport": true
                            },
                            "signatureHelp": {
                                "signatureInformation": {
                                    "documentationFormat": ["markdown", "plaintext"],
                                    "parameterInformation": { "labelOffsetSupport": true },
                                    "activeParameterSupport": true
                                }
                            },
                            "references": {},
                            "rename": { "prepareSupport": false },
                            "documentSymbol": { "hierarchicalDocumentSymbolSupport": true },
                            "formatting": {},
                            "rangeFormatting": {},
                            "codeAction": {
                                "codeActionLiteralSupport": { "codeActionKind": { "valueSet": [
                                    "", "quickfix", "refactor", "refactor.extract", "refactor.inline",
                                    "refactor.rewrite", "source", "source.organizeImports", "source.fixAll"
                                ] } },
                                "isPreferredSupport": true,
                                "disabledSupport": true,
                                "dataSupport": true,
                                "resolveSupport": { "properties": ["edit"] }
                            },
                            "publishDiagnostics": { "relatedInformation": false },
                            "diagnostic": { "dynamicRegistration": false, "relatedDocumentSupport": false }
                        },
                        "workspace": { "configuration": true, "workspaceFolders": true, "workspaceEdit": { "documentChanges": true } },
                        "general": { "positionEncodings": ["utf-16"] }
                    }
                }),
            )
            .await?;
        client.resolve_completions.store(
            init["capabilities"]["completionProvider"]["resolveProvider"]
                .as_bool()
                .unwrap_or(false),
            Ordering::Relaxed,
        );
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
        self.pending.lk().insert(id, tx);
        if let Err(e) = self
            .write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await
        {
            // Nothing will answer a request that was never sent.
            self.pending.lk().remove(&id);
            return Err(e);
        }
        match tokio::time::timeout(Duration::from_secs(20), rx).await {
            Ok(Ok(Ok(v))) => Ok(v),
            Ok(Ok(Err(e))) => bail!("{method}: {e}"),
            Ok(Err(_)) => bail!("{method}: the language server stopped"),
            Err(_) => {
                self.pending.lk().remove(&id);
                bail!("{method}: no answer within 20 s")
            }
        }
    }

    fn doc_uri(&self, rel: &str) -> String {
        uri_for(&self.root.join(rel))
    }

    /// Opens or replaces a document's whole text (full sync).
    pub async fn set_text(self: &Arc<Self>, rel: &str, text: &str) -> Result<()> {
        let version = self.send_text(rel, text).await?;
        if self.pull.load(Ordering::Relaxed) {
            self.schedule_pull(rel, version);
        }
        Ok(())
    }

    async fn send_text(&self, rel: &str, text: &str) -> Result<i64> {
        let uri = self.doc_uri(rel);
        let version = {
            let mut v = self.versions.lk();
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
        Ok(version)
    }

    /// True when the server answers `textDocument/diagnostic` (ty and TypeScript 7 do).
    pub fn can_pull(&self) -> bool {
        self.pull.load(Ordering::Relaxed)
    }

    /// Diagnostics for `before` and then `after` as the text of `rel`, without
    /// telling the UI about the `before` pass. The document is left holding
    /// `after`, and the UI gets its diagnostics as usual. If veeria opened the
    /// document only for this check, it closes it again. Pull servers only.
    pub async fn diagnose_change(
        self: &Arc<Self>,
        rel: &str,
        before: Option<&str>,
        after: &str,
    ) -> Result<(Vec<LspDiagnostic>, Vec<LspDiagnostic>)> {
        if !self.can_pull() {
            bail!("{} does not answer diagnostic requests", self.server);
        }
        let was_open = self.versions.lk().contains_key(rel);
        let base = match before {
            Some(b) => {
                self.send_text(rel, b).await?;
                self.pull_diagnostics(rel).await?
            }
            None => vec![],
        };
        self.send_text(rel, after).await?;
        let now = self.pull_diagnostics(rel).await?;
        (self.on_diagnostics)(rel.to_string(), now.clone());
        if !was_open {
            self.close(rel).await?;
        }
        Ok((base, now))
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
            if c.versions.lk().get(&rel) != Some(&version) {
                return;
            }
            let mut files = vec![rel.clone()];
            if c.inter_file.load(Ordering::Relaxed) {
                let v = c.versions.lk();
                files.extend(v.keys().filter(|k| **k != rel).take(PULL_OTHERS).cloned());
            }
            for f in files {
                if let Ok(d) = c.pull_diagnostics(&f).await {
                    (c.on_diagnostics)(f, d);
                }
            }
        });
    }

    /// The latest diagnostics the server gave for a file (pushed or pulled), if any.
    pub fn cached_diagnostics(&self, rel: &str) -> Option<Vec<LspDiagnostic>> {
        self.raw_diagnostics
            .lk()
            .get(rel)
            .map(|ds| ds.iter().map(to_diagnostic).collect())
    }

    /// `textDocument/diagnostic` for one open file.
    pub async fn pull_diagnostics(&self, rel: &str) -> Result<Vec<LspDiagnostic>> {
        let r = self
            .request(
                "textDocument/diagnostic",
                json!({ "textDocument": { "uri": self.doc_uri(rel) } }),
            )
            .await?;
        let items = r["items"].as_array().cloned().unwrap_or_default();
        let out = items.iter().map(to_diagnostic).collect();
        self.raw_diagnostics.lk().insert(rel.to_string(), items);
        Ok(out)
    }

    pub async fn close(&self, rel: &str) -> Result<()> {
        if self.versions.lk().remove(rel).is_some() {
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

    pub async fn completion(&self, rel: &str, line: u32, col: u32) -> Result<LspCompletionList> {
        let mut params = self.position(rel, line, col);
        params["context"] = json!({ "triggerKind": 1 });
        let v = self.request("textDocument/completion", params).await?;
        let (items, incomplete) = match &v {
            Value::Array(a) => (a.clone(), false),
            Value::Object(_) => (
                v["items"].as_array().cloned().unwrap_or_default(),
                v["isIncomplete"].as_bool().unwrap_or(false),
            ),
            _ => (vec![], false),
        };
        let can_resolve = self.resolve_completions.load(Ordering::Relaxed);
        Ok(LspCompletionList {
            items: items
                .iter()
                .filter_map(|i| to_completion(i, can_resolve))
                .collect(),
            incomplete,
        })
    }

    /// Fills in what the server left out of a completion item (docs, detail, auto-import edits).
    pub async fn completion_resolve(&self, raw: &str) -> Result<LspCompletion> {
        let item: Value = serde_json::from_str(raw).context("bad completion item")?;
        let v = self.request("completionItem/resolve", item).await?;
        to_completion(&v, false).ok_or_else(|| anyhow!("the server returned no item"))
    }

    pub async fn signature_help(
        &self,
        rel: &str,
        line: u32,
        col: u32,
    ) -> Result<Option<LspSignatureHelp>> {
        let mut params = self.position(rel, line, col);
        params["context"] = json!({ "triggerKind": 1, "isRetrigger": false });
        let v = self.request("textDocument/signatureHelp", params).await?;
        let Some(sigs) = v["signatures"].as_array().filter(|a| !a.is_empty()) else {
            return Ok(None);
        };
        let active_signature = v["activeSignature"].as_u64().unwrap_or(0) as u32;
        let active_sig = sigs.get(active_signature as usize).or(sigs.first());
        let active_parameter = active_sig
            .and_then(|s| s["activeParameter"].as_u64())
            .or(v["activeParameter"].as_u64())
            .unwrap_or(0) as u32;
        Ok(Some(LspSignatureHelp {
            signatures: sigs
                .iter()
                .map(|s| {
                    let label = s["label"].as_str().unwrap_or("").to_string();
                    LspSignature {
                        documentation: s.get("documentation").and_then(doc_text),
                        parameters: s["parameters"]
                            .as_array()
                            .map(|ps| {
                                ps.iter()
                                    .map(|p| LspParameter {
                                        label: param_label(&label, p),
                                        documentation: p.get("documentation").and_then(doc_text),
                                    })
                                    .collect()
                            })
                            .unwrap_or_default(),
                        label,
                    }
                })
                .collect(),
            active_signature,
            active_parameter,
        }))
    }

    pub async fn references(&self, rel: &str, line: u32, col: u32) -> Result<Vec<LspLocation>> {
        let mut params = self.position(rel, line, col);
        params["context"] = json!({ "includeDeclaration": true });
        let v = self.request("textDocument/references", params).await?;
        Ok(v.as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|l| {
                        let uri = l["uri"].as_str()?;
                        let (start, end) = to_range(&l["range"]);
                        Some(LspLocation {
                            path: rel_from_uri(&self.root, uri)
                                .unwrap_or_else(|| path_from_uri(uri)),
                            start,
                            end,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    /// The file's outline, nested by range.
    pub async fn document_symbols(&self, rel: &str) -> Result<Vec<LspSymbol>> {
        let v = self
            .request(
                "textDocument/documentSymbol",
                json!({ "textDocument": { "uri": self.doc_uri(rel) } }),
            )
            .await?;
        let items = v.as_array().cloned().unwrap_or_default();
        // DocumentSymbol[] (has selectionRange) or flat SymbolInformation[] (has location).
        if items.iter().any(|i| i.get("selectionRange").is_some()) {
            Ok(items.iter().filter_map(to_symbol).collect())
        } else {
            let flat: Vec<LspSymbol> = items
                .iter()
                .filter_map(|i| {
                    let mut i = i.clone();
                    let range = i["location"]["range"].clone();
                    i["range"] = range.clone();
                    i["selectionRange"] = range;
                    to_symbol(&i)
                })
                .collect();
            Ok(nest_symbols(flat))
        }
    }

    /// Formatting edits for the document, or a range of it. Nothing is written.
    pub async fn format(
        &self,
        rel: &str,
        range: Option<(TextPos, TextPos)>,
        tab_size: u32,
        insert_spaces: bool,
    ) -> Result<Vec<LspTextEdit>> {
        let options = json!({ "tabSize": tab_size, "insertSpaces": insert_spaces });
        let doc = json!({ "uri": self.doc_uri(rel) });
        let v = match range {
            Some((s, e)) => {
                self.request(
                    "textDocument/rangeFormatting",
                    json!({ "textDocument": doc, "range": lsp_range(&s, &e), "options": options }),
                )
                .await?
            }
            None => {
                self.request(
                    "textDocument/formatting",
                    json!({ "textDocument": doc, "options": options }),
                )
                .await?
            }
        };
        Ok(v.as_array()
            .map(|a| a.iter().filter_map(to_text_edit).collect())
            .unwrap_or_default())
    }

    /// Quick fixes and refactors for a range. The server's own diagnostics that touch
    /// the range are sent along (better than echoing the UI's copy, which loses `data`);
    /// `fallback` is used when there are none on record.
    pub async fn code_actions(
        &self,
        rel: &str,
        start: &TextPos,
        end: &TextPos,
        fallback: &[LspDiagnostic],
    ) -> Result<Vec<LspCodeAction>> {
        let (s0, e0) = (to_lsp_pos(start), to_lsp_pos(end));
        let cached: Vec<Value> = self
            .raw_diagnostics
            .lk()
            .get(rel)
            .map(|ds| {
                ds.iter()
                    .filter(|d| {
                        let (ds, de) = (&d["range"]["start"], &d["range"]["end"]);
                        pos_le(ds, &e0) && pos_le(&s0, de)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let diagnostics: Vec<Value> = if cached.is_empty() {
            fallback.iter().map(from_diagnostic).collect()
        } else {
            cached
        };
        let v = self
            .request(
                "textDocument/codeAction",
                json!({
                    "textDocument": { "uri": self.doc_uri(rel) },
                    "range": lsp_range(start, end),
                    "context": { "diagnostics": diagnostics, "triggerKind": 1 }
                }),
            )
            .await?;
        Ok(v.as_array()
            .map(|a| a.iter().filter_map(|i| self.to_code_action(i)).collect())
            .unwrap_or_default())
    }

    pub async fn code_action_resolve(&self, raw: &str) -> Result<LspCodeAction> {
        let item: Value = serde_json::from_str(raw).context("bad code action")?;
        let v = self.request("codeAction/resolve", item).await?;
        self.to_code_action(&v)
            .ok_or_else(|| anyhow!("the server returned an action veeria can't apply"))
    }

    /// Actions that only run a server-side command (no edit to show) are left out.
    fn to_code_action(&self, a: &Value) -> Option<LspCodeAction> {
        // A bare Command: {title, command: string}.
        if a["command"].is_string() {
            return None;
        }
        let edits = a.get("edit").map(|e| self.workspace_edit(e).0);
        let resolve = (edits.is_none() && a.get("data").is_some()).then(|| a.to_string());
        if edits.is_none() && resolve.is_none() && a.get("disabled").is_none() {
            return None;
        }
        Some(LspCodeAction {
            title: a["title"].as_str()?.to_string(),
            kind: a["kind"].as_str().map(str::to_string),
            preferred: a["isPreferred"].as_bool().unwrap_or(false),
            edits,
            resolve,
            disabled_reason: a["disabled"]["reason"].as_str().map(str::to_string),
        })
    }

    /// Per-file edits from a WorkspaceEdit, and how many were outside the project.
    fn workspace_edit(&self, v: &Value) -> (Vec<LspFileEdit>, u32) {
        let mut by_file: std::collections::BTreeMap<String, Vec<LspTextEdit>> = Default::default();
        let mut skipped = 0u32;
        let mut add = |uri: &str, edits: &Value| {
            let list: Vec<LspTextEdit> = edits
                .as_array()
                .map(|a| a.iter().filter_map(to_text_edit).collect())
                .unwrap_or_default();
            match rel_from_uri(&self.root, uri)
                .filter(|r| !r.split('/').any(|c| c == "node_modules"))
            {
                Some(r) => by_file.entry(r).or_default().extend(list),
                None => skipped += list.len() as u32,
            }
        };
        if let Some(changes) = v["documentChanges"].as_array() {
            for c in changes {
                if let Some(uri) = c["textDocument"]["uri"].as_str() {
                    add(uri, &c["edits"]);
                }
            }
        } else if let Some(changes) = v["changes"].as_object() {
            for (uri, edits) in changes {
                add(uri, edits);
            }
        }
        (
            by_file
                .into_iter()
                .map(|(path, edits)| LspFileEdit { path, edits })
                .collect(),
            skipped,
        )
    }

    /// The edits a rename would make, per project file. Nothing is written.
    pub async fn rename(
        &self,
        rel: &str,
        line: u32,
        col: u32,
        new_name: &str,
    ) -> Result<LspRenameResult> {
        let mut params = self.position(rel, line, col);
        params["newName"] = json!(new_name);
        let v = self.request("textDocument/rename", params).await?;
        if v.is_null() {
            bail!("nothing to rename here");
        }
        let (files, skipped) = self.workspace_edit(&v);
        Ok(LspRenameResult { files, skipped })
    }
}

/// What veeria answers to `workspace/configuration`. For TypeScript: rename the
/// symbol everywhere instead of aliasing it at the rename site (`total as sum`).
fn settings_for(section: Option<&str>) -> Value {
    match section {
        Some("js/ts" | "typescript" | "javascript") => {
            json!({ "preferences": { "useAliasesForRenames": false } })
        }
        _ => Value::Null,
    }
}

fn to_lsp_pos(p: &TextPos) -> Value {
    json!({ "line": p.line.saturating_sub(1), "character": p.col.saturating_sub(1) })
}

fn lsp_range(s: &TextPos, e: &TextPos) -> Value {
    json!({ "start": to_lsp_pos(s), "end": to_lsp_pos(e) })
}

/// a <= b for LSP positions.
fn pos_le(a: &Value, b: &Value) -> bool {
    let k = |p: &Value| {
        (
            p["line"].as_u64().unwrap_or(0),
            p["character"].as_u64().unwrap_or(0),
        )
    };
    k(a) <= k(b)
}

/// veeria's diagnostic back in LSP form (when the server's own copy is not on record).
fn from_diagnostic(d: &LspDiagnostic) -> Value {
    json!({
        "range": lsp_range(&d.start, &d.end),
        "severity": match d.severity { Severity::Error => 1, Severity::Warning => 2, Severity::Info => 3 },
        "message": d.message,
        "code": d.code,
        "source": d.source,
    })
}

fn symbol_kind(n: u64) -> LspSymbolKind {
    use LspSymbolKind::*;
    match n {
        1 => File,
        2 => Module,
        3 => Namespace,
        4 => Package,
        5 => Class,
        6 => Method,
        7 => Property,
        8 => Field,
        9 => Constructor,
        10 => Enum,
        11 => Interface,
        12 => Function,
        13 => Variable,
        14 => Constant,
        15 => String,
        16 => Number,
        17 => Boolean,
        18 => Array,
        19 => Object,
        20 => Key,
        21 => Null,
        22 => EnumMember,
        23 => Struct,
        24 => Event,
        25 => Operator,
        _ => TypeParameter,
    }
}

fn to_symbol(v: &Value) -> Option<LspSymbol> {
    let (start, end) = to_range(&v["range"]);
    let (selection_start, selection_end) = to_range(&v["selectionRange"]);
    Some(LspSymbol {
        name: v["name"].as_str()?.to_string(),
        detail: v["detail"]
            .as_str()
            .filter(|d| !d.is_empty())
            .map(str::to_string),
        kind: symbol_kind(v["kind"].as_u64().unwrap_or(13)),
        start,
        end,
        selection_start,
        selection_end,
        children: v["children"]
            .as_array()
            .map(|c| c.iter().filter_map(to_symbol).collect())
            .unwrap_or_default(),
    })
}

/// Nests a flat symbol list by range containment.
fn nest_symbols(mut flat: Vec<LspSymbol>) -> Vec<LspSymbol> {
    let key = |p: &TextPos| (p.line, p.col);
    // Outer symbols first: earlier start, then later end.
    flat.sort_by(|a, b| {
        key(&a.start)
            .cmp(&key(&b.start))
            .then(key(&b.end).cmp(&key(&a.end)))
    });
    fn insert(into: &mut Vec<LspSymbol>, s: LspSymbol) {
        let key = |p: &TextPos| (p.line, p.col);
        if let Some(parent) = into.last_mut() {
            if key(&parent.start) <= key(&s.start) && key(&s.end) <= key(&parent.end) {
                insert(&mut parent.children, s);
                return;
            }
        }
        into.push(s);
    }
    let mut out = vec![];
    for s in flat {
        insert(&mut out, s);
    }
    out
}

fn kind_of(n: u64) -> LspCompletionKind {
    use LspCompletionKind::*;
    match n {
        2 => Method,
        3 => Function,
        4 => Constructor,
        5 => Field,
        6 => Variable,
        7 => Class,
        8 => Interface,
        9 => Module,
        10 => Property,
        11 => Unit,
        12 => Value,
        13 => Enum,
        14 => Keyword,
        15 => Snippet,
        16 => Color,
        17 => File,
        18 => Reference,
        19 => Folder,
        20 => EnumMember,
        21 => Constant,
        22 => Struct,
        23 => Event,
        24 => Operator,
        25 => TypeParameter,
        _ => Text,
    }
}

fn to_text_edit(e: &Value) -> Option<LspTextEdit> {
    // InsertReplaceEdit has `insert`/`replace` instead of `range`.
    let r = e.get("range").or_else(|| e.get("replace"))?;
    let (start, end) = to_range(r);
    Some(LspTextEdit {
        start,
        end,
        new_text: e["newText"].as_str()?.to_string(),
    })
}

fn doc_text(v: &Value) -> Option<String> {
    hover_text(v).filter(|s| !s.trim().is_empty())
}

/// One LSP CompletionItem in veeria's shape. `resolve` keeps the raw item when the
/// server can fill in more later.
fn to_completion(item: &Value, can_resolve: bool) -> Option<LspCompletion> {
    let label = item["label"].as_str()?.to_string();
    let edit = item.get("textEdit").and_then(to_text_edit);
    let insert_text = edit
        .as_ref()
        .map(|e| e.new_text.clone())
        .or_else(|| item["insertText"].as_str().map(str::to_string))
        .unwrap_or_else(|| label.clone());
    let additional_edits: Vec<LspTextEdit> = item["additionalTextEdits"]
        .as_array()
        .map(|a| a.iter().filter_map(to_text_edit).collect())
        .unwrap_or_default();
    let documentation = item.get("documentation").and_then(doc_text);
    let detail = item["detail"].as_str().map(str::to_string);
    let resolve = (can_resolve
        && (documentation.is_none() || detail.is_none() || item.get("data").is_some()))
    .then(|| item.to_string());
    Some(LspCompletion {
        kind: kind_of(item["kind"].as_u64().unwrap_or(1)),
        detail,
        documentation,
        snippet: item["insertTextFormat"].as_u64() == Some(2),
        insert_text,
        range: edit,
        additional_edits,
        sort_text: item["sortText"].as_str().map(str::to_string),
        filter_text: item["filterText"].as_str().map(str::to_string),
        resolve,
        label,
    })
}

/// A parameter label is either a string or [start, end) offsets into the signature label.
fn param_label(sig_label: &str, p: &Value) -> String {
    match &p["label"] {
        Value::String(s) => s.clone(),
        Value::Array(a) if a.len() == 2 => {
            let (s, e) = (a[0].as_u64().unwrap_or(0), a[1].as_u64().unwrap_or(0));
            // Offsets are UTF-16 code units.
            let units: Vec<u16> = sig_label.encode_utf16().collect();
            let (s, e) = (s as usize, (e as usize).min(units.len()));
            String::from_utf16_lossy(units.get(s..e).unwrap_or(&[]))
        }
        _ => String::new(),
    }
}

/// A body larger than this means the stream is not LSP framing (or is broken).
const MAX_MESSAGE: usize = 256 * 1024 * 1024;

/// Reads the next message. A message whose body is not JSON, or a header block
/// without `Content-Length` (a stray line some servers print), is skipped rather
/// than ending the reader, which would cut the whole client off from a server
/// that is still running.
async fn read_message<R: tokio::io::AsyncBufRead + Unpin>(rd: &mut R) -> Result<Option<Value>> {
    loop {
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
        let Some(len) = len else {
            continue;
        };
        if len > MAX_MESSAGE {
            bail!("LSP message of {len} bytes");
        }
        let mut buf = vec![0; len];
        rd.read_exact(&mut buf).await?;
        match serde_json::from_slice(&buf) {
            Ok(v) => return Ok(Some(v)),
            Err(e) => tracing::debug!("language server sent a message that is not JSON: {e}"),
        }
    }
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
    let s = plain_path(&p.to_string_lossy()).replace('\\', "/");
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

/// `p` without the `\\?\` prefix Windows' canonicalize adds to an ordinary drive path, so it
/// compares equal to the same path written plainly and turns into an ordinary file URI.
fn plain_path(p: &str) -> &str {
    match p.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest,
        _ => p,
    }
}

fn path_from_uri(u: &str) -> String {
    uri_path(u, cfg!(windows))
}

/// The file path in a `file://` URI. On Windows servers write drive paths as
/// `file:///c%3A/x/a.ts`: the path is `c:/x/a.ts`, without the leading slash.
fn uri_path(u: &str, windows: bool) -> String {
    let raw = u.strip_prefix("file://").unwrap_or(u);
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            // Decoded on bytes: a `%` before a multibyte character must not split it.
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let path = String::from_utf8_lossy(&out).to_string();
    let b = path.as_bytes();
    if windows && b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
        path[1..].to_string()
    } else {
        path
    }
}

fn rel_from_uri(root: &Path, u: &str) -> Option<String> {
    // A file that is gone has no canonical path; its folder usually still does (and that also
    // resolves Windows short names like RUNNER~1 the same way as for the root).
    let canon = |p: &Path| {
        let c = std::fs::canonicalize(p).ok().or_else(|| {
            Some(
                std::fs::canonicalize(p.parent()?)
                    .ok()?
                    .join(p.file_name()?),
            )
        });
        c.map(|c| PathBuf::from(plain_path(&c.to_string_lossy())))
            .unwrap_or_else(|| p.to_path_buf())
    };
    let p = canon(Path::new(&path_from_uri(u)));
    let root = canon(root);
    p.strip_prefix(&root)
        .ok()
        .map(|r| r.to_string_lossy().replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn bad_messages_are_skipped_not_fatal() {
        let input = b"stray log line\r\n\r\nContent-Length: 5\r\n\r\nnope!Content-Length: 8\r\n\r\n{\"id\":1}";
        let mut rd = tokio::io::BufReader::new(&input[..]);
        let v = read_message(&mut rd).await.unwrap().unwrap();
        assert_eq!(v["id"], 1);
        assert!(read_message(&mut rd).await.unwrap().is_none());
        let huge = b"Content-Length: 99999999999\r\n\r\n";
        let mut rd = tokio::io::BufReader::new(&huge[..]);
        assert!(read_message(&mut rd).await.is_err());
    }

    #[test]
    fn uris_round_trip() {
        let p = Path::new("/tmp/my project/a#b.py");
        let u = uri_for(p);
        assert_eq!(u, "file:///tmp/my%20project/a%23b.py");
        assert_eq!(path_from_uri(&u), "/tmp/my project/a#b.py");
    }

    #[test]
    fn uris_with_stray_percents_and_unencoded_text_do_not_panic() {
        // A server may send a path it did not encode: `%` then a multibyte character.
        assert_eq!(path_from_uri("file:///p/%aé.ts"), "/p/%aé.ts");
        assert_eq!(path_from_uri("file:///p/%éa.ts"), "/p/%éa.ts");
        assert_eq!(path_from_uri("file:///p/é%20x/%zz%"), "/p/é x/%zz%");
        assert_eq!(path_from_uri("file:///p/%C3%A9.ts"), "/p/é.ts");
    }

    #[test]
    fn windows_drive_uris() {
        assert_eq!(uri_path("file:///c%3A/x/a.ts", true), "c:/x/a.ts");
        assert_eq!(uri_path("file:///C:/x/my%20a.ts", true), "C:/x/my a.ts");
        assert_eq!(uri_path("file:///c%3A/x/a.ts", false), "/c:/x/a.ts");
        // A stray % before a multibyte character is kept as is.
        assert_eq!(uri_path("file:///x/%aé", false), "/x/%aé");
        assert_eq!(plain_path(r"\\?\C:\x\a.ts"), r"C:\x\a.ts");
        assert_eq!(plain_path(r"\\?\UNC\host\share"), r"\\?\UNC\host\share");
        assert_eq!(
            uri_for(Path::new(r"\\?\C:\x\a b.ts")),
            "file:///C:/x/a%20b.ts"
        );
    }

    /// The URI a server sends back (lower-case drive, encoded colon) maps to the project file.
    #[cfg(windows)]
    #[test]
    fn windows_uris_map_back_to_project_files() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("src")).unwrap();
        std::fs::write(d.path().join("src/a.ts"), "").unwrap();
        let u = uri_for(&d.path().join("src").join("a.ts"));
        let drive = u[8..9].to_ascii_lowercase();
        let server = format!("file:///{drive}%3A{}", &u[10..]);
        assert_eq!(rel_from_uri(d.path(), &server).as_deref(), Some("src/a.ts"));
        // A file that is gone (no canonical path) still maps.
        let gone = server.replace("a.ts", "gone.ts");
        assert_eq!(
            rel_from_uri(d.path(), &gone).as_deref(),
            Some("src/gone.ts")
        );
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
        let c = LspClient::start(&cmd, &root, move |p, d| g2.lk().push((p, d)))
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
                .lk()
                .iter()
                .any(|(p, d)| p == "main.ts" && !d.is_empty())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let all = got.lk().clone();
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

    async fn ts_fixture() -> Option<(tempfile::TempDir, Arc<LspClient>)> {
        let d = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(d.path()).unwrap();
        let cmd = find_typescript_server(&root)?;
        std::fs::write(
            root.join("tsconfig.json"),
            r#"{"compilerOptions":{"strict":true,"target":"es2022","module":"nodenext"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("lib.ts"),
            "/** Doubles a number. */\nexport function total(n: number, label: string): number {\n  return n * 2;\n}\n",
        )
        .unwrap();
        std::fs::write(
            root.join("use.ts"),
            "import { total } from \"./lib.js\";\nexport const a = total(1, \"a\");\n",
        )
        .unwrap();
        let c = LspClient::start(&cmd, &root, |_, _| {}).await.unwrap();
        Some((d, c))
    }

    #[tokio::test]
    async fn typescript_completion_signature_references_rename() {
        let Some((_d, c)) = ts_fixture().await else {
            eprintln!("no TypeScript 7 language server found; skipping");
            return;
        };
        // Auto-import: `tota` in a file that doesn't import it yet.
        let main = "export const b = tota\n";
        c.set_text("main.ts", main).await.unwrap();
        let list = c.completion("main.ts", 1, 21).await.unwrap();
        let item = list
            .items
            .iter()
            .find(|i| i.label == "total")
            .unwrap_or_else(|| {
                panic!(
                    "no `total` in {:?}",
                    list.items
                        .iter()
                        .map(|i| &i.label)
                        .take(30)
                        .collect::<Vec<_>>()
                )
            });
        let item = match (&item.resolve, item.additional_edits.is_empty()) {
            (Some(r), true) => c.completion_resolve(r).await.unwrap(),
            _ => item.clone(),
        };
        assert!(
            item.additional_edits
                .iter()
                .any(|e| e.new_text.contains("import") && e.new_text.contains("./lib")),
            "{item:?}"
        );

        // Signature help inside `total(1, ` on use.ts line 2.
        let use_ts = "import { total } from \"./lib.js\";\nexport const a = total(1, \"a\");\n";
        c.set_text("use.ts", use_ts).await.unwrap();
        let sh = c
            .signature_help("use.ts", 2, 27)
            .await
            .unwrap()
            .expect("signature help");
        let sig = &sh.signatures[sh.active_signature as usize];
        assert_eq!(
            sig.parameters
                .iter()
                .map(|p| p.label.as_str())
                .collect::<Vec<_>>(),
            vec!["n: number", "label: string"],
            "{sh:?}"
        );
        assert_eq!(sh.active_parameter, 1, "{sh:?}");

        // References to `total` from its use: the definition, the import and the call.
        let refs = c.references("use.ts", 2, 20).await.unwrap();
        assert!(refs.iter().any(|r| r.path == "lib.ts"), "{refs:?}");
        assert!(
            refs.iter().filter(|r| r.path == "use.ts").count() >= 2,
            "{refs:?}"
        );

        // Rename: edits in both files, nothing written.
        let r = c.rename("use.ts", 2, 20, "sum").await.unwrap();
        let files: Vec<&str> = r.files.iter().map(|f| f.path.as_str()).collect();
        assert!(
            files.contains(&"lib.ts") && files.contains(&"use.ts"),
            "{r:?}"
        );
        assert!(r
            .files
            .iter()
            .flat_map(|f| &f.edits)
            .all(|e| e.new_text.contains("sum")));
        let on_disk = std::fs::read_to_string(_d.path().join("lib.ts")).unwrap();
        assert!(on_disk.contains("function total"));
    }

    #[tokio::test]
    async fn python_completion_and_rename() {
        let Some(cmd) = find_python_server() else {
            eprintln!("no Python language server installed; skipping");
            return;
        };
        let d = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(d.path()).unwrap();
        std::fs::write(
            root.join("lib.py"),
            "def total(n: int, label: str) -> int:\n    return n * 2\n",
        )
        .unwrap();
        let main = "from lib import total\n\nx = total(1, \"a\")\ny = tot\n";
        std::fs::write(root.join("main.py"), main).unwrap();
        let c = LspClient::start(&cmd, &root, |_, _| {}).await.unwrap();
        c.set_text("main.py", main).await.unwrap();
        let list = c.completion("main.py", 4, 8).await.unwrap();
        assert!(
            list.items.iter().any(|i| i.label == "total"),
            "{:?}",
            list.items
                .iter()
                .map(|i| &i.label)
                .take(30)
                .collect::<Vec<_>>()
        );
        if let Some(sh) = c.signature_help("main.py", 3, 14).await.unwrap() {
            assert!(sh.signatures[0].label.contains("label"), "{sh:?}");
        }
        let refs = c.references("main.py", 3, 6).await.unwrap();
        assert!(refs.iter().any(|r| r.path == "lib.py"), "{refs:?}");
        match c.rename("main.py", 3, 6, "sum_up").await {
            Ok(r) => assert!(r.files.iter().any(|f| f.path == "lib.py"), "{r:?}"),
            Err(e) => eprintln!("rename not supported by this server: {e:#}"),
        }
    }

    #[tokio::test]
    async fn diagnose_change_compares_before_and_after() {
        let Some((d, c)) = ts_fixture().await else {
            eprintln!("no TypeScript 7 language server found; skipping");
            return;
        };
        let before =
            "import { total } from \"./lib.js\";\nexport const a: number = total(1, \"a\");\n";
        let after =
            "import { total } from \"./lib.js\";\nexport const a: string = total(1, \"a\");\n";
        std::fs::write(d.path().join("use.ts"), after).unwrap();
        let (base, now) = c
            .diagnose_change("use.ts", Some(before), after)
            .await
            .unwrap();
        assert!(
            base.iter().all(|d| d.severity != Severity::Error),
            "{base:?}"
        );
        assert!(
            now.iter()
                .any(|d| d.severity == Severity::Error && d.start.line == 2),
            "{now:?}"
        );
        assert!(
            !c.versions.lk().contains_key("use.ts"),
            "opened only for the check, so closed again"
        );
    }

    #[tokio::test]
    async fn typescript_outline_format_and_quick_fix() {
        let Some((_d, c)) = ts_fixture().await else {
            eprintln!("no TypeScript 7 language server found; skipping");
            return;
        };
        let text = "export class Cart {\n  items: number[] = [];\n  total(): number {\n    return this.items.length;\n  }\n}\nexport function   make( ):Cart{return new Cart()}\nexport const x = total(1, \"a\");\n";
        c.set_text("shop.ts", text).await.unwrap();

        let syms = c.document_symbols("shop.ts").await.unwrap();
        let cart = syms.iter().find(|s| s.name == "Cart").expect("Cart");
        assert_eq!(cart.kind, LspSymbolKind::Class);
        assert!(
            cart.children
                .iter()
                .any(|m| m.name == "total" && m.kind == LspSymbolKind::Method),
            "{cart:?}"
        );
        assert!(
            syms.iter()
                .any(|s| s.name == "make" && s.kind == LspSymbolKind::Function),
            "{syms:?}"
        );

        let edits = c.format("shop.ts", None, 2, true).await.unwrap();
        assert!(
            !edits.is_empty(),
            "the badly spaced `make` should be reformatted"
        );
        assert!(
            edits.iter().all(|e| e.start.line >= 7),
            "only line 7 needs changes: {edits:?}"
        );

        // `total` is not imported: the quick fix is "Add import from \"./lib\"".
        // Wait for the diagnostics pull first, so the server's own copy is sent.
        for _ in 0..50 {
            if c.raw_diagnostics
                .lk()
                .get("shop.ts")
                .is_some_and(|d| !d.is_empty())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let at = TextPos { line: 8, col: 18 };
        let actions = c.code_actions("shop.ts", &at, &at, &[]).await.unwrap();
        let fix = actions
            .iter()
            .find(|a| a.title.contains("./lib"))
            .unwrap_or_else(|| {
                panic!("{:?}", actions.iter().map(|a| &a.title).collect::<Vec<_>>())
            });
        let fix = match (&fix.edits, &fix.resolve) {
            (None, Some(r)) => c.code_action_resolve(r).await.unwrap(),
            _ => fix.clone(),
        };
        let edits = fix.edits.expect("edits");
        assert!(
            edits.iter().any(|f| f.path == "shop.ts"
                && f.edits
                    .iter()
                    .any(|e| e.new_text.contains("import { total }"))),
            "{edits:?}"
        );
    }

    #[test]
    fn flat_symbols_nest_by_range() {
        let s = |name: &str, a: u32, b: u32| LspSymbol {
            name: name.into(),
            detail: None,
            kind: LspSymbolKind::Function,
            start: TextPos { line: a, col: 1 },
            end: TextPos { line: b, col: 1 },
            selection_start: TextPos { line: a, col: 1 },
            selection_end: TextPos { line: a, col: 2 },
            children: vec![],
        };
        let out = nest_symbols(vec![s("inner", 2, 3), s("outer", 1, 5), s("next", 6, 7)]);
        assert_eq!(
            out.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(),
            vec!["outer", "next"]
        );
        assert_eq!(out[0].children[0].name, "inner");
    }

    #[tokio::test]
    async fn python_outline() {
        let Some(cmd) = find_python_server() else {
            eprintln!("no Python language server installed; skipping");
            return;
        };
        let d = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(d.path()).unwrap();
        let text = "class Cart:\n    def total(self) -> int:\n        return 1\n\ndef make() -> Cart:\n    return Cart()\n";
        std::fs::write(root.join("shop.py"), text).unwrap();
        let c = LspClient::start(&cmd, &root, |_, _| {}).await.unwrap();
        c.set_text("shop.py", text).await.unwrap();
        let syms = c.document_symbols("shop.py").await.unwrap();
        let cart = syms.iter().find(|s| s.name == "Cart").expect("Cart");
        assert!(cart.children.iter().any(|m| m.name == "total"), "{syms:?}");
        assert!(syms.iter().any(|s| s.name == "make"), "{syms:?}");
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
        let c = LspClient::start(&cmd, &root, move |p, d| g2.lk().push((p, d)))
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
                .lk()
                .iter()
                .any(|(p, d)| p == "main.py" && !d.is_empty())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let all = got.lk().clone();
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

    #[tokio::test]
    async fn a_request_after_the_server_stopped_fails_at_once() {
        // Answers `initialize`, then closes its output but keeps reading input,
        // so later writes still succeed and only the reader knows it is gone.
        let body = r#"{"jsonrpc":"2.0","id":1,"result":{"capabilities":{}}}"#;
        let script = format!(
            "head -c 1 >/dev/null; printf 'Content-Length: {}\\r\\n\\r\\n%s' '{body}'; exec >&-; cat >/dev/null",
            body.len()
        );
        let cmd = ServerCmd {
            program: "sh".into(),
            args: vec!["-c".into(), script],
            name: "fake".into(),
        };
        let dir = tempfile::tempdir().unwrap();
        let client = LspClient::start(&cmd, dir.path(), |_, _| {}).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let r = tokio::time::timeout(
            Duration::from_secs(5),
            client.request("shutdown", json!(null)),
        )
        .await
        .expect("a request after the server stopped must not wait for the timeout");
        assert!(r
            .unwrap_err()
            .to_string()
            .contains("the language server stopped"));
    }
}
