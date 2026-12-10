//! Turning a proposed file into reviewable hunks, classifying the tool-proven
//! mechanical ones, and applying decisions back into file text.

use similar::{DiffOp, TextDiff};
use std::collections::HashSet;
use veeria_protocol::{HunkDecision, LineRange};

/// A raw change between two versions of a file, before annotation.
#[derive(Debug, Clone, PartialEq)]
pub struct RawHunk {
    /// 1-based inclusive range in `before`. Insertions have end = start - 1.
    pub range: LineRange,
    pub old_text: String,
    pub new_text: String,
    /// 1-based line in `after` where new_text starts (for symbol lookup).
    pub new_start: u32,
    pub new_len: u32,
}

fn split_lines(s: &str) -> Vec<&str> {
    // Keep it simple and stable: lines without terminators.
    s.split_inclusive('\n')
        .map(|l| l.strip_suffix('\n').unwrap_or(l))
        .collect()
}

/// Line-level hunks between `before` and `after`. Changes separated by fewer than
/// `merge_gap` unchanged lines are merged into one hunk.
pub fn compute(before: &str, after: &str) -> Vec<RawHunk> {
    let a = split_lines(before);
    let b = split_lines(after);
    let diff = TextDiff::configure()
        .algorithm(similar::Algorithm::Patience)
        .diff_slices(&a, &b);
    let mut out: Vec<RawHunk> = vec![];
    let mut cur: Option<(usize, usize, usize, usize)> = None; // old_start, old_end(excl), new_start, new_end(excl)
    let flush = |c: (usize, usize, usize, usize), out: &mut Vec<RawHunk>| {
        let (os, oe, ns, ne) = c;
        out.push(RawHunk {
            range: LineRange {
                start: os as u32 + 1,
                end: oe as u32,
            },
            old_text: a[os..oe].join("\n"),
            new_text: b[ns..ne].join("\n"),
            new_start: ns as u32 + 1,
            new_len: (ne - ns) as u32,
        });
    };
    for op in diff.ops() {
        match *op {
            DiffOp::Equal { old_index, len, .. } => {
                // A single blank/brace line between two edits does not split a hunk.
                let trivial = len == 1 && a[old_index].trim().chars().all(|c| !c.is_alphanumeric());
                if let Some(c) = cur.take() {
                    if trivial {
                        cur = Some(c);
                        continue;
                    }
                    flush(c, &mut out);
                }
            }
            DiffOp::Delete {
                old_index,
                old_len,
                new_index,
            } => extend(&mut cur, old_index, old_len, new_index, 0),
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => extend(&mut cur, old_index, 0, new_index, new_len),
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => extend(&mut cur, old_index, old_len, new_index, new_len),
        }
    }
    if let Some(c) = cur {
        flush(c, &mut out);
    }
    out
}

fn extend(
    cur: &mut Option<(usize, usize, usize, usize)>,
    oi: usize,
    ol: usize,
    ni: usize,
    nl: usize,
) {
    match cur {
        Some(c) => {
            c.1 = c.1.max(oi + ol);
            c.3 = c.3.max(ni + nl);
        }
        None => *cur = Some((oi, oi + ol, ni, ni + nl)),
    }
}

/// Why a hunk is mechanical, if a tool can prove it does not change behaviour.
/// `indent_matters` is true for languages where leading whitespace is syntax (Python).
pub fn mechanical_reason(
    h: &RawHunk,
    before: &str,
    after: &str,
    indent_matters: bool,
) -> Option<&'static str> {
    let norm = |s: &str| tokens(s, indent_matters);
    if norm(&h.old_text) == norm(&h.new_text) {
        return Some("whitespace and formatting only");
    }
    // Import reordering (possibly mixed with formatting): the file's import set is
    // unchanged and the non-import code differs only in whitespace.
    let imports = |s: &str| -> HashSet<String> {
        s.lines()
            .filter(|l| is_import(l))
            .map(|l| l.trim().to_string())
            .collect()
    };
    let code = |s: &str| -> String {
        norm(
            &s.lines()
                .filter(|l| !is_import(l))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    };
    let touches_imports = h.old_text.lines().chain(h.new_text.lines()).any(is_import);
    if touches_imports
        && code(&h.old_text) == code(&h.new_text)
        && imports(before) == imports(after)
    {
        return Some("import order only");
    }
    None
}

