//! The project's file list in one call, for the explorer and quick open. Walking with the
//! `ignore` crate respects .gitignore (and .ignore, global excludes), so build output and
//! dependencies don't crowd out the code. Ignored entries are still listed one level deep, so
//! `.env` or `dist/` show up (greyed) and an ignored folder can be opened on demand.

use ignore::WalkBuilder;
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;

/// Files the index stops at; the UI says the list is partial past this.
const MAX_FILES: usize = 50_000;

/// Never listed, ignored or not: version control internals and OS litter.
fn hidden(name: &str) -> bool {
    matches!(name, ".git" | ".DS_Store" | ".hg" | ".svn")
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FilesIndex {
    /// Project-relative file paths, '/'-separated, sorted.
    files: Vec<String>,
    /// Project-relative folder paths, sorted.
    dirs: Vec<String>,
    /// Entries (files and folders) that .gitignore excludes. Their folders' contents are not
    /// listed; the UI loads them with fs_list when opened.
    ignored: Vec<String>,
    truncated: bool,
}

fn rel(root: &Path, p: &Path) -> Option<String> {
    let r = p
        .strip_prefix(root)
        .ok()?
        .to_string_lossy()
        .replace('\\', "/");
    (!r.is_empty()).then_some(r)
}

#[tauri::command]
pub async fn files_index(root: String) -> Result<FilesIndex, String> {
    tauri::async_runtime::spawn_blocking(move || index(Path::new(&root)))
        .await
        .map_err(|e| e.to_string())?
}

fn index(root: &Path) -> Result<FilesIndex, String> {
    if !root.is_dir() {
        return Err(format!("{} is not a folder", root.display()));
    }
    let mut out = FilesIndex::default();
    let mut dirs = BTreeSet::new();
    let walk = WalkBuilder::new(root)
        .hidden(false)
        .parents(true)
        .require_git(false)
        .filter_entry(|e| !hidden(&e.file_name().to_string_lossy()))
        .build();
    for entry in walk.flatten() {
        let Some(r) = rel(root, entry.path()) else {
            continue;
        };
        if entry.file_type().is_some_and(|t| t.is_dir()) {
            dirs.insert(r);
        } else {
            if out.files.len() >= MAX_FILES {
                out.truncated = true;
                break;
            }
            out.files.push(r);
        }
    }
    // One level of what the walk skipped: anything on disk in a listed folder that the
    // index does not have is ignored.
    let listed: BTreeSet<&str> = out
        .files
        .iter()
        .map(String::as_str)
        .chain(dirs.iter().map(String::as_str))
        .collect();
    let mut ignored = Vec::new();
    for dir in std::iter::once(String::new()).chain(dirs.iter().cloned()) {
        let Ok(rd) = std::fs::read_dir(root.join(&dir)) else {
            continue;
        };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if hidden(&name) {
                continue;
            }
            let path = if dir.is_empty() {
                name
            } else {
                format!("{dir}/{name}")
            };
            if !listed.contains(path.as_str()) {
                ignored.push((path, e.file_type().is_ok_and(|t| t.is_dir())));
            }
        }
    }
    if !out.truncated {
        for (p, is_dir) in ignored {
            if is_dir {
                dirs.insert(p.clone());
            } else {
                out.files.push(p.clone());
            }
            out.ignored.push(p);
        }
    }
    out.files.sort();
    out.ignored.sort();
    out.dirs = dirs.into_iter().collect();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn respects_gitignore_and_lists_ignored_one_level() {
        let t = std::env::temp_dir().join(format!("veeria-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&t);
        for d in ["src/a", "target/debug", ".git", "node_modules/x"] {
            std::fs::create_dir_all(t.join(d)).unwrap();
        }
        for f in [
            "src/a/m.rs",
            "src/lib.rs",
            "target/debug/bin",
            ".env",
            "README.md",
            ".git/HEAD",
            "node_modules/x/i.js",
        ] {
            std::fs::write(t.join(f), "x").unwrap();
        }
        std::fs::write(t.join(".gitignore"), "target/\n.env\nnode_modules\n").unwrap();
        let ix = index(&t).unwrap();
        assert_eq!(
            ix.files,
            vec![
                ".env",
                ".gitignore",
                "README.md",
                "src/a/m.rs",
                "src/lib.rs"
            ]
        );
        assert_eq!(ix.dirs, vec!["node_modules", "src", "src/a", "target"]);
        assert_eq!(ix.ignored, vec![".env", "node_modules", "target"]);
        assert!(!ix.truncated);
        std::fs::remove_dir_all(&t).unwrap();
    }
}
