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

/// Lines without terminators, the way an editor numbers them: a text that ends
/// with a newline has an empty last line. Joining with "\n" gives the exact text
/// back, so a change to only the final newline is a change to that last line.
fn split_lines(s: &str) -> Vec<&str> {
    s.split('\n').collect()
}

/// Lines of a hunk's replacement text. The empty text is no lines at all (a
/// deletion); `compute` never leaves a hunk whose new side is one empty line.
fn text_lines(s: &str) -> Vec<&str> {
    if s.is_empty() {
        vec![]
    } else {
        split_lines(s)
    }
}

/// Line-level hunks between `before` and `after`. Changes separated by fewer than
/// `merge_gap` unchanged lines are merged into one hunk.
pub fn compute(before: &str, after: &str) -> Vec<RawHunk> {
    let a = split_lines(before);
    let b = split_lines(after);
    let diff = TextDiff::configure()
        .algorithm(similar::Algorithm::Patience)
        .diff_slices(&a, &b);
    let mut spans: Vec<Span> = vec![];
    let mut cur: Option<Span> = None;
    // Positions come from the ops' lengths, in order. The index an op reports for
    // the side it does not touch is not always where that side stands.
    let (mut oi, mut ni) = (0usize, 0usize);
    for op in diff.ops() {
        let (ol, nl) = match *op {
            DiffOp::Equal { len, .. } => {
                // A single blank/brace line between two edits does not split a hunk.
                let trivial = len == 1 && a[oi].trim().chars().all(|c| !c.is_alphanumeric());
                oi += len;
                ni += len;
                if let Some(c) = cur.take() {
                    if trivial {
                        cur = Some(c);
                        continue;
                    }
                    spans.push(c);
                }
                continue;
            }
            DiffOp::Delete { old_len, .. } => (old_len, 0),
            DiffOp::Insert { new_len, .. } => (0, new_len),
            DiffOp::Replace {
                old_len, new_len, ..
            } => (old_len, new_len),
        };
        extend(&mut cur, oi, ol, ni, nl);
        oi += ol;
        ni += nl;
    }
    if let Some(c) = cur {
        spans.push(c);
    }
    widen_blank_only(&mut spans, &a, &b);
    spans
        .into_iter()
        .map(|(os, oe, ns, ne)| RawHunk {
            range: LineRange {
                start: os as u32 + 1,
                end: oe as u32,
            },
            old_text: a[os..oe].join("\n"),
            new_text: b[ns..ne].join("\n"),
            new_start: ns as u32 + 1,
            new_len: (ne - ns) as u32,
        })
        .collect()
}

/// old start, old end (exclusive), new start, new end (exclusive), 0-based.
type Span = (usize, usize, usize, usize);

/// A hunk whose new side is one empty line would have the empty text, which reads
/// as a deletion. Such a hunk takes in the unchanged line after it (or before it,
/// at the end of the file), so its text says what it does. A hunk that grows into
/// its neighbour merges with it.
fn widen_blank_only(spans: &mut Vec<Span>, a: &[&str], b: &[&str]) {
    for s in spans.iter_mut() {
        let (os, oe, ns, ne) = *s;
        if ne != ns + 1 || !b[ns].is_empty() {
            continue;
        }
        if oe < a.len() && ne < b.len() {
            *s = (os, oe + 1, ns, ne + 1);
        } else if os > 0 && ns > 0 {
            *s = (os - 1, oe, ns - 1, ne);
        }
    }
    let mut merged: Vec<Span> = vec![];
    for s in spans.drain(..) {
        match merged.last_mut() {
            Some(m) if s.0 <= m.1 && s.2 <= m.3 => {
                m.1 = m.1.max(s.1);
                m.3 = m.3.max(s.3);
            }
            _ => merged.push(s),
        }
    }
    *spans = merged;
}

fn extend(cur: &mut Option<Span>, oi: usize, ol: usize, ni: usize, nl: usize) {
    match cur {
        Some(c) => {
            c.1 = c.1.max(oi + ol);
            c.3 = c.3.max(ni + nl);
        }
        None => *cur = Some((oi, oi + ol, ni, ni + nl)),
    }
}

