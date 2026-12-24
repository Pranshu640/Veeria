//! Tasks side by side: a second working copy of a project (a git worktree) on its own
//! branch, kept in veeria's data folder. The copy opens as a project of its own, so its
//! agent, reviews and checks work as they do anywhere, and never touch the files the
//! person has open.
//!
//! Changes move between the two as a three-way merge of working trees, uncommitted edits
//! included. Only files on disk change: the branch, the index and the stash stay as the
//! person left them, and committing stays theirs.

use super::*;
use serde::Serialize;
use std::process::Stdio;

const META: &str = "worktrees";

/// What veeria remembers about one worktree, in the meta table by its project id.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Record {
    parent: Id,
    name: String,
    slug: String,
    /// The project folder inside the worktree (a subfolder when the project is one).
    root: String,
    created_at: u64,
}

impl Record {
    /// The last state both sides had in common, as a commit.
    fn base(&self) -> String {
        format!("refs/veeria/worktrees/{}", self.slug)
    }

    fn branch(&self) -> String {
        format!("veeria/{}", self.slug)
    }
}

/// "Fix the cart total!" becomes "fix-the-cart-total".
fn slug(name: &str) -> String {
    let mut out = String::new();
    for word in name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        if !out.is_empty() && out.len() + word.len() + 1 > 40 {
            break;
        }
        if !out.is_empty() {
            out.push('-');
        }
        out.extend(word.chars().take(40).map(|c| c.to_ascii_lowercase()));
    }
    if out.is_empty() {
        "task".into()
    } else {
        out
    }
}

async fn run(dir: &Path, args: &[&str], index: Option<&Path>) -> Result<(i32, Vec<u8>, String)> {
    let mut c = crate::proc::command("git");
    c.args(args).current_dir(dir).stdin(Stdio::null());
    for (k, v) in [
        ("GIT_AUTHOR_NAME", "veeria"),
        ("GIT_AUTHOR_EMAIL", "checkpoints@veeria.local"),
        ("GIT_COMMITTER_NAME", "veeria"),
        ("GIT_COMMITTER_EMAIL", "checkpoints@veeria.local"),
    ] {
        c.env(k, v);
    }
    if let Some(i) = index {
        c.env("GIT_INDEX_FILE", i);
    }
    let o = c
        .output()
        .await
        .with_context(|| format!("git {}", args.join(" ")))?;
    Ok((
        o.status.code().unwrap_or(-1),
        o.stdout,
        String::from_utf8_lossy(&o.stderr).trim().to_string(),
    ))
}

async fn git(dir: &Path, args: &[&str], index: Option<&Path>) -> Result<String> {
    let (code, out, err) = run(dir, args, index).await?;
    if code != 0 {
        bail!("git {}: {err}", args.join(" "));
    }
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

/// Paths from git's NUL-separated output.
fn paths(out: &[u8]) -> Vec<String> {
    out.split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect()
}

/// A working tree as git would commit it now, with the private index that describes it.
struct Tree {
    top: PathBuf,
    index: PathBuf,
    id: String,
}

impl Drop for Tree {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.index);
    }
}

impl Tree {
    async fn of(root: &Path) -> Result<Tree> {
        let top = PathBuf::from(git(root, &["rev-parse", "--show-toplevel"], None).await?);
        let real = top.join(git(&top, &["rev-parse", "--git-path", "index"], None).await?);
        let index = std::env::temp_dir().join(format!(
            "veeria-worktree-{}",
            crate::opencode::random_token()
        ));
        let mut tree = Tree {
            top,
            index,
            id: String::new(),
        };
        // Starting from the person's index spares git reading every file again.
        if real.exists() {
            std::fs::copy(&real, &tree.index)?;
        }
        // A person's `core.safecrlf` would refuse files with mixed line endings.
        let add = ["-c", "core.safecrlf=false", "add", "-A", "."];
        git(&tree.top, &add, Some(&tree.index)).await?;
        tree.id = git(&tree.top, &["write-tree"], Some(&tree.index)).await?;
        Ok(tree)
    }

    async fn differs(&self, from: &str) -> Result<Vec<String>> {
        diff(&self.top, from, &self.id).await
    }

