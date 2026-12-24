//! Running and driving a stock OpenCode server (MIT, https://github.com/anomalyco/opencode).
//!
//! veeria has no agent harness of its own. It starts `opencode serve` as a
//! sidecar with a generated config directory (veeria's agent, its custom tools,
//! and permissions that deny OpenCode's own write tools), then talks to it over
//! the HTTP API and follows its SSE event stream.

use crate::LockExt;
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
const TOOL_RUN: &str = include_str!("../assets/tools/veeria_run.ts");
const TOOL_MAP: &str = include_str!("../assets/tools/veeria_map.ts");
const AGENT_PROMPT: &str = include_str!("../assets/agent.md");

/// Finds the OpenCode binary: explicit path, $VEERIA_OPENCODE_BIN, a sidecar next to
/// the running executable, (dev builds) the one fetch-opencode.mjs downloaded, or
/// `opencode` on PATH.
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
    if let Some(p) = dev_fetched_binary() {
        return Some(p);
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|d| d.join(exe_name))
            .find(|p| p.exists())
    })
}

/// Dev builds only: the binary `scripts/fetch-opencode.mjs` put in
/// apps/desktop/src-tauri/binaries for this machine, so `pnpm tauri dev` works
/// without installing OpenCode.
fn dev_fetched_binary() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let arch = match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        "x86_64" => "x86_64",
        _ => return None,
    };
    let triple = match std::env::consts::OS {
        "macos" => format!("{arch}-apple-darwin"),
        "linux" => format!("{arch}-unknown-linux-gnu"),
        "windows" => format!("{arch}-pc-windows-msvc.exe"),
        _ => return None,
    };
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/src-tauri/binaries")
        .join(format!("opencode-{triple}"));
    p.exists().then_some(p)
}