/// Why a hunk is mechanical, if a parser can prove it does not change behaviour.
///
/// Conservative by design (audit #3). The hunk is applied on its own to `before`,
/// both versions are parsed with the file's tree-sitter grammar, and the hunk is
/// mechanical only when both parse without errors and their syntax trees are
/// identical: the same node kinds in the same shape, the same token text, and the
/// exact same text for every literal and comment. So a moved line that changes a
/// statement boundary (ASI after `return`), a space inside a string or template, a
/// re-indent in Python, or any reordering (including imports, whose order is a side
/// effect) is never mechanical. Files without a first-class grammar (YAML, JSON,
/// Markdown, Kotlin, unknown extensions...) are never mechanical. A Go file whose
/// comments steer the compiler is not either: there a blank line can switch them off.
pub fn mechanical_reason(h: &RawHunk, before: &str, file: &str) -> Option<&'static str> {
    let lang = crate::graph::lang::Lang::from_path(file)?;
    let language = lang.ts_language()?;
    if lang == crate::graph::lang::Lang::Go && before.lines().any(go_directive) {
        return None;
    }
    let only = apply(
        before,
        &[Decided {
            range: &h.range,
            old_text: &h.old_text,
            new_text: &h.new_text,
            decision: HunkDecision::Accepted,
            user_text: None,
        }],
    );
    if only == before {
        return None;
    }
    let a = syntax_shape(&language, before)?;
    let b = syntax_shape(&language, &only)?;
    (a == b).then_some("whitespace and formatting only (parser-checked)")
}

/// Whether a Go line may steer the compiler: a build constraint, a `//go:`, `//line` or
/// `//export` directive, or an import of "C", whose comment is C code.
fn go_directive(line: &str) -> bool {
    let steers = |mark: &str| {
        line.match_indices(mark).any(|(i, _)| {
            let rest = &line[i + mark.len()..];
            ["go:", "line ", "export "]
                .iter()
                .any(|d| rest.starts_with(d))
                || rest.trim_start().starts_with("+build")
        })
    };
    steers("//") || steers("/*") || line.contains("\"C\"") || line.contains("`C`")
}

/// A canonical form of a file's syntax tree, or None when it does not parse cleanly.
fn syntax_shape(language: &tree_sitter::Language, text: &str) -> Option<Vec<String>> {
    let mut parser = tree_sitter::Parser::new();
    parser.set_language(language).ok()?;
    let tree = parser.parse(text, None)?;
    let root = tree.root_node();
    if root.has_error() {
        return None;
    }
    let mut out = vec![];
    // Everything the grammar skips between tokens must be plain ASCII whitespace:
    // a grammar may silently skip characters (such as U+200B) that the language
    // itself rejects, and those must never pass as formatting.
    let mut last = 0usize;
    let gap_ok = |gap: &str| {
        gap.bytes()
            .all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r'))
    };
    let mut stack = vec![(root, false)];
    while let Some((node, closing)) = stack.pop() {
        if closing {
            out.push(")".into());
            continue;
        }
        let kind = node.kind();
        let atomic = node.child_count() == 0
            || [
                "string",
                "template",
                "regex",
                "comment",
                "jsx_text",
                "heredoc",
                // Rust macros see how their tokens are spaced.
                "token_tree",
            ]
            .iter()
            .any(|k| kind.contains(k));
        if atomic {
            // Literals, comments and tokens are compared byte for byte.
            if !gap_ok(text.get(last..node.start_byte())?) {
                return None;
            }
            last = last.max(node.end_byte());
            let t = node.utf8_text(text.as_bytes()).ok()?;
            out.push(format!("{kind}:{t}"));
            continue;
        }
        out.push(format!("({kind}"));
        stack.push((node, true));
        let mut cursor = node.walk();
        let children: Vec<_> = node.children(&mut cursor).collect();
        for c in children.into_iter().rev() {
            stack.push((c, false));
        }
    }
    if !gap_ok(text.get(last..)?) {
        return None;
    }
    Some(out)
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
    let mut sorted: Vec<&Decided> = hunks.iter().collect();
    sorted.sort_by_key(|h| (h.range.start, h.range.end));
    let mut out: Vec<&str> = vec![];
    let mut i = 0usize; // 0-based index into lines
    for h in sorted {
        let start = (h.range.start as usize).saturating_sub(1);
        while i < start && i < lines.len() {
            out.push(lines[i]);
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
                out.extend(text_lines(t));
                i += old_len;
            }
            None => {
                for _ in 0..old_len {
                    if i < lines.len() {
                        out.push(lines[i]);
                    }
                    i += 1;
                }
            }
        }
    }
    while i < lines.len() {
        out.push(lines[i]);
        i += 1;
    }
    out.join("\n")
}