    /// Changed files that still hold conflict markers nobody settled.
    async fn unsettled(&self, from: &str) -> Result<Vec<String>> {
        let args = ["diff-tree", "-r", "-p", "--check", from, &self.id];
        // Its exit code also counts stray whitespace.
        let (_, out, _) = run(&self.top, &args, None).await?;
        let mut files: Vec<String> = String::from_utf8_lossy(&out)
            .lines()
            .filter_map(|l| l.strip_suffix(": leftover conflict marker"))
            .filter_map(|at| at.rsplit_once(':').map(|(file, _)| file.to_string()))
            .collect();
        files.dedup();
        // Git also takes a heading underlined with "=======" for a marker.
        files.retain(|f| {
            std::fs::read(self.top.join(f)).is_ok_and(|b| {
                b.split(|c| *c == b'\n')
                    .any(|line| line.starts_with(b"<<<<<<< "))
            })
        });
        Ok(files)
    }

    async fn commit(&self, parent: Option<&str>) -> Result<String> {
        let mut args = vec!["commit-tree", &self.id, "-m", "veeria worktree"];
        if let Some(p) = parent {
            args.extend(["-p", p]);
        }
        git(&self.top, &args, None).await
    }
}

async fn diff(dir: &Path, from: &str, to: &str) -> Result<Vec<String>> {
    let args = ["diff-tree", "-r", "-z", "--name-only", from, to];
    let (code, out, err) = run(dir, &args, None).await?;
    if code != 0 {
        bail!("git diff-tree: {err}");
    }
    Ok(paths(&out))
}

/// Merges two working trees over what they last had in common. Returns the merged tree
/// and the files that conflict (which carry markers in it).
async fn merge(base: &str, ours: &Tree, theirs: &Tree) -> Result<(String, Vec<String>)> {
    let a = ours.commit(Some(base)).await?;
    let b = theirs.commit(Some(base)).await?;
    let args = [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        &a,
        &b,
    ];
    let (code, out, err) = run(&ours.top, &args, None).await?;
    if code != 0 && code != 1 {
        if err.contains("usage:") || err.contains("unknown option") {
            bail!("moving changes between copies needs git 2.38 or newer");
        }
        bail!("git merge-tree: {err}");
    }
    let mut all = paths(&out).into_iter();
    let tree = all.next().context("git merge-tree gave no tree")?;
    let mut conflicts: Vec<String> = all.collect();
    conflicts.sort();
    conflicts.dedup();
    Ok((tree, conflicts))
}

/// Writes a merged tree over a working tree. Git refuses, before writing anything, if a
/// file changed since `now` was read or an ignored file is in the way.
async fn write(now: &Tree, merged: &str) -> Result<()> {
    git(
        &now.top,
        &["read-tree", "-m", "-u", &now.id, merged],
        Some(&now.index),
    )
    .await
    .context("a file changed meanwhile or is in the way; nothing was written")?;
    Ok(())
}

