//! The project map the agent gets: which files and functions matter for a message, and
//! who calls what. It comes from the call graph, so the agent starts at the right files
//! instead of listing folders and reading its way there.
//!
//! [`overview`] is a short ranked outline that goes with a session's first message.
//! [`lookup`] answers the `veeria_map` tool: a file's outline, a function with its callers
//! and callees, or an outline for a few words.

use crate::graph::symbols::{FileSymbols, Symbol};
use crate::graph::{node_id, ProjectIndex};
use crate::knowledge::is_test;
use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use veeria_protocol::NodeKind;

/// About 1,500 tokens.
pub const OVERVIEW_CHARS: usize = 6000;
/// What one `veeria_map` answer may take.
const LOOKUP_CHARS: usize = 12_000;
const SYMBOLS_PER_FILE: usize = 8;
const SIGNATURE_CHARS: usize = 120;
/// Callers or callees listed for one function.
const NEIGHBOURS: usize = 20;

/// Words that say nothing about where in the code to look.
const STOP: &[&str] = &[
    "the",
    "and",
    "for",
    "that",
    "this",
    "with",
    "from",
    "into",
    "when",
    "then",
    "than",
    "add",
    "make",
    "fix",
    "use",
    "not",
    "should",
    "can",
    "could",
    "would",
    "please",
    "want",
    "need",
    "all",
    "any",
    "are",
    "was",
    "has",
    "have",
    "how",
    "what",
    "why",
    "where",
    "which",
    "does",
    "code",
    "file",
    "files",
    "function",
    "functions",
    "change",
    "project",
    "you",
    "our",
    "its",
    "let",
    "new",
    "get",
    "set",
    "src",
    "lib",
    "index",
    "some",
    "there",
    "also",
    "but",
    "out",
];

/// Lower-case words of a text or a name: `listTasks`, `list_tasks` and "list tasks" agree.
fn words(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut prev_lower = false;
    let flush = |cur: &mut String, out: &mut Vec<String>| {
        let mut w = std::mem::take(cur).to_lowercase();
        // Plurals: "tasks" finds task.ts.
        if w.len() > 3 && w.ends_with('s') && !w.ends_with("ss") {
            w.pop();
        }
        if w.chars().count() >= 3 && !STOP.contains(&w.as_str()) {
            out.push(w);
        }
    };
    for c in text.chars() {
        if !c.is_alphanumeric() {
            flush(&mut cur, &mut out);
            prev_lower = false;
            continue;
        }
        if c.is_uppercase() && prev_lower {
            flush(&mut cur, &mut out);
        }
        prev_lower = c.is_lowercase() || c.is_numeric();
        cur.push(c);
    }
    flush(&mut cur, &mut out);
    out
}

/// Names written out in the message, as they are: `listTasks`, `src/tasks.js`.
fn names(text: &str) -> HashSet<&str> {
    text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '$' | '/' | '.' | '-')))
        .map(|w| w.trim_matches(|c| matches!(c, '.' | '-' | '/')))
        .filter(|w| w.len() > 2)
        .collect()
}

struct Ranked<'a> {
    file: &'a str,
    symbols: &'a FileSymbols,
    score: f64,
}