/// Applies search/replace edits (OpenCode-style) to text. Each old string must match
/// exactly once unless replace_all is set. When it doesn't match as written, a match that
/// differs only in white space, line endings or copied line numbers counts too, as long as
/// there is exactly one. Anything further off is refused, with the text that is there.
pub fn apply_edits(text: &str, edits: &[(String, String, bool)]) -> Result<String, String> {
    let mut s = text.to_string();
    for (n, (old, new, all)) in edits.iter().enumerate() {
        let n = n + 1;
        if old.is_empty() {
            if s.is_empty() {
                s = new.clone();
                continue;
            }
            return Err(format!("edit {n}: oldString is empty but the file is not; use content for a whole new file"));
        }
        let (old, new) = if s.contains("\r\n") {
            (crlf(old), crlf(new))
        } else {
            (old.clone(), new.clone())
        };
        match (s.matches(old.as_str()).count(), all) {
            (0, _) => {
                s = match near_match(&s, &old, &new) {
                    Near::One(applied) => applied,
                    Near::Many(lines) => {
                        return Err(format!("edit {n}: oldString was not found exactly, and differs only in white space from the text at lines {}; include more surrounding lines", list(&lines)))
                    }
                    Near::None => {
                        return Err(format!(
                            "edit {n}: oldString was not found in the file{}",
                            closest(&s, &old)
                        ))
                    }
                }
            }
            (1, _) | (_, true) => s = s.replace(old.as_str(), &new),
            (count, _) => {
                let lines: Vec<usize> = s
                    .match_indices(old.as_str())
                    .map(|(at, _)| line_at(&s, at))
                    .collect();
                return Err(format!("edit {n}: oldString matches {count} places (lines {}); include more surrounding lines, or set replaceAll", list(&lines)));
            }
        }
    }
    Ok(s)
}

/// The same text with Windows line endings.
pub fn crlf(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\n', "\r\n")
}

fn line_at(s: &str, byte: usize) -> usize {
    s[..byte].matches('\n').count() + 1
}

fn list(lines: &[usize]) -> String {
    let mut out: Vec<String> = lines.iter().take(8).map(|l| l.to_string()).collect();
    if lines.len() > 8 {
        out.push("…".into());
    }
    out.join(", ")
}

enum Near {
    One(String),
    Many(Vec<usize>),
    None,
}

fn indent(l: &str) -> &str {
    &l[..l.len() - l.trim_start().len()]
}

/// Lines without the numbers a read tool puts in front ("   12  code", "12: code",
/// "12| code"), when every line has one and they count up.
fn unnumbered(text: &str) -> Option<String> {
    let mut last = None;
    let mut out = vec![];
    for l in text.lines() {
        let t = l.trim_start();
        let digits = t.len() - t.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        let n: u64 = t[..digits].parse().ok()?;
        if last.is_some_and(|p| n != p + 1) {
            return None;
        }
        last = Some(n);
        let rest = &t[digits..];
        let code = ["  ", "\t", ": ", "| ", ":", "|"]
            .iter()
            .find_map(|sep| rest.strip_prefix(sep))
            .or_else(|| rest.is_empty().then_some(""))?;
        out.push(code);
    }
    (!out.is_empty()).then(|| out.join("\n"))
}

