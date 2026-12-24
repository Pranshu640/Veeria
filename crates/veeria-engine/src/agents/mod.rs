//! Agent CLIs as providers next to OpenCode (VEE-064): Codex (a ChatGPT plan),
//! Claude Code (a Claude plan), Gemini CLI and Antigravity (a Google account).
//!
//! veeria never reads or copies their credentials. It starts the person's own
//! installed CLI, which signs in with its own login, and drives it over that
//! CLI's documented machine interface:
//!
//! - Codex: `codex app-server` (JSON-RPC over stdio);
//! - Claude Code: `claude -p --output-format stream-json`, one process per turn;
//! - Gemini CLI and Antigravity: the Agent Client Protocol (`gemini --acp`, `agy acp`).
//!
//! Every CLI gets veeria's tools over MCP from the bridge, and its own file
//! editing and shell tools are turned off or refused, so changes still go
//! through veeria's plan and one-file-at-a-time review.

pub mod acp;
pub mod claude;
pub mod codex;
pub mod compact;
pub mod native;
pub mod rpc;

use crate::attach::FilePart;
use crate::LockExt;
use anyhow::Result;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::mpsc;
use veeria_protocol::{AgentCli, AgentCliState, ToolState};

/// Which CLI. Its id is the provider part of a model id ("codex/gpt-6.2-sol").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Codex,
    ClaudeCode,
    Gemini,
    Antigravity,
    /// A provider veeria calls directly with an API key (VEE-092).
    Api(native::Api),
}

/// The agent CLIs (native providers are not probed for).
pub const ALL: [Kind; 4] = [
    Kind::Codex,
    Kind::ClaudeCode,
    Kind::Gemini,
    Kind::Antigravity,
];

impl Kind {
    pub fn id(self) -> &'static str {
        match self {
            Kind::Codex => "codex",
            Kind::ClaudeCode => "claude-code",
            Kind::Gemini => "gemini-cli",
            Kind::Antigravity => "antigravity",
            Kind::Api(a) => a.id(),
        }
    }

    /// The CLI, or the native provider (while native connections are on).
    pub fn from_provider(p: &str) -> Option<Kind> {
        ALL.into_iter().find(|k| k.id() == p).or_else(|| {
            native::Api::from_id(p)
                .filter(|_| native::enabled())
                .map(Kind::Api)
        })
    }

    pub fn is_cli(self) -> bool {
        !matches!(self, Kind::Api(_))
    }

    pub fn name(self) -> &'static str {
        match self {
            Kind::Codex => "Codex",
            Kind::ClaudeCode => "Claude Code",
            Kind::Gemini => "Gemini CLI",
            Kind::Antigravity => "Antigravity",
            Kind::Api(a) => a.name(),
        }
    }

    /// The plan the person brings.
    pub fn plan(self) -> &'static str {
        match self {
            Kind::Codex => "ChatGPT plan",
            Kind::ClaudeCode => "Claude plan",
            Kind::Gemini | Kind::Antigravity => "Google account",
            Kind::Api(_) => "API key",
        }
    }

    fn bin(self) -> &'static str {
        match self {
            Kind::Codex => "codex",
            Kind::ClaudeCode => "claude",
            Kind::Gemini => "gemini",
            Kind::Antigravity => "agy",
            Kind::Api(_) => "",
        }
    }

    /// Overrides where the binary is (tests, unusual installs).
    fn env_var(self) -> &'static str {
        match self {
            Kind::Codex => "VEERIA_CODEX_BIN",
            Kind::ClaudeCode => "VEERIA_CLAUDE_BIN",
            Kind::Gemini => "VEERIA_GEMINI_BIN",
            Kind::Antigravity => "VEERIA_AGY_BIN",
            Kind::Api(_) => "",
        }
    }

    pub fn install_hint(self) -> &'static str {
        match self {
            Kind::Codex => "npm install -g @openai/codex",
            Kind::ClaudeCode => "npm install -g @anthropic-ai/claude-code",
            Kind::Gemini => "npm install -g @google/gemini-cli",
            Kind::Antigravity => "Install Antigravity CLI: antigravity.google/docs/cli",
            Kind::Api(_) => "",
        }
    }

    pub fn login_hint(self) -> &'static str {
        match self {
            Kind::Codex => "codex login",
            Kind::ClaudeCode => "claude auth login",
            Kind::Gemini => "gemini (then choose Log in with Google)",
            Kind::Antigravity => "agy acp --login",
            Kind::Api(_) => "add a key in the model picker",
        }
    }
}