/// Token stream of code, ignoring whitespace between tokens. With `indent_matters`,
/// each non-blank line's indentation width is kept as a token.
fn tokens(s: &str, indent_matters: bool) -> String {
    use std::sync::OnceLock;
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(r#"[A-Za-z0-9_$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S"#).unwrap()
    });
    let mut out = String::new();
    for line in s.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if indent_matters {
            out.push_str(&format!("<{}>", line.len() - line.trim_start().len()));
        }
        for m in re.find_iter(line) {
            out.push_str(m.as_str());
            out.push('\u{1}');
        }
    }
    out
}

fn is_import(l: &str) -> bool {
    let t = l.trim_start();
    t.starts_with("import ")
        || t.starts_with("from ") && t.contains(" import ")
        || t.starts_with("use ") && t.ends_with(';')
        || t.starts_with("const ") && t.contains("= require(")
}

/// A hunk decision as needed to rebuild the file.
pub struct Decided<'a> {
    pub range: &'a LineRange,
    pub old_text: &'a str,
    pub new_text: &'a str,
    pub decision: HunkDecision,
    pub user_text: Option<&'a str>,
}

/// Rebuilds the file from `before` and decided hunks. Rejected and pending hunks keep
/// the old text; accepted take the proposal; edited take the person's text.
pub fn apply(before: &str, hunks: &[Decided]) -> String {
    let lines = split_lines(before);
    let trailing_newline = before.ends_with('\n') || before.is_empty();
    let mut sorted: Vec<&Decided> = hunks.iter().collect();
    sorted.sort_by_key(|h| (h.range.start, h.range.end));
    let mut out: Vec<String> = vec![];
    let mut i = 0usize; // 0-based index into lines
    for h in sorted {
        let start = (h.range.start as usize).saturating_sub(1);
        while i < start && i < lines.len() {
            out.push(lines[i].to_string());
            i += 1;
        }
        let replacement = match h.decision {
            HunkDecision::Accepted => Some(h.new_text),
            HunkDecision::Edited => Some(h.user_text.unwrap_or(h.new_text)),
            HunkDecision::Rejected | HunkDecision::Pending => None,
        };
        let old_len = (h.range.end + 1).saturating_sub(h.range.start) as usize;
        match replacement {
            Some(t) => {
                if !t.is_empty() {
                    out.extend(split_lines(t).into_iter().map(String::from));
                }
                i += old_len;
            }
            None => {
                for _ in 0..old_len {
                    if i < lines.len() {
                        out.push(lines[i].to_string());
                    }
                    i += 1;
                }
            }
        }
    }
    while i < lines.len() {
        out.push(lines[i].to_string());
        i += 1;
    }
    let mut s = out.join("\n");
    if trailing_newline && !s.is_empty() {
        s.push('\n');
    }
    s
}