/// Files by how much they matter for `query`: what it names, what those files call and are
/// called by, and what the rest of the project leans on (PageRank over calls between files,
/// started at the matches).
fn rank<'a>(index: &'a ProjectIndex, query: &str, open: &[String]) -> Vec<Ranked<'a>> {
    let files: Vec<(&String, &FileSymbols)> = index.files().collect();
    if files.is_empty() {
        return vec![];
    }
    let at: HashMap<&str, usize> = files
        .iter()
        .enumerate()
        .map(|(i, (f, _))| (f.as_str(), i))
        .collect();
    let wanted: HashSet<String> = words(query).into_iter().collect();
    let named = names(query);

    // How many files use each wanted word: a rare one says more.
    let mut hits: Vec<HashMap<&str, f64>> = Vec::with_capacity(files.len());
    let mut seen_in: HashMap<&str, f64> = HashMap::new();
    for (f, fs) in &files {
        let mut m: HashMap<&str, f64> = HashMap::new();
        if !wanted.is_empty() {
            for w in words(f) {
                if let Some(w) = wanted.get(&w) {
                    m.insert(w, 2.0);
                }
            }
            for s in &fs.symbols {
                for w in words(&s.short) {
                    if let Some(w) = wanted.get(&w) {
                        m.entry(w).or_insert(1.0);
                    }
                }
            }
        }
        for w in m.keys() {
            *seen_in.entry(w).or_default() += 1.0;
        }
        hits.push(m);
    }
    let n = files.len() as f64;
    let mut start: Vec<f64> = files
        .iter()
        .zip(&hits)
        .map(|((f, fs), m)| {
            let mut s: f64 = m.iter().map(|(w, k)| k * (1.0 + n / seen_in[w]).ln()).sum();
            let base = f.rsplit('/').next().unwrap_or(f);
            if named.contains(f.as_str()) || named.contains(base) {
                s += 20.0;
            }
            if fs
                .symbols
                .iter()
                .any(|s| named.contains(s.short.as_str()) && s.short.len() > 4)
            {
                s += 8.0;
            }
            if open.iter().any(|o| o == *f) {
                s += 6.0;
            }
            if is_test(f) {
                s *= 0.4;
            }
            s
        })
        .collect();
    let total: f64 = start.iter().sum();
    let even = 1.0 / n;
    for s in &mut start {
        // Some of it is spread evenly, so a message that matches nothing still gets the
        // files the project leans on.
        *s = if total > 0.0 {
            0.85 * *s / total + 0.15 * even
        } else {
            even
        };
    }

    // Weight flows from a file to what it calls, and less of it back to its callers.
    let mut links: Vec<Vec<(usize, f64)>> = vec![vec![]; files.len()];
    for ((from, to), (calls, certain)) in index.file_calls() {
        let (Some(&a), Some(&b)) = (at.get(from.as_str()), at.get(to.as_str())) else {
            continue;
        };
        let w = (calls as f64).sqrt() * if certain { 1.0 } else { 0.2 };
        let w = if is_test(&from) { w * 0.3 } else { w };
        links[a].push((b, w));
        links[b].push((a, w * 0.3));
    }
    let mut score = start.clone();
    for _ in 0..20 {
        let mut next: Vec<f64> = start.iter().map(|s| 0.4 * s).collect();
        for (i, out) in links.iter().enumerate() {
            let sum: f64 = out.iter().map(|(_, w)| w).sum();
            if sum == 0.0 {
                next[i] += 0.6 * score[i];
                continue;
            }
            for (to, w) in out {
                next[*to] += 0.6 * score[i] * w / sum;
            }
        }
        score = next;
    }
    let mut out: Vec<Ranked> = files
        .into_iter()
        .zip(score)
        .filter(|((_, fs), _)| !fs.symbols.is_empty())
        .map(|((file, symbols), score)| Ranked {
            file,
            symbols,
            score,
        })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.file.cmp(b.file)));
    out
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let cut: String = s.chars().take(max).collect();
    format!("{}…", cut.trim_end())
}

fn signature(s: &Symbol) -> String {
    let sig = if s.signature.trim().is_empty() {
        &s.qualified
    } else {
        s.signature.trim().trim_end_matches(['{', ':']).trim_end()
    };
    let sig = clip(sig, SIGNATURE_CHARS);
    match &s.class {
        Some(c) => format!("{c}: {sig}"),
        None => sig,
    }
}