/// Model ids of veeria's own sessions for a CLI start with this, so a session
/// id says which world it belongs to.
pub const SESSION_PREFIX: &str = "cli_";

pub fn is_cli_session(s: &str) -> bool {
    s.starts_with(SESSION_PREFIX)
}

/// What a CLI session reports, already in veeria's terms.
#[derive(Debug, Clone, PartialEq)]
pub enum AgentEvent {
    Busy,
    Delta {
        message_id: String,
        text: String,
    },
    /// Reasoning or other activity that is not shown but proves the agent is alive.
    Thinking,
    Tool {
        id: String,
        label: String,
        state: ToolState,
    },
    /// A finished assistant message, from `model` (the CLI's model id).
    MessageDone {
        message_id: String,
        model: String,
    },
    Error(String),
    /// Tokens one model call used (native providers report them).
    Usage(crate::metrics::Tokens),
    /// A line for the Output panel about how the session runs (compaction...).
    Note(String),
    /// The turn ended.
    Idle,
    /// The CLI process ended; the session cannot be used again.
    Closed,
}

/// Events, tagged with veeria's session id.
pub type Events = mpsc::UnboundedSender<(String, AgentEvent)>;

/// What a session needs to start.
#[derive(Clone)]
pub struct Start {
    /// veeria's session id (also the last part of the MCP URL).
    pub session: String,
    pub cwd: PathBuf,
    pub model: String,
    pub instructions: String,
    pub mcp_url: String,
    pub events: Events,
    /// The API key, for a native provider (never stored by the session's owner).
    pub key: Option<String>,
    /// Asked when a native model ends its turn: what it still has to do, if anything.
    pub owed: Option<Owed>,
}

/// Says what the agent left unfinished, in words for it.
pub type Owed = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// One live CLI conversation for a thread.
pub enum Session {
    Codex(codex::Codex),
    Claude(claude::Claude),
    Acp(acp::Acp),
    Native(native::Native),
}

impl Session {
    pub async fn start(kind: Kind, s: Start) -> Result<Arc<Session>> {
        if let Kind::Api(a) = kind {
            return Ok(Arc::new(Session::Native(native::Native::new(a, s)?)));
        }
        let bin = find_bin_async(kind).await.ok_or_else(|| {
            anyhow::anyhow!(
                "{} is not installed. Install it with: {}",
                kind.name(),
                kind.install_hint()
            )
        })?;
        Ok(Arc::new(match kind {
            Kind::Codex => Session::Codex(codex::Codex::start(&bin, s).await?),
            Kind::ClaudeCode => Session::Claude(claude::Claude::new(bin, s)),
            Kind::Gemini | Kind::Antigravity => Session::Acp(acp::Acp::start(kind, &bin, s).await?),
            Kind::Api(_) => unreachable!("handled above"),
        }))
    }

    pub fn kind(&self) -> Kind {
        match self {
            Session::Codex(_) => Kind::Codex,
            Session::Claude(_) => Kind::ClaudeCode,
            Session::Acp(a) => a.kind(),
            Session::Native(n) => Kind::Api(n.api()),
        }
    }

    /// False for a native session whose key was replaced or removed since it started.
    pub fn uses_key(&self, key: Option<&str>) -> bool {
        match self {
            Session::Native(n) => n.uses_key(key),
            _ => true,
        }
    }

    /// Whether this CLI can take an attached image or PDF (VEE-068): Codex
    /// takes images, Claude Code images and PDFs, an ACP agent what its
    /// prompt capabilities say.
    pub fn accepts(&self, f: &FilePart) -> bool {
        match self {
            Session::Codex(_) => f.is_image(),
            Session::Claude(_) => f.is_image() || f.is_pdf(),
            Session::Acp(a) => a.accepts(f),
            Session::Native(n) => n.accepts(f),
        }
    }

