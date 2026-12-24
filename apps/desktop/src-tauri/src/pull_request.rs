//! Pull requests for the open project: what one from this branch would hold, the one already
//! open, and opening a new one. GitHub goes through the person's own `gh`, so veeria never
//! holds a token; without it, and on other hosts, the UI opens the host's form in the browser.

use crate::git::{command, git};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

/// Enough for any real template, and small enough to show in a text box.
const MAX_TEMPLATE: u64 = 64 * 1024;

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Host {
    Github,
    Gitlab,
    Bitbucket,
    Gitea,
}

/// A remote on a code host: `https://{domain}/{path}`.
#[derive(Clone, PartialEq, Debug)]
struct Repo {
    host: Host,
    domain: String,
    /// `owner/name`; GitLab may have more levels.
    path: String,
}

impl Repo {
    fn owner(&self) -> &str {
        self.path.split('/').next().unwrap_or_default()
    }
    /// How `gh --repo` takes it.
    fn full(&self) -> String {
        format!("{}/{}", self.domain, self.path)
    }
}

/// Reads a remote address: https, ssh, or git's `user@host:path`. `None` for a local folder or
/// a host veeria doesn't know. Any user name or token in the address is dropped.
fn parse_remote(url: &str, resolve: impl Fn(&str) -> Option<String>) -> Option<Repo> {
    let url = url.trim();
    let (domain, path, ssh) = if let Some((scheme, rest)) = url.split_once("://") {
        if !matches!(scheme, "https" | "http" | "ssh" | "git") {
            return None;
        }
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?;
        let host = if scheme == "ssh" {
            host.split(':').next()?
        } else {
            host
        };
        (host, path, scheme == "ssh")
    } else {
        // `C:\repo` and `./a:b` are folders; a host has a name of two letters or more and no slash.
        let (authority, path) = url.split_once(':')?;
        if authority.len() < 2 || authority.contains(['/', '\\']) {
            return None;
        }
        (authority.rsplit('@').next()?, path, true)
    };
    let mut domain = domain.to_ascii_lowercase();
    // An alias from ~/.ssh/config, as people with two accounts use.
    if ssh && !domain.contains('.') {
        domain = resolve(&domain)?.to_ascii_lowercase();
    }
    if domain == "ssh.github.com" {
        domain = "github.com".into();
    }
    let host = if domain.starts_with("github.") {
        Host::Github
    } else if domain.contains("gitlab") {
        Host::Gitlab
    } else if domain == "bitbucket.org" {
        Host::Bitbucket
    } else if domain == "codeberg.org" || domain.contains("gitea") || domain.contains("forgejo") {
        Host::Gitea
    } else {
        return None;
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    (path.contains('/')).then(|| Repo {
        host,
        domain,
        path: path.to_string(),
    })
}

/// The real host behind an ssh alias. `ssh -G` only prints settings; it does not connect.
fn ssh_host(alias: &str) -> Option<String> {
    if alias.starts_with('-') {
        return None;
    }
    let out = command("ssh").args(["-G", alias]).output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|l| l.strip_prefix("hostname "))
        .map(|h| h.trim().to_string())
}

/// Where a pull request from this branch comes from and goes to.
struct Route {
    branch: String,
    head: Repo,
    base: Repo,
    /// Remote name of the base repository.
    base_remote: String,
}

fn route(cwd: &str) -> Result<Option<Route>, String> {
    // Fails on a detached HEAD, where there is no branch to open one from.
    let Ok(branch) = git(cwd, &["symbolic-ref", "--short", "-q", "HEAD"]) else {
        return Ok(None);
    };
    let branch = branch.trim().to_string();
    let remotes = git(cwd, &["remote"])?;
    let names: Vec<&str> = remotes.lines().map(str::trim).collect();
    let repo = |name: &str| {
        let url = git(cwd, &["remote", "get-url", name]).ok()?;
        parse_remote(&url, ssh_host)
    };
    // The same remote `git_sync` pushes to: the branch's own, else origin, else the first.
    let own = git(cwd, &["config", &format!("branch.{branch}.remote")])
        .map(|r| r.trim().to_string())
        .unwrap_or_default();
    let Some(push) = names
        .iter()
        .find(|n| **n == own)
        .or_else(|| names.iter().find(|n| **n == "origin"))
        .or_else(|| names.first())
    else {
        return Ok(None);
    };
    let Some(head) = repo(push) else {
        return Ok(None);
    };
    // A fork keeps the original project in a remote named upstream.
    let up = (*push != "upstream" && names.contains(&"upstream"))
        .then(|| repo("upstream"))
        .flatten()
        .filter(|u| u.domain == head.domain);
    Ok(Some(match up {
        Some(base) => Route {
            branch,
            head,
            base,
            base_remote: "upstream".into(),
        },
        None => Route {
            branch,
            base: head.clone(),
            head,
            base_remote: push.to_string(),
        },
    }))
}