/// Whether a call that matches a function only by name is worth showing. `x.step_apply()`
/// surely means the one function called that; `x.find()` is mostly the language's own.
fn telling(index: &ProjectIndex, name: &str, from: &str, to: &str) -> bool {
    fn family(f: &str) -> &str {
        match f.rsplit('.').next().unwrap_or("") {
            "jsx" | "ts" | "tsx" | "mjs" | "cjs" | "mts" | "cts" => "js",
            other => other,
        }
    }
    let compound = name.contains('_') || name.chars().skip(1).any(char::is_uppercase);
    (compound || name.len() > 8) && index.defined(name) <= 3 && family(from) == family(to)
}

/// The callers worth showing: (file, function, certain).
fn callers<'a>(
    index: &'a ProjectIndex,
    file: &str,
    s: &Symbol,
) -> Vec<(&'a str, &'a Symbol, bool)> {
    let mut out = index.callers_of(file, s);
    out.retain(|(f, c, sure)| {
        let itself = *f == file && c.qualified == s.qualified;
        !itself && (*sure || *f == file || telling(index, &s.short, f, file))
    });
    out
}

fn callers_note(n: usize) -> String {
    match n {
        0 => String::new(),
        1 => "  (1 caller)".into(),
        n => format!("  ({n} callers)"),
    }
}

/// One file with its most useful functions, in source order.
fn outline(index: &ProjectIndex, r: &Ranked, query: &HashSet<String>) -> String {
    let mut picks: Vec<(f64, usize, &Symbol)> = r
        .symbols
        .symbols
        .iter()
        .map(|s| {
            let callers = callers(index, r.file, s).len();
            let hits = words(&s.short)
                .iter()
                .filter(|w| query.contains(*w))
                .count();
            let kind = match s.kind {
                NodeKind::Route | NodeKind::Class => 1.0,
                _ => 0.0,
            };
            (
                hits as f64 * 3.0 + kind + (callers as f64).ln_1p(),
                callers,
                s,
            )
        })
        .collect();
    picks.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then(a.2.start_line.cmp(&b.2.start_line))
    });
    let more = picks.len().saturating_sub(SYMBOLS_PER_FILE);
    picks.truncate(SYMBOLS_PER_FILE);
    picks.sort_by_key(|p| p.2.start_line);
    let mut out = format!("{}\n", r.file);
    for (_, callers, s) in picks {
        let _ = writeln!(
            out,
            "  {}: {}{}",
            s.start_line,
            signature(s),
            callers_note(callers)
        );
    }
    if more > 0 {
        let _ = writeln!(out, "  … {more} more");
    }
    out
}

/// The ranked outline for a message, at most `max` characters. Empty when the project has
/// no code veeria can parse.
pub fn overview(index: &ProjectIndex, query: &str, open: &[String], max: usize) -> String {
    let wanted: HashSet<String> = words(query).into_iter().collect();
    let ranked = rank(index, query, open);
    let mut out = String::new();
    let mut shown = 0;
    for r in &ranked {
        let part = outline(index, r, &wanted);
        if out.len() + part.len() > max {
            break;
        }
        out.push_str(&part);
        shown += 1;
    }
    if shown < ranked.len() {
        let _ = writeln!(out, "… {} more files with code", ranked.len() - shown);
    }
    out
}

/// The overview as it goes before a session's first message.
pub fn note(index: &ProjectIndex, query: &str, open: &[String]) -> String {
    let map = overview(index, query, open, OVERVIEW_CHARS);
    if map.is_empty() {
        return String::new();
    }
    format!("[veeria project map] Files that look most relevant to this message, best guess first, with line numbers. Use it to decide what to read; it is not the whole project. veeria_map shows a file's or function's callers.\n{map}[end of project map]\n\n")
}