    /// Starts a turn; events follow on the channel. Returns once the CLI took it.
    /// `files` must be ones [`Self::accepts`] takes.
    pub async fn prompt(
        self: &Arc<Self>,
        model: &str,
        text: &str,
        files: &[FilePart],
    ) -> Result<()> {
        match &**self {
            Session::Codex(c) => c.prompt(model, text, files).await,
            Session::Claude(c) => c.prompt(model, text, files).await,
            Session::Native(n) => n.prompt(model, text, files).await,
            Session::Acp(a) => {
                a.begin();
                // An ACP prompt answers only when the turn ends: run it in the background.
                let me = self.clone();
                let (model, text, files) = (model.to_string(), text.to_string(), files.to_vec());
                tokio::spawn(async move {
                    if let Session::Acp(a) = &*me {
                        a.prompt(&model, &text, &files).await;
                    }
                });
                Ok(())
            }
        }
    }

    pub async fn abort(&self) {
        match self {
            Session::Codex(c) => c.abort().await,
            Session::Claude(c) => c.abort().await,
            Session::Acp(a) => a.abort().await,
            Session::Native(n) => n.abort().await,
        }
    }
}

/// veeria's agent prompt, reworded for a CLI that has its own read tools and
/// gets veeria's tools over MCP.
pub fn instructions(agent_md: &str) -> String {
    // A checkout with CRLF line endings must give the same text.
    let agent_md = agent_md.replace("\r\n", "\n");
    let body = match agent_md.strip_prefix("---") {
        Some(rest) => rest.split_once("\n---").map(|(_, b)| b).unwrap_or(rest),
        None => &agent_md,
    };
    body.trim_start_matches('\n')
        .replace(
            "You cannot write files directly. OpenCode's edit, write, patch and most shell\ntools are disabled.",
            "You cannot write files directly. Your own file-editing tools and shell commands\nthat change anything are disabled or refused here.",
        )
        .replace(
            "Use read, grep, glob and list to understand",
            "Use your read and search tools to understand",
        )
        + "\n\n# veeria's tools\n\nveeria's tools (veeria_clarify, veeria_plan, veeria_propose, veeria_questions,\nveeria_run, veeria_map) come from the MCP server named veeria. All but veeria_map\ncan take a long time because they wait for the person: that is expected, keep\nwaiting.\n"
}

/// What a one-question session is told (explanations, answers and grading).
pub const ASK_INSTRUCTIONS: &str = "You are veeria's helper. You get one question about code \
and answer it in plain text. Do not change any file, do not run commands and do not call \
veeria's tools: the answer you write is all that is used.";

/// Asks a CLI one question in a fresh session and returns its last message
/// (VEE-066): explanations, card answers and Coach grading on the person's own
/// plan. The session is closed afterwards.
#[allow(clippy::too_many_arguments)]
pub async fn ask_once(
    kind: Kind,
    cwd: PathBuf,
    model: &str,
    mcp_url: String,
    session: String,
    key: Option<String>,
    prompt: &str,
    limit: Duration,
) -> Result<String> {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let s = Session::start(
        kind,
        Start {
            session,
            cwd,
            model: model.to_string(),
            instructions: ASK_INSTRUCTIONS.to_string(),
            mcp_url,
            events: tx,
            key,
            owed: None,
        },
    )
    .await?;
    s.prompt(model, prompt, &[]).await?;
    let collect = async {
        // Text per message; the last message with text is the answer.
        let mut order: Vec<String> = vec![];
        let mut texts: std::collections::HashMap<String, String> = Default::default();
        let mut error = None;
        while let Some((_, ev)) = rx.recv().await {
            match ev {
                AgentEvent::Delta { message_id, text } => {
                    if !texts.contains_key(&message_id) {
                        order.push(message_id.clone());
                    }
                    texts.entry(message_id).or_default().push_str(&text);
                }
                AgentEvent::Error(e) => error = Some(e),
                AgentEvent::Idle | AgentEvent::Closed => break,
                _ => {}
            }
        }
        let answer = order
            .iter()
            .rev()
            .filter_map(|m| texts.get(m))
            .map(|t| t.trim())
            .find(|t| !t.is_empty())
            .map(String::from);
        match (answer, error) {
            // A native turn that failed after some text is a failure, so the caller falls back.
            (Some(_), Some(e)) if !kind.is_cli() => Err(anyhow::anyhow!(e)),
            (Some(a), _) => Ok(a),
            (None, Some(e)) => Err(anyhow::anyhow!(e)),
            (None, None) => Err(anyhow::anyhow!("{} returned nothing", kind.name())),
        }
    };
    let out = tokio::time::timeout(limit, collect).await;
    s.abort().await;
    match out {
        Ok(r) => r,
        Err(_) => Err(anyhow::anyhow!(
            "{} did not answer within {} s",
            kind.name(),
            limit.as_secs()
        )),
    }
}

