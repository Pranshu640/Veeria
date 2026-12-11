//! Crash reports for testers (VEE-067). A panic in the shell, or an error the UI
//! reports, is written as a plain text file under the app's log folder, in
//! `crashes/`. Nothing leaves the computer: the UI offers the newest unseen
//! report in the feedback dialog, where the person reads it and decides to send.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

static DIR: OnceLock<PathBuf> = OnceLock::new();
/// Reports kept; older ones are deleted.
const KEEP: usize = 20;
/// Largest UI report, in bytes.
const MAX_UI: usize = 16 * 1024;

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Version, OS and architecture, the first lines of every report.
pub fn header() -> String {
    format!(
        "veeria {}\nos: {} {}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

fn write(dir: &Path, kind: &str, body: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let text = format!("{}kind: {kind}\n\n{body}\n", header());
    // Two reports in one millisecond must not overwrite each other: create the file
    // exclusively and move to the next millisecond on a clash (the name stays a time).
    let mut ms = now_ms();
    let path = loop {
        let path = dir.join(format!("{kind}-{ms}.txt"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                std::io::Write::write_all(&mut f, text.as_bytes())?;
                break path;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => ms += 1,
            Err(e) => return Err(e),
        }
    };
    prune(dir);
    Ok(path)
}

fn reports(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "txt"))
        .collect();
    // Names end in a millisecond time of equal width for years to come: sort by it.
    v.sort_by_key(|p| stamp(p));
    v
}

fn stamp(p: &Path) -> u128 {
    p.file_stem()
        .and_then(|s| s.to_str())
        .and_then(|s| s.rsplit('-').next())
        .and_then(|n| n.parse().ok())
        .unwrap_or(0)
}

fn prune(dir: &Path) {
    let all = reports(dir);
    if all.len() > KEEP {
        for p in &all[..all.len() - KEEP] {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Writes a report for every panic in the shell, then lets the default hook run.
pub fn install(dir: PathBuf) {
    let dir = DIR.get_or_init(|| dir).clone();
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let body = format!(
            "thread: {}\n{info}\n\nbacktrace:\n{}",
            thread.name().unwrap_or("unnamed"),
            std::backtrace::Backtrace::force_capture()
        );
        let _ = write(&dir, "panic", &body);
        prev(info);
    }));
}

fn dir() -> Result<&'static PathBuf, String> {
    DIR.get()
        .ok_or_else(|| "crash reports are not set up".to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReport {
    /// File name, used to mark it seen.
    pub name: String,
    /// When it was written, ms since the epoch.
    pub at: u64,
    pub text: String,
}

/// Records an error the UI caught (an uncaught exception, a render crash).
#[tauri::command]
pub fn crash_record(message: String, stack: Option<String>) -> Result<(), String> {
    let mut body = format!("{message}\n\n{}", stack.unwrap_or_default());
    if body.len() > MAX_UI {
        let cut = (0..=MAX_UI)
            .rev()
            .find(|i| body.is_char_boundary(*i))
            .unwrap_or(0);
        body.truncate(cut);
    }
    write(dir()?, "ui", &body)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Reports not yet shown to the person, newest first.
#[tauri::command]
pub fn crash_unseen() -> Result<Vec<CrashReport>, String> {
    let dir = dir()?;
    let seen = std::fs::read_to_string(dir.join("seen")).unwrap_or_default();
    let mut out: Vec<CrashReport> = reports(dir)
        .into_iter()
        .filter_map(|p| {
            let name = p.file_name()?.to_string_lossy().into_owned();
            if seen.lines().any(|l| l == name) {
                return None;
            }
            Some(CrashReport {
                at: stamp(&p) as u64,
                text: std::fs::read_to_string(&p).ok()?,
                name,
            })
        })
        .collect();
    out.reverse();
    Ok(out)
}

/// Marks reports as shown so they are offered once.
#[tauri::command]
pub fn crash_mark_seen(names: Vec<String>) -> Result<(), String> {
    use std::io::Write;
    let dir = dir()?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("seen"))
        .map_err(|e| e.to_string())?;
    for n in names {
        writeln!(f, "{n}").map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub version: String,
    pub os: String,
    pub arch: String,
    /// Where crash reports are kept.
    pub crash_dir: String,
}

/// What a feedback report can include about this computer.
#[tauri::command]
pub fn diagnostics() -> Diagnostics {
    Diagnostics {
        version: env!("CARGO_PKG_VERSION").into(),
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        crash_dir: DIR
            .get()
            .map(|d| d.to_string_lossy().into_owned())
            .unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_are_written_sorted_and_pruned() {
        let root = std::env::temp_dir().join(format!("veeria-crash-test-{}", now_ms()));
        let d = Dir(root);
        for i in 0..(KEEP + 3) {
            std::fs::create_dir_all(d.path()).unwrap();
            std::fs::write(d.path().join(format!("ui-{}.txt", 1_000 + i)), "x").unwrap();
        }
        let p = write(d.path(), "panic", "boom").unwrap();
        let all = reports(d.path());
        assert_eq!(all.len(), KEEP);
        assert_eq!(all.last().unwrap(), &p);
        let text = std::fs::read_to_string(&p).unwrap();
        assert!(text.starts_with("veeria "));
        assert!(text.contains("kind: panic") && text.contains("boom"));
        // The oldest were the ones removed.
        assert!(!d.path().join("ui-1000.txt").exists());
    }

    #[test]
    fn reports_in_the_same_millisecond_are_all_kept() {
        let root = std::env::temp_dir().join(format!("veeria-crash-same-{}", now_ms()));
        let d = Dir(root);
        let paths: Vec<PathBuf> = (0..5)
            .map(|i| write(d.path(), "ui", &format!("e{i}")).unwrap())
            .collect();
        let mut uniq = paths.clone();
        uniq.dedup();
        assert_eq!(uniq.len(), 5);
        for (i, p) in paths.iter().enumerate() {
            assert!(std::fs::read_to_string(p)
                .unwrap()
                .contains(&format!("e{i}")));
        }
    }

    struct Dir(PathBuf);
    impl Dir {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}