fn describe(index: &ProjectIndex, file: &str, s: &Symbol) -> String {
    let mut out = format!(
        "{} (lines {}-{})\n  {}\n",
        node_id(file, &s.qualified),
        s.start_line,
        s.end_line,
        signature(s)
    );
    let mut callers = callers(index, file, s);
    callers.sort_by_key(|(f, _, certain)| (!certain, is_test(f)));
    let list = |out: &mut String, title: &str, items: Vec<String>| {
        if items.is_empty() {
            return;
        }
        let _ = writeln!(out, "  {title}:");
        let more = items.len().saturating_sub(NEIGHBOURS);
        for i in items.into_iter().take(NEIGHBOURS) {
            let _ = writeln!(out, "    {i}");
        }
        if more > 0 {
            let _ = writeln!(out, "    … {more} more");
        }
    };
    let maybe = |certain: bool| {
        if certain {
            ""
        } else {
            " ?"
        }
    };
    if callers.is_empty() {
        out.push_str(
            "  no callers found (it may still be exported, routed or called dynamically)\n",
        );
    }
    list(
        &mut out,
        "called by",
        callers
            .iter()
            .map(|(f, c, sure)| {
                format!(
                    "{}:{}{}",
                    node_id(f, &c.qualified),
                    c.start_line,
                    maybe(*sure)
                )
            })
            .collect(),
    );
    list(
        &mut out,
        "calls",
        index
            .resolve_calls(file, s)
            .into_iter()
            .filter(|(id, sure)| {
                let (to, name) = id.split_once("::").unwrap_or((id, ""));
                let short = name.rsplit('.').next().unwrap_or(name);
                *sure || to == file || telling(index, short, file, to)
            })
            .map(|(id, sure)| format!("{id}{}", maybe(sure)))
            .collect(),
    );
    out
}

/// The answer to `veeria_map`: `target` is a file, a function ("name", "Class.name" or
/// "file::name"), or a few words to look for. Empty: the whole project.
pub fn lookup(index: &ProjectIndex, target: &str) -> String {
    let target = target.trim();
    let path = target.replace('\\', "/");
    let path = path.trim_start_matches("./");
    if let Some(fs) = index.file(path) {
        let mut out = format!("{path}\n");
        for s in &fs.symbols {
            let _ = writeln!(
                out,
                "  {}-{}: {}{}",
                s.start_line,
                s.end_line,
                signature(s),
                callers_note(callers(index, path, s).len())
            );
        }
        return cap(out);
    }
    let (in_file, name) = match path.split_once("::") {
        Some((f, n)) => (Some(f), n),
        None => (None, path),
    };
    let name = name.trim_end_matches("()");
    let mut found: Vec<(&str, &Symbol)> = index
        .files()
        .filter(|(f, _)| in_file.is_none_or(|w| w == f.as_str()))
        .flat_map(|(f, fs)| fs.symbols.iter().map(move |s| (f.as_str(), s)))
        .filter(|(_, s)| s.qualified == name || s.short == name)
        .collect();
    if !found.is_empty() {
        found.sort_by_key(|(f, s)| (is_test(f), s.qualified != name));
        let mut out = String::new();
        let mut left = found.len();
        for (f, s) in found {
            let part = describe(index, f, s);
            if !out.is_empty() && out.len() + part.len() > LOOKUP_CHARS {
                let _ = writeln!(out, "… {left} more with this name");
                break;
            }
            out.push_str(&part);
            left -= 1;
        }
        if out.contains(" ?\n") {
            out.push_str("A \"?\" is a match by name only: read it before you rely on it.\n");
        }
        return cap(out);
    }
    let map = overview(index, target, &[], LOOKUP_CHARS / 2);
    if map.is_empty() {
        return "No code veeria can map in this project. Use your read and search tools.".into();
    }
    if target.is_empty() {
        map
    } else {
        format!(
            "No file or function is called \"{}\". The files closest to it:\n{map}",
            clip(target, 80)
        )
    }
}