/// Applies search/replace edits (OpenCode-style) to text. Each old string must match
/// exactly once unless replace_all is set.
pub fn apply_edits(text: &str, edits: &[(String, String, bool)]) -> Result<String, String> {
    let mut s = text.to_string();
    for (n, (old, new, all)) in edits.iter().enumerate() {
        if old.is_empty() {
            if s.is_empty() {
                s = new.clone();
                continue;
            }
            return Err(format!(
                "edit {}: oldString is empty but the file is not; use content for a whole new file",
                n + 1
            ));
        }
        let count = s.matches(old.as_str()).count();
        match (count, all) {
            (0, _) => return Err(format!("edit {}: oldString was not found in the file; re-read the file and copy it exactly", n + 1)),
            (1, _) | (_, true) => s = s.replace(old.as_str(), new),
            _ => return Err(format!("edit {}: oldString matches {count} places; include more surrounding lines", n + 1)),
        }
    }
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hunks_and_apply_roundtrip() {
        let before = "a\nb\nc\nd\ne\nf\ng\n";
        let after = "a\nB\nc\nd\ne\nf2\nf3\ng\nh\n";
        let hs = compute(before, after);
        assert_eq!(hs.len(), 3, "{hs:#?}");
        assert_eq!(hs[0].range, LineRange { start: 2, end: 2 });
        assert_eq!(hs[1].old_text, "f");
        assert_eq!(hs[1].new_text, "f2\nf3");
        assert_eq!(hs[2].range, LineRange { start: 8, end: 7 }); // insertion at end
        let decided: Vec<Decided> = hs
            .iter()
            .map(|h| Decided {
                range: &h.range,
                old_text: &h.old_text,
                new_text: &h.new_text,
                decision: HunkDecision::Accepted,
                user_text: None,
            })
            .collect();
        assert_eq!(apply(before, &decided), after);
        // Reject the middle one, edit the last.
        let decided = vec![
            Decided {
                range: &hs[0].range,
                old_text: &hs[0].old_text,
                new_text: &hs[0].new_text,
                decision: HunkDecision::Accepted,
                user_text: None,
            },
            Decided {
                range: &hs[1].range,
                old_text: &hs[1].old_text,
                new_text: &hs[1].new_text,
                decision: HunkDecision::Rejected,
                user_text: None,
            },
            Decided {
                range: &hs[2].range,
                old_text: &hs[2].old_text,
                new_text: &hs[2].new_text,
                decision: HunkDecision::Edited,
                user_text: Some("H"),
            },
        ];
        assert_eq!(apply(before, &decided), "a\nB\nc\nd\ne\nf\ng\nH\n");
    }

    #[test]
    fn new_file_is_one_insertion() {
        let hs = compute("", "x\ny\n");
        assert_eq!(hs.len(), 1);
        assert_eq!(hs[0].range, LineRange { start: 1, end: 0 });
        let d = [Decided {
            range: &hs[0].range,
            old_text: "",
            new_text: &hs[0].new_text,
            decision: HunkDecision::Accepted,
            user_text: None,
        }];
        assert_eq!(apply("", &d), "x\ny\n");
    }

    #[test]
    fn deletion_applies() {
        let before = "a\nb\nc\n";
        let hs = compute(before, "a\nc\n");
        let d = [Decided {
            range: &hs[0].range,
            old_text: &hs[0].old_text,
            new_text: &hs[0].new_text,
            decision: HunkDecision::Accepted,
            user_text: None,
        }];
        assert_eq!(apply(before, &d), "a\nc\n");
    }

    #[test]
    fn mechanical_detection() {
        let before = "import b from 'b'\nimport a from 'a'\nfunction f(){return 1}\n";
        let after = "import a from 'a'\nimport b from 'b'\nfunction f() {\n  return 1\n}\n";
        let hs = compute(before, after);
        let reasons: Vec<_> = hs
            .iter()
            .map(|h| mechanical_reason(h, before, after, false))
            .collect();
        assert!(reasons.iter().all(|r| r.is_some()), "{hs:#?} {reasons:?}");
        let real = compute("x = 1\n", "x = 2\n");
        assert_eq!(
            mechanical_reason(&real[0], "x = 1\n", "x = 2\n", true),
            None
        );
        // Python indentation is syntax: re-indenting is not mechanical.
        let (b, a) = ("if x:\n    y()\nz()\n", "if x:\n    y()\n    z()\n");
        let hs = compute(b, a);
        assert_eq!(mechanical_reason(&hs[0], b, a, true), None);
        // Strings keep their inner spaces.
        let (b, a) = ("s = 'a b'\n", "s = 'ab'\n");
        assert_eq!(mechanical_reason(&compute(b, a)[0], b, a, false), None);
    }

    #[test]
    fn search_replace_edits() {
        let t = "def f():\n    return 1\n";
        assert_eq!(
            apply_edits(t, &[("return 1".into(), "return 2".into(), false)]).unwrap(),
            "def f():\n    return 2\n"
        );
        assert!(apply_edits(t, &[("nope".into(), "x".into(), false)]).is_err());
    }
}