// ---------------------------------------------------------------- finding the CLIs

/// The PATH to search and to give the CLIs. A macOS app started from the Dock
/// gets a bare PATH, so the person's login shell PATH and the usual install
/// folders are added (the npm builds of these CLIs also need `node` on it).
pub fn search_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        #[cfg(unix)]
        if let Some(shell_path) = login_shell_path() {
            for d in std::env::split_paths(&shell_path) {
                if !dirs.contains(&d) {
                    dirs.push(d);
                }
            }
        }
        if let Some(home) = home_dir() {
            for d in [
                ".local/bin",
                ".npm-global/bin",
                ".bun/bin",
                ".volta/bin",
                ".claude/local",
                ".codex/bin",
                ".antigravity/bin",
                "Library/pnpm",
                ".local/share/pnpm",
            ] {
                dirs.push(home.join(d));
            }
            // nvm: every installed node's bin folder, newest name last.
            if let Ok(rd) = std::fs::read_dir(home.join(".nvm/versions/node")) {
                let mut v: Vec<PathBuf> = rd.flatten().map(|e| e.path().join("bin")).collect();
                v.sort();
                dirs.extend(v.into_iter().rev());
            }
        }
        for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
            dirs.push(PathBuf::from(d));
        }
        // Windows: npm, pnpm and Volta install their command shims here; the PATH an app
        // gets does not always include them.
        #[cfg(windows)]
        for (var, sub) in [
            ("APPDATA", "npm"),
            ("LOCALAPPDATA", "pnpm"),
            ("LOCALAPPDATA", r"Volta\bin"),
        ] {
            if let Some(base) = std::env::var_os(var) {
                dirs.push(PathBuf::from(base).join(sub));
            }
        }
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|d| seen.insert(d.clone()));
        std::env::join_paths(dirs)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default()
    })
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// The PATH the person's login shell sets up (`$SHELL -ilc`). An app started from the
/// macOS Dock or a Linux desktop entry gets the session's PATH, without what shell profiles
/// add (nvm, cargo, pyenv, Homebrew).
#[cfg(unix)]
pub fn login_shell_path() -> Option<String> {
    // A GUI launch may have no SHELL; fall back to the platform's default login shell.
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".into()
            } else {
                "/bin/bash".into()
            }
        });
    path_from_login_shell(&shell, &[])
}

#[cfg(unix)]
fn path_from_login_shell(shell: &str, env: &[(&str, &Path)]) -> Option<String> {
    let mut cmd = std::process::Command::new(shell);
    cmd.args(["-ilc", "printf '__VEERIA_PATH__%s' \"$PATH\""])
        .envs(env.iter().copied())
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    // A shell profile that waits for input, or leaves a background process
    // holding stdout open, must not hang veeria: the whole read gets 3 s.
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = String::new();
        let _ = stdout.read_to_string(&mut buf);
        let _ = tx.send(buf);
    });
    let out = rx.recv_timeout(Duration::from_secs(3));
    let _ = child.kill();
    let _ = child.wait();
    // Profiles may print their own text first; the PATH is what follows the marker.
    let out = out.ok()?;
    let s = out.rsplit_once("__VEERIA_PATH__")?.1.trim().to_string();
    (!s.is_empty() && s.contains('/')).then_some(s)
}

/// [`find_bin`] off the async threads (the first call may ask the login shell).
pub async fn find_bin_async(kind: Kind) -> Option<PathBuf> {
    tokio::task::spawn_blocking(move || find_bin(kind))
        .await
        .ok()
        .flatten()
}

pub fn find_bin(kind: Kind) -> Option<PathBuf> {
    if !kind.is_cli() {
        return None;
    }
    if let Some(p) = std::env::var_os(kind.env_var()).map(PathBuf::from) {
        return p.is_file().then_some(p);
    }
    find_in(std::env::split_paths(search_path()), kind.bin())
}