/// Runs `opencode --version` (cached per binary path) and returns the version.
/// An error means the binary is missing, not executable or damaged.
pub async fn check_version(bin: &Path) -> Result<String> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static SEEN: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    let seen = SEEN.get_or_init(Default::default);
    if let Some(v) = seen.lk().get(bin) {
        return Ok(v.clone());
    }
    let out = tokio::time::timeout(
        Duration::from_secs(20),
        crate::proc::command(bin)
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| anyhow!("`opencode --version` did not answer within 20 s"))?
    .with_context(|| format!("running {}", bin.display()))?;
    if !out.status.success() {
        bail!(
            "`opencode --version` failed ({}): {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    let v = String::from_utf8_lossy(&out.stdout)
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .trim_start_matches('v')
        .to_string();
    if v.is_empty() || !v.chars().next().unwrap().is_ascii_digit() {
        bail!("`opencode --version` printed no version");
    }
    seen.lk().insert(bin.to_path_buf(), v.clone());
    Ok(v)
}

/// The pre-installed `@opencode-ai/plugin` a packaged veeria ships (VEE-033):
/// `$VEERIA_OPENCODE_DEPS`, or `opencode-deps` in the app's resources (next to
/// the executable on Windows, `../Resources` on macOS, `../lib/veeria` on Linux).
pub fn find_plugin_deps() -> Option<PathBuf> {
    let ok = |p: &Path| -> bool {
        std::fs::read_to_string(p.join("node_modules/@opencode-ai/plugin/package.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .is_some_and(|v| v["version"] == PINNED_VERSION)
    };
    if let Some(p) = std::env::var_os("VEERIA_OPENCODE_DEPS").map(PathBuf::from) {
        return ok(&p).then_some(p);
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    [
        dir.join("opencode-deps"),
        dir.join("../Resources/opencode-deps"),
        dir.join("../lib/veeria/opencode-deps"),
    ]
    .into_iter()
    .find(|p| ok(p))
}

/// Copies the shipped plugin dependency into a project's OpenCode config dir
/// when it is not there yet, so the first start needs no download. Returns
/// whether it copied.
pub fn seed_plugin_deps(config_dir: &Path, deps: &Path) -> Result<bool> {
    if config_dir
        .join("node_modules/@opencode-ai/plugin/package.json")
        .exists()
    {
        return Ok(false);
    }
    fn copy(src: &Path, dst: &Path) -> std::io::Result<()> {
        let meta = std::fs::symlink_metadata(src)?;
        if meta.is_dir() {
            std::fs::create_dir_all(dst)?;
            for e in std::fs::read_dir(src)? {
                let e = e?;
                copy(&e.path(), &dst.join(e.file_name()))?;
            }
        } else if meta.file_type().is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(std::fs::read_link(src)?, dst)?;
        } else {
            std::fs::copy(src, dst)?;
        }
        Ok(())
    }
    std::fs::create_dir_all(config_dir)?;
    // Into a temp name first, so a half copy never looks installed.
    let tmp = config_dir.join(".node_modules.partial");
    let _ = std::fs::remove_dir_all(&tmp);
    copy(&deps.join("node_modules"), &tmp)?;
    std::fs::rename(&tmp, config_dir.join("node_modules"))?;
    for f in ["package.json", "package-lock.json"] {
        if deps.join(f).exists() {
            std::fs::copy(deps.join(f), config_dir.join(f))?;
        }
    }
    Ok(true)
}

/// veeria's agent definition (front matter and prompt) with the risk guidelines filled in.
pub fn agent_prompt(guidelines: &str) -> String {
    AGENT_PROMPT.replace("{{GUIDELINES}}", guidelines)
}

/// Writes the config directory OpenCode loads through OPENCODE_CONFIG_DIR.
pub fn write_config_dir(dir: &Path, guidelines: &str) -> Result<()> {
    std::fs::create_dir_all(dir.join("tools"))?;
    std::fs::create_dir_all(dir.join("agents"))?;
    let config = json!({
        "$schema": "https://opencode.ai/config.json",
        "autoupdate": false,
        "share": "disabled",
        // veeria keeps its own checkpoints (git refs); OpenCode snapshots would only add disk churn.
        "snapshot": false,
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
    std::fs::write(dir.join("tools/veeria_run.ts"), TOOL_RUN)?;
    std::fs::write(dir.join("tools/veeria_map.ts"), TOOL_MAP)?;
    let agent = agent_prompt(guidelines);
    std::fs::write(dir.join("agents/veeria.md"), agent)?;
    std::fs::write(
        dir.join("agents/veeria-explain.md"),
        "---\ndescription: veeria explainer (answers questions, grades answers, reviews coach-mode code). Read-only.\nmode: primary\ntools:\n  veeria_plan: false\n  veeria_propose: false\n  veeria_clarify: false\n  veeria_questions: false\n  veeria_run: false\n  veeria_map: false\n  bash: false\n  todowrite: false\n---\nYou are veeria, the reviewer inside the veeria desktop IDE. You answer short questions about code changes for a professional developer. Be specific and brief: two to four sentences unless asked for more. No exclamation marks, no emoji, no hype. When asked for JSON, reply with JSON only.\n",
    )?;
    Ok(())
}

pub struct Spawned {
    pub child: Child,
    pub client: Client,
    /// Stops the server if veeria dies without shutting it down.
    pub leash: Option<crate::proc::Leash>,
}

/// Where an OpenCode run may write. veeria runs OpenCode as inference only: its
/// data, state and config homes point into a throwaway directory that veeria
/// deletes when the run ends (and on the next start, after a crash), so no
/// sessions, messages or keys outlive the run and the person's own OpenCode
/// install is never touched. Only the package cache (OpenCode's own tool
/// downloads, no user content) is kept, inside veeria's data dir.
pub struct Isolation {
    pub runtime: PathBuf,
    pub cache: PathBuf,
}

impl Isolation {
    /// Creates a fresh runtime dir under `data_dir/runtime`, wiping any left by
    /// earlier runs of this process id or by runs that crashed.
    pub fn new(data_dir: &Path) -> Result<Isolation> {
        let base = data_dir.join("runtime");
        let runtime = base.join(format!("{}-{}", std::process::id(), &random_token()[..8]));
        for d in ["data", "state", "config", "tmp"] {
            std::fs::create_dir_all(runtime.join(d))?;
        }
        let cache = data_dir.join("cache").join("opencode");
        std::fs::create_dir_all(&cache)?;
        Ok(Isolation { runtime, cache })
    }

    /// Cleans up after veeria processes that are gone (call at engine start): stops
    /// any OpenCode sidecar they left running (a crash, a force quit or a SIGKILL
    /// skips the normal shutdown) and removes their runtime dirs. Returns how many
    /// sidecars were stopped.
    pub fn sweep(data_dir: &Path) -> usize {
        let base = data_dir.join("runtime");
        let Ok(rd) = std::fs::read_dir(&base) else {
            return 0;
        };
        let mut stopped = 0;
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let pid: Option<u32> = name.split('-').next().and_then(|p| p.parse().ok());
            let alive = pid.is_some_and(|p| p == std::process::id() || process_alive(p));
            if alive {
                continue;
            }
            if let Some(child) = std::fs::read_to_string(e.path().join(SIDECAR_PID_FILE))
                .ok()
                .and_then(|s| s.trim().parse::<u32>().ok())
            {
                if process_alive(child) && is_opencode_server(child) {
                    stop_process(child);
                    stopped += 1;
                }
            }
            let _ = std::fs::remove_dir_all(e.path());
        }
        stopped
    }

    fn apply(&self, cmd: &mut Command) {
        cmd.env("XDG_DATA_HOME", self.runtime.join("data"))
            .env("XDG_STATE_HOME", self.runtime.join("state"))
            .env("XDG_CONFIG_HOME", self.runtime.join("config"))
            .env("XDG_CACHE_HOME", &self.cache)
            .env("npm_config_cache", self.cache.join("npm"))
            .env("TMPDIR", self.runtime.join("tmp"))
            // veeria decides the agent's rules: ignore the person's global and project
            // OpenCode config, Claude Code files and external skills.
            .env("OPENCODE_DISABLE_PROJECT_CONFIG", "1")
            .env("OPENCODE_DISABLE_CLAUDE_CODE", "1")
            .env("OPENCODE_DISABLE_EXTERNAL_SKILLS", "1")
            .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
            .env_remove("OPENCODE_CONFIG")
            .env_remove("OPENCODE_CONFIG_CONTENT");
    }
}

impl Isolation {
    /// OpenCode's own log for this run (it writes one even when stderr is quiet).
    fn log_file(&self) -> Option<PathBuf> {
        let dir = self.runtime.join("data").join("opencode").join("log");
        std::fs::read_dir(dir)
            .ok()?
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "log"))
            .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok())
            .map(|e| e.path())
    }

    /// New lines in OpenCode's log after `offset` (advances it). Lines are
    /// returned whole; a partial last line waits for the next call.
    pub fn read_log(&self, offset: &mut u64) -> Vec<String> {
        let Some(path) = self.log_file() else {
            return vec![];
        };
        read_whole_lines(&path, offset, 1 << 20)
            .lines()
            .map(String::from)
            .collect()
    }

    /// Current end of OpenCode's log, to read new lines from later.
    pub fn log_offset(&self) -> u64 {
        self.log_file()
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .unwrap_or(0)
    }

    /// Provider errors OpenCode logged for `session` after `offset`. Some
    /// providers (OpenCode's free tier among them) fail a stream without telling
    /// the API client, so this is the only place the reason shows up.
    pub fn stream_errors(&self, session: &str, offset: &mut u64) -> Vec<String> {
        let Some(path) = self.log_file() else {
            return vec![];
        };
        let buf = read_whole_lines(&path, offset, 4 << 20);
        let needle = format!("session.id={session}");
        buf.lines()
            .filter(|l| l.contains("level=ERROR") && l.contains(&needle))
            .filter_map(|l| {
                let i = l.find("error.error=\"")? + "error.error=\"".len();
                let rest = &l[i..];
                Some(rest[..rest.find('"').unwrap_or(rest.len())].to_string())
            })
            .collect()
    }
}

/// The whole lines of the file at `path` after `offset`, reading at most `cap`
/// bytes, and advances `offset` past them. A line OpenCode is still writing (or
/// a character split across two reads) waits for the next call instead of being
/// skipped. A single line longer than `cap` is skipped up to its end, so it
/// cannot hold the reader in place forever. The offset goes back to 0 when the
/// file got shorter (rotated).
fn read_whole_lines(path: &Path, offset: &mut u64, cap: u64) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len < *offset {
        *offset = 0;
    }
    if len == *offset || f.seek(SeekFrom::Start(*offset)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    if f.by_ref().take(cap).read_to_end(&mut buf).is_err() {
        return String::new();
    }
    if let Some(end) = buf.iter().rposition(|b| *b == b'\n') {
        *offset += end as u64 + 1;
        return String::from_utf8_lossy(&buf[..end]).into_owned();
    }
    if (buf.len() as u64) < cap {
        return String::new(); // a partial line: wait for the rest
    }
    // One line fills the whole chunk: drop it, up to its end if that is written.
    *offset += cap;
    loop {
        buf.clear();
        if f.by_ref().take(cap).read_to_end(&mut buf).is_err() {
            break;
        }
        if let Some(i) = buf.iter().position(|b| *b == b'\n') {
            *offset += i as u64 + 1;
            break;
        }
        *offset += buf.len() as u64;
        if (buf.len() as u64) < cap {
            break;
        }
    }
    String::new()
}

impl Drop for Isolation {
    fn drop(&mut self) {
        if std::env::var_os("VEERIA_KEEP_OPENCODE_RUNTIME").is_some() {
            return; // debugging only
        }
        let _ = std::fs::remove_dir_all(&self.runtime);
    }
}

#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    std::path::Path::new(&format!("/proc/{pid}")).exists()
        || std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    image_name(pid).is_some()
}