// ---- Dependencies between hunks of one step (VEE-031) ----

fn def_patterns() -> &'static [regex::Regex] {
    use std::sync::OnceLock;
    static RES: OnceLock<Vec<regex::Regex>> = OnceLock::new();
    RES.get_or_init(|| {
        [
            // Python and JS/TS definitions anywhere on a line.
            r"(?m)^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)",
            r"(?m)^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)",
            r"(?m)^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)",
            // Module-level assignment (Python constants, `X: int = 1`).
            r"(?m)^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=[^=]",
            // `import a, b as c` and `from m import a, b as c`.
            r"(?m)^\s*(?:from\s+\S+\s+)?import\s+\(?([\w\s,]+?)\)?\s*$",
            // JS/TS `import x, { a, b as c } from '...'`.
            r#"(?m)^\s*import\s+(?:type\s+)?([^'"]+?)\s+from\s+['"]"#,
        ]
        .iter()
        .map(|p| regex::Regex::new(p).unwrap())
        .collect()
    })
}

/// Names a piece of code defines (functions, classes, constants, imports).
pub fn defined_names(text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let pats = def_patterns();
    for (i, re) in pats.iter().enumerate() {
        for c in re.captures_iter(text) {
            let m = c.get(1).map(|m| m.as_str()).unwrap_or("");
            if i >= 4 {
                // Import lists: the bound name is the alias when there is one.
                for part in m.split([',', '{', '}']) {
                    let part = part.trim();
                    if part.is_empty() || part == "*" || part.starts_with("* as") && part.len() < 6
                    {
                        continue;
                    }
                    let name = part.rsplit(" as ").next().unwrap_or(part).trim();
                    let name = name.trim_start_matches("type ").trim();
                    if is_ident(name) {
                        out.insert(name.to_string());
                    }
                }
            } else if is_ident(m) {
                out.insert(m.to_string());
            }
        }
    }
    out
}

fn is_ident(s: &str) -> bool {
    let mut c = s.chars();
    matches!(c.next(), Some(ch) if ch.is_alphabetic() || ch == '_' || ch == '$')
        && c.all(|ch| ch.is_alphanumeric() || ch == '_' || ch == '$')
}

