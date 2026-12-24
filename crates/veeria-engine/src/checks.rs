//! Checks after each step, and git checkpoints under hidden refs.

use crate::graph;
use anyhow::{bail, Context, Result};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use veeria_protocol::{CheckResult, LspDiagnostic, Severity};

/// Syntax check with tree-sitter (JavaScript, TypeScript and Python). The Go, Rust and
/// Java grammars trail their languages (Go's `new("x")` does not parse yet), so a syntax
/// error there proves nothing; those projects rely on the check command.
pub fn syntax(step_id: &str, file: &str, text: &str) -> Option<CheckResult> {
    let fs = graph::parse(file, text)?;
    let lang = graph::lang::Lang::from_path(file)?;
    if !lang.is_first_class() || lang.is_typed() {
        return None;
    }
    Some(CheckResult {
        step_id: step_id.into(),
        name: "syntax".into(),
        passed: fs.syntax_errors.is_empty(),
        detail: (!fs.syntax_errors.is_empty()).then(|| {
            let lines: Vec<String> = fs
                .syntax_errors
                .iter()
                .take(5)
                .map(|l| l.to_string())
                .collect();
            format!("{file}: syntax error near line {}", lines.join(", "))
        }),
    })
}

/// The language-server type check: errors in `now` that `base` did not already have,
/// matched by code and message so moved lines don't count as new. Errors that were
/// there before the step are the person's, not the step's, and never fail it.
pub fn types(
    step_id: &str,
    file: &str,
    server: &str,
    base: &[LspDiagnostic],
    now: &[LspDiagnostic],
) -> CheckResult {
    let key = |d: &LspDiagnostic| (d.code.clone(), d.message.clone());
    let mut old: std::collections::HashMap<(Option<String>, String), usize> = Default::default();
    for d in base.iter().filter(|d| d.severity == Severity::Error) {
        *old.entry(key(d)).or_default() += 1;
    }
    let mut new: Vec<&LspDiagnostic> = vec![];
    for d in now.iter().filter(|d| d.severity == Severity::Error) {
        match old.get_mut(&key(d)) {
            Some(n) if *n > 0 => *n -= 1,
            _ => new.push(d),
        }
    }
    const SHOWN: usize = 5;
    CheckResult {
        step_id: step_id.into(),
        name: "types".into(),
        passed: new.is_empty(),
        detail: (!new.is_empty()).then(|| {
            let mut lines: Vec<String> = new
                .iter()
                .take(SHOWN)
                .map(|d| format!("{file}:{}: {}", d.start.line, d.message))
                .collect();
            if new.len() > SHOWN {
                lines.push(format!("({} more)", new.len() - SHOWN));
            }
            format!("{} (from {server})", lines.join("\n"))
        }),
    }
}

const PY_NAMES: &str = include_str!("../assets/checks/py_names.py");

/// Undefined names after a step (VEE-031): Python with a small `ast` script,
/// TypeScript with the project's own `tsc` when it has one. None when the
/// language has no checker here or the tool is missing.
pub async fn names(step_id: &str, root: &Path, file: &str, text: &str) -> Option<CheckResult> {
    let lang = graph::lang::Lang::from_path(file)?;
    let found: Vec<(u32, String)> = match lang {
        graph::lang::Lang::Python => python_undefined(text).await?,
        graph::lang::Lang::TypeScript | graph::lang::Lang::Tsx => ts_undefined(root, file).await?,
        _ => return None,
    };
    Some(CheckResult {
        step_id: step_id.into(),
        name: "names".into(),
        passed: found.is_empty(),
        detail: (!found.is_empty()).then(|| {
            found
                .iter()
                .take(8)
                .map(|(l, n)| format!("{file}:{l}: `{n}` is not defined"))
                .collect::<Vec<_>>()
                .join("\n")
        }),
    })
}

async fn python_undefined(text: &str) -> Option<Vec<(u32, String)>> {
    use tokio::io::AsyncWriteExt;
    let py = if cfg!(windows) { "python" } else { "python3" };
    let mut child = crate::proc::command(py)
        .args(["-I", "-c", PY_NAMES])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let input = text.to_string();
    tokio::spawn(async move {
        let _ = stdin.write_all(input.as_bytes()).await;
    });
    let out = tokio::time::timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let v: Vec<(u32, String)> = serde_json::from_slice(&out.stdout).ok()?;
    Some(v)
}

async fn ts_undefined(root: &Path, file: &str) -> Option<Vec<(u32, String)>> {
    let tsc = root
        .join("node_modules/.bin")
        .join(if cfg!(windows) { "tsc.cmd" } else { "tsc" });
    if !tsc.exists() || !root.join("tsconfig.json").exists() {
        return None;
    }
    let run = crate::proc::command(&tsc)
        .args(["--noEmit", "--pretty", "false", "-p", "tsconfig.json"])
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(120), run)
        .await
        .ok()?
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let re = regex::Regex::new(
        r"^(.+?)\((\d+),\d+\): error TS(?:2304|2552): Cannot find name '([^']+)'",
    )
    .ok()?;
    let want = file.replace('\\', "/");
    Some(
        text.lines()
            .filter_map(|l| re.captures(l))
            .filter(|c| c[1].replace('\\', "/").ends_with(&want))
            .filter_map(|c| Some((c[2].parse().ok()?, c[3].to_string())))
            .collect(),
    )
}