#[cfg(not(any(unix, windows)))]
fn process_alive(_pid: u32) -> bool {
    false
}

/// The executable name of the running process `pid` (`tasklist`), None when there is none.
#[cfg(windows)]
fn image_name(pid: u32) -> Option<String> {
    let out = crate::proc::std_command("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    tasklist_image(&String::from_utf8_lossy(&out.stdout), pid)
}

/// The image name on the CSV row of `tasklist /FO CSV /NH` for `pid`. With no match
/// tasklist prints an "INFO:" line instead of a row.
#[cfg_attr(not(windows), allow(dead_code))]
fn tasklist_image(out: &str, pid: u32) -> Option<String> {
    out.lines().find_map(|l| {
        let mut f = l.trim().split("\",\"");
        let name = f.next()?.strip_prefix('"')?;
        (f.next()? == pid.to_string()).then(|| name.to_string())
    })
}

/// Written into a run's runtime dir so a later start can find a sidecar that outlived
/// its veeria.
pub const SIDECAR_PID_FILE: &str = "opencode.pid";

/// True when `pid` is still an `opencode serve` (pids are reused, so never stop a
/// process just because its number is on file).
#[cfg(unix)]
fn is_opencode_server(pid: u32) -> bool {
    std::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .stderr(Stdio::null())
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .is_some_and(|c| c.contains("opencode") && c.contains("serve"))
}

/// Windows: the image is the bundled sidecar (`opencode-<target>.exe`) or `opencode.exe`.
#[cfg(windows)]
fn is_opencode_server(pid: u32) -> bool {
    image_name(pid).is_some_and(|n| n.to_ascii_lowercase().starts_with("opencode"))
}

#[cfg(not(any(unix, windows)))]
fn is_opencode_server(_pid: u32) -> bool {
    false
}

/// SIGTERM, then SIGKILL if it is still there after two seconds.
#[cfg(unix)]
fn stop_process(pid: u32) {
    let kill = |sig: &str| {
        let _ = std::process::Command::new("kill")
            .args([sig, &pid.to_string()])
            .stderr(Stdio::null())
            .status();
    };
    kill("-TERM");
    for _ in 0..20 {
        if !process_alive(pid) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    kill("-KILL");
}

/// Windows has no SIGTERM for a console program without a window: stop it and what it
/// started (`taskkill /T /F`).
#[cfg(windows)]
fn stop_process(pid: u32) {
    let _ = crate::proc::std_command("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(any(unix, windows)))]
fn stop_process(_pid: u32) {}

/// Starts `opencode serve` for a project and waits until it is healthy.
pub async fn spawn(
    bin: &Path,
    project_root: &Path,
    config_dir: &Path,
    bridge_url: &str,
    bridge_token: &str,
    iso: &Isolation,
    auth_json: &str,
) -> Result<Spawned> {
    let port = free_port()?;
    let password = random_token();
    let log = std::fs::File::create(iso.runtime.join("opencode.log"))?;
    let mut cmd = crate::proc::command(bin);
    iso.apply(&mut cmd);
    // Provider keys come from veeria's own store, per run, never from a file OpenCode keeps.
    cmd.env("OPENCODE_AUTH_CONTENT", auth_json);
    let mut child = cmd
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
        .stderr(Stdio::from(log))
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("starting {}", bin.display()))?;
    if let Some(id) = child.id() {
        let _ = std::fs::write(iso.runtime.join(SIDECAR_PID_FILE), id.to_string());
    }
    let leash = crate::proc::Leash::tie(&child, " serve --port ")
        .map_err(|e| tracing::warn!("OpenCode may outlive a crash of veeria: {e}"))
        .ok();
    let client = Client::new(format!("http://127.0.0.1:{port}"), password);
    for _ in 0..150 {
        if let Ok(Some(status)) = child.try_wait() {
            let err = std::fs::read_to_string(iso.runtime.join("opencode.log")).unwrap_or_default();
            let tail: String = err
                .lines()
                .rev()
                .take(20)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            bail!("opencode exited early ({status}): {}", tail.trim());
        }
        if client.health().await.is_ok() {
            // OpenCode installs @opencode-ai/plugin (needed by veeria's tools) into
            // the config dir on its first start, unless a packaged veeria seeded it
            // (seed_plugin_deps). A prompt sent before that finishes
            // hangs while loading the tools, and cancelling it breaks the run.
            let plugin = config_dir.join("node_modules/@opencode-ai/plugin/package.json");
            // Any project-scoped request boots the instance, which starts the install.
            let _ = client.providers().await;
            for _ in 0..600 {
                if plugin.exists() {
                    break;
                }
                if let Ok(Some(status)) = child.try_wait() {
                    bail!("opencode exited while installing its plugin package ({status})");
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            if !plugin.exists() {
                bail!("OpenCode did not install @opencode-ai/plugin within 2 minutes (is the npm registry reachable? A packaged veeria ships it in opencode-deps)");
            }
            return Ok(Spawned {
                child,
                client,
                leash,
            });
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

/// How long OpenCode may take to answer a call that only starts or reads something. It
/// can take the connection and then never answer, which would leave a thread working for
/// good. Prompts that wait for the model set their own limit.
const CALL_LIMIT: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 45 });

/// Whether a call failed because OpenCode did not answer in time.
pub fn timed_out(e: &anyhow::Error) -> bool {
    e.downcast_ref::<reqwest::Error>()
        .is_some_and(|e| e.is_timeout())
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
        self.open_req(m, path).timeout(CALL_LIMIT)
    }

    /// A request that may stay open for as long as OpenCode runs.
    fn open_req(&self, m: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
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
        files: &[crate::attach::FilePart],
    ) -> Result<()> {
        let mut parts = vec![json!({ "type": "text", "text": text })];
        parts.extend(files.iter().map(|f| f.to_json()));
        let body = json!({
            "agent": agent,
            "model": { "providerID": model.provider, "modelID": model.model },
            "parts": parts,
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

    /// Removes a session from OpenCode's (throwaway) store.
    pub async fn delete_session(&self, session: &str) -> Result<()> {
        self.req(reqwest::Method::DELETE, &format!("/session/{session}"))
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    pub async fn abort(&self, session: &str) -> Result<()> {
        self.json(
            self.req(reqwest::Method::POST, &format!("/session/{session}/abort"))
                .timeout(Duration::from_secs(5)),
        )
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
            .open_req(reqwest::Method::GET, "/event")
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_longer_than_the_chunk_is_skipped_not_stuck() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("run.log");
        let long = "x".repeat(40);
        std::fs::write(&path, format!("{long}\nnext\n")).unwrap();
        let mut at = 0;
        assert_eq!(read_whole_lines(&path, &mut at, 16), "");
        assert_eq!(at, 41);
        assert_eq!(read_whole_lines(&path, &mut at, 16), "next");
        assert_eq!(read_whole_lines(&path, &mut at, 16), "");
        // A partial short line still waits for its end.
        std::fs::write(&path, "abc").unwrap();
        let mut at = 0;
        assert_eq!(read_whole_lines(&path, &mut at, 16), "");
        assert_eq!(at, 0);
    }

    #[test]
    fn stream_errors_wait_for_whole_lines() {
        use std::io::Write;
        let d = tempfile::tempdir().unwrap();
        let iso = Isolation {
            runtime: d.path().join("rt"),
            cache: d.path().join("cache"),
        };
        let dir = iso.runtime.join("data/opencode/log");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("run.log");
        let line = "level=ERROR session.id=ses_1 error.error=\"Rate limit — try later\"\n";
        let (head, tail) = line.as_bytes().split_at(line.find("error.error").unwrap());
        std::fs::write(&path, b"level=INFO session.id=ses_1 started\n").unwrap();
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        // Half a line, as OpenCode is writing it.
        f.write_all(head).unwrap();
        let mut at = 0;
        assert!(iso.stream_errors("ses_1", &mut at).is_empty());
        f.write_all(tail).unwrap();
        assert_eq!(
            iso.stream_errors("ses_1", &mut at),
            vec!["Rate limit — try later".to_string()]
        );
        assert!(iso.stream_errors("ses_1", &mut at).is_empty());
    }

    #[test]
    fn seeds_plugin_deps_once() {
        let d = tempfile::tempdir().unwrap();
        let deps = d.path().join("deps");
        let pj = deps.join("node_modules/@opencode-ai/plugin");
        std::fs::create_dir_all(&pj).unwrap();
        std::fs::write(
            pj.join("package.json"),
            format!(r#"{{"version":"{PINNED_VERSION}"}}"#),
        )
        .unwrap();
        std::fs::write(deps.join("package.json"), "{}").unwrap();
        let cfg = d.path().join("cfg");
        assert!(seed_plugin_deps(&cfg, &deps).unwrap());
        assert!(cfg
            .join("node_modules/@opencode-ai/plugin/package.json")
            .exists());
        assert!(cfg.join("package.json").exists());
        assert!(!seed_plugin_deps(&cfg, &deps).unwrap());
        std::env::set_var("VEERIA_OPENCODE_DEPS", &deps);
        assert_eq!(find_plugin_deps(), Some(deps.clone()));
        std::env::remove_var("VEERIA_OPENCODE_DEPS");
    }

    #[tokio::test]
    async fn version_check_reports_broken_binaries() {
        let d = tempfile::tempdir().unwrap();
        assert!(check_version(&d.path().join("missing")).await.is_err());
        #[cfg(unix)]
        {
            let fake = d.path().join("opencode");
            crate::proc::write_program(&fake, "#!/bin/sh\necho 1.19.6\n");
            assert_eq!(check_version(&fake).await.unwrap(), "1.19.6");
            let bad = d.path().join("bad");
            crate::proc::write_program(&bad, "#!/bin/sh\nexit 3\n");
            assert!(check_version(&bad).await.is_err());
        }
    }

    /// A sidecar whose veeria died (crash, SIGKILL) is stopped at the next start, and
    /// a live process that only has a reused pid on file is left alone.
    #[cfg(unix)]
    #[test]
    fn sweep_stops_sidecars_left_by_a_dead_veeria() {
        let d = tempfile::tempdir().unwrap();
        let bin = d.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        // Stands in for `opencode serve`: same command line, sleeps.
        let fake = bin.join("opencode");
        crate::proc::write_program(&fake, "#!/bin/sh\nsleep 30\n");
        let mut sidecar = std::process::Command::new(&fake)
            .arg("serve")
            .spawn()
            .unwrap();
        let mut other = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();
        // A finished process: its pid stands for the dead veeria.
        let mut gone = std::process::Command::new("true").spawn().unwrap();
        let dead = gone.id();
        gone.wait().unwrap();

        let runtime = d.path().join("runtime");
        let orphan = runtime.join(format!("{dead}-aaaaaaaa"));
        let reused = runtime.join(format!("{dead}-bbbbbbbb"));
        let mine = runtime.join(format!("{}-cccccccc", std::process::id()));
        for (dir, pid) in [
            (&orphan, sidecar.id()),
            (&reused, other.id()),
            (&mine, sidecar.id()),
        ] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(SIDECAR_PID_FILE), pid.to_string()).unwrap();
        }
        // ps must see the script's own command line before the check.
        std::thread::sleep(Duration::from_millis(200));

        assert_eq!(Isolation::sweep(d.path()), 1);
        assert!(sidecar.wait().is_ok(), "the orphaned sidecar was stopped");
        assert!(
            other.try_wait().unwrap().is_none(),
            "a reused pid is not ours to stop"
        );
        assert!(!orphan.exists() && !reused.exists());
        assert!(mine.exists(), "the running veeria's own dir stays");
        let _ = other.kill();
        let _ = other.wait();
    }

    #[test]
    fn reads_tasklist_rows() {
        let row =
            "\"opencode-x86_64-pc-windows-msvc.exe\",\"4242\",\"Console\",\"1\",\"80,124 K\"\r\n";
        assert_eq!(
            tasklist_image(row, 4242).as_deref(),
            Some("opencode-x86_64-pc-windows-msvc.exe")
        );
        assert_eq!(tasklist_image(row, 42), None);
        let none = "INFO: No tasks are running which match the specified criteria.\r\n";
        assert_eq!(tasklist_image(none, 4242), None);
    }

    /// The Windows version of the sweep test: a copy of ping.exe named opencode.exe stands
    /// in for the sidecar, a plain ping for a process that only has a reused pid on file.
    #[cfg(windows)]
    #[test]
    fn sweep_stops_sidecars_left_by_a_dead_veeria_on_windows() {
        let d = tempfile::tempdir().unwrap();
        let sys = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let ping = Path::new(&sys).join("System32").join("PING.EXE");
        let fake = d.path().join("opencode.exe");
        std::fs::copy(&ping, &fake).unwrap();
        let long = ["-n", "30", "127.0.0.1"];
        let quiet = |c: &mut std::process::Command| {
            c.args(long).stdout(Stdio::null());
        };
        let mut sidecar = std::process::Command::new(&fake);
        quiet(&mut sidecar);
        let mut sidecar = sidecar.spawn().unwrap();
        let mut other = std::process::Command::new(&ping);
        quiet(&mut other);
        let mut other = other.spawn().unwrap();
        let mut gone = std::process::Command::new("cmd")
            .args(["/c", "exit"])
            .spawn()
            .unwrap();
        let dead = gone.id();
        gone.wait().unwrap();

        let runtime = d.path().join("runtime");
        let orphan = runtime.join(format!("{dead}-aaaaaaaa"));
        let reused = runtime.join(format!("{dead}-bbbbbbbb"));
        let running = runtime.join(format!("{}-cccccccc", other.id()));
        let mine = runtime.join(format!("{}-dddddddd", std::process::id()));
        for (dir, pid) in [
            (&orphan, sidecar.id()),
            (&reused, other.id()),
            (&running, sidecar.id()),
            (&mine, sidecar.id()),
        ] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(SIDECAR_PID_FILE), pid.to_string()).unwrap();
        }

        assert!(process_alive(sidecar.id()) && is_opencode_server(sidecar.id()));
        assert!(!is_opencode_server(other.id()));
        assert!(!process_alive(dead));
        assert_eq!(Isolation::sweep(d.path()), 1);
        std::thread::sleep(Duration::from_millis(500));
        assert!(
            sidecar.try_wait().unwrap().is_some(),
            "the orphaned sidecar was stopped"
        );
        assert!(
            other.try_wait().unwrap().is_none(),
            "a reused pid is not ours to stop"
        );
        assert!(!orphan.exists() && !reused.exists());
        assert!(running.exists(), "a running veeria's dir stays");
        assert!(mine.exists(), "the running veeria's own dir stays");
        let _ = other.kill();
        let _ = other.wait();
        let _ = sidecar.kill();
    }
}