impl Engine {
    fn copies(&self) -> BTreeMap<Id, Record> {
        self.0
            .store
            .meta_get(META)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save_copies(&self, copies: &BTreeMap<Id, Record>) -> Result<()> {
        self.0.store.meta_set(META, &serde_json::to_string(copies)?)
    }

    pub(crate) fn is_worktree(&self, project_id: &str) -> bool {
        self.copies().contains_key(project_id)
    }

    /// What a project is called: a worktree by its task, along with the project it is of.
    pub(super) fn project_name(&self, id: &str, root: &Path) -> (String, Option<String>) {
        let folder = |p: &Path| {
            p.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default()
        };
        match self.copies().remove(id) {
            Some(r) => {
                let of = self.root_of(&r.parent).map(|p| folder(&p));
                (r.name, Some(of.unwrap_or_default()))
            }
            None => (folder(root), None),
        }
    }

    fn copy(&self, id: &str) -> Result<Record> {
        self.copies()
            .remove(id)
            .with_context(|| format!("{id} is not a parallel copy"))
    }

    /// Commands trusted in one project are trusted in its copy.
    fn copy_trust(&self, from: &str, to: &str) -> Result<()> {
        let answers = self.trust_answers(from);
        if answers.is_empty() {
            return Ok(());
        }
        self.0
            .store
            .meta_set(&Self::trust_key(to), &serde_json::to_string(&answers)?)
    }

    /// Stops everything a project runs and lets go of it. Its history stays.
    async fn close_project(&self, id: &str) {
        for t in self.threads_list(id).unwrap_or_default() {
            let tid = &t.thread.id;
            if t.thread.status != ThreadStatus::Idle {
                if let Err(e) = self.cancel(tid).await {
                    tracing::warn!("cancelling {tid} before closing its project: {e:#}");
                }
            }
            self.stop_thread_commands(tid);
        }
        // Language servers stop once nothing holds them.
        self.0.lsp.lock().await.retain(|(pid, _), _| pid != id);
        let gone = {
            let mut st = self.0.st.lk();
            Self::forget_opencode_sessions(&mut st, id);
            st.threads.retain(|_, t| t.thread.project_id != id);
            if st.foreground.as_deref() == Some(id) {
                st.foreground = None;
            }
            st.projects.remove(id)
        };
        if let Some(agent) = gone.and_then(|p| p.agent) {
            let _ = agent._child.lock().await.kill().await;
        }
    }

    fn root_of(&self, project_id: &str) -> Result<PathBuf> {
        self.0
            .store
            .project_root(project_id)?
            .map(PathBuf::from)
            .with_context(|| format!("project {project_id} is unknown"))
    }

    /// Makes a worktree of the project's last commit, on a branch named after the task.
    /// It starts with the project's settings and trusted check commands.
    pub async fn worktree_create(&self, project_id: &str, name: &str) -> Result<Worktree> {
        let _one = self.0.worktrees.lock().await;
        let mut copies = self.copies();
        // A copy of a copy belongs to the same project.
        let parent = copies
            .get(project_id)
            .map_or_else(|| project_id.to_string(), |c| c.parent.clone());
        let main = self.root_of(&parent)?;
        let Ok(head) = git(&main, &["rev-parse", "--verify", "HEAD"], None).await else {
            bail!("commit something first: a parallel copy starts from the last commit");
        };
        let top = PathBuf::from(git(&main, &["rev-parse", "--show-toplevel"], None).await?);
        let prefix = git(&main, &["rev-parse", "--show-prefix"], None).await?;
        let name = match name.split_whitespace().collect::<Vec<_>>().join(" ") {
            n if n.is_empty() => "Parallel task".to_string(),
            n => n.chars().take(80).collect(),
        };
        let repo = top.file_name().map(|n| n.to_string_lossy().to_string());
        let home = self.0.cfg.data_dir.join("worktrees").join(format!(
            "{}-{}",
            slug(repo.as_deref().unwrap_or("project")),
            &parent[parent.len().saturating_sub(8)..]
        ));
        std::fs::create_dir_all(&home)?;
        let first = slug(&name);
        let mut slug = first.clone();
        for n in 2.. {
            let branch = format!("refs/heads/veeria/{slug}");
            let taken = git(&main, &["rev-parse", "--verify", "-q", &branch], None).await;
            if taken.is_err() && !home.join(&slug).exists() {
                break;
            }
            slug = format!("{first}-{n}");
        }
        let dir = home.join(&slug);
        let mut copy = Record {
            parent: parent.clone(),
            name,
            slug,
            root: String::new(),
            created_at: now_ms(),
        };
        let path = dir.to_string_lossy().to_string();
        let args = ["worktree", "add", "-q", "-b", &copy.branch(), &path, &head];
        git(&main, &args, None).await?;
        let made = async {
            git(&main, &["update-ref", &copy.base(), &head], None).await?;
            let root = dir.join(&prefix);
            std::fs::create_dir_all(&root)?;
            let root = std::fs::canonicalize(root)?;
            copy.root = root.to_string_lossy().to_string();
            let id = project_id_for(&root);
            let project = Project {
                id: id.clone(),
                name: copy.name.clone(),
                root_path: copy.root.clone(),
                languages: vec![],
                branch: copy.branch(),
                worktree_of: None,
            };
            self.0.store.upsert_project(&project, copy.created_at)?;
            if let Some(s) = self.0.store.project_settings(&parent)? {
                self.0.store.set_project_settings(&id, &s)?;
            }
            self.copy_trust(&parent, &id)?;
            copies.insert(id.clone(), copy.clone());
            self.save_copies(&copies)?;
            anyhow::Ok(id)
        }
        .await;
        match made {
            Ok(id) => Ok(self.describe(&id, &copy).await),
            Err(e) => {
                let _ = git(&main, &["worktree", "remove", "--force", &path], None).await;
                let _ = git(&main, &["branch", "-D", &copy.branch()], None).await;
                Err(e)
            }
        }
    }

    async fn describe(&self, id: &str, copy: &Record) -> Worktree {
        let changed = async {
            let tree = Tree::of(Path::new(&copy.root)).await?;
            anyhow::Ok(tree.differs(&copy.base()).await?.len() as u32)
        };
        let statuses: Vec<ThreadStatus> = self
            .threads_list(id)
            .unwrap_or_default()
            .iter()
            .map(|t| t.thread.status)
            .collect();
        let status = [
            ThreadStatus::AwaitingYou,
            ThreadStatus::Working,
            ThreadStatus::Done,
        ]
        .into_iter()
        .find(|s| statuses.contains(s))
        .unwrap_or(ThreadStatus::Idle);
        Worktree {
            id: id.into(),
            name: copy.name.clone(),
            branch: copy.branch(),
            root_path: copy.root.clone(),
            created_at: copy.created_at,
            changed: changed.await.unwrap_or_else(|e| {
                tracing::warn!("comparing worktree {}: {e:#}", copy.slug);
                0
            }),
            status,
        }
    }

    /// The project's worktrees, oldest first. One whose folder is gone is left out.
    pub async fn worktrees_list(&self, project_id: &str) -> Result<WorktreeList> {
        let copies = self.copies();
        let parent = copies
            .get(project_id)
            .map_or_else(|| project_id.to_string(), |c| c.parent.clone());
        let root = self.root_of(&parent)?;
        let mut worktrees = vec![];
        for (id, copy) in &copies {
            if copy.parent == parent && Path::new(&copy.root).is_dir() {
                worktrees.push(self.describe(id, copy).await);
            }
        }
        worktrees.sort_by_key(|w| w.created_at);
        Ok(WorktreeList {
            main: ProjectSummary {
                name: self.project_name(&parent, &root).0,
                id: parent,
                exists: root.is_dir(),
                root_path: root.to_string_lossy().to_string(),
                opened_at: 0,
            },
            worktrees,
        })
    }

    /// Brings a worktree's changes into the project it came from, as uncommitted edits.
    /// With a conflict nothing is written: `worktree_update` settles it in the copy.
    pub async fn worktree_apply(&self, id: &str) -> Result<WorktreeSync> {
        let _one = self.0.worktrees.lock().await;
        let copy = self.copy(id)?;
        let main = self.root_of(&copy.parent)?;
        self.sync(&copy, Path::new(&copy.root), &main, &copy.parent, false)
            .await
    }

    /// Brings the project's changes into the worktree. Files both changed in the same
    /// place get conflict markers, for the agent or the person to settle there.
    pub async fn worktree_update(&self, id: &str) -> Result<WorktreeSync> {
        let _one = self.0.worktrees.lock().await;
        let copy = self.copy(id)?;
        let main = self.root_of(&copy.parent)?;
        self.sync(&copy, &main, Path::new(&copy.root), id, true)
            .await
    }

    async fn sync(
        &self,
        copy: &Record,
        from: &Path,
        to: &Path,
        to_project: &str,
        markers: bool,
    ) -> Result<WorktreeSync> {
        let unmerged = git(to, &["ls-files", "--unmerged"], None).await?;
        if !unmerged.is_empty() {
            bail!("finish the git merge in {} first", to.display());
        }
        let theirs = Tree::of(from).await?;
        if !markers {
            let unsettled = theirs.unsettled(&copy.base()).await?;
            if !unsettled.is_empty() {
                bail!(
                    "settle the conflict markers in {} first",
                    unsettled.join(", ")
                );
            }
        }
        let ours = Tree::of(to).await?;
        let (merged, conflicts) = merge(&copy.base(), &ours, &theirs).await?;
        if !conflicts.is_empty() && !markers {
            return Ok(WorktreeSync {
                files: vec![],
                conflicts,
            });
        }
        let files = ours.differs(&merged).await?;
        let prefix = git(to, &["rev-parse", "--show-prefix"], None).await?;
        if let Ok(gate) = self.gate(to_project) {
            let gate = gate.lk();
            let reviewed = files
                .iter()
                .filter_map(|f| f.strip_prefix(prefix.as_str()))
                .find(|f| gate.path_in_review(f).is_some());
            if let Some(f) = reviewed {
                bail!("{f} has a change under review there: decide on it first");
            }
        }
        if !files.is_empty() {
            write(&ours, &merged).await?;
        }
        // Everything `from` had is now on both sides.
        let shared = theirs.commit(None).await?;
        git(to, &["update-ref", &copy.base(), &shared], None).await?;
        Ok(WorktreeSync { files, conflicts })
    }

    /// Stops the worktree's work and deletes its folder. Without `discard` it refuses
    /// while the worktree has changes the project doesn't. The branch stays only if it
    /// has commits of its own.
    pub async fn worktree_remove(&self, id: &str, discard: bool) -> Result<()> {
        let _one = self.0.worktrees.lock().await;
        let copy = self.copy(id)?;
        let main = self.root_of(&copy.parent)?;
        let root = PathBuf::from(&copy.root);
        if root.is_dir() {
            let left = Tree::of(&root).await?.differs(&copy.base()).await?;
            if !discard && !left.is_empty() {
                bail!(
                    "{} changed file{} not in the project yet",
                    left.len(),
                    if left.len() == 1 { " is" } else { "s are" }
                );
            }
            let top = git(&root, &["rev-parse", "--show-toplevel"], None).await?;
            self.close_project(id).await;
            git(&main, &["worktree", "remove", "--force", &top], None).await?;
        } else {
            self.close_project(id).await;
            git(&main, &["worktree", "prune"], None).await?;
        }
        let branch = copy.branch();
        let args = ["rev-list", "--count", &branch, "--not", "HEAD"];
        if git(&main, &args, None).await.is_ok_and(|n| n == "0") {
            let _ = git(&main, &["branch", "-q", "-D", &branch], None).await;
        }
        let _ = git(&main, &["update-ref", "-d", &copy.base()], None).await;
        let mut copies = self.copies();
        copies.remove(id);
        self.save_copies(&copies)?;
        self.0.store.hide_project(id)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::engine_without_agent;
    use super::*;

    #[test]
    fn a_branch_is_named_after_the_task() {
        assert_eq!(slug("Fix the cart total!"), "fix-the-cart-total");
        assert_eq!(slug("../../etc"), "etc");
        assert_eq!(slug("日本語"), "task");
        assert!(slug(&"word ".repeat(30)).len() <= 40);
    }

    const TEN: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";

    /// A project with one commit: `a.txt` (ten lines) and `gone.txt`.
    async fn project(d: &Path) -> (Engine, Id, PathBuf) {
        let root = d.join("shop");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), TEN).unwrap();
        std::fs::write(root.join("gone.txt"), "x\n").unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            // The same bytes on every platform.
            &["config", "core.autocrlf", "false"],
            &["add", "-A"],
            &["commit", "-q", "-m", "start"],
        ] {
            git(&root, args, None).await.unwrap();
        }
        let e = engine_without_agent(d).await;
        let p = e.open_project(&root.to_string_lossy()).await.unwrap();
        let root = PathBuf::from(p.project.root_path);
        (e, p.project.id, root)
    }

    fn read(root: &Path, file: &str) -> String {
        std::fs::read_to_string(root.join(file)).unwrap()
    }

    #[tokio::test]
    async fn work_in_a_copy_comes_back_beside_the_persons_own_edits() {
        let d = tempfile::tempdir().unwrap();
        let (e, pid, main) = project(d.path()).await;
        let mut s = e.settings_get(Some(&pid)).unwrap().project.unwrap();
        s.check_command = Some("true".into());
        e.update_settings(&pid, s).unwrap();
        // An edit the person has not committed, one of them staged.
        std::fs::write(main.join("a.txt"), TEN.replace("10", "ten")).unwrap();
        std::fs::write(main.join("staged.txt"), "mine\n").unwrap();
        git(&main, &["add", "staged.txt"], None).await.unwrap();

        let w = e.worktree_create(&pid, "Fix the cart").await.unwrap();
        assert_eq!(w.branch, "veeria/fix-the-cart");
        assert_eq!(w.changed, 0);
        let copy = PathBuf::from(&w.root_path);
        assert_eq!(read(&copy, "a.txt"), TEN);
        let opened = e.open_project(&w.root_path).await.unwrap();
        assert_eq!(opened.project.id, w.id);
        assert_eq!(opened.project.name, "Fix the cart");
        assert_eq!(opened.project.worktree_of.as_deref(), Some("shop"));
        assert_eq!(opened.settings.check_command.as_deref(), Some("true"));

        std::fs::write(copy.join("a.txt"), TEN.replace("1\n2", "one\n2")).unwrap();
        std::fs::write(copy.join("new.txt"), "new\n").unwrap();
        std::fs::remove_file(copy.join("gone.txt")).unwrap();
        assert_eq!(
            e.worktrees_list(&w.id).await.unwrap().worktrees[0].changed,
            3
        );
        assert!(e.worktree_remove(&w.id, false).await.is_err());

        let done = e.worktree_apply(&w.id).await.unwrap();
        assert_eq!(done.files, ["a.txt", "gone.txt", "new.txt"]);
        assert!(done.conflicts.is_empty());
        let a = read(&main, "a.txt");
        assert!(a.starts_with("one\n2") && a.ends_with("9\nten\n"), "{a}");
        assert_eq!(read(&main, "new.txt"), "new\n");
        assert!(!main.join("gone.txt").exists());
        // What the person staged is what is staged.
        let staged = git(&main, &["diff", "--cached", "--name-only"], None).await;
        assert_eq!(staged.unwrap(), "staged.txt");

        // Only what changed since is brought over the next time.
        std::fs::write(copy.join("new.txt"), "newer\n").unwrap();
        let again = e.worktree_apply(&w.id).await.unwrap();
        assert_eq!(again.files, ["new.txt"]);

        assert!(e.projects_recent().unwrap().iter().all(|p| p.id != w.id));
        e.worktree_remove(&w.id, false).await.unwrap();
        assert!(!copy.exists());
        assert!(e.worktrees_list(&pid).await.unwrap().worktrees.is_empty());
        let left = git(&main, &["branch", "--list", "veeria/*"], None).await;
        assert_eq!(left.unwrap(), "");
    }

    #[tokio::test]
    async fn a_conflict_leaves_the_project_alone_and_is_settled_in_the_copy() {
        let d = tempfile::tempdir().unwrap();
        let (e, pid, main) = project(d.path()).await;
        let w = e.worktree_create(&pid, "").await.unwrap();
        let copy = PathBuf::from(&w.root_path);
        let mine = TEN.replace("5", "mine");
        std::fs::write(main.join("a.txt"), &mine).unwrap();
        std::fs::write(copy.join("a.txt"), TEN.replace("5", "theirs")).unwrap();
        std::fs::write(copy.join("b.txt"), "b\n").unwrap();

        let r = e.worktree_apply(&w.id).await.unwrap();
        assert_eq!(r.conflicts, ["a.txt"]);
        assert!(r.files.is_empty());
        assert_eq!(read(&main, "a.txt"), mine);
        assert!(!main.join("b.txt").exists());

        let r = e.worktree_update(&w.id).await.unwrap();
        assert_eq!(r.conflicts, ["a.txt"]);
        assert!(read(&copy, "a.txt").contains("<<<<<<<"));
        // Markers nobody settled stay in the copy; a heading is not one.
        std::fs::write(copy.join("notes.md"), "Notes\n=======\n").unwrap();
        let err = e.worktree_apply(&w.id).await.unwrap_err();
        assert!(
            err.to_string().contains("conflict markers in a.txt first"),
            "{err}"
        );
        assert_eq!(read(&main, "a.txt"), mine);
        let settled = TEN.replace("5", "both");
        std::fs::write(copy.join("a.txt"), &settled).unwrap();
        let r = e.worktree_apply(&w.id).await.unwrap();
        assert!(r.conflicts.is_empty());
        assert_eq!(read(&main, "a.txt"), settled);
        assert_eq!(read(&main, "b.txt"), "b\n");
    }

    #[tokio::test]
    async fn a_project_without_a_commit_says_what_to_do() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("empty");
        std::fs::create_dir(&root).unwrap();
        let e = engine_without_agent(d.path()).await;
        let p = e.open_project(&root.to_string_lossy()).await.unwrap();
        let err = e.worktree_create(&p.project.id, "x").await.unwrap_err();
        assert!(err.to_string().contains("commit something first"), "{err}");
    }
}