fn default_branch(cwd: &str, remote: &str) -> String {
    let prefix = format!("refs/remotes/{remote}/");
    if let Ok(r) = git(cwd, &["symbolic-ref", "-q", &format!("{prefix}HEAD")]) {
        if let Some(b) = r.trim().strip_prefix(&prefix) {
            return b.to_string();
        }
    }
    ["main", "master", "develop", "trunk"]
        .into_iter()
        .find(|b| {
            git(
                cwd,
                &["rev-parse", "-q", "--verify", &format!("{prefix}{b}")],
            )
            .is_ok()
        })
        .unwrap_or("main")
        .to_string()
}

/// The repository's pull request template. A link is skipped: it could point outside the project.
fn template(cwd: &str) -> Option<String> {
    [".github", "", "docs"].into_iter().find_map(|dir| {
        std::fs::read_dir(Path::new(cwd).join(dir))
            .ok()?
            .flatten()
            .find(|e| {
                e.file_name()
                    .to_string_lossy()
                    .eq_ignore_ascii_case("pull_request_template.md")
                    && e.file_type().is_ok_and(|t| t.is_file())
                    && e.metadata().is_ok_and(|m| m.len() <= MAX_TEMPLATE)
            })
            .and_then(|e| std::fs::read_to_string(e.path()).ok())
            .filter(|t| !t.trim().is_empty())
    })
}