/// The first `bin` in `dirs`, as a shell would pick it.
fn find_in(dirs: impl Iterator<Item = PathBuf>, bin: &str) -> Option<PathBuf> {
    // Windows: in each folder a native build (.exe) first, then npm's .cmd shim, the order
    // cmd.exe uses. npm's .ps1 shim needs PowerShell to run, so it is never picked.
    let names: Vec<String> = if cfg!(windows) {
        ["exe", "cmd"]
            .iter()
            .map(|e| format!("{bin}.{e}"))
            .collect()
    } else {
        vec![bin.to_string()]
    };
    dirs.flat_map(|d| names.iter().map(move |n| d.join(n)))
        .find(|p| is_executable(p))
}

fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}

/// A command for a CLI with veeria's PATH. Killed when dropped.
pub fn command(bin: &Path) -> tokio::process::Command {
    let mut c = match npm_shim_target(bin) {
        Some((program, script)) => {
            let mut c = crate::proc::command(program);
            c.args(script);
            c
        }
        None => crate::proc::command(bin),
    };
    c.env("PATH", search_path())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    c
}

/// What an npm (or pnpm) `.cmd` shim on Windows runs: node and the package's script, or the
/// `.exe` it points at. Arguments to a `.cmd` file go through cmd.exe, which cannot take
/// every argument (Rust refuses a newline in one, and Claude Code's instructions have many),
/// so veeria starts the target itself. None when `bin` is not a shim it understands.
fn npm_shim_target(bin: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    if !cfg!(windows) || !bin.extension()?.eq_ignore_ascii_case("cmd") {
        return None;
    }
    let dir = bin.parent()?;
    let target = dir.join(shim_target(&std::fs::read_to_string(bin).ok()?)?);
    if !target.is_file() {
        return None;
    }
    let ext = target.extension()?.to_string_lossy().to_ascii_lowercase();
    match ext.as_str() {
        "exe" => Some((target, None)),
        "js" | "cjs" | "mjs" => {
            let local = dir.join("node.exe");
            let node = if local.is_file() {
                local
            } else {
                PathBuf::from("node")
            };
            Some((node, Some(target)))
        }
        _ => None,
    }
}

/// The path, relative to the shim's folder, of the last `"%dp0%\..."` (npm) or
/// `"%~dp0\..."` (pnpm) in a `.cmd` shim, other than the node.exe it may prefer.
fn shim_target(text: &str) -> Option<String> {
    let mut found: Option<(usize, String)> = None;
    for pre in ["\"%dp0%\\", "\"%~dp0\\"] {
        let mut rest = text;
        while let Some(i) = rest.find(pre) {
            rest = &rest[i + pre.len()..];
            let Some(end) = rest.find('"') else { break };
            let p = &rest[..end];
            let at = text.len() - rest.len();
            if !p.is_empty()
                && !p.eq_ignore_ascii_case("node.exe")
                && found.as_ref().is_none_or(|(f, _)| at > *f)
            {
                found = Some((at, p.to_string()));
            }
        }
    }
    // The last one in the file is the command line itself.
    found.map(|(_, p)| p.replace('\\', std::path::MAIN_SEPARATOR_STR))
}

/// Keeps the last few KB a child wrote to stderr, for error messages.
pub fn tail_stderr(stderr: Option<tokio::process::ChildStderr>) -> Arc<std::sync::Mutex<String>> {
    let tail = Arc::new(std::sync::Mutex::new(String::new()));
    if let Some(err) = stderr {
        let t = tail.clone();
        tokio::spawn(async move {
            use tokio::io::AsyncBufReadExt;
            let mut lines = tokio::io::BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                tracing::debug!("agent stderr: {line}");
                let mut s = t.lk();
                s.push_str(&line);
                s.push('\n');
                if s.len() > 4000 {
                    let cut = s.len() - 3000;
                    let cut = (cut..s.len()).find(|i| s.is_char_boundary(*i)).unwrap_or(0);
                    s.drain(..cut);
                }
            }
        });
    }
    tail
}

// ---------------------------------------------------------------- status and models

/// One CLI's status and models, as found by asking it.
#[derive(Debug, Clone)]
pub struct Probe {
    pub status: AgentCli,
    /// (model id, display name), when ready.
    pub models: Vec<(String, String)>,
}

