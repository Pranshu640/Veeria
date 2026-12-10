//! Live file watching for the explorer and open tabs: OS events from `notify`,
//! batched over a short window, filtered by .gitignore, sent as project-relative
//! paths.

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::mpsc;

/// How long to gather events before reporting (saves, git checkouts and
/// formatters touch many files at once).
pub const DEBOUNCE: Duration = Duration::from_millis(150);

/// Directories never reported, whatever .gitignore says.
const ALWAYS_SKIP: &[&str] = &[".git", "node_modules", ".DS_Store"];

/// Keeps the OS watcher alive; dropping it stops watching.
pub struct ProjectWatch {
    _watcher: RecommendedWatcher,
}

/// Watches `root` recursively and calls `on_batch` with sorted, de-duplicated
/// project-relative paths (forward slashes) at most once per DEBOUNCE.
pub fn watch(
    root: &Path,
    on_batch: impl Fn(Vec<String>) + Send + 'static,
) -> notify::Result<ProjectWatch> {
    let (tx, mut rx) = mpsc::unbounded_channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            if matches!(ev.kind, notify::EventKind::Access(_)) {
                return;
            }
            for p in ev.paths {
                let _ = tx.send(p);
            }
        }
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    let root = root.to_path_buf();
    tokio::spawn(async move {
        let mut ignore = load_ignore(&root);
        while let Some(first) = rx.recv().await {
            let mut batch = vec![first];
            tokio::time::sleep(DEBOUNCE).await;
            while let Ok(p) = rx.try_recv() {
                batch.push(p);
            }
            if batch
                .iter()
                .any(|p| p.file_name().is_some_and(|n| n == ".gitignore"))
            {
                ignore = load_ignore(&root);
            }
            let paths: BTreeSet<String> = batch
                .iter()
                .filter_map(|p| relevant(&root, &ignore, p))
                .collect();
            if !paths.is_empty() {
                on_batch(paths.into_iter().collect());
            }
        }
    });
    Ok(ProjectWatch { _watcher: watcher })
}

fn load_ignore(root: &Path) -> Gitignore {
    let mut b = GitignoreBuilder::new(root);
    let _ = b.add(root.join(".gitignore"));
    let _ = b.add(root.join(".git/info/exclude"));
    b.build().unwrap_or_else(|_| Gitignore::empty())
}

/// The project-relative path to report, or None for ignored paths.
pub fn relevant(root: &Path, ignore: &Gitignore, p: &Path) -> Option<String> {
    let rel = p.strip_prefix(root).ok()?;
    if rel.as_os_str().is_empty() {
        return None;
    }
    if rel
        .components()
        .any(|c| ALWAYS_SKIP.contains(&c.as_os_str().to_string_lossy().as_ref()))
    {
        return None;
    }
    // A deleted path has no metadata: judge it as a file, and also by its parents.
    let is_dir = p.is_dir();
    if ignore.matched_path_or_any_parents(rel, is_dir).is_ignore() {
        return None;
    }
    Some(rel.to_string_lossy().replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn filters_git_and_ignored_paths() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        std::fs::write(r.join(".gitignore"), "dist/\n*.log\n").unwrap();
        let ig = load_ignore(r);
        assert_eq!(
            relevant(r, &ig, &r.join("src/a.ts")).as_deref(),
            Some("src/a.ts")
        );
        assert_eq!(relevant(r, &ig, &r.join(".git/index")), None);
        assert_eq!(relevant(r, &ig, &r.join("node_modules/x/i.js")), None);
        assert_eq!(relevant(r, &ig, &r.join("dist/app.js")), None);
        assert_eq!(relevant(r, &ig, &r.join("debug.log")), None);
        assert_eq!(relevant(r, &ig, r), None);
    }

    #[tokio::test]
    async fn reports_a_batch_for_new_files() {
        let d = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(d.path()).unwrap();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let s2 = seen.clone();
        let _w = watch(&root, move |paths| s2.lock().unwrap().extend(paths)).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("build/out.js"), "x").unwrap();
        std::fs::write(root.join("new.py"), "x = 1\n").unwrap();
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            if seen.lock().unwrap().iter().any(|p| p == "new.py") {
                break;
            }
        }
        let got = seen.lock().unwrap().clone();
        assert!(got.contains(&"new.py".to_string()), "{got:?}");
        assert!(!got.iter().any(|p| p.starts_with("build")), "{got:?}");
    }
}