fn cap(mut s: String) -> String {
    if s.len() > LOOKUP_CHARS {
        let mut at = LOOKUP_CHARS;
        while !s.is_char_boundary(at) {
            at -= 1;
        }
        s.truncate(at);
        s.push_str("\n… cut here");
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shop() -> ProjectIndex {
        let mut i = ProjectIndex::new("/nowhere");
        for (f, text) in [
            (
                "src/cart.ts",
                "import { applyDiscount } from './discount';\nexport function cartTotal(items: Item[]): number {\n  return applyDiscount(items.length);\n}\n",
            ),
            (
                "src/discount.ts",
                "export function applyDiscount(n: number) {\n  return roundMoney(n * 0.9);\n}\n",
            ),
            (
                "src/money.ts",
                "export function roundMoney(n: number) {\n  return Math.round(n);\n}\n",
            ),
            (
                "src/login.ts",
                "export class Sessions {\n  open(user: string) {\n    return user;\n  }\n}\n",
            ),
            (
                "tests/cart.test.ts",
                "function checkCart() {\n  return cartTotal([]);\n}\n",
            ),
        ] {
            i.set_file(f, text);
        }
        i
    }

    #[test]
    fn names_split_into_words() {
        assert_eq!(
            words("listTasks for user_ids"),
            ["list", "task", "user", "ids"]
        );
        assert_eq!(words("Fix the HTTPServer"), ["httpserver"]);
    }

    #[test]
    fn a_message_brings_its_files_and_what_they_call_first() {
        let i = shop();
        let map = overview(&i, "the discount in the cart is wrong", &[], 6000);
        let at = |f: &str| map.find(f).unwrap_or_else(|| panic!("{f} missing:\n{map}"));
        assert!(at("src/cart.ts") < at("src/login.ts"), "{map}");
        assert!(at("src/discount.ts") < at("src/login.ts"), "{map}");
        assert!(at("src/money.ts") < at("src/login.ts"), "{map}");
        assert!(
            map.contains("2: function cartTotal(items: Item[]): number  (1 caller)"),
            "{map}"
        );

        // A file named in the message, or open in the editor, leads.
        assert!(overview(&i, "look at login.ts", &[], 6000).starts_with("src/login.ts"));
        assert!(overview(&i, "why?", &["src/login.ts".into()], 6000).starts_with("src/login.ts"));
        // Nothing to go on: what the project leans on, not its tests.
        assert!(!overview(&i, "", &[], 6000).starts_with("tests/"));
    }

    #[test]
    fn the_overview_keeps_to_its_size() {
        let mut i = shop();
        for n in 0..200 {
            i.set_file(
                &format!("src/gen/part{n}.ts"),
                &format!("export function part{n}() {{ return roundMoney({n}); }}\n"),
            );
        }
        let map = overview(&i, "discount", &[], 2000);
        assert!(map.len() < 2100, "{}", map.len());
        assert!(map.contains("src/discount.ts"));
        assert!(map.contains("more files with code"), "{map}");
        assert!(note(&ProjectIndex::new("/nowhere"), "x", &[]).is_empty());
    }

    #[test]
    fn lookups_answer_for_files_functions_and_words() {
        let i = shop();
        let f = lookup(&i, "./src/discount.ts");
        assert!(f.contains("1-3: function applyDiscount"), "{f}");
        for t in [
            "applyDiscount",
            "applyDiscount()",
            "src/discount.ts::applyDiscount",
        ] {
            let s = lookup(&i, t);
            assert!(
                s.contains("called by:\n    src/cart.ts::cartTotal:2"),
                "{t}: {s}"
            );
            assert!(
                s.contains("calls:\n    src/money.ts::roundMoney"),
                "{t}: {s}"
            );
        }
        let m = lookup(&i, "Sessions.open");
        assert!(m.contains("src/login.ts::Sessions.open"), "{m}");
        assert!(m.contains("no callers found"), "{m}");
        let w = lookup(&i, "money rounding");
        assert!(w.contains("closest to it:\nsrc/money.ts"), "{w}");
        assert!(lookup(&ProjectIndex::new("/x"), "a").contains("No code"));
    }
}