/// Names a piece of code reads: identifiers outside strings and comments, not
/// after a `.` (attribute access).
pub fn used_names(text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let b: Vec<char> = text.chars().collect();
    let mut i = 0;
    let mut prev_sig = ' ';
    while i < b.len() {
        let c = b[i];
        if c == '#' || (c == '/' && b.get(i + 1) == Some(&'/')) {
            while i < b.len() && b[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '"' || c == '\'' || c == '`' {
            // Skip the string (triple quotes too). JS template holes are read;
            // Python f-string holes are not (a missed dependency, never a false one).
            let q = c;
            let triple = b.get(i + 1) == Some(&q) && b.get(i + 2) == Some(&q);
            i += if triple { 3 } else { 1 };
            while i < b.len() {
                if b[i] == '\\' {
                    i += 2;
                    continue;
                }
                if b[i] == q && (!triple || (b.get(i + 1) == Some(&q) && b.get(i + 2) == Some(&q)))
                {
                    i += if triple { 3 } else { 1 };
                    break;
                }
                if !triple && q != '`' && b[i] == '\n' {
                    break;
                }
                if q == '`' && b[i] == '$' && b.get(i + 1) == Some(&'{') {
                    // Template literal hole: its code reads names too.
                    let start = i + 2;
                    let mut depth = 1;
                    let mut j = start;
                    while j < b.len() && depth > 0 {
                        match b[j] {
                            '{' => depth += 1,
                            '}' => depth -= 1,
                            _ => {}
                        }
                        j += 1;
                    }
                    let inner: String = b[start..j.saturating_sub(1).max(start)].iter().collect();
                    out.extend(used_names(&inner));
                    i = j;
                    continue;
                }
                i += 1;
            }
            prev_sig = q;
            continue;
        }
        if c.is_alphabetic() || c == '_' || c == '$' {
            let s = i;
            while i < b.len() && (b[i].is_alphanumeric() || b[i] == '_' || b[i] == '$') {
                i += 1;
            }
            if prev_sig != '.' {
                out.insert(b[s..i].iter().collect());
            }
            prev_sig = 'a';
            continue;
        }
        if !c.is_whitespace() {
            prev_sig = c;
        }
        i += 1;
    }
    out
}

/// For each hunk, the other hunks of the same step whose new definitions it
/// uses, with the names. A name the file already defined before the step does
/// not count: rejecting the hunk that redefines it leaves the old one.
pub fn dependencies(
    before: &str,
    hunks: &[(String, String, String)],
) -> Vec<Vec<(String, Vec<String>)>> {
    let existing = defined_names(before);
    let defs: Vec<HashSet<String>> = hunks
        .iter()
        .map(|(_, old, new)| {
            let old_defs = defined_names(old);
            defined_names(new)
                .into_iter()
                .filter(|n| !old_defs.contains(n) && !existing.contains(n))
                .collect()
        })
        .collect();
    hunks
        .iter()
        .enumerate()
        .map(|(bi, (_, _, new))| {
            let uses = used_names(new);
            let mut deps = vec![];
            for (ai, (aid, _, _)) in hunks.iter().enumerate() {
                if ai == bi {
                    continue;
                }
                let mut names: Vec<String> = defs[ai]
                    .iter()
                    .filter(|n| uses.contains(*n) && !defs[bi].contains(*n))
                    .cloned()
                    .collect();
                if !names.is_empty() {
                    names.sort();
                    deps.push((aid.clone(), names));
                }
            }
            deps
        })
        .collect()
}

#[cfg(test)]
mod dep_tests {
    use super::*;

    fn h(id: &str, old: &str, new: &str) -> (String, String, String) {
        (id.into(), old.into(), new.into())
    }

    #[test]
    fn python_constant_used_by_a_function() {
        let before = "def total(items):\n    return sum(items)\n";
        let hs = vec![
            h("a", "", "TAX_RATE = 0.2\n"),
            h(
                "b",
                "    return sum(items)\n",
                "    return sum(items) * (1 + TAX_RATE)\n",
            ),
            h(
                "c",
                "",
                "# a comment that says TAX_RATE\nprint('TAX_RATE')\n",
            ),
        ];
        let d = dependencies(before, &hs);
        assert!(d[0].is_empty());
        assert_eq!(d[1], vec![("a".to_string(), vec!["TAX_RATE".to_string()])]);
        assert!(
            d[2].is_empty(),
            "strings and comments are not uses: {:?}",
            d[2]
        );
    }

    #[test]
    fn existing_names_and_attributes_do_not_count() {
        let before = "LIMIT = 3\n";
        let hs = vec![
            h("a", "LIMIT = 3\n", "LIMIT = 5\ndef helper():\n    pass\n"),
            h("b", "", "x = LIMIT + obj.helper()\n"),
            h("c", "", "y = helper()\n"),
        ];
        let d = dependencies(before, &hs);
        assert!(d[1].is_empty(), "{:?}", d[1]);
        assert_eq!(d[2], vec![("a".to_string(), vec!["helper".to_string()])]);
    }

    #[test]
    fn typescript_imports_and_functions() {
        let hs = vec![
            h(
                "a",
                "",
                "import { formatPrice as fp, round } from './money'\n",
            ),
            h(
                "b",
                "",
                "export function label(p: number) {\n  return `${fp(p)}`\n}\n",
            ),
            h("c", "", "const total = round(1.5)\n"),
        ];
        let d = dependencies("", &hs);
        assert_eq!(d[2], vec![("a".to_string(), vec!["round".to_string()])]);
        // Names inside template-literal holes count.
        assert_eq!(d[1], vec![("a".to_string(), vec!["fp".to_string()])]);
        assert!(defined_names("import a, b as c\n").contains("c"));
        assert!(defined_names("from m import (x, y as z)\n").contains("z"));
    }
}