#[derive(Serialize)]
pub struct PrCommit {
    subject: String,
    body: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrInfo {
    host: Host,
    domain: String,
    /// `owner/name` the pull request goes into.
    base_repo: String,
    head_repo: String,
    branch: String,
    base: String,
    /// Commits it would hold, oldest first. `None` when the base branch isn't known locally.
    commits: Option<Vec<PrCommit>>,
    /// Files those commits change in the open folder, by path from it.
    files: Vec<String>,
    template: Option<String>,
}

/// What a pull request from this branch would hold, from local data only. `None` when there is
/// no branch, or no remote on a host veeria knows.
#[tauri::command]
pub async fn pr_info(cwd: String, base: Option<String>) -> Result<Option<PrInfo>, String> {
    blocking(move || info(&cwd, base)).await
}

fn info(cwd: &str, base: Option<String>) -> Result<Option<PrInfo>, String> {
    let Some(r) = route(cwd)? else {
        return Ok(None);
    };
    let base = base.unwrap_or_else(|| default_branch(cwd, &r.base_remote));
    let base_ref = format!("refs/remotes/{}/{base}", r.base_remote);
    let commits = git(
        cwd,
        &[
            "log",
            "--reverse",
            "--no-merges",
            "-n200",
            "--format=%s%x1f%b%x1e",
            &format!("{base_ref}..HEAD"),
        ],
    )
    .ok()
    .map(|raw| {
        raw.split('\x1e')
            .filter_map(|c| c.trim_start().split_once('\x1f'))
            .map(|(s, b)| PrCommit {
                subject: s.trim().into(),
                body: b.trim().into(),
            })
            .collect()
    });
    let files = git(
        cwd,
        &[
            "diff",
            "--name-only",
            "--relative",
            "-z",
            &format!("{base_ref}...HEAD"),
        ],
    )
    .unwrap_or_default()
    .split('\0')
    .filter(|f| !f.is_empty())
    .map(String::from)
    .collect();
    Ok(Some(PrInfo {
        host: r.head.host,
        domain: r.base.domain,
        base_repo: r.base.path,
        head_repo: r.head.path,
        branch: r.branch,
        base,
        commits,
        files,
        template: template(cwd),
    }))
}

#[derive(Serialize, Default, PartialEq, Debug)]
pub struct Checks {
    passed: u32,
    failed: u32,
    pending: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPr {
    number: u64,
    title: String,
    url: String,
    draft: bool,
    /// APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or empty.
    review: String,
    checks: Checks,
}

#[derive(Serialize)]
pub struct PrLookup {
    /// "ready", "missing" (not installed) or "signed-out".
    gh: &'static str,
    pr: Option<OpenPr>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GhPr {
    number: u64,
    title: String,
    url: String,
    is_draft: bool,
    review_decision: Option<String>,
    head_repository_owner: Option<GhOwner>,
    status_check_rollup: Option<Vec<GhCheck>>,
}

#[derive(Deserialize)]
struct GhOwner {
    login: String,
}

/// A check run (status, conclusion) or an older commit status (state).
#[derive(Deserialize)]
struct GhCheck {
    status: Option<String>,
    conclusion: Option<String>,
    state: Option<String>,
}

fn count(checks: &[GhCheck]) -> Checks {
    let mut n = Checks::default();
    for c in checks {
        let done = c.status.as_deref().is_none_or(|s| s == "COMPLETED");
        let result = c.conclusion.as_deref().or(c.state.as_deref());
        match result {
            Some("SUCCESS" | "NEUTRAL" | "SKIPPED") if done => n.passed += 1,
            Some(
                "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED"
                | "STARTUP_FAILURE",
            ) if done => n.failed += 1,
            _ => n.pending += 1,
        }
    }
    n
}

enum GhError {
    Missing,
    SignedOut,
    Other(String),
}

fn gh(cwd: &str, args: &[String], input: Option<&str>) -> Result<String, GhError> {
    let mut child = command("gh")
        .args(args)
        .current_dir(cwd)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => GhError::Missing,
            _ => GhError::Other(format!("gh could not start: {e}")),
        })?;
    if let Some(mut stdin) = child.stdin.take() {
        // gh may exit (signed out) before reading: its own error is the one to show.
        let _ = stdin.write_all(input.unwrap_or_default().as_bytes());
    }
    let out = child
        .wait_with_output()
        .map_err(|e| GhError::Other(e.to_string()))?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    // gh exits with 4 when it needs a sign-in.
    if out.status.code() == Some(4) || err.contains("gh auth login") {
        Err(GhError::SignedOut)
    } else {
        Err(GhError::Other(err))
    }
}

/// The open pull request of this branch, and whether `gh` can be used here.
#[tauri::command]
pub async fn pr_find(cwd: String) -> Result<PrLookup, String> {
    blocking(move || {
        let none = |gh| Ok(PrLookup { gh, pr: None });
        let Some(r) = route(&cwd)?.filter(|r| r.base.host == Host::Github) else {
            return none("missing");
        };
        let args = [
            "pr".to_string(),
            "list".into(),
            format!("--repo={}", r.base.full()),
            format!("--head={}", r.branch),
            "--state=open".into(),
            "--json=number,title,url,isDraft,reviewDecision,headRepositoryOwner,statusCheckRollup"
                .into(),
        ];
        let raw = match gh(&cwd, &args, None) {
            Ok(raw) => raw,
            Err(GhError::Missing) => return none("missing"),
            Err(GhError::SignedOut) => return none("signed-out"),
            Err(GhError::Other(e)) => return Err(e),
        };
        let list: Vec<GhPr> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        // Someone else's fork can have a branch of the same name.
        let pr = list.into_iter().find(|p| {
            p.head_repository_owner
                .as_ref()
                .is_some_and(|o| o.login.eq_ignore_ascii_case(r.head.owner()))
        });
        Ok(PrLookup {
            gh: "ready",
            pr: pr.map(|p| OpenPr {
                number: p.number,
                title: p.title,
                url: p.url,
                draft: p.is_draft,
                review: p.review_decision.unwrap_or_default(),
                checks: count(&p.status_check_rollup.unwrap_or_default()),
            }),
        })
    })
    .await
}

/// Opens a pull request from the current branch, which must be pushed already. Returns its URL.
#[tauri::command]
pub async fn pr_create(
    cwd: String,
    base: String,
    title: String,
    body: String,
    draft: bool,
) -> Result<String, String> {
    blocking(move || {
        if title.trim().is_empty() {
            return Err("Write a title first.".into());
        }
        let r = route(&cwd)?.ok_or("This branch has no remote on GitHub.")?;
        let head = if r.head.path.eq_ignore_ascii_case(&r.base.path) {
            r.branch.clone()
        } else {
            format!("{}:{}", r.head.owner(), r.branch)
        };
        let mut args = vec![
            "pr".to_string(),
            "create".into(),
            format!("--repo={}", r.base.full()),
            format!("--head={head}"),
            format!("--base={}", base.trim()),
            format!("--title={}", title.trim()),
            "--body-file=-".into(),
        ];
        if draft {
            args.push("--draft".into());
        }
        match gh(&cwd, &args, Some(&body)) {
            Ok(out) => out
                .lines()
                .rev()
                .map(str::trim)
                .find(|l| l.starts_with("https://"))
                .map(String::from)
                .ok_or_else(|| format!("gh did not return a link: {}", out.trim())),
            Err(GhError::Missing) => {
                Err("The GitHub command line tool (gh) isn't installed.".into())
            }
            Err(GhError::SignedOut) => Err(
                "gh isn't signed in. Run `gh auth login` in the terminal, then try again.".into(),
            ),
            Err(GhError::Other(e)) => Err(e),
        }
    })
    .await
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::repo;
    use std::fs;

    fn parse(url: &str) -> Option<String> {
        let alias = |a: &str| (a == "work").then(|| "github.com".to_string());
        parse_remote(url, alias).map(|r| format!("{:?} {}", r.host, r.full()))
    }

    #[test]
    fn reads_remote_addresses() {
        for (url, want) in [
            ("https://github.com/a/b.git", "Github github.com/a/b"),
            ("https://me:secret@github.com/a/b", "Github github.com/a/b"),
            ("git@github.com:a/b.git", "Github github.com/a/b"),
            ("work:a/b.git", "Github github.com/a/b"),
            (
                "ssh://git@ssh.github.com:443/a/b.git",
                "Github github.com/a/b",
            ),
            ("git@gitlab.com:g/sub/b.git", "Gitlab gitlab.com/g/sub/b"),
            ("https://bitbucket.org/a/b/", "Bitbucket bitbucket.org/a/b"),
        ] {
            assert_eq!(parse(url).as_deref(), Some(want), "{url}");
        }
        for url in [
            "/srv/git/b.git",
            "../b",
            "C:\\code\\b",
            "file:///srv/a/b",
            "unknown:a/b",
            "https://example.com/a/b",
        ] {
            assert_eq!(parse(url), None, "{url}");
        }
    }

    #[test]
    fn lists_what_the_branch_adds() {
        let d = repo("pr-info");
        let s = d.to_str().unwrap();
        let commit = |file: &str, msg: &str| {
            fs::write(d.join(file), msg).unwrap();
            git(s, &["add", "-A"]).unwrap();
            git(s, &["commit", "-q", "-m", msg]).unwrap();
        };
        git(s, &["switch", "-q", "-c", "trunk"]).unwrap();
        commit("a.txt", "base");
        assert!(info(s, None).unwrap().is_none(), "no remote");

        for (name, url) in [
            ("origin", "git@github.com:me/app.git"),
            ("upstream", "https://github.com/team/app"),
        ] {
            git(s, &["remote", "add", name, url]).unwrap();
        }
        git(s, &["update-ref", "refs/remotes/upstream/trunk", "HEAD"]).unwrap();
        git(s, &["switch", "-q", "-c", "fix"]).unwrap();
        commit("b.txt", "First\n\nWhy it changed");
        commit("c.txt", "Second");
        fs::create_dir(d.join(".github")).unwrap();
        fs::write(d.join(".github/PULL_REQUEST_TEMPLATE.md"), "## Why").unwrap();

        let i = info(s, None).unwrap().unwrap();
        assert_eq!((i.branch.as_str(), i.base.as_str()), ("fix", "trunk"));
        assert_eq!((&*i.head_repo, &*i.base_repo), ("me/app", "team/app"));
        assert_eq!(i.files, ["b.txt", "c.txt"]);
        assert_eq!(i.template.as_deref(), Some("## Why"));
        let commits = i.commits.unwrap();
        assert_eq!(commits[0].subject, "First");
        assert_eq!(commits[0].body, "Why it changed");
        assert_eq!(commits[1].subject, "Second");
        // Opened in a folder of the repository: paths match the project's own.
        let app = d.join("app");
        fs::create_dir(&app).unwrap();
        commit("app/d.txt", "Third");
        let i = info(app.to_str().unwrap(), None).unwrap().unwrap();
        assert_eq!(i.files, ["d.txt"]);
        // A base that was never fetched: unknown, not "nothing to merge".
        let other = info(s, Some("release".into())).unwrap().unwrap();
        assert!(other.commits.is_none());

        git(s, &["checkout", "-q", "--detach"]).unwrap();
        assert!(info(s, None).unwrap().is_none(), "no branch");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn counts_checks() {
        let raw = r#"[{"status":"COMPLETED","conclusion":"SUCCESS"},{"status":"COMPLETED","conclusion":"SKIPPED"},
            {"status":"COMPLETED","conclusion":"FAILURE"},{"status":"IN_PROGRESS","conclusion":""},
            {"state":"PENDING"},{"state":"SUCCESS"}]"#;
        let checks: Vec<GhCheck> = serde_json::from_str(raw).unwrap();
        let want = Checks {
            passed: 3,
            failed: 1,
            pending: 2,
        };
        assert_eq!(count(&checks), want);
    }
}
