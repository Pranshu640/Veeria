//! Checks after each step, and git checkpoints under hidden refs.

use crate::graph;
use anyhow::{bail, Context, Result};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;
use veeria_protocol::{CheckResult, LspDiagnostic, Severity};

/// Syntax check with tree-sitter (first-class languages only).
pub fn syntax(step_id: &str, file: &str, text: &str) -> Option<CheckResult> {
    let fs = graph::parse(file, text)?;
    let lang = graph::lang::Lang::from_path(file)?;
    if !lang.is_first_class() {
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
    let mut child = Command::new(py)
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
    let run = Command::new(&tsc)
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

/// Runs the project's check command (tests or linter), with a timeout.
pub async fn command(step_id: &str, root: &Path, cmd: &str, timeout: Duration) -> CheckResult {
    let shell = if cfg!(windows) {
        ("cmd", "/C")
    } else {
        ("sh", "-c")
    };
    let run = Command::new(shell.0)
        .arg(shell.1)
        .arg(cmd)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output();
    let (passed, detail) = match tokio::time::timeout(timeout, run).await {
        Err(_) => (
            false,
            format!("`{cmd}` timed out after {} s", timeout.as_secs()),
        ),
        Ok(Err(e)) => (false, format!("could not run `{cmd}`: {e}")),
        Ok(Ok(o)) => {
            let mut out = String::from_utf8_lossy(&o.stdout).to_string();
            out.push_str(&String::from_utf8_lossy(&o.stderr));
            let tail: String = out
                .lines()
                .rev()
                .take(40)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            (o.status.success(), tail)
        }
    };
    CheckResult {
        step_id: step_id.into(),
        name: cmd.into(),
        passed,
        detail: Some(detail).filter(|d| !d.is_empty()),
    }
}

async fn git(root: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<String> {
    let mut c = Command::new("git");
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

/// Snapshots the whole working tree (tracked and untracked, honouring .gitignore)
/// into a commit under refs/veeria/checkpoints/<name>, without touching the
/// person's index, branch or stash. Returns the commit id.
pub async fn snapshot(root: &Path, name: &str, message: &str) -> Result<String> {
    let tmp =
        std::env::temp_dir().join(format!("veeria-index-{}", crate::opencode::random_token()));
    let idx = tmp.to_string_lossy().to_string();
    let env = [("GIT_INDEX_FILE", idx.as_str())];
    let result = async {
        git(root, &["add", "-A", "."], &env).await?;
        let tree = git(root, &["write-tree"], &env).await?;
        let parent = git(root, &["rev-parse", "--verify", "-q", "HEAD"], &[])
            .await
            .ok();
        let mut args = vec!["commit-tree", tree.as_str(), "-m", message];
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

/// Restores the given files to their content in a checkpoint (deleting files the
/// checkpoint does not have). Other files are left alone.
pub async fn restore_files(root: &Path, commit: &str, files: &[String]) -> Result<()> {
    for f in files {
        match git(root, &["cat-file", "-e", &format!("{commit}:{f}")], &[]).await {
            Ok(_) => {
                // Raw bytes, not the trimmed helper output.
                let o = Command::new("git")
                    .args(["cat-file", "blob", &format!("{commit}:{f}")])
                    .current_dir(root)
                    .output()
                    .await?;
                let p = root.join(f);
                if let Some(d) = p.parent() {
                    std::fs::create_dir_all(d)?;
                }
                std::fs::write(p, o.stdout)?;
            }
            Err(_) => {
                let _ = std::fs::remove_file(root.join(f));
            }
        }
    }
    Ok(())
}

/// A file's text in a checkpoint; None when the checkpoint does not have it.
pub async fn file_at(root: &Path, commit: &str, file: &str) -> Option<String> {
    let o = Command::new("git")
        .args(["cat-file", "blob", &format!("{commit}:{file}")])
        .current_dir(root)
        .output()
        .await
        .ok()?;
    o.status
        .success()
        .then(|| String::from_utf8_lossy(&o.stdout).to_string())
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
        let c1 = snapshot(root, "before-s1", "before step 1").await.unwrap();
        std::fs::write(root.join("a.txt"), "two\n").unwrap();
        std::fs::write(root.join("b.txt"), "new\n").unwrap();
        snapshot(root, "s1", "step 1").await.unwrap();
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
            "echo broken >&2; exit 3",
            Duration::from_secs(10),
        )
        .await;
        assert!(!bad.passed);
        assert!(bad.detail.unwrap().contains("broken"));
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
