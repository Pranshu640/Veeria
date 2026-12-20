//! Integrated terminal: one PTY per terminal tab, running the user's login shell in the project folder.
//! Output streams to the window on "veeria://pty" as {id, data} and {id, exit} when the shell ends.

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Emitter, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct Ptys {
    next: AtomicU32,
    sessions: Mutex<HashMap<u32, Session>>,
}

impl Ptys {
    /// The open terminals. A panic in one terminal command must not lock every other
    /// terminal out, so a poisoned lock is recovered.
    #[allow(clippy::disallowed_methods)]
    fn sessions(&self) -> MutexGuard<'_, HashMap<u32, Session>> {
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyEvent {
    id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit: Option<bool>,
}

fn default_shell() -> String {
    if cfg!(windows) {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".into()
            } else {
                "/bin/bash".into()
            }
        })
    }
}

#[tauri::command]
/// `shell` is the Settings choice; None or empty means the login shell.
pub fn pty_open(
    app: AppHandle,
    ptys: State<'_, Ptys>,
    cwd: String,
    cols: u16,
    rows: u16,
    shell: Option<String>,
) -> Result<u32, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(10),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    let shell = shell
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_shell);
    let mut cmd = CommandBuilder::new(&shell);
    if !cfg!(windows) {
        cmd.arg("-l");
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "veeria");
    cmd.env_remove("VEERIA_OPENCODE_BIN");
    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = ptys.next.fetch_add(1, Ordering::Relaxed) + 1;
    ptys.sessions().insert(
        id,
        Session {
            master: pair.master,
            writer,
            child,
        },
    );

    // Reader thread: raw bytes into a channel. Emitter thread: coalesces whatever arrived in the
    // last few milliseconds into one event, so a flood (`yes`, a big build log) costs the window a
    // few dozen events a second instead of thousands.
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    std::thread::spawn(move || {
        use std::sync::mpsc::RecvTimeoutError;
        use std::time::{Duration, Instant};
        const MAX_BATCH: usize = 256 * 1024;
        const WINDOW: Duration = Duration::from_millis(8);
        // Bytes of a UTF-8 character split across two reads wait here for the rest.
        let mut carry: Vec<u8> = Vec::new();
        let mut open = true;
        while open {
            match rx.recv() {
                Ok(chunk) => carry.extend_from_slice(&chunk),
                Err(_) => break,
            }
            let deadline = Instant::now() + WINDOW;
            while carry.len() < MAX_BATCH {
                let left = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(left) {
                    Ok(chunk) => carry.extend_from_slice(&chunk),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => {
                        open = false;
                        break;
                    }
                }
            }
            let valid = match std::str::from_utf8(&carry) {
                Ok(_) => carry.len(),
                Err(e) if e.error_len().is_none() && open => e.valid_up_to(),
                Err(_) => carry.len(), // invalid bytes, or the end: pass them through lossily
            };
            if valid > 0 {
                let data = String::from_utf8_lossy(&carry[..valid]).into_owned();
                carry.drain(..valid);
                let _ = app.emit(
                    "veeria://pty",
                    PtyEvent {
                        id,
                        data: Some(data),
                        exit: None,
                    },
                );
            }
        }
        let _ = app.emit(
            "veeria://pty",
            PtyEvent {
                id,
                data: None,
                exit: Some(true),
            },
        );
    });
    Ok(id)
}

#[tauri::command]
pub fn pty_write(ptys: State<'_, Ptys>, id: u32, data: String) -> Result<(), String> {
    let mut s = ptys.sessions();
    let sess = s.get_mut(&id).ok_or("terminal is closed")?;
    sess.writer
        .write_all(data.as_bytes())
        .map_err(|e| e.to_string())?;
    sess.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(ptys: State<'_, Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let s = ptys.sessions();
    let sess = s.get(&id).ok_or("terminal is closed")?;
    sess.master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(10),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_close(ptys: State<'_, Ptys>, id: u32) -> Result<(), String> {
    if let Some(mut sess) = ptys.sessions().remove(&id) {
        let _ = sess.child.kill();
    }
    Ok(())
}

/// macOS apps started from the Dock get launchd's bare PATH, so node, cargo and python are missing
/// for everything veeria spawns (OpenCode, git, checks). Ask the user's login shell once at start.
pub fn adopt_login_path() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let shell = default_shell();
    let child = std::process::Command::new(&shell)
        .args(["-ilc", "printf '__VEERIA_PATH__%s' \"$PATH\""])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn();
    let Ok(mut child) = child else { return };
    // A slow or interactive shell profile must not hold up the window: give it three seconds.
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < std::time::Duration::from_secs(3) => {
                std::thread::sleep(std::time::Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                return;
            }
        }
    }
    let out = child.wait_with_output();
    if let Ok(out) = out {
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(path) = text.rsplit("__VEERIA_PATH__").next().map(str::trim) {
            if !path.is_empty() && path.contains('/') {
                std::env::set_var("PATH", path);
            }
        }
    }
}