/// Lines of a check command's output shown with its result (the end).
const CHECK_LINES: usize = 40;
/// Longest output line shown; longer lines are cut in the middle.
const CHECK_LINE_CHARS: usize = 400;

/// Runs the project's check command (tests or linter), with a timeout. It finishes
/// when the command exits: a process it left in the background cannot hold it
/// open, and is stopped once the check is done.
pub async fn command(step_id: &str, root: &Path, cmd: &str, timeout: Duration) -> CheckResult {
    let (chunks, _ignored) = tokio::sync::mpsc::unbounded_channel();
    let (_keep_open, stop) = tokio::sync::oneshot::channel();
    let run = crate::commands::run_for(cmd, root, timeout, chunks, stop).await;
    let (passed, detail) = match run {
        Err(e) => (false, format!("could not run `{cmd}`: {e}")),
        Ok(f) => {
            #[cfg(unix)]
            if let Some(pid) = f.pid {
                crate::commands::signal_group(pid, libc::SIGKILL);
            }
            if f.timed_out {
                (
                    false,
                    format!("`{cmd}` timed out after {} s", timeout.as_secs()),
                )
            } else {
                (f.exit_code == Some(0), check_tail(&f.output))
            }
        }
    };
    CheckResult {
        step_id: step_id.into(),
        name: cmd.into(),
        passed,
        detail: Some(detail).filter(|d| !d.is_empty()),
    }
}

