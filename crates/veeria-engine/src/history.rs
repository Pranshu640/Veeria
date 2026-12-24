//! What the person already knew before veeria: functions they changed in their own recent
//! commits. Reads git only, never writes to it.
//!
//! Commits an AI agent signed don't count, and neither do bulk ones (an import, a
//! reformat): being the author of those says little about having read the code.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::Stdio;

use anyhow::{bail, Context, Result};
use veeria_protocol::NodeStatus;

use crate::graph::{self, diff_symbols, lang::Lang};
use crate::knowledge::{fingerprint, is_function, How, Known};
use crate::proc::std_command;

/// How far back a commit still says the person knows the code.
const SINCE: &str = "--since=180.days";
const MAX_COMMITS: &str = "--max-count=300";
/// A commit that touches more code files than this is a bulk change.
const BULK_FILES: usize = 40;
/// The most file version pairs read in one scan, newest commits first.
const MAX_FILES: usize = 1500;
/// Pairs read from git at a time, so a scan never holds many files in memory.
const CHUNK: usize = 50;
const MAX_BYTES: usize = 400_000;

/// Names agents sign commits with, in a co-author trailer or the author field.
const AGENTS: &[&str] = &[
    "claude",
    "anthropic",
    "copilot",
    "cursor",
    "codex",
    "openai",
    "gemini",
    "aider",
    "devin",
    "opencode",
    "windsurf",
    "[bot]",
];

struct Commit {
    hash: String,
    /// Author time, ms since the epoch.
    at: u64,
    parent: Option<String>,
    /// Old and new path of each code file it changed.
    files: Vec<(String, String)>,
}

