//! Source control for the open project: status, the HEAD version of a file, stage, unstage,
//! discard, commit, recent history, branches and sync with the remote, by running the user's
//! git in the project folder.

use serde::Serialize;
use std::process::Command;

/// `Command::new(program)` through the engine's builder: no console window on Windows (each
/// git call would otherwise flash one) and no AppImage environment on Linux.
pub(crate) fn command(program: &str) -> Command {
    veeria_engine::proc::std_command(program)
}

pub(crate) fn git(cwd: &str, args: &[&str]) -> Result<String, String> {
    let out = command("git")
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("git is not available: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        // Drop git's "hint:" lines: advice for the command line, noise in a panel.
        let err = String::from_utf8_lossy(&out.stderr)
            .lines()
            .filter(|l| !l.starts_with("hint:"))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string();
        Err(if err.is_empty() {
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        } else {
            err
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    path: String,
    /// Staged state letter (M, A, D, R, ? ...) or ' '.
    index: String,
    /// Working tree state letter or ' '.
    worktree: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    branch: String,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    /// Configured remotes, so the UI knows whether it can publish a branch.
    remotes: Vec<String>,
    files: Vec<GitFile>,
}

#[tauri::command]
pub async fn git_status(cwd: String) -> Result<GitStatus, String> {
    let raw = git(
        &cwd,
        &[
            "status",
            "--porcelain=v1",
            "-b",
            "-z",
            "--untracked-files=all",
        ],
    )?;
    let mut parts = raw.split('\0').filter(|s| !s.is_empty()).peekable();
    let mut st = GitStatus {
        branch: String::new(),
        upstream: None,
        ahead: 0,
        behind: 0,
        remotes: git(&cwd, &["remote"])
            .unwrap_or_default()
            .lines()
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .map(String::from)
            .collect(),
        files: vec![],
    };
    if let Some(head) = parts
        .peek()
        .filter(|h| h.starts_with("## "))
        .map(|h| h[3..].to_string())
    {
        parts.next();
        // "main...origin/main [ahead 1, behind 2]" or "No commits yet on main"
        let (names, counts) = head
            .split_once(" [")
            .map(|(a, b)| (a.to_string(), b.trim_end_matches(']').to_string()))
            .unwrap_or((head.clone(), String::new()));
        let names = names.trim_start_matches("No commits yet on ").to_string();
        if names != "HEAD (no branch)" {
            match names.split_once("...") {
                Some((b, u)) => {
                    st.branch = b.into();
                    st.upstream = Some(u.into());
                }
                None => st.branch = names,
            }
        }
        for c in counts.split(", ") {
            if let Some(n) = c.strip_prefix("ahead ") {
                st.ahead = n.parse().unwrap_or(0);
            }
            if let Some(n) = c.strip_prefix("behind ") {
                st.behind = n.parse().unwrap_or(0);
            }
        }
    }
    while let Some(entry) = parts.next() {
        if entry.len() < 4 {
            continue;
        }
        let (x, y, path) = (&entry[0..1], &entry[1..2], entry[3..].to_string());
        let from = if x == "R" || x == "C" {
            parts.next().map(String::from)
        } else {
            None
        };
        st.files.push(GitFile {
            path,
            index: x.into(),
            worktree: y.into(),
            from,
        });
    }
    Ok(st)
}

/// The file as committed in HEAD; empty when it is new.
#[tauri::command]
pub async fn git_head_text(cwd: String, path: String) -> Result<String, String> {
    Ok(git(&cwd, &["show", &format!("HEAD:{path}")]).unwrap_or_default())
}

#[tauri::command]
pub async fn git_stage(cwd: String, paths: Vec<String>) -> Result<(), String> {
    let mut args = vec!["add", "-A", "--"];
    args.extend(paths.iter().map(String::as_str));
    git(&cwd, &args).map(|_| ())
}

#[tauri::command]
pub async fn git_unstage(cwd: String, paths: Vec<String>) -> Result<(), String> {
    let mut args = vec!["reset", "-q", "HEAD", "--"];
    args.extend(paths.iter().map(String::as_str));
    // A repository with no commits has no HEAD to reset to.
    git(&cwd, &args)
        .or_else(|_| {
            let mut a = vec!["rm", "--cached", "-q", "-r", "--"];
            a.extend(paths.iter().map(String::as_str));
            git(&cwd, &a)
        })
        .map(|_| ())
}

#[tauri::command]
pub async fn git_commit(cwd: String, message: String, all: bool) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Write a commit message first.".into());
    }
    if all {
        git(&cwd, &["add", "-A"])?;
    }
    git(&cwd, &["commit", "-q", "-m", &message])?;
    git(&cwd, &["rev-parse", "--short", "HEAD"]).map(|s| s.trim().to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    hash: String,
    subject: String,
    author: String,
    /// Unix seconds.
    at: i64,
}

#[tauri::command]
pub async fn git_log(cwd: String, limit: u32) -> Result<Vec<GitCommit>, String> {
    let raw = match git(
        &cwd,
        &[
            "log",
            &format!("-n{}", limit.clamp(1, 500)),
            "--format=%h%x1f%s%x1f%an%x1f%at%x1e",
        ],
    ) {
        Ok(r) => r,
        Err(e) if e.contains("does not have any commits") => return Ok(vec![]),
        Err(e) => return Err(e),
    };
    Ok(raw
        .split('\x1e')
        .filter_map(|rec| {
            let f: Vec<&str> = rec.trim().split('\x1f').collect();
            (f.len() == 4).then(|| GitCommit {
                hash: f[0].into(),
                subject: f[1].into(),
                author: f[2].into(),
                at: f[3].parse().unwrap_or(0),
            })
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    name: String,
    current: bool,
}

#[tauri::command]
pub async fn git_branches(cwd: String) -> Result<Vec<GitBranch>, String> {
    let raw = git(
        &cwd,
        &[
            "for-each-ref",
            "refs/heads",
            "--format=%(HEAD)%(refname:short)",
        ],
    )?;
    Ok(raw
        .lines()
        .filter(|l| !l.is_empty())
        .map(|l| GitBranch {
            current: l.starts_with('*'),
            name: l[1..].trim().to_string(),
        })
        .collect())
}

/// Switches branch; with create, makes it from the current commit first. Git refuses when
/// uncommitted changes would be overwritten, and that message is returned as is.
#[tauri::command]
pub async fn git_checkout(cwd: String, name: String, create: bool) -> Result<(), String> {
    if create {
        git(&cwd, &["switch", "-c", &name]).map(|_| ())
    } else {
        git(&cwd, &["switch", &name]).map(|_| ())
    }
}

/// Throws away unstaged changes: tracked files go back to their staged (or committed) text,
/// untracked files are deleted. Staged changes are kept. Paths are literal (a file named `*.txt`
/// is only that file), and a submodule is refused rather than silently left as it was.
#[tauri::command]
pub async fn git_discard(cwd: String, paths: Vec<String>) -> Result<(), String> {
    discard(&cwd, &paths)
}

fn discard(cwd: &str, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    // Every command below takes the paths as file names, never as pathspec patterns.
    let lit = |args: &[&str]| {
        let mut all = vec!["--literal-pathspecs"];
        all.extend_from_slice(args);
        git(cwd, &all)
    };
    let mut ls = vec!["ls-files", "--others", "--exclude-standard", "-z", "--"];
    ls.extend(paths.iter().map(String::as_str));
    let untracked: Vec<String> = lit(&ls)?
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    let tracked: Vec<&str> = paths
        .iter()
        .map(String::as_str)
        .filter(|p| {
            !untracked
                .iter()
                .any(|u| u == p || u.starts_with(&format!("{p}/")))
        })
        .collect();
    if !tracked.is_empty() {
        // A submodule's own changes live in its repository; checkout would report success
        // and change nothing.
        let mut stage = vec!["ls-files", "-s", "-z", "--"];
        stage.extend(tracked.iter().copied());
        let subs: Vec<String> = lit(&stage)?
            .split('\0')
            .filter(|l| l.starts_with("160000 "))
            .filter_map(|l| l.split_once('\t').map(|(_, p)| p.to_string()))
            .collect();
        if !subs.is_empty() {
            return Err(format!(
                "{} {} a submodule. Discard its changes inside the submodule instead.",
                subs.join(", "),
                if subs.len() == 1 { "is" } else { "are" }
            ));
        }
        let mut args = vec!["checkout", "--"];
        args.extend(tracked);
        lit(&args)?;
    }
    if !untracked.is_empty() {
        let mut args = vec!["clean", "-f", "-q", "--"];
        args.extend(untracked.iter().map(String::as_str));
        lit(&args)?;
    }
    Ok(())
}

/// Fetch, pull (fast-forward only, so it never makes a merge the person did not ask for) or
/// push. A branch with no upstream is published to the first remote (origin when there is
/// one). Returns git's own short summary.
#[tauri::command]
pub async fn git_sync(cwd: String, op: String) -> Result<String, String> {
    match op.as_str() {
        "fetch" => git(&cwd, &["fetch", "--prune", "-q"]),
        "pull" => git(&cwd, &["pull", "--ff-only", "-q"]).map_err(|e| {
            if e.contains("Diverging branches") || e.contains("Not possible to fast-forward") {
                "This branch and the remote both have new commits, so veeria can't simply move \
                 forward. Merge or rebase in the terminal, then pull again."
                    .to_string()
            } else {
                e
            }
        }),
        "push" => {
            let upstream = git(
                &cwd,
                &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
            );
            if upstream.is_ok() {
                git(&cwd, &["push", "-q"])
            } else {
                let remotes = git(&cwd, &["remote"])?;
                let remote = remotes
                    .lines()
                    .find(|r| r.trim() == "origin")
                    .or_else(|| remotes.lines().next())
                    .map(str::trim)
                    .ok_or("This repository has no remote to push to.")?
                    .to_string();
                let branch = git(&cwd, &["rev-parse", "--abbrev-ref", "HEAD"])?;
                git(&cwd, &["push", "-q", "-u", &remote, branch.trim()])
            }
        }
        other => Err(format!("Unknown sync operation: {other}")),
    }
    .map(|s| s.trim().to_string())
    .map_err(|e| {
        if op == "push" && (e.contains("[rejected]") || e.contains("fetch first")) {
            "The remote has commits this branch doesn't have yet. Pull first, then push.".into()
        } else {
            e
        }
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    pub(crate) fn repo(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("veeria-git-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let s = d.to_str().unwrap();
        for a in [
            &["init", "-q"][..],
            &["config", "user.email", "t@example.com"],
            &["config", "user.name", "t"],
            &["config", "commit.gpgsign", "false"],
        ] {
            git(s, a).unwrap();
        }
        d
    }

    #[test]
    fn discard_takes_paths_literally() {
        let d = repo("literal");
        let s = d.to_str().unwrap();
        for f in ["a.txt", "b.txt", "*.txt"] {
            fs::write(d.join(f), "base").unwrap();
        }
        git(s, &["add", "-A"]).unwrap();
        git(s, &["commit", "-q", "-m", "base"]).unwrap();
        for f in ["a.txt", "b.txt", "*.txt"] {
            fs::write(d.join(f), "edited").unwrap();
        }
        fs::write(d.join("keep.txt"), "new").unwrap();
        fs::write(d.join("*.log"), "new").unwrap();

        discard(s, &["*.txt".into(), "*.log".into()]).unwrap();

        assert_eq!(fs::read_to_string(d.join("*.txt")).unwrap(), "base");
        assert!(!d.join("*.log").exists());
        assert_eq!(fs::read_to_string(d.join("a.txt")).unwrap(), "edited");
        assert_eq!(fs::read_to_string(d.join("b.txt")).unwrap(), "edited");
        assert!(d.join("keep.txt").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn status_and_branches_on_a_branch() {
        let d = repo("branch");
        let s = d.to_str().unwrap();
        fs::write(d.join("a.txt"), "a").unwrap();
        git(s, &["add", "-A"]).unwrap();
        git(s, &["commit", "-q", "-m", "base"]).unwrap();
        git(s, &["branch", "-m", "main"]).unwrap();
        git(s, &["switch", "-q", "-c", "feature"]).unwrap();

        let st = git_status(s.to_string()).await.unwrap();
        assert_eq!(st.branch, "feature");
        let branches = git_branches(s.to_string()).await.unwrap();
        let listed: Vec<(String, bool)> =
            branches.into_iter().map(|b| (b.name, b.current)).collect();
        assert_eq!(
            listed,
            [("feature".to_string(), true), ("main".to_string(), false)]
        );
        let _ = fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn detached_head_is_not_a_branch() {
        let d = repo("detached");
        let s = d.to_str().unwrap();
        fs::write(d.join("a.txt"), "a").unwrap();
        git(s, &["add", "-A"]).unwrap();
        git(s, &["commit", "-q", "-m", "base"]).unwrap();
        git(s, &["branch", "-m", "main"]).unwrap();
        git(s, &["checkout", "-q", "--detach"]).unwrap();

        let st = git_status(s.to_string()).await.unwrap();
        assert_eq!(st.branch, "");
        let branches = git_branches(s.to_string()).await.unwrap();
        let listed: Vec<(String, bool)> =
            branches.into_iter().map(|b| (b.name, b.current)).collect();
        assert_eq!(listed, [("main".to_string(), false)]);

        git_checkout(s.to_string(), "from-detached".into(), true)
            .await
            .unwrap();
        let st = git_status(s.to_string()).await.unwrap();
        assert_eq!(st.branch, "from-detached");
        let branches = git_branches(s.to_string()).await.unwrap();
        let listed: Vec<(String, bool)> =
            branches.into_iter().map(|b| (b.name, b.current)).collect();
        assert_eq!(
            listed,
            [
                ("from-detached".to_string(), true),
                ("main".to_string(), false)
            ]
        );
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn discard_refuses_a_submodule() {
        let d = repo("sub");
        let s = d.to_str().unwrap();
        let inner = repo("sub-inner");
        let i = inner.to_str().unwrap();
        fs::write(inner.join("f.txt"), "base").unwrap();
        git(i, &["add", "-A"]).unwrap();
        git(i, &["commit", "-q", "-m", "base"]).unwrap();
        git(
            s,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "-q",
                i,
                "sub",
            ],
        )
        .unwrap();
        git(s, &["commit", "-q", "-m", "sub"]).unwrap();
        fs::write(d.join("sub/f.txt"), "edited").unwrap();

        let err = discard(s, &["sub".into()]).unwrap_err();
        assert!(err.contains("submodule"), "{err}");
        assert_eq!(fs::read_to_string(d.join("sub/f.txt")).unwrap(), "edited");
        let _ = fs::remove_dir_all(&d);
        let _ = fs::remove_dir_all(&inner);
    }
}