/// Finds `old` by whole lines, ignoring white space at line ends, then indentation. The
/// new text takes over the indentation of the place it goes to.
fn near_match(s: &str, old: &str, new: &str) -> Near {
    let bare = unnumbered(old);
    let new_bare = bare.as_ref().and_then(|_| unnumbered(new));
    let old = bare.as_deref().unwrap_or(old);
    let new = new_bare.as_deref().unwrap_or(new);
    let blank = |l: &&str| l.trim().is_empty();
    let old_all: Vec<&str> = old.lines().collect();
    let skip = old_all.iter().take_while(|l| blank(l)).count();
    let tail = old_all.iter().rev().take_while(|l| blank(l)).count();
    if skip + tail >= old_all.len() {
        return Near::None;
    }
    let want = &old_all[skip..old_all.len() - tail];
    // Too little to go on without an exact match.
    if want.iter().map(|l| l.trim().len()).sum::<usize>() < 6 {
        return Near::None;
    }
    let have: Vec<&str> = s.split_inclusive('\n').collect();
    let find = |same: &dyn Fn(&str, &str) -> bool| -> Vec<usize> {
        if want.len() > have.len() {
            return vec![];
        }
        (0..=have.len() - want.len())
            .filter(|&i| want.iter().zip(&have[i..]).all(|(w, h)| same(w, h)))
            .collect()
    };
    let mut at = find(&|w, h| w.trim_end() == h.trim_end());
    let mut shifted = false;
    if at.is_empty() {
        at = find(&|w, h| w.trim() == h.trim());
        shifted = true;
    }
    let &[i] = at.as_slice() else {
        return if at.is_empty() {
            Near::None
        } else {
            Near::Many(at.iter().map(|i| i + 1).collect())
        };
    };
    let new_all: Vec<&str> = new.lines().collect();
    let new_skip = new_all.iter().take(skip).take_while(|l| blank(l)).count();
    let new_tail = new_all[new_skip..]
        .iter()
        .rev()
        .take(tail)
        .take_while(|l| blank(l))
        .count();
    let new_lines = &new_all[new_skip..new_all.len() - new_tail];
    let lines: Vec<String> = if shifted {
        let (from, to) = (indent(want[0]), indent(have[i]));
        match reindent(new_lines, want, &have[i..i + want.len()], from, to) {
            Some(l) => l,
            // The model's indentation is uneven compared to the file's.
            None => return Near::None,
        }
    } else {
        new_lines.iter().map(|l| l.to_string()).collect()
    };
    let last = have[i + want.len() - 1];
    let end = if last.ends_with("\r\n") {
        "\r\n"
    } else if last.ends_with('\n') {
        "\n"
    } else {
        ""
    };
    let sep = if s.contains("\r\n") { "\r\n" } else { "\n" };
    let mut out: String = have[..i].concat();
    if !lines.is_empty() {
        out.push_str(&lines.join(sep));
        out.push_str(end);
    }
    out.push_str(&have[i + want.len()..].concat());
    Near::One(out)
}

/// `new` moved from the indentation the model used to the file's. Only when every line of
/// the old text is off by the same amount: where it isn't, indentation may carry meaning.
fn reindent(
    new: &[&str],
    want: &[&str],
    have: &[&str],
    from: &str,
    to: &str,
) -> Option<Vec<String>> {
    let shift = |l: &str| -> Option<String> {
        if l.trim().is_empty() {
            return Some(String::new());
        }
        if let Some(rest) = l.strip_prefix(from) {
            return Some(format!("{to}{rest}"));
        }
        None
    };
    for (w, h) in want.iter().zip(have) {
        if !w.trim().is_empty() && shift(w)?.trim_end() != h.trim_end() {
            return None;
        }
    }
    new.iter().map(|l| shift(l)).collect()
}