fn git(root: &Path, args: &[&str]) -> Result<String> {
    let o = std_command("git")
        .args(["-c", "core.quotePath=false"])
        .args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .output()
        .context("running git")?;
    if !o.status.success() {
        bail!(
            "git {}: {}",
            args[0],
            String::from_utf8_lossy(&o.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&o.stdout).into_owned())
}

/// The commit checked out now; None in a repository without commits.
pub fn head(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--verify", "-q", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
}

/// `--author` patterns for whoever uses this repository, matched as plain text. Both the
/// email and the name, because a host's squash merge often uses another address.
fn authors(root: &Path) -> Vec<String> {
    let config = |key| {
        git(root, &["config", key])
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };
    let (email, name) = (config("user.email"), config("user.name"));
    let mut out = vec![];
    if !email.is_empty() {
        out.push(format!("--author=<{email}>"));
    }
    if !name.is_empty() {
        out.push(format!("--author={name} <"));
    }
    out
}

fn by_agent(author: &str, message: &str) -> bool {
    let named = |s: &str| {
        let s = s.to_lowercase();
        AGENTS.iter().any(|a| s.contains(a))
    };
    // The author is the person here; only aider and bots mark that field.
    author.contains("(aider)")
        || author.contains("[bot]")
        || message.lines().any(|l| {
            let l = l.trim().to_lowercase();
            (l.starts_with("co-authored-by:") || l.contains("generated with")) && named(&l)
        })
}

/// The person's own commits, newest first.
fn commits(root: &Path, after: Option<&str>) -> Result<Vec<Commit>> {
    let who = authors(root);
    if who.is_empty() {
        return Ok(vec![]);
    }
    let range = after.map_or("HEAD".to_string(), |a| format!("{a}..HEAD"));
    let mut args = vec![
        "log",
        "--no-merges",
        "--fixed-strings",
        SINCE,
        MAX_COMMITS,
        "--relative",
        "--find-renames",
        "--name-status",
        "--format=%x1e%H%x00%at%x00%P%x00%an%x00%B%x1f",
    ];
    args.extend(who.iter().map(String::as_str));
    args.push(&range);
    args.push("--");
    Ok(git(root, &args)?
        .split('\u{1e}')
        .filter_map(parse_commit)
        .collect())
}

fn parse_commit(block: &str) -> Option<Commit> {
    let (head, changed) = block.split_once('\u{1f}')?;
    let mut f = head.splitn(5, '\0');
    let (hash, at, parents, author, message) =
        (f.next()?, f.next()?, f.next()?, f.next()?, f.next()?);
    if by_agent(author, message) {
        return None;
    }
    let files: Vec<(String, String)> = changed
        .lines()
        .filter_map(|l| {
            let mut p = l.split('\t');
            let status = p.next()?;
            let old = p.next()?;
            let new = p.next().unwrap_or(old);
            (!status.starts_with('D') && Lang::from_path(new).is_some())
                .then(|| (old.to_string(), new.to_string()))
        })
        .collect();
    (!files.is_empty() && files.len() <= BULK_FILES).then(|| Commit {
        hash: hash.trim().into(),
        at: at.parse::<u64>().unwrap_or(0) * 1000,
        parent: parents
            .split(' ')
            .next()
            .filter(|p| !p.is_empty())
            .map(Into::into),
        files,
    })
}

/// Reads many file versions with one git process. None for a missing or very large one.
fn blobs(root: &Path, names: &[String]) -> Result<Vec<Option<String>>> {
    let mut child = std_command("git")
        .args(["cat-file", "--batch"])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("running git")?;
    let mut stdin = child.stdin.take().context("git has no input")?;
    let asked = names.join("\n") + "\n";
    // On its own thread: git stops reading names while nobody reads its answers.
    let writer = std::thread::spawn(move || stdin.write_all(asked.as_bytes()));
    let mut out = BufReader::new(child.stdout.take().context("git has no output")?);
    let mut found = Vec::with_capacity(names.len());
    for _ in names {
        let mut line = String::new();
        out.read_line(&mut line)?;
        let size = line
            .trim_end()
            .rsplit_once(" blob ")
            .and_then(|(_, n)| n.parse::<usize>().ok());
        let Some(size) = size else {
            if !line.trim_end().ends_with(" missing") {
                let _ = child.kill();
                let _ = child.wait();
                bail!("unexpected answer from git cat-file");
            }
            found.push(None);
            continue;
        };
        let mut body = vec![0; size + 1];
        out.read_exact(&mut body)?;
        body.pop();
        found.push(
            (size <= MAX_BYTES)
                .then(|| String::from_utf8(body).ok())
                .flatten(),
        );
    }
    drop(out);
    let _ = writer.join();
    child.wait()?;
    Ok(found)
}

/// The functions the person changed in their own commits after `after`, each in the last
/// version they committed.
pub fn committed(root: &Path, after: Option<&str>) -> Result<Vec<Known>> {
    let commits = commits(root, after)?;
    let files: Vec<(&Commit, &str, &str)> = commits
        .iter()
        .flat_map(|c| {
            c.files
                .iter()
                .map(move |(a, b)| (c, a.as_str(), b.as_str()))
        })
        .take(MAX_FILES)
        .collect();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    // Where files the person moved are now, by the path older commits have.
    let mut moved: HashMap<&str, &str> = HashMap::new();
    let mut out = vec![];
    for part in files.chunks(CHUNK) {
        let names: Vec<String> = part
            .iter()
            .flat_map(|(c, old, new)| {
                // The empty name is never found, which is right for a first commit.
                let before = c.parent.as_ref().map(|p| format!("{p}:./{old}"));
                [before.unwrap_or(":".into()), format!("{}:./{new}", c.hash)]
            })
            .collect();
        let texts = blobs(root, &names)?;
        for ((c, old, file), pair) in part.iter().zip(texts.chunks(2)) {
            let file = moved.get(file).copied().unwrap_or(file);
            if *old != file {
                moved.insert(old, file);
            }
            let Some(after) = pair[1].as_deref().and_then(|t| graph::parse(file, t)) else {
                continue;
            };
            let before = graph::parse(file, pair[0].as_deref().unwrap_or("")).unwrap_or_default();
            for change in diff_symbols(&before, &after) {
                let Some(s) = change.after.filter(is_function) else {
                    continue;
                };
                if change.status == NodeStatus::Unchanged
                    || !seen.insert((file.to_string(), s.qualified.clone()))
                {
                    continue;
                }
                out.push(Known {
                    file: file.to_string(),
                    symbol: s.qualified.clone(),
                    hash: fingerprint(file, &s.text),
                    how: How::Committed,
                    at: c.at,
                    step_id: None,
                    text: Some(s.text),
                });
            }
        }
    }
    Ok(out)
}

/// The newest commit behind these lines, if it is newer than `than`: "subject, by author".
pub fn changed_by(root: &Path, file: &str, start: u32, end: u32, than: u64) -> Option<String> {
    let lines = format!("{start},{end}");
    let text = git(
        root,
        &["blame", "-w", "--line-porcelain", "-L", &lines, "--", file],
    )
    .ok()?;
    let mut newest: Option<(u64, String)> = None;
    let mut now: HashMap<&str, &str> = HashMap::new();
    for l in text.lines() {
        if !l.starts_with('\t') {
            let (k, v) = l.split_once(' ').unwrap_or((l, ""));
            now.insert(k, v);
            continue;
        }
        let at = now.get("author-time")?.parse::<u64>().ok()? * 1000;
        if newest.as_ref().is_none_or(|(t, _)| at > *t) {
            let (who, what) = (now.get("author")?, now.get("summary")?);
            // Lines not committed yet carry the current time, and nobody to name.
            newest = Some((
                at,
                match *who {
                    "Not Committed Yet" | "External file (--contents)" => String::new(),
                    _ => format!("{what}, by {who}"),
                },
            ));
        }
        now.clear();
    }
    newest
        .filter(|(at, s)| *at > than && !s.is_empty())
        .map(|(_, s)| s)
}

/// The most commits read for one function's story.
const MAX_STORY: &str = "--max-count=30";
const MAX_WHY: usize = 300;

/// One commit that changed a function.
#[derive(Debug, Clone, PartialEq)]
pub struct Touch {
    /// Short hash.
    pub commit: String,
    /// Author time, ms since the epoch.
    pub at: u64,
    pub who: String,
    pub title: String,
    /// The first paragraph under the subject.
    pub why: String,
    /// The function's fingerprint in this commit; None when it had another name or path.
    pub print: Option<String>,
}

/// The commits behind a function, newest first, without those that only moved or
/// reformatted it. Empty when it was never committed.
pub fn touches(root: &Path, file: &str, symbol: &str) -> Result<Vec<Touch>> {
    let find = |text: &str| {
        graph::parse(file, text)?
            .symbols
            .into_iter()
            .find(|s| is_function(s) && s.qualified == symbol)
    };
    let committed = blobs(root, &[format!("HEAD:./{file}")])?.pop().flatten();
    let Some(s) = committed.as_deref().and_then(find) else {
        return Ok(vec![]);
    };
    let lines = format!("-L{},{}:{file}", s.start_line, s.end_line);
    let log = git(
        root,
        &[
            "log",
            "--no-patch",
            MAX_STORY,
            "--format=%x1e%H%x00%h%x00%at%x00%an%x00%s%x00%b",
            &lines,
        ],
    )?;
    let commits: Vec<Vec<&str>> = log
        .split('\u{1e}')
        .map(|b| b.splitn(6, '\0').collect())
        .filter(|f: &Vec<&str>| f.len() == 6)
        .collect();
    let names: Vec<String> = commits
        .iter()
        .map(|f| format!("{}:./{file}", f[0]))
        .collect();
    let texts = blobs(root, &names)?;
    let mut out: Vec<Touch> = commits
        .iter()
        .zip(texts)
        .map(|(f, text)| Touch {
            commit: f[1].into(),
            at: f[2].parse::<u64>().unwrap_or(0) * 1000,
            who: f[3].into(),
            title: f[4].into(),
            why: first_paragraph(f[5]),
            print: text
                .as_deref()
                .and_then(find)
                .map(|s| fingerprint(file, &s.text)),
        })
        .collect();
    let older: Vec<Option<String>> = out.iter().skip(1).map(|t| t.print.clone()).collect();
    let mut older = older.into_iter();
    out.retain(|t| {
        let before = older.next().flatten();
        t.print.is_none() || t.print != before
    });
    Ok(out)
}

/// The first paragraph of a commit's body, without trailers.
fn first_paragraph(body: &str) -> String {
    let trailer = |l: &str| {
        l.split_once(": ").is_some_and(|(k, _)| {
            k.contains('-') && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
    };
    let text = body
        .trim()
        .split("\n\n")
        .next()
        .unwrap_or("")
        .lines()
        .map(str::trim)
        .filter(|l| !trailer(l))
        .collect::<Vec<_>>()
        .join(" ");
    if text.chars().count() <= MAX_WHY {
        return text;
    }
    let cut: String = text.chars().take(MAX_WHY).collect();
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
#[path = "history_tests.rs"]
mod tests;