fn status(kind: Kind, state: AgentCliState, detail: Option<String>) -> AgentCli {
    let fix = match state {
        AgentCliState::NotInstalled => Some(kind.install_hint().to_string()),
        AgentCliState::SignedOut => Some(kind.login_hint().to_string()),
        _ => None,
    };
    AgentCli {
        id: kind.id().into(),
        name: kind.name().into(),
        plan: kind.plan().into(),
        state,
        detail,
        fix,
    }
}

/// Asks one CLI whether it is installed and signed in, and for its models.
pub async fn probe(kind: Kind) -> Probe {
    let Some(bin) = find_bin_async(kind).await else {
        return Probe {
            status: status(kind, AgentCliState::NotInstalled, None),
            models: vec![],
        };
    };
    let r = tokio::time::timeout(Duration::from_secs(25), async {
        match kind {
            Kind::Codex => codex::probe(&bin).await,
            Kind::ClaudeCode => claude::probe(&bin).await,
            Kind::Gemini | Kind::Antigravity => acp::probe(kind, &bin).await,
            Kind::Api(_) => Ok((AgentCliState::NotInstalled, None, vec![])),
        }
    })
    .await;
    match r {
        Ok(Ok((state, detail, models))) => Probe {
            status: status(kind, state, detail),
            models,
        },
        Ok(Err(e)) => Probe {
            status: status(kind, AgentCliState::Error, Some(e.to_string())),
            models: vec![],
        },
        Err(_) => Probe {
            status: status(
                kind,
                AgentCliState::Error,
                Some(format!("{} did not answer within 25 s", kind.name())),
            ),
            models: vec![],
        },
    }
}