/// The part of the file most like `old`, so the agent can correct its edit without
/// reading the file again.
fn closest(s: &str, old: &str) -> String {
    const SHOW: usize = 30;
    let again = "; re-read the file and copy it exactly";
    let want: Vec<&str> = old.lines().map(str::trim).filter(|l| l.len() > 3).collect();
    let have: Vec<&str> = s.lines().collect();
    if want.is_empty() || have.is_empty() {
        return again.into();
    }
    let words: std::collections::HashSet<&str> = want.iter().copied().collect();
    let hit: Vec<bool> = have.iter().map(|l| words.contains(l.trim())).collect();
    let span = old.lines().count().clamp(1, SHOW);
    let mut n = hit.iter().take(span).filter(|h| **h).count();
    let (mut best, mut at) = (n, 0);
    for i in 1..have.len().saturating_sub(span) + 1 {
        n = n + usize::from(hit[i + span - 1]) - usize::from(hit[i - 1]);
        if n > best {
            (best, at) = (n, i);
        }
    }
    if best == 0 {
        return again.into();
    }
    format!(
        ". The closest text is at lines {}-{}:\n{}\nCopy it exactly, without line numbers",
        at + 1,
        at + span,
        have[at..at + span].join("\n")
    )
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

    fn mech(file: &str, before: &str, after: &str) -> Vec<Option<&'static str>> {
        compute(before, after)
            .iter()
            .map(|h| mechanical_reason(h, before, file))
            .collect()
    }

    #[test]
    fn mechanical_detection() {
        // Pure formatting in a first-class language is mechanical.
        let r = mech(
            "a.ts",
            "function f(){return 1}\n",
            "function f() {\n  return 1\n}\n",
        );
        assert!(!r.is_empty() && r.iter().all(|r| r.is_some()), "{r:?}");
        let r = mech("a.py", "x = f(1,2)\n", "x = f(1, 2)\n");
        assert!(r.iter().all(|r| r.is_some()), "{r:?}");
        for (f, b, a) in [
            (
                "a.go",
                "package a\nfunc f(a,b int) {}\n",
                "package a\nfunc f(a, b int) {}\n",
            ),
            ("a.rs", "fn f(){}\n", "fn f() {}\n"),
            (
                "A.java",
                "class A{ int f(){return 1;} }\n",
                "class A { int f() { return 1; } }\n",
            ),
        ] {
            let r = mech(f, b, a);
            assert!(!r.is_empty() && r.iter().all(|r| r.is_some()), "{f}: {r:?}");
        }
        // A real change is not.
        assert_eq!(mech("a.py", "x = 1\n", "x = 2\n"), vec![None]);
        // Python indentation is syntax: re-indenting is not mechanical.
        let r = mech("a.py", "if x:\n    y()\nz()\n", "if x:\n    y()\n    z()\n");
        assert!(r.iter().all(|r| r.is_none()), "{r:?}");
        // Strings keep their inner spaces.
        assert_eq!(mech("a.py", "s = 'a b'\n", "s = 'ab'\n"), vec![None]);
        // A proposal that does not parse is never mechanical.
        let r = mech("a.ts", "f(1)\n", "f(1\n");
        assert!(r.iter().all(|r| r.is_none()), "{r:?}");
    }

    /// Negative regression corpus from the product audit (#3): every one of these
    /// changes behaviour and must reach the person.
    #[test]
    fn behaviour_changes_are_never_mechanical() {
        let cases: &[(&str, &str, &str)] = &[
            // ASI: a value moved onto the line after `return` makes it return undefined.
            (
                "a.js",
                "function f() {\n  return 42\n}\n",
                "function f() {\n  return\n  42\n}\n",
            ),
            (
                "a.ts",
                "function f(): number {\n  return 42;\n}\n",
                "function f(): number {\n  return\n  42;\n}\n",
            ),
            // A second space inside a template string changes the string.
            (
                "a.js",
                "const s = `hello ${name}`\n",
                "const s = `hello  ${name}`\n",
            ),
            ("a.ts", "const s = 'a b'\n", "const s = 'a  b'\n"),
            // YAML indentation moves a key out of its parent; unknown formats never pass.
            ("config.yml", "server:\n  port: 80\n", "server:\nport: 80\n"),
            ("config.yaml", "a:  1\n", "a: 1\n"),
            ("data.json", "{\"a\":1}\n", "{ \"a\": 1 }\n"),
            ("notes.md", "a  b\n", "a b\n"),
            ("Makefile", "all:\n\tcc x.c\n", "all:\n    cc x.c\n"),
            // Reversing side-effect imports changes startup order.
            (
                "main.js",
                "import './polyfills'\nimport './app'\n",
                "import './app'\nimport './polyfills'\n",
            ),
            (
                "main.ts",
                "import a from 'a'\nimport b from 'b'\nrun()\n",
                "import b from 'b'\nimport a from 'a'\nrun()\n",
            ),
            (
                "main.py",
                "import setup_env\nimport app\n",
                "import app\nimport setup_env\n",
            ),
            // Python indentation and continuation.
            (
                "a.py",
                "def f():\n    x()\n    y()\n",
                "def f():\n    x()\ny()\n",
            ),
            // JSX text whitespace is visible text.
            ("a.jsx", "const e = <p>a b</p>\n", "const e = <p>a  b</p>\n"),
            // Comments are not code, but a changed comment is still a change.
            ("a.ts", "// keep  this\nf()\n", "// keep this\nf()\n"),
            // Characters the grammar skips but the language rejects.
            ("a.py", "x = 1\n", "x\u{200b} = 1\n"),
            ("a.ts", "const x = 1\n", "const x =\u{a0}1\n"),
            // Other languages have no grammar yet.
            ("a.kt", "fun f(){}\n", "fun f() {}\n"),
            // Go ends a statement at the line break.
            (
                "a.go",
                "package a\nfunc f() int {\n\treturn 1\n}\n",
                "package a\nfunc f() int {\n\treturn\n\t1\n}\n",
            ),
            // A blank line detaches a compiler directive from what it steers.
            (
                "a.go",
                "package a\n//go:noinline\nfunc f() {}\n",
                "package a\n//go:noinline\n\nfunc f() {}\n",
            ),
            (
                "a.go",
                "//\t+build tag\n\npackage a\n",
                "//\t+build tag\npackage a\n",
            ),
            (
                "a.go",
                "package a\n\n//line x.go:100\nvar a int\n",
                "package a\n\n //line x.go:100\nvar a int\n",
            ),
            (
                "a.go",
                "package a\nimport (\n// typedef int X;\n\"C\"\n)\nvar x C.X\n",
                "package a\nimport (\n// typedef int X;\n\n\"C\"\n)\nvar x C.X\n",
            ),
            // Rust macros can see the spacing of their tokens.
            (
                "a.rs",
                "fn f() { m!(a >> b); }\n",
                "fn f() { m!(a > > b); }\n",
            ),
            (
                "a.rs",
                "const S: &str = \"a b\";\n",
                "const S: &str = \"a  b\";\n",
            ),
            (
                "A.java",
                "class A { String s = \"a b\"; }\n",
                "class A { String s = \"a  b\"; }\n",
            ),
        ];
        for (file, b, a) in cases {
            let r = mech(file, b, a);
            assert!(
                r.iter().all(|r| r.is_none()),
                "{file}: {b:?} -> {a:?} was classed mechanical: {r:?}"
            );
        }
    }

    fn accept_all(before: &str, after: &str) -> (Vec<RawHunk>, String) {
        let hs = compute(before, after);
        let d: Vec<Decided> = hs
            .iter()
            .map(|h| Decided {
                range: &h.range,
                old_text: &h.old_text,
                new_text: &h.new_text,
                decision: HunkDecision::Accepted,
                user_text: None,
            })
            .collect();
        let out = apply(before, &d);
        (hs, out)
    }

    /// Whitespace-only line changes used to vanish: the final newline, and a
    /// hunk whose new side is one blank line (its empty text read as a deletion).
    #[test]
    fn newlines_and_blank_lines_survive() {
        let cases: &[(&str, &str)] = &[
            // Adding or removing only the final newline.
            ("a\nb", "a\nb\n"),
            ("a\nb\n", "a\nb"),
            ("x", "x\n"),
            // One blank line inserted, at the start, middle and end.
            ("a\nb\n", "\na\nb\n"),
            ("a\nb\n", "a\n\nb\n"),
            ("a\nb\n", "a\nb\n\n"),
            ("a\nb", "a\nb\n\n"),
            // A line replaced by a blank line.
            ("a\nx\nb\n", "a\n\nb\n"),
            ("a\nx\n", "a\n\n"),
            // Blank lines at the end of an inserted block.
            ("a\n", "a\nx\n\n"),
            ("a\nc\n", "a\nx\n\nc\n"),
            // Two blank-line hunks around one unchanged line.
            ("a\nb\nc\n", "a\n\nb\n\nc\n"),
            ("a\n", "\na\n\n"),
            // Empty files.
            ("", "\n"),
            ("\n", ""),
            ("", "x\ny\n"),
            ("x\n", ""),
        ];
        for (before, after) in cases {
            let (hs, out) = accept_all(before, after);
            assert!(!hs.is_empty(), "{before:?} -> {after:?} gave no hunk");
            assert_eq!(&out, after, "{before:?} -> {after:?}: {hs:#?}");
            for h in &hs {
                assert!(
                    !(h.new_len == 1 && h.new_text.is_empty()),
                    "{before:?} -> {after:?}: ambiguous blank hunk {h:?}"
                );
            }
        }
    }

    /// Every small file made of `a`, `}` and blank lines, against every other:
    /// accepting all hunks gives the new file back exactly.
    #[test]
    fn accepting_everything_roundtrips_small_files() {
        let mut texts = vec![String::new()];
        let mut layer = vec![String::new()];
        for _ in 0..4 {
            let mut next = vec![];
            for t in &layer {
                for l in ["a", "}", ""] {
                    next.push(format!("{t}{l}\n"));
                }
            }
            texts.extend(next.iter().cloned());
            layer = next;
        }
        let no_eol: Vec<String> = texts
            .iter()
            .filter_map(|t| t.strip_suffix('\n').map(|s| format!("{s}x")))
            .collect();
        texts.extend(no_eol);
        for before in &texts {
            for after in &texts {
                let (hs, out) = accept_all(before, after);
                assert_eq!(&out, after, "{before:?} -> {after:?}: {hs:#?}");
                assert_eq!(hs.is_empty(), before == after, "{before:?} -> {after:?}");
                for h in &hs {
                    assert!(
                        !(h.new_len == 1 && h.new_text.is_empty())
                            || (h.range.start == 1
                                && h.range.end as usize == before.split('\n').count()),
                        "{before:?} -> {after:?}: ambiguous blank hunk {h:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn rejecting_keeps_the_old_newline() {
        let before = "a\nb";
        let hs = compute(before, "a\nB\n");
        let d: Vec<Decided> = hs
            .iter()
            .map(|h| Decided {
                range: &h.range,
                old_text: &h.old_text,
                new_text: &h.new_text,
                decision: HunkDecision::Rejected,
                user_text: None,
            })
            .collect();
        assert_eq!(apply(before, &d), before);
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

    fn edit(text: &str, old: &str, new: &str) -> Result<String, String> {
        apply_edits(text, &[(old.into(), new.into(), false)])
    }

    #[test]
    fn edits_find_their_place_despite_white_space() {
        let file = "class A:\n    def f(self):\n        x = 1\n        return x\n\n    def g(self):\n        return 2\n";
        // Indentation lost on the way: the new text gets it back.
        assert_eq!(
            edit(file, "def f(self):\n    x = 1\n    return x", "def f(self):\n    x = 1\n    if x:\n        x = 3\n    return x").unwrap(),
            "class A:\n    def f(self):\n        x = 1\n        if x:\n            x = 3\n        return x\n\n    def g(self):\n        return 2\n"
        );
        // Spaces at line ends, and line numbers copied from a read.
        assert_eq!(
            edit("a = 1;  \nb = 2;\n", "a = 1;\nb = 2;", "a = 1;\nb = 3;").unwrap(),
            "a = 1;\nb = 3;\n"
        );
        assert_eq!(
            edit(
                file,
                "    6      def g(self):\n    7          return 2",
                "    6      def g(self):\n    7          return 5"
            )
            .unwrap(),
            file.replace("return 2", "return 5")
        );
        // Uneven indentation is not a white-space slip.
        assert!(edit(file, "def f(self):\nx = 1\nreturn x", "pass").is_err());
        // Deleting whole lines leaves no empty one behind.
        assert_eq!(
            edit("one();\n  two();\nthree();\n", "two();  ", "").unwrap(),
            "one();\nthree();\n"
        );
    }

    #[test]
    fn edits_keep_windows_line_endings() {
        let file = "let a = 1;\r\nlet b = 2;\r\nlet c = 3;\r\n";
        assert_eq!(
            edit(
                file,
                "let a = 1;\nlet b = 2;",
                "let a = 1;\nlet x = 0;\nlet b = 2;"
            )
            .unwrap(),
            "let a = 1;\r\nlet x = 0;\r\nlet b = 2;\r\nlet c = 3;\r\n"
        );
    }

    #[test]
    fn a_missed_edit_says_what_is_there() {
        let file = "fn a() {\n    one();\n    two();\n}\nfn b() {\n    one();\n}\n";
        let e = edit(file, "    one();\n    three();", "x").unwrap_err();
        assert!(e.contains("closest text is at lines"), "{e}");
        assert!(e.contains("    one();"), "{e}");
        let e = edit(file, "    one();", "x").unwrap_err();
        assert!(e.contains("lines 2, 6"), "{e}");
        let e = edit(file, "\tone();", "x").unwrap_err();
        assert!(
            e.contains("only in white space from the text at lines 2, 6"),
            "{e}"
        );
        let e = edit(file, "nothing like it", "x").unwrap_err();
        assert!(e.contains("re-read the file"), "{e}");
    }
}
