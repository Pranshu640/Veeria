//! Project-wide text search for the Search panel. Walks the project with the
//! same rules git uses (.gitignore, .git/info/exclude, global excludes), skips
//! binary and very large files, and stops at a hit cap.

use anyhow::{anyhow, Result};
use std::path::Path;
use veeria_protocol::{SearchHit, SearchResult};

pub const SEARCH_CAP: usize = 2000;
/// Files larger than this are skipped (minified bundles, data dumps).
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Long lines are cut around the match so one minified line can't flood the UI.
const MAX_LINE_CHARS: usize = 400;

pub fn run(
    root: &Path,
    query: &str,
    regex: bool,
    case_sensitive: bool,
    glob: Option<&str>,
    cap: usize,
) -> Result<SearchResult> {
    if query.is_empty() {
        return Ok(SearchResult {
            hits: vec![],
            truncated: false,
        });
    }
    let pattern = if regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    let re = regex::RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .size_limit(1 << 22)
        .build()
        .map_err(|e| anyhow!("invalid regex: {e}"))?;
    let filter = match glob.map(str::trim).filter(|g| !g.is_empty()) {
        Some(g) => {
            let mut b = globset::GlobSetBuilder::new();
            for part in g.split(',').map(str::trim).filter(|p| !p.is_empty()) {
                // "*.ts" should match in any folder, as in VS Code's include box.
                let p = if part.contains('/') {
                    part.to_string()
                } else {
                    format!("**/{part}")
                };
                b.add(globset::Glob::new(&p).map_err(|e| anyhow!("invalid glob: {e}"))?);
            }
            Some(b.build()?)
        }
        None => None,
    };

    let mut hits = vec![];
    let mut truncated = false;
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(true)
        .require_git(false)
        .filter_entry(|e| {
            let n = e.file_name();
            n != ".git" && n != "node_modules"
        })
        .sort_by_file_path(|a, b| a.cmp(b))
        .build();
    'files: for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let rel = match path.strip_prefix(root) {
            Ok(r) => r.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        if let Some(f) = &filter {
            if !f.is_match(&rel) {
                continue;
            }
        }
        if entry
            .metadata()
            .map(|m| m.len() > MAX_FILE_BYTES)
            .unwrap_or(true)
        {
            continue;
        }
        let Ok(bytes) = std::fs::read(path) else {
            continue;
        };
        if bytes.iter().take(8000).any(|b| *b == 0) {
            continue; // binary
        }
        let text = String::from_utf8_lossy(&bytes);
        for (i, line) in text.lines().enumerate() {
            if let Some(m) = re.find(line) {
                if hits.len() >= cap {
                    truncated = true;
                    break 'files;
                }
                let col = line[..m.start()].chars().count() as u32 + 1;
                hits.push(SearchHit {
                    path: rel.clone(),
                    line: i as u32 + 1,
                    col,
                    text: clip(line, m.start()),
                });
            }
        }
    }
    Ok(SearchResult { hits, truncated })
}

fn clip(line: &str, at: usize) -> String {
    if line.chars().count() <= MAX_LINE_CHARS {
        return line.to_string();
    }
    let start = line[..at].chars().count().saturating_sub(80);
    line.chars().skip(start).take(MAX_LINE_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_text_and_respects_gitignore() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        std::fs::write(r.join(".gitignore"), "dist/\n").unwrap();
        std::fs::create_dir_all(r.join("src")).unwrap();
        std::fs::create_dir_all(r.join("dist")).unwrap();
        std::fs::write(
            r.join("src/a.ts"),
            "const total = 1;\nfunction Total() {}\n",
        )
        .unwrap();
        std::fs::write(r.join("src/b.py"), "total = 2\n").unwrap();
        std::fs::write(r.join("dist/a.js"), "const total = 1;\n").unwrap();

        let res = run(r, "total", false, false, None, 100).unwrap();
        let paths: Vec<_> = res
            .hits
            .iter()
            .map(|h| (h.path.as_str(), h.line, h.col))
            .collect();
        assert_eq!(
            paths,
            vec![("src/a.ts", 1, 7), ("src/a.ts", 2, 10), ("src/b.py", 1, 1)]
        );

        let res = run(r, "total", false, true, Some("*.ts"), 100).unwrap();
        assert_eq!(res.hits.len(), 1);

        let res = run(r, r"function \w+", true, true, None, 100).unwrap();
        assert_eq!(res.hits[0].text, "function Total() {}");

        let res = run(r, "total", false, false, None, 2).unwrap();
        assert!(res.truncated);
        assert_eq!(res.hits.len(), 2);

        assert!(run(r, "(", true, false, None, 10).is_err());
    }
}