/// What a probe found: state, a detail line (account, or why not), models.
pub type Found = (AgentCliState, Option<String>, Vec<(String, String)>);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn providers_round_trip_and_sessions_are_tagged() {
        for k in ALL {
            assert_eq!(Kind::from_provider(k.id()), Some(k));
        }
        assert_eq!(Kind::from_provider("opencode"), None);
        // VEERIA_PROVIDERS_VIA_OPENCODE=1 hands these back to OpenCode.
        let expect = native::enabled().then_some(Kind::Api(native::Api::OpenRouter));
        assert_eq!(Kind::from_provider("openrouter"), expect);
        assert!(!Kind::Api(native::Api::Gmi).is_cli());
        assert!(is_cli_session("cli_123"));
        assert!(!is_cli_session("ses_123"));
    }

    /// Windows: .exe before .cmd in a folder, folders in PATH order, never a .ps1 shim.
    #[cfg(windows)]
    #[test]
    fn finds_windows_shims_in_path_order() {
        let d = tempfile::tempdir().unwrap();
        let (a, b, c) = (d.path().join("a"), d.path().join("b"), d.path().join("c"));
        for dir in [&a, &b, &c] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(a.join("codex.ps1"), "").unwrap();
        std::fs::write(b.join("codex.cmd"), "").unwrap();
        std::fs::write(c.join("codex.exe"), "").unwrap();
        let dirs = || vec![a.clone(), b.clone(), c.clone()].into_iter();
        assert_eq!(find_in(dirs(), "codex"), Some(b.join("codex.cmd")));
        std::fs::write(b.join("codex.exe"), "").unwrap();
        assert_eq!(find_in(dirs(), "codex"), Some(b.join("codex.exe")));
        assert_eq!(find_in(vec![a.clone()].into_iter(), "codex"), None);
    }

    /// What a bash profile adds to PATH reaches veeria, even when the profile prints text.
    #[cfg(unix)]
    #[test]
    fn login_shell_path_includes_what_the_profile_adds() {
        if !Path::new("/bin/bash").exists() {
            return;
        }
        let home = tempfile::tempdir().unwrap();
        std::fs::write(
            home.path().join(".bash_profile"),
            "echo welcome\nexport PATH=\"$PATH:/opt/veeria-test/bin\"\n",
        )
        .unwrap();
        let path = path_from_login_shell("/bin/bash", &[("HOME", home.path())]).unwrap();
        assert!(path.ends_with(":/opt/veeria-test/bin"), "{path}");
        assert!(!path.contains("welcome"), "{path}");
    }

    #[test]
    fn reads_npm_and_pnpm_shims() {
        let npm = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js\" %*\r\n";
        let sep = std::path::MAIN_SEPARATOR_STR;
        assert_eq!(
            shim_target(npm),
            Some(["node_modules", "@anthropic-ai", "claude-code", "cli.js"].join(sep))
        );
        let exe = "@ECHO off\r\n\"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.exe\"   %*\r\n";
        assert!(shim_target(exe).unwrap().ends_with("codex.exe"));
        let pnpm = "@SETLOCAL\r\n@IF EXIST \"%~dp0\\node.exe\" (\r\n  \"%~dp0\\node.exe\"  \"%~dp0\\global\\5\\node_modules\\@google\\gemini-cli\\dist\\index.js\" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  \"%~dp0\\global\\5\\node_modules\\@google\\gemini-cli\\dist\\index.js\" %*\r\n)\r\n";
        assert!(shim_target(pnpm).unwrap().ends_with("index.js"));
        assert_eq!(shim_target("@echo off\r\necho hi\r\n"), None);
    }

    /// An npm shim runs its script with every argument intact, newlines included, which a
    /// `.cmd` file cannot take.
    #[cfg(windows)]
    #[tokio::test]
    async fn npm_shims_get_multi_line_arguments() {
        let d = tempfile::tempdir().unwrap();
        let pkg = d.path().join("node_modules").join("fake");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::write(
            pkg.join("cli.js"),
            "process.stdout.write(JSON.stringify(process.argv.slice(2)))",
        )
        .unwrap();
        let shim = d.path().join("fake.cmd");
        std::fs::write(
            &shim,
            "@ECHO off\r\n\"%_prog%\"  \"%dp0%\\node_modules\\fake\\cli.js\" %*\r\n",
        )
        .unwrap();
        let out = command(&shim)
            .args(["line one\nline two", "a \"b\" 100%"])
            .output()
            .await
            .unwrap();
        let got: Vec<String> = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(got, ["line one\nline two", "a \"b\" 100%"]);
    }

    #[test]
    fn instructions_drop_opencode_wording() {
        let md = include_str!("../../assets/agent.md");
        let s = instructions(md);
        assert!(!s.starts_with("---"));
        assert!(!s.contains("mode: primary"));
        assert!(
            !s.contains("OpenCode's edit"),
            "the OpenCode line must be reworded"
        );
        assert!(s.contains("veeria_propose"));
        assert!(s.contains("MCP server named veeria"));
        assert_eq!(instructions(&md.replace('\n', "\r\n")), s);
    }

    #[test]
    fn attachments_are_encoded_for_each_cli() {
        let png = FilePart {
            mime: "image/png".into(),
            filename: "shot.png".into(),
            url: "data:image/png;base64,iVBO".into(),
        };
        let pdf = FilePart {
            mime: "application/pdf".into(),
            filename: "spec.pdf".into(),
            url: "data:application/pdf;base64,JVBE".into(),
        };
        let both = [png.clone(), pdf.clone()];
        // Codex: images only, as data URLs.
        let v = codex::input("hi", &both);
        assert_eq!(v[0]["text"], "hi");
        assert_eq!(v[1], serde_json::json!({"type": "image", "url": png.url}));
        assert_eq!(v.as_array().unwrap().len(), 2);
        // Claude Code: base64 image and document blocks in one user message.
        let v = claude::user_message("hi", &both);
        let c = &v["message"]["content"];
        assert_eq!(v["type"], "user");
        assert_eq!(c[1]["type"], "image");
        assert_eq!(c[1]["source"]["data"], "iVBO");
        assert_eq!(c[2]["type"], "document");
        assert_eq!(c[2]["source"]["media_type"], "application/pdf");
        // ACP: an image block and an embedded resource.
        let v = acp::prompt_blocks("hi", &both);
        assert_eq!(v[1]["type"], "image");
        assert_eq!(v[1]["data"], "iVBO");
        assert_eq!(v[2]["resource"]["blob"], "JVBE");
        assert_eq!(v[2]["resource"]["uri"], "file:///spec.pdf");
    }

    #[test]
    fn a_missing_override_means_not_installed() {
        std::env::set_var("VEERIA_AGY_BIN", "/nonexistent/agy");
        assert_eq!(find_bin(Kind::Antigravity), None);
        std::env::remove_var("VEERIA_AGY_BIN");
    }
}
