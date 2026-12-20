//! Instructions a project keeps for coding agents. veeria's own file is
//! `.veeria/guidelines.md`; many repos already have `AGENTS.md` or `CLAUDE.md` at the
//! root for other tools, and the agent reads those too. A vendor CLI that loads one of
//! them from its working folder by itself is not given it twice.

use crate::agents::Kind;
use std::path::Path;

/// Rule files, in the order the agent sees them.
pub const FILES: [&str; 3] = [".veeria/guidelines.md", "AGENTS.md", "CLAUDE.md"];

/// Longest part of one file the agent gets; repos sometimes keep long manuals there.
const MAX_CHARS: usize = 24_000;

/// Files the agent behind `kind` already loads from the project root.
fn loaded_by(kind: Option<Kind>) -> &'static [&'static str] {
    match kind {
        Some(Kind::Codex) => &["AGENTS.md"],
        Some(Kind::ClaudeCode) => &["CLAUDE.md"],
        _ => &[],
    }
}

/// The project's rules for the agent behind `kind` (None for OpenCode), one section per
/// file, or None when the project has none.
pub fn read(root: &Path, kind: Option<Kind>) -> Option<String> {
    let skip = loaded_by(kind);
    let mut seen: Vec<String> = vec![];
    let mut out = String::new();
    for name in FILES {
        if skip.contains(&name) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(root.join(name)) else {
            continue;
        };
        let text = text.trim();
        // CLAUDE.md is often a copy of (or a link to) AGENTS.md.
        if text.is_empty() || seen.iter().any(|s| s == text) {
            continue;
        }
        seen.push(text.to_string());
        let shown: String = text.chars().take(MAX_CHARS).collect();
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&format!("### {name}\n\n{shown}"));
        if shown.len() < text.len() {
            out.push_str(&format!(
                "\n\n[veeria] {name} is longer; the rest was left out. Read the file for more."
            ));
        }
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let p = d.path().join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        d
    }

    #[test]
    fn reads_every_rules_file_in_order() {
        let d = project(&[
            ("AGENTS.md", "Use pnpm."),
            (".veeria/guidelines.md", "Auth is risky."),
            ("CLAUDE.md", "Run tests."),
        ]);
        let r = read(d.path(), None).unwrap();
        let g = r.find("### .veeria/guidelines.md").unwrap();
        let a = r.find("### AGENTS.md\n\nUse pnpm.").unwrap();
        let c = r.find("### CLAUDE.md\n\nRun tests.").unwrap();
        assert!(g < a && a < c);
    }

    #[test]
    fn none_without_rules() {
        let d = project(&[("README.md", "hi"), ("AGENTS.md", "  \n")]);
        assert_eq!(read(d.path(), None), None);
    }

    #[test]
    fn a_cli_does_not_get_the_file_it_loads_itself() {
        let d = project(&[("AGENTS.md", "Use pnpm."), ("CLAUDE.md", "Run tests.")]);
        let codex = read(d.path(), Some(Kind::Codex)).unwrap();
        assert!(!codex.contains("Use pnpm.") && codex.contains("Run tests."));
        let claude = read(d.path(), Some(Kind::ClaudeCode)).unwrap();
        assert!(claude.contains("Use pnpm.") && !claude.contains("Run tests."));
    }

    #[test]
    fn a_copy_is_given_once_and_long_files_are_cut() {
        let long = "x".repeat(MAX_CHARS + 10);
        let d = project(&[("AGENTS.md", &long), ("CLAUDE.md", &long)]);
        let r = read(d.path(), None).unwrap();
        assert_eq!(r.matches("### ").count(), 1);
        assert!(r.contains("the rest was left out"));
        assert!(r.len() < MAX_CHARS + 200);
    }
}