/// The last lines of a check's output, each cut to a readable length.
fn check_tail(out: &str) -> String {
    let lines: Vec<&str> = out.lines().collect();
    lines[lines.len().saturating_sub(CHECK_LINES)..]
        .iter()
        .map(|l| {
            let n = l.chars().count();
            if n <= CHECK_LINE_CHARS {
                return l.to_string();
            }
            let head: String = l.chars().take(CHECK_LINE_CHARS / 2).collect();
            let tail: String = l.chars().skip(n - CHECK_LINE_CHARS / 2).collect();
            format!(
                "{head} … ({} characters cut) … {tail}",
                n - CHECK_LINE_CHARS
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

async fn git(root: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<String> {
    let mut c = crate::proc::command("git");
    c.args(args).current_dir(root).stdin(Stdio::null());
    for (k, v) in env {
        c.env(k, v);
    }
    let o = c
        .output()
        .await
        .with_context(|| format!("git {}", args.join(" ")))?;
    if !o.status.success() {
        bail!(
            "git {}: {}",
            args.join(" "),
            String::from_utf8_lossy(&o.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
}

pub async fn ensure_repo(root: &Path) -> Result<bool> {
    if git(root, &["rev-parse", "--git-dir"], &[]).await.is_ok() {
        return Ok(false);
    }
    git(root, &["init", "-q"], &[]).await?;
    Ok(true)
}

pub async fn current_branch(root: &Path) -> String {
    git(root, &["rev-parse", "--abbrev-ref", "HEAD"], &[])
        .await
        .unwrap_or_else(|_| "main".into())
}

/// Trailer naming a file a checkpoint captured on purpose, ignored or not. A
/// file named here that is missing from the checkpoint really was absent.
const PROTECTED: &str = "Veeria-Protected: ";

/// Runs git and returns raw stdout bytes and whether it exited 0.
async fn git_raw(root: &Path, args: &[&str]) -> Result<(bool, Vec<u8>, String)> {
    let o = crate::proc::command("git")
        .args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .output()
        .await
        .with_context(|| format!("git {}", args.join(" ")))?;
    Ok((
        o.status.success(),
        o.stdout,
        String::from_utf8_lossy(&o.stderr).trim().to_string(),
    ))
}

/// Snapshots the whole working tree (tracked and untracked, honouring .gitignore)
/// into a commit under refs/veeria/checkpoints/<name>, without touching the
/// person's index, branch or stash. `protect` are project-relative files veeria
/// is about to touch: they are captured even when .gitignore excludes them, and
/// recorded so a later restore knows their absence is real. Returns the commit id.
///
/// The project may be a subfolder of the Git repository (a monorepo package):
/// only that subfolder is captured, and paths stay project-relative.
pub async fn snapshot(
    root: &Path,
    name: &str,
    message: &str,
    protect: &[String],
) -> Result<String> {
    let tmp =
        std::env::temp_dir().join(format!("veeria-index-{}", crate::opencode::random_token()));
    let idx = tmp.to_string_lossy().to_string();
    let env = [("GIT_INDEX_FILE", idx.as_str())];
    let result = async {
        // Keep the bytes as they are on disk: with `core.autocrlf` (the Windows default)
        // `git add` would store LF, and a rewind writes blobs back verbatim.
        git(
            root,
            &[
                "-c",
                "core.autocrlf=false",
                "-c",
                "core.safecrlf=false",
                "add",
                "-A",
                ".",
            ],
            &env,
        )
        .await?;
        let mut message = message.to_string();
        let mut trailers = vec![];
        let prefix = git(root, &["rev-parse", "--show-prefix"], &[]).await?;
        for f in protect {
            let p = root.join(f);
            if p.exists() {
                git(
                    root,
                    &[
                        "-c",
                        "core.autocrlf=false",
                        "-c",
                        "core.safecrlf=false",
                        "add",
                        "-f",
                        "--",
                        f,
                    ],
                    &env,
                )
                .await?;
            }
            // Store the exact bytes: `git add` runs clean filters (line endings from
            // .gitattributes), and restore writes blobs back verbatim.
            if let Ok(m) = std::fs::symlink_metadata(&p) {
                if m.is_file() {
                    let sha =
                        git(root, &["hash-object", "-w", "--no-filters", "--", f], &[]).await?;
                    #[cfg(unix)]
                    let exec =
                        std::os::unix::fs::PermissionsExt::mode(&m.permissions()) & 0o111 != 0;
                    #[cfg(not(unix))]
                    let exec = false;
                    let mode = if exec { "100755" } else { "100644" };
                    git(
                        root,
                        &[
                            "update-index",
                            "--add",
                            "--cacheinfo",
                            &format!("{mode},{sha},{prefix}{f}"),
                        ],
                        &env,
                    )
                    .await?;
                }
            }
            if !f.contains('\n') {
                trailers.push(format!("{PROTECTED}{f}"));
            }
        }
        if !trailers.is_empty() {
            message = format!("{message}\n\n{}", trailers.join("\n"));
        }
        let tree = git(root, &["write-tree"], &env).await?;
        let parent = git(root, &["rev-parse", "--verify", "-q", "HEAD"], &[])
            .await
            .ok();
        let mut args = vec!["commit-tree", tree.as_str(), "-m", message.as_str()];
        if let Some(p) = parent.as_deref() {
            args.extend(["-p", p]);
        }
        let ident = [
            ("GIT_AUTHOR_NAME", "veeria"),
            ("GIT_AUTHOR_EMAIL", "checkpoints@veeria.local"),
            ("GIT_COMMITTER_NAME", "veeria"),
            ("GIT_COMMITTER_EMAIL", "checkpoints@veeria.local"),
        ];
        let commit = git(root, &args, &ident).await?;
        git(
            root,
            &[
                "update-ref",
                &format!("refs/veeria/checkpoints/{name}"),
                &commit,
            ],
            &[],
        )
        .await?;
        Ok::<String, anyhow::Error>(commit)
    }
    .await;
    let _ = std::fs::remove_file(&tmp);
    result
}

/// What a checkpoint knows about one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    /// The file's exact bytes.
    Present(Vec<u8>),
    /// The file did not exist when the checkpoint was taken (it was named as
    /// protected, so its absence was recorded).
    Absent,
    /// Missing from the checkpoint and not ignored today. Most likely absent then
    /// too, but an ignore rule removed since would look the same.
    Unrecorded,
    /// The checkpoint skipped it (.gitignore), so its old state is unknown.
    Excluded,
    /// Git could not read it: the operation must stop.
    Unreadable(String),
}

/// Looks one project-relative file up in a checkpoint. `./` makes Git resolve
/// the path from the project folder, not the repository root.
pub async fn entry_at(root: &Path, commit: &str, file: &str) -> Entry {
    let spec = format!("{commit}:./{file}");
    let commit_ok = git_raw(root, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).await;
    match commit_ok {
        Ok((true, _, _)) => {}
        Ok((false, _, err)) => {
            return Entry::Unreadable(format!("checkpoint {commit} is missing: {err}"))
        }
        Err(e) => return Entry::Unreadable(e.to_string()),
    }
    match git_raw(root, &["ls-tree", "-z", commit, "--", file]).await {
        Ok((true, out, _)) if out.is_empty() => {}
        Ok((true, out, _)) => {
            if !out.starts_with(b"100") && !out.starts_with(b"120") {
                return Entry::Unreadable(format!("{file} is not a file in the checkpoint"));
            }
            return match git_raw(root, &["cat-file", "blob", &spec]).await {
                Ok((true, bytes, _)) => Entry::Present(bytes),
                Ok((false, _, err)) => Entry::Unreadable(format!("{file}: {err}")),
                Err(e) => Entry::Unreadable(format!("{file}: {e}")),
            };
        }
        Ok((false, _, err)) => return Entry::Unreadable(format!("{file}: {err}")),
        Err(e) => return Entry::Unreadable(format!("{file}: {e}")),
    }
    // Missing from the tree: absent, unless .gitignore kept it out.
    match git_raw(root, &["log", "-1", "--format=%B", commit]).await {
        Ok((true, msg, _)) => {
            let msg = String::from_utf8_lossy(&msg);
            if msg.lines().any(|l| l.strip_prefix(PROTECTED) == Some(file)) {
                return Entry::Absent;
            }
        }
        Ok((false, _, err)) => return Entry::Unreadable(format!("{file}: {err}")),
        Err(e) => return Entry::Unreadable(format!("{file}: {e}")),
    }
    match git_raw(root, &["check-ignore", "-q", "--no-index", "--", file]).await {
        Ok((true, _, _)) => Entry::Excluded,
        Ok((false, _, err)) if err.is_empty() => Entry::Unrecorded,
        Ok((false, _, err)) => Entry::Unreadable(format!("{file}: {err}")),
        Err(e) => Entry::Unreadable(format!("{file}: {e}")),
    }
}

/// One validated restore: what each file becomes.
#[derive(Debug, Clone, Default)]
pub struct RestorePlan {
    /// (file, bytes to write, or None to delete it).
    pub ops: Vec<(String, Option<Vec<u8>>)>,
}

/// Works out a restore without touching the disk. For each file, `sources` are
/// checkpoints in order of preference: the first that captured the file wins.
/// Fails, naming every file, when any file cannot be restored safely: nothing
/// may be written until every operation is known to be safe.
pub async fn prepare_restore(root: &Path, files: &[(String, Vec<String>)]) -> Result<RestorePlan> {
    let mut plan = RestorePlan::default();
    let mut problems = vec![];
    for (f, sources) in files {
        let mut found = None;
        let mut excluded = false;
        let mut unrecorded = false;
        for c in sources {
            match entry_at(root, c, f).await {
                Entry::Excluded => excluded = true,
                // Not proof of absence: a later checkpoint that recorded it wins.
                Entry::Unrecorded => unrecorded = true,
                e => {
                    found = Some(e);
                    break;
                }
            }
        }
        match found {
            Some(Entry::Present(b)) => plan.ops.push((f.clone(), Some(b))),
            Some(Entry::Absent) => plan.ops.push((f.clone(), None)),
            None if unrecorded => plan.ops.push((f.clone(), None)),
            Some(Entry::Unreadable(why)) => {
                problems.push(format!("{f} could not be read from the checkpoint ({why})"))
            }
            Some(Entry::Excluded) | Some(Entry::Unrecorded) | None => {
                // Never delete what we cannot prove was absent.
                if excluded && root.join(f).exists() {
                    problems.push(format!(
                        "{f} is ignored by .gitignore and the checkpoint did not keep it"
                    ));
                }
            }
        }
    }
    if !problems.is_empty() {
        bail!(
            "veeria stopped before changing any file: {}.",
            problems.join("; ")
        );
    }
    Ok(plan)
}

/// Writes a prepared restore. Each file is replaced atomically.
pub fn apply_restore(root: &Path, plan: &RestorePlan) -> Result<()> {
    for (f, bytes) in &plan.ops {
        let p = root.join(f);
        match bytes {
            Some(b) => {
                if let Some(d) = p.parent() {
                    std::fs::create_dir_all(d)
                        .with_context(|| format!("creating folder for {f}"))?;
                }
                let tmp = p.with_file_name(format!(
                    ".{}.{}.veeria-restore",
                    p.file_name()
                        .map(|n| n.to_string_lossy())
                        .unwrap_or_default(),
                    crate::opencode::random_token()
                ));
                let write = || -> std::io::Result<()> {
                    use std::io::Write;
                    let mut out = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&tmp)?;
                    out.write_all(b)?;
                    out.sync_all()?;
                    // Keep the replaced file's permissions (an executable stays executable).
                    if let Ok(m) = std::fs::metadata(&p) {
                        std::fs::set_permissions(&tmp, m.permissions())?;
                    }
                    std::fs::rename(&tmp, &p)
                };
                if let Err(e) = write() {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(e).with_context(|| format!("restoring {f}"));
                }
            }
            None => match std::fs::remove_file(&p) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e).with_context(|| format!("deleting {f}")),
            },
        }
    }
    Ok(())
}

/// Restores the given files to their content in one checkpoint (deleting files
/// it proves were absent). Validates every file first. Other files are left alone.
pub async fn restore_files(root: &Path, commit: &str, files: &[String]) -> Result<()> {
    let spec: Vec<(String, Vec<String>)> = files
        .iter()
        .map(|f| (f.clone(), vec![commit.to_string()]))
        .collect();
    let plan = prepare_restore(root, &spec).await?;
    apply_restore(root, &plan)
}

/// A file's bytes on disk, None when it does not exist. Fails for anything that
/// is not a plain file (a folder, an unreadable path).
pub fn disk_state(root: &Path, file: &str) -> std::io::Result<Option<Vec<u8>>> {
    let p = root.join(file);
    match std::fs::symlink_metadata(&p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
        Ok(m) if m.is_file() => std::fs::read(&p).map(Some),
        Ok(_) => Err(std::io::Error::other("not a plain file")),
    }
}

/// Files whose disk content differs from a snapshot (edited after it). With no
/// snapshot, every file counts as changed.
pub async fn changed_since(
    root: &Path,
    snapshot: Option<&str>,
    files: &[String],
) -> Result<Vec<String>> {
    let Some(snap) = snapshot else {
        return Ok(files.to_vec());
    };
    let mut changed = vec![];
    for f in files {
        let Ok(now) = disk_state(root, f) else {
            // A folder or unreadable path now: newer work, which can only be kept.
            changed.push(f.clone());
            continue;
        };
        let same = match (entry_at(root, snap, f).await, &now) {
            (Entry::Present(b), Some(n)) => &b == n,
            (Entry::Absent | Entry::Unrecorded, None) => true,
            (Entry::Unreadable(why), _) => bail!("could not read {f} from the snapshot ({why})"),
            _ => false,
        };
        if !same {
            changed.push(f.clone());
        }
    }
    Ok(changed)
}

/// A file's text in a checkpoint; None when the checkpoint does not have it.
pub async fn file_at(root: &Path, commit: &str, file: &str) -> Option<String> {
    match entry_at(root, commit, file).await {
        Entry::Present(b) => Some(String::from_utf8_lossy(&b).to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn snapshot_and_restore() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        ensure_repo(root).await.unwrap();
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        let c1 = snapshot(root, "before-s1", "before step 1", &[])
            .await
            .unwrap();
        std::fs::write(root.join("a.txt"), "two\n").unwrap();
        std::fs::write(root.join("b.txt"), "new\n").unwrap();
        snapshot(root, "s1", "step 1", &[]).await.unwrap();
        restore_files(root, &c1, &["a.txt".into(), "b.txt".into()])
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("a.txt")).unwrap(),
            "one\n"
        );
        assert!(!root.join("b.txt").exists());
        // The person's index is untouched (nothing staged).
        let staged = git(root, &["diff", "--cached", "--name-only"], &[])
            .await
            .unwrap();
        assert_eq!(staged, "");
    }

    /// With `core.autocrlf` on (Git for Windows' default), a rewind keeps CRLF files CRLF.
    #[tokio::test]
    async fn restore_keeps_crlf_with_autocrlf() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        ensure_repo(root).await.unwrap();
        git(root, &["config", "core.autocrlf", "true"], &[])
            .await
            .unwrap();
        std::fs::write(root.join("a.js"), "one\r\ntwo\r\n").unwrap();
        let c1 = snapshot(root, "before-s1", "before step 1", &[])
            .await
            .unwrap();
        std::fs::write(root.join("a.js"), "changed\r\n").unwrap();
        snapshot(root, "s1", "step 1", &[]).await.unwrap();
        restore_files(root, &c1, &["a.js".into()]).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("a.js")).unwrap(),
            "one\r\ntwo\r\n"
        );
    }

    async fn sh(dir: &Path, args: &[&str]) {
        git(dir, args, &[]).await.unwrap();
    }

    /// Audit #1: the project is packages/web inside a monorepo.
    #[tokio::test]
    async fn nested_project_restores_exact_bytes() {
        let d = tempfile::tempdir().unwrap();
        let repo = d.path();
        sh(repo, &["init", "-q"]).await;
        let root = repo.join("packages/web");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(repo.join("top.txt"), "outside\n").unwrap();
        let original = b"export const a = 1;\r\n\xff raw\n".to_vec();
        std::fs::write(root.join("src/a.ts"), &original).unwrap();
        assert!(!ensure_repo(&root).await.unwrap(), "uses the parent repo");
        let c1 = snapshot(&root, "before-s1", "before", &["src/a.ts".into()])
            .await
            .unwrap();
        assert_eq!(
            entry_at(&root, &c1, "src/a.ts").await,
            Entry::Present(original.clone())
        );
        std::fs::write(root.join("src/a.ts"), "changed\n").unwrap();
        std::fs::write(root.join("src/new.ts"), "new\n").unwrap();
        restore_files(&root, &c1, &["src/a.ts".into(), "src/new.ts".into()])
            .await
            .unwrap();
        assert_eq!(std::fs::read(root.join("src/a.ts")).unwrap(), original);
        assert!(
            !root.join("src/new.ts").exists(),
            "newly created file is removed"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("top.txt")).unwrap(),
            "outside\n"
        );
    }

    /// Audit #2: an ignored file is never deleted. Protected, it is restored.
    #[tokio::test]
    async fn ignored_files_are_protected_or_refused() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        ensure_repo(root).await.unwrap();
        std::fs::write(root.join(".gitignore"), "*.env\n").unwrap();
        std::fs::write(root.join("a.env"), "SECRET=1\n").unwrap();
        std::fs::write(root.join("b.env"), "OTHER=1\n").unwrap();
        // Not protected: the checkpoint cannot vouch for it, so restore refuses
        // and writes nothing, not even the files it could restore.
        std::fs::write(root.join("x.txt"), "x1\n").unwrap();
        let c1 = snapshot(root, "c1", "before", &["a.env".into()])
            .await
            .unwrap();
        assert_eq!(entry_at(root, &c1, "b.env").await, Entry::Excluded);
        std::fs::write(root.join("x.txt"), "x2\n").unwrap();
        std::fs::write(root.join("a.env"), "SECRET=2\n").unwrap();
        let err = restore_files(root, &c1, &["x.txt".into(), "b.env".into()])
            .await
            .unwrap_err();
        assert!(err.to_string().contains("b.env"), "{err}");
        assert_eq!(std::fs::read_to_string(root.join("x.txt")).unwrap(), "x2\n");
        assert_eq!(
            std::fs::read_to_string(root.join("b.env")).unwrap(),
            "OTHER=1\n"
        );
        // Protected: captured despite .gitignore, and restored.
        restore_files(root, &c1, &["a.env".into(), "x.txt".into()])
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("a.env")).unwrap(),
            "SECRET=1\n"
        );
        // A protected file that did not exist yet is really absent: removed.
        let c2 = snapshot(root, "c2", "before", &["c.env".into()])
            .await
            .unwrap();
        std::fs::write(root.join("c.env"), "made by the step\n").unwrap();
        restore_files(root, &c2, &["c.env".into()]).await.unwrap();
        assert!(!root.join("c.env").exists());
    }

    /// Audit #14: rewind, then edit; undo must see the edit and not overwrite it blindly.
    #[tokio::test]
    async fn edits_after_a_rewind_are_detected() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        ensure_repo(root).await.unwrap();
        std::fs::write(root.join("a.txt"), "original\n").unwrap();
        let before = snapshot(
            root,
            "before",
            "before step",
            &["a.txt".into(), "b.txt".into()],
        )
        .await
        .unwrap();
        std::fs::write(root.join("a.txt"), "step\n").unwrap();
        std::fs::write(root.join("b.txt"), "created by step\n").unwrap();
        let files: Vec<String> = vec!["a.txt".into(), "b.txt".into()];
        // Rewind: keep the current state for undo, restore, note what it left.
        let pre = snapshot(root, "pre", "before rewind", &files)
            .await
            .unwrap();
        restore_files(root, &before, &files).await.unwrap();
        assert!(!root.join("b.txt").exists());
        let after = snapshot(root, "post", "after rewind", &files)
            .await
            .unwrap();
        assert!(changed_since(root, Some(&after), &files)
            .await
            .unwrap()
            .is_empty());
        // Edited since: a.txt changed, b.txt recreated by hand.
        std::fs::write(root.join("a.txt"), "newer work\n").unwrap();
        assert_eq!(
            changed_since(root, Some(&after), &files).await.unwrap(),
            vec!["a.txt"]
        );
        std::fs::write(root.join("b.txt"), "mine\n").unwrap();
        assert_eq!(
            changed_since(root, Some(&after), &files).await.unwrap(),
            files
        );
        // Undo restores the pre-rewind bytes, including the step's new file.
        restore_files(root, &pre, &files).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("a.txt")).unwrap(),
            "step\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("b.txt")).unwrap(),
            "created by step\n"
        );
        // Without a snapshot of what the rewind left, everything counts as changed.
        assert_eq!(changed_since(root, None, &files).await.unwrap(), files);
    }

    /// Review follow-ups: exact bytes despite .gitattributes, permissions kept,
    /// and absence never inferred from today's ignore rules when a later
    /// checkpoint recorded the file.
    #[tokio::test]
    async fn exact_bytes_modes_and_unrecorded_absence() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        ensure_repo(root).await.unwrap();
        std::fs::write(root.join(".gitattributes"), "*.env text eol=lf\n").unwrap();
        std::fs::write(root.join(".gitignore"), "*.env\n").unwrap();
        std::fs::write(root.join("b.env"), b"a\r\nb\r\n").unwrap();
        let c1 = snapshot(root, "c1", "before", &["b.env".into()])
            .await
            .unwrap();
        std::fs::write(root.join("b.env"), "changed\n").unwrap();
        restore_files(root, &c1, &["b.env".into()]).await.unwrap();
        assert_eq!(std::fs::read(root.join("b.env")).unwrap(), b"a\r\nb\r\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(root.join("run.sh"), "echo 1\n").unwrap();
            std::fs::set_permissions(root.join("run.sh"), std::fs::Permissions::from_mode(0o755))
                .unwrap();
            let c = snapshot(root, "c2", "before", &["run.sh".into()])
                .await
                .unwrap();
            std::fs::write(root.join("run.sh"), "echo 2\n").unwrap();
            restore_files(root, &c, &["run.sh".into()]).await.unwrap();
            let m = std::fs::metadata(root.join("run.sh"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(m & 0o111, 0o111, "still executable");
        }
        // x.env is ignored and not captured by `first`; the ignore rule is then
        // removed. A later checkpoint that recorded it decides, not today's rules.
        std::fs::write(root.join("x.env"), "kept\n").unwrap();
        let first = snapshot(root, "f", "before step 1", &[]).await.unwrap();
        let later = snapshot(root, "l", "before step 2", &["x.env".into()])
            .await
            .unwrap();
        std::fs::write(root.join(".gitignore"), "").unwrap();
        std::fs::write(root.join("x.env"), "step 2 wrote this\n").unwrap();
        assert_eq!(entry_at(root, &first, "x.env").await, Entry::Unrecorded);
        let plan = prepare_restore(root, &[("x.env".into(), vec![first.clone(), later])])
            .await
            .unwrap();
        apply_restore(root, &plan).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("x.env")).unwrap(),
            "kept\n"
        );
        // A stray staging-like file is left alone.
        std::fs::write(root.join(".a.txt.veeria-restore"), "unrelated\n").unwrap();
        std::fs::write(root.join("a.txt"), "1\n").unwrap();
        let c = snapshot(root, "c3", "before", &["a.txt".into()])
            .await
            .unwrap();
        std::fs::write(root.join("a.txt"), "2\n").unwrap();
        restore_files(root, &c, &["a.txt".into()]).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join(".a.txt.veeria-restore")).unwrap(),
            "unrelated\n"
        );
    }

    /// Audit #2: a Git read failure stops the restore before anything is written.
    #[tokio::test]
    async fn git_read_failure_changes_nothing() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        ensure_repo(root).await.unwrap();
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        std::fs::write(root.join("b.txt"), "bee\n").unwrap();
        let c1 = snapshot(root, "c1", "before", &[]).await.unwrap();
        std::fs::write(root.join("a.txt"), "two\n").unwrap();
        std::fs::write(root.join("b.txt"), "bee2\n").unwrap();
        // Remove b.txt's blob from the object store.
        let blob = git(root, &["rev-parse", &format!("{c1}:b.txt")], &[])
            .await
            .unwrap();
        let obj = root.join(".git/objects").join(&blob[..2]).join(&blob[2..]);
        std::fs::remove_file(&obj).unwrap();
        assert!(matches!(
            entry_at(root, &c1, "b.txt").await,
            Entry::Unreadable(_)
        ));
        let err = restore_files(root, &c1, &["a.txt".into(), "b.txt".into()])
            .await
            .unwrap_err();
        assert!(
            err.to_string().contains("stopped before changing any file"),
            "{err}"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("a.txt")).unwrap(),
            "two\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("b.txt")).unwrap(),
            "bee2\n"
        );
        // A missing checkpoint is unreadable too, never "absent".
        let gone = "0123456789012345678901234567890123456789";
        assert!(matches!(
            entry_at(root, gone, "a.txt").await,
            Entry::Unreadable(_)
        ));
        assert!(restore_files(root, gone, &["a.txt".into()]).await.is_err());
        assert!(root.join("a.txt").exists());
    }

    #[tokio::test]
    async fn undefined_python_names_fail() {
        let d = tempfile::tempdir().unwrap();
        let ok = "import os\nX = 1\n\ndef f(a, *rest):\n    try:\n        return [y for y in rest if y > X] + [os.sep, a, len(rest)]\n    except ValueError as e:\n        return str(e)\n";
        let r = names("s", d.path(), "m.py", ok)
            .await
            .expect("python3 is installed");
        assert!(r.passed, "{:?}", r.detail);
        let bad = "def total(items):\n    return sum(items) * (1 + TAX_RATE)\n";
        let r = names("s", d.path(), "m.py", bad).await.unwrap();
        assert!(!r.passed);
        assert!(r
            .detail
            .unwrap()
            .contains("m.py:2: `TAX_RATE` is not defined"));
        // A star import turns it off rather than guessing.
        let r = names("s", d.path(), "m.py", "from x import *\nprint(Y)\n")
            .await
            .unwrap();
        assert!(r.passed);
        // No checker for other languages here.
        assert!(names("s", d.path(), "m.go", "package m").await.is_none());
    }

    #[tokio::test]
    async fn command_check() {
        let d = tempfile::tempdir().unwrap();
        let ok = command("s", d.path(), "echo fine", Duration::from_secs(10)).await;
        assert!(ok.passed);
        let bad = command(
            "s",
            d.path(),
            if cfg!(windows) {
                "echo broken 1>&2& exit 3"
            } else {
                "echo broken >&2; exit 3"
            },
            Duration::from_secs(10),
        )
        .await;
        assert!(!bad.passed);
        assert!(bad.detail.unwrap().contains("broken"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn command_timeout_stops_what_the_shell_started() {
        let d = tempfile::tempdir().unwrap();
        let r = command(
            "s",
            d.path(),
            "sleep 30 & echo $! > pid; wait",
            Duration::from_millis(500),
        )
        .await;
        assert!(!r.passed && r.detail.unwrap().contains("timed out"));
        let pid = std::fs::read_to_string(d.path().join("pid")).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        // Gone, or a zombie waiting for a reaper: either way no longer running.
        let stat = std::fs::read_to_string(format!("/proc/{}/stat", pid.trim()));
        if let Ok(stat) = stat {
            let state = stat.rsplit(')').next().unwrap().split_whitespace().next();
            assert_eq!(state, Some("Z"), "sleep still running: {stat}");
        }
    }

    /// Output that arrives just after the shell exits must not restart the wait for the
    /// background process that still holds the pipe.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_background_process_is_not_waited_for() {
        let d = tempfile::tempdir().unwrap();
        let (chunks, _ignored) = tokio::sync::mpsc::unbounded_channel();
        let (_keep_open, stop) = tokio::sync::oneshot::channel();
        let limit = Duration::from_secs(60);
        let f = crate::commands::run_for("sleep 20 & echo ok", d.path(), limit, chunks, stop)
            .await
            .unwrap();
        assert!(
            !f.timed_out && f.ms < 10_000,
            "waited for sleep: {} ms",
            f.ms
        );
        crate::commands::signal_group(f.pid.unwrap(), libc::SIGKILL);
    }

    /// A passing check that leaves a process in the background holding its
    /// output used to wait for that process and report a timeout.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_background_process_does_not_time_out_a_passing_check() {
        let d = tempfile::tempdir().unwrap();
        let r = command(
            "s",
            d.path(),
            "sleep 30 & echo $! > pid; echo tests passed",
            Duration::from_secs(10),
        )
        .await;
        assert!(r.passed, "{:?}", r.detail);
        assert!(r.detail.unwrap().contains("tests passed"));
        let pid = std::fs::read_to_string(d.path().join("pid")).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let alive = std::process::Command::new("kill")
            .args(["-0", pid.trim()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success();
        if alive {
            // A zombie still answers kill -0 until it is reaped; it must not run.
            let ps = std::process::Command::new("ps")
                .args(["-o", "stat=", "-p", pid.trim()])
                .output()
                .unwrap();
            let state = String::from_utf8_lossy(&ps.stdout);
            assert!(
                state.trim().starts_with('Z'),
                "sleep still running: {state}"
            );
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn check_output_is_bounded() {
        let d = tempfile::tempdir().unwrap();
        let r = command(
            "s",
            d.path(),
            "i=0; while [ $i -lt 100 ]; do echo line $i; i=$((i+1)); done; head -c 100000 /dev/zero | tr '\\0' x; echo",
            Duration::from_secs(10),
        )
        .await;
        let detail = r.detail.unwrap();
        assert_eq!(detail.lines().count(), CHECK_LINES);
        assert!(detail.contains("characters cut"), "{}", &detail[..200]);
        assert!(
            detail.len() < CHECK_LINES * (CHECK_LINE_CHARS + 64),
            "{}",
            detail.len()
        );
        assert!(detail.starts_with("line 61"), "{}", &detail[..40]);
    }

    fn diag(line: u32, msg: &str, code: &str, sev: Severity) -> LspDiagnostic {
        serde_json::from_value(serde_json::json!({
            "start": {"line": line, "col": 1}, "end": {"line": line, "col": 2},
            "severity": sev, "message": msg, "code": code
        }))
        .unwrap()
    }

    #[test]
    fn types_counts_only_errors_the_step_added() {
        let base = vec![
            diag(3, "old problem", "E1", Severity::Error),
            diag(9, "a warning", "W1", Severity::Warning),
        ];
        // The old error moved to line 5; one new error; a new warning doesn't count.
        let now = vec![
            diag(5, "old problem", "E1", Severity::Error),
            diag(7, "`x` is not a number", "E2", Severity::Error),
            diag(8, "unused", "W2", Severity::Warning),
        ];
        let r = types("s", "a.ts", "tsc", &base, &now);
        assert!(!r.passed);
        assert_eq!(r.detail.unwrap(), "a.ts:7: `x` is not a number (from tsc)");
        assert!(types("s", "a.ts", "tsc", &base, &base[..1]).passed);
        // The same error twice where there was one before: one is new.
        let twice = vec![
            base[0].clone(),
            diag(6, "old problem", "E1", Severity::Error),
        ];
        assert!(!types("s", "a.ts", "tsc", &base, &twice).passed);
    }
}
