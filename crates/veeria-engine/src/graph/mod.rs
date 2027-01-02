//! Call-graph engine: per-file symbols, a project index, and graph deltas for
//! the Flow view (the function-level picture of a change, instead of a git diff).

pub mod lang;
pub mod symbols;
mod typed;
pub mod walk;

use lang::Lang;
use similar::TextDiff;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;
use symbols::{FileSymbols, Symbol};
use veeria_protocol::{
    EdgeStatus, GraphDelta, GraphEdge, GraphNode, GraphScope, NodeKind, NodeStatus, SymbolHit,
};

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    "out",
    "target",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "env",
    "__pycache__",
    ".mypy_cache",
    ".pytest_cache",
    ".tox",
    "coverage",
    ".turbo",
    ".cache",
    "vendor",
    ".veeria",
    ".opencode",
];
const MAX_FILES: usize = 5000;
const MAX_FILE_BYTES: u64 = 1_000_000;

pub fn node_id(file: &str, qualified: &str) -> String {
    format!("{file}::{qualified}")
}

/// Parses one file's text.
pub fn parse(path: &str, source: &str) -> Option<FileSymbols> {
    Lang::from_path(path).map(|l| symbols::extract(l, source))
}

/// The project index: every supported file's symbols, refreshed by mtime.
#[derive(Default)]
pub struct ProjectIndex {
    root: PathBuf,
    files: BTreeMap<String, (Option<SystemTime>, FileSymbols)>,
    /// Name lookups for call resolution, built on first use after a change.
    lookup: OnceLock<Lookup>,
}

/// Where each name is defined and who calls it, in file and source order.
#[derive(Default)]
struct Lookup {
    /// Short name -> functions and methods with that name (no classes or routes).
    defs: HashMap<String, Vec<Def>>,
    /// Called name -> symbols whose body calls it, each listed once, as (file,
    /// index into the file's symbols).
    callers: HashMap<String, Vec<(Arc<str>, usize)>>,
}

/// What call resolution needs to know about a definition.
struct Def {
    file: Arc<str>,
    qualified: String,
    class: Option<String>,
}

impl ProjectIndex {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            files: BTreeMap::new(),
            lookup: OnceLock::new(),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Rescans the project, re-parsing only files whose mtime changed. Parsing runs on
    /// all cores; the walk and the result are the same as a one-thread scan.
    pub fn refresh(&mut self) {
        self.lookup = OnceLock::new();
        let mut seen = HashSet::new();
        let mut stack = vec![self.root.clone()];
        let mut count = 0;
        let mut todo: Vec<(String, PathBuf, Option<SystemTime>)> = vec![];
        while let Some(dir) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for e in rd.flatten() {
                let p = e.path();
                let name = e.file_name().to_string_lossy().to_string();
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_dir() {
                    if !SKIP_DIRS.contains(&name.as_str()) && !name.starts_with('.') {
                        stack.push(p);
                    }
                    continue;
                }
                let rel = rel_path(&self.root, &p);
                if Lang::from_path(&rel).is_none() {
                    continue;
                }
                count += 1;
                if count > MAX_FILES {
                    break;
                }
                let meta = e.metadata().ok();
                if meta.as_ref().is_some_and(|m| m.len() > MAX_FILE_BYTES) {
                    continue;
                }
                let mtime = meta.and_then(|m| m.modified().ok());
                seen.insert(rel.clone());
                if self
                    .files
                    .get(&rel)
                    .is_some_and(|(t, _)| *t == mtime && mtime.is_some())
                {
                    continue;
                }
                todo.push((rel, p, mtime));
            }
        }
        for (rel, mtime, fs) in parse_all(todo) {
            self.files.insert(rel, (mtime, fs));
        }
        self.files.retain(|k, _| seen.contains(k));
    }

    /// Replaces one file's symbols from in-memory text (e.g. a proposal not yet on disk).
    pub fn set_file(&mut self, rel: &str, source: &str) {
        match parse(rel, source) {
            Some(fs) => {
                self.files.insert(rel.to_string(), (None, fs));
            }
            None => {
                self.files.remove(rel);
            }
        }
        self.lookup = OnceLock::new();
    }

    pub fn remove(&mut self, rel: &str) {
        if self.files.remove(rel).is_some() {
            self.lookup = OnceLock::new();
        }
    }

    pub fn file(&self, rel: &str) -> Option<&FileSymbols> {
        self.files.get(rel).map(|(_, f)| f)
    }

    pub fn files(&self) -> impl Iterator<Item = (&String, &FileSymbols)> {
        self.files.iter().map(|(k, (_, v))| (k, v))
    }

    fn lookup(&self) -> &Lookup {
        self.lookup.get_or_init(|| {
            let mut l = Lookup::default();
            for (f, fs) in self.files() {
                // One shared copy of the path per file.
                let f: Arc<str> = Arc::from(f.as_str());
                for (i, s) in fs.symbols.iter().enumerate() {
                    if s.kind != NodeKind::Class && s.kind != NodeKind::Route {
                        l.defs.entry(s.short.clone()).or_default().push(Def {
                            file: f.clone(),
                            qualified: s.qualified.clone(),
                            class: s.class.clone(),
                        });
                    }
                    let mut names: Vec<&str> = s.calls.iter().map(|c| c.name.as_str()).collect();
                    names.sort_unstable();
                    names.dedup();
                    for n in names {
                        l.callers
                            .entry(n.to_string())
                            .or_default()
                            .push((f.clone(), i));
                    }
                }
            }
            l
        })
    }

    fn symbol(&self, file: &str, i: usize) -> Option<&Symbol> {
        self.files.get(file).and_then(|(_, fs)| fs.symbols.get(i))
    }

    /// Resolves the calls of `sym` (in `file`) to node ids. Returns (target id, certain).
    pub fn resolve_calls(&self, file: &str, sym: &Symbol) -> Vec<(String, bool)> {
        self.resolve(file, sym.class.as_deref(), &sym.calls)
            .into_iter()
            .map(|(d, certain)| (node_id(&d.file, &d.qualified), certain))
            .collect()
    }

    /// Cross-file calls, per (caller file, callee file): (call sites, any certain).
    /// Each call site counts once per callee file, so `foo(); foo();` is two calls.
    /// Module-level calls count too.
    pub fn file_calls(&self) -> Vec<((String, String), (u32, bool))> {
        // Same rules as `resolve`, worked out per callee file: a self call, or a plain
        // call to a name the caller's own file defines, stays in that file, and only
        // a single candidate in a first-class language is certain.
        let defs = &self.lookup().defs;
        let mut files_of: HashMap<&str, (Vec<&str>, bool)> = HashMap::new();
        for (name, ds) in defs {
            let mut fs: Vec<&str> = ds.iter().map(|d| &*d.file).collect();
            fs.dedup();
            files_of.insert(name.as_str(), (fs, ds.len() == 1));
        }
        let mut m: HashMap<(&str, &str), (u32, bool)> = HashMap::new();
        for (f, fs) in self.files() {
            let lang = Lang::from_path(f);
            if lang.is_some_and(|l| l.is_typed()) {
                for call in fs
                    .symbols
                    .iter()
                    .flat_map(|s| s.calls.iter().map(move |c| (s.class.as_deref(), c)))
                    .chain(fs.top_level_calls.iter().map(|c| (None, c)))
                {
                    let (class, call) = call;
                    let Some(cands) = defs.get(&call.name) else {
                        continue;
                    };
                    let (picked, certain) = narrow(lang, f, class, call, cands);
                    let to: HashSet<&str> = picked.iter().map(|d| &*d.file).collect();
                    for to in to.into_iter().filter(|to| *to != f.as_str()) {
                        let e = m.entry((f.as_str(), to)).or_insert((0, false));
                        e.0 += 1;
                        e.1 |= certain;
                    }
                }
                continue;
            }
            let lang_ok = Lang::from_path(f).is_some_and(|l| l.is_first_class());
            let sites = fs
                .symbols
                .iter()
                .flat_map(|s| s.calls.iter())
                .chain(fs.top_level_calls.iter());
            for call in sites {
                let Some((to_files, single)) = files_of.get(call.name.as_str()) else {
                    continue;
                };
                let self_call = matches!(
                    call.receiver.as_deref(),
                    Some("this") | Some("self") | Some("cls")
                );
                if self_call || (call.receiver.is_none() && to_files.contains(&f.as_str())) {
                    continue;
                }
                let certain = lang_ok && *single && call.receiver.is_none();
                for to in to_files {
                    if *to != f.as_str() {
                        let e = m.entry((f.as_str(), to)).or_insert((0, false));
                        e.0 += 1;
                        e.1 |= certain;
                    }
                }
            }
        }
        let mut out: Vec<_> = m
            .into_iter()
            .map(|((a, b), v)| ((a.to_string(), b.to_string()), v))
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// How many functions and methods in the project have this name.
    pub fn defined(&self, short: &str) -> usize {
        self.lookup().defs.get(short).map_or(0, Vec::len)
    }

    /// Who calls `short`? Returns (caller file, caller symbol, certain).
    pub fn callers_of(&self, target_file: &str, target: &Symbol) -> Vec<(&str, &Symbol, bool)> {
        let Some(sites) = self.lookup().callers.get(&target.short) else {
            return vec![];
        };
        let mut out = vec![];
        for (f, i) in sites {
            let Some(s) = self.symbol(f, *i) else {
                continue;
            };
            // Only calls by this name can reach the target; the first one that does
            // decides whether the edge is certain.
            let calls: Vec<symbols::Call> = s
                .calls
                .iter()
                .filter(|c| c.name == target.short)
                .cloned()
                .collect();
            if let Some((_, certain)) = self
                .resolve(f, s.class.as_deref(), &calls)
                .into_iter()
                .find(|(d, _)| &*d.file == target_file && d.qualified == target.qualified)
            {
                out.push((&**f, s, certain));
            }
        }
        out
    }

    /// Calls whose name has one definition in the project: (caller's file, caller,
    /// callee's file, callee), once per pair. One pass over the project, for questions
    /// about all of it. `x.map()` is likelier a library's than the one `map` defined
    /// here, so a one-word method only counts when called on `self` or by itself. Only
    /// languages veeria parses fully: elsewhere calls and function ends are guesses.
    pub fn links(&self) -> Vec<(&str, &Symbol, &str, &Symbol)> {
        let defs = &self.lookup().defs;
        let mut out = vec![];
        let parsed = |f: &str| Lang::from_path(f).is_some_and(|l| l.is_first_class());
        for (file, fs) in self.files().filter(|(f, _)| parsed(f)) {
            for s in &fs.symbols {
                let mut seen: HashSet<&str> = HashSet::new();
                for c in &s.calls {
                    let own = matches!(c.receiver.as_deref(), None | Some("this" | "self" | "cls"));
                    let one_word = !c.name.contains(|ch: char| ch == '_' || ch.is_uppercase());
                    if !own && one_word {
                        continue;
                    }
                    let Some([d]) = defs.get(&c.name).map(Vec::as_slice) else {
                        continue;
                    };
                    if !parsed(&d.file) {
                        continue;
                    }
                    let to = self
                        .file(&d.file)
                        .and_then(|t| t.symbols.iter().find(|t| t.qualified == d.qualified));
                    if let Some(to) = to.filter(|_| seen.insert(&c.name)) {
                        out.push((file.as_str(), s, &*d.file, to));
                    }
                }
            }
        }
        out
    }

    /// Resolves calls made from `file` (inside `class`, if a method) to the
    /// definitions they may reach: (definition, certain), each once, in call order.
    fn resolve(
        &self,
        file: &str,
        class: Option<&str>,
        calls: &[symbols::Call],
    ) -> Vec<(&Def, bool)> {
        let lang = Lang::from_path(file);
        let typed = lang.is_some_and(|l| l.is_typed());
        let lang_ok = lang.is_some_and(|l| l.is_first_class());
        let defs = &self.lookup().defs;
        let mut out: Vec<(&Def, bool)> = vec![];
        let mut seen: HashSet<(&str, &str)> = HashSet::new();
        for c in calls {
            let Some(cands) = defs.get(&c.name) else {
                continue;
            };
            if typed {
                let (picked, certain) = narrow(lang, file, class, c, cands);
                for d in picked {
                    if seen.insert((&*d.file, d.qualified.as_str())) {
                        out.push((d, certain));
                    }
                }
                continue;
            }
            let self_call = matches!(
                c.receiver.as_deref(),
                Some("this") | Some("self") | Some("cls")
            );
            let picked: Vec<&Def> = if self_call {
                cands
                    .iter()
                    .filter(|d| &*d.file == file && d.class.as_deref() == class)
                    .collect()
            } else {
                let same_file: Vec<&Def> = cands.iter().filter(|d| &*d.file == file).collect();
                if !same_file.is_empty() && c.receiver.is_none() {
                    same_file
                } else {
                    cands.iter().collect()
                }
            };
            // Certain only for an unambiguous plain or self call in a first-class language.
            let certain = lang_ok && picked.len() == 1 && (c.receiver.is_none() || self_call);
            for d in picked {
                if seen.insert((&*d.file, d.qualified.as_str())) {
                    out.push((d, certain));
                }
            }
        }
        out
    }

    /// Searches symbols across all indexed files, ranking better matches first.
    pub fn search_symbols(&self, query: &str, limit: usize) -> Vec<SymbolHit> {
        if limit == 0 {
            return vec![];
        }
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return self
                .files()
                .flat_map(|(path, fs)| {
                    fs.symbols.iter().map(move |s| SymbolHit {
                        path: path.clone(),
                        name: s.short.clone(),
                        qualified: s.qualified.clone(),
                        kind: s.kind,
                        class: s.class.clone(),
                        line: s.start_line,
                    })
                })
                .take(limit)
                .collect();
        }
        let needle_chars: Vec<char> = needle.chars().collect();
        let mut hits: Vec<(i32, &str, &Symbol)> = Vec::new();
        for (path, fs) in self.files() {
            for s in &fs.symbols {
                let score = score_symbol(&needle, &needle_chars, s);
                if score > 0 {
                    hits.push((score, path.as_str(), s));
                }
            }
        }
        hits.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.2.short.len().cmp(&b.2.short.len()))
                .then_with(|| a.1.cmp(b.1))
                .then_with(|| a.2.start_line.cmp(&b.2.start_line))
        });
        hits.truncate(limit);
        hits.into_iter()
            .map(|(_, path, s)| SymbolHit {
                path: path.to_string(),
                name: s.short.clone(),
                qualified: s.qualified.clone(),
                kind: s.kind,
                class: s.class.clone(),
                line: s.start_line,
            })
            .collect()
    }
}

fn score_symbol(needle: &str, needle_chars: &[char], sym: &Symbol) -> i32 {
    let short = sym.short.to_lowercase();
    if short == needle {
        return 1000;
    }
    let qual = sym.qualified.to_lowercase();
    if qual == needle {
        return 950;
    }
    if short.starts_with(needle) {
        let extra = (short.len() - needle.len()).min(100) as i32;
        return 800 - extra;
    }
    if qual.starts_with(needle) {
        let extra = (qual.len() - needle.len()).min(100) as i32;
        return 700 - extra;
    }
    if let Some(pos) = short.find(needle) {
        let extra = (short.len() - needle.len()).min(50) as i32;
        return 600 - pos.min(100) as i32 - extra;
    }
    if let Some(pos) = qual.find(needle) {
        let extra = (qual.len() - needle.len()).min(50) as i32;
        return 500 - pos.min(100) as i32 - extra;
    }
    let fuzzy_short = fuzzy_score(needle_chars, &short);
    let fuzzy_qual = fuzzy_score(needle_chars, &qual);
    fuzzy_short.max(fuzzy_qual)
}

fn fuzzy_score(needle: &[char], hay: &str) -> i32 {
    let mut i = 0;
    let mut gaps = 0i32;
    for ch in hay.chars() {
        if i < needle.len() && ch == needle[i] {
            i += 1;
        } else if i > 0 && i < needle.len() {
            gaps += 1;
        }
    }
    if i == needle.len() {
        (300 - gaps * 10).max(1)
    } else {
        0
    }
}

/// More methods than this share the name: without types, none of them is worth showing.
const MAX_GUESSES: usize = 4;

/// The definitions a call in Go, Rust or Java may reach, and whether that is certain.
/// Packages, modules and types say more here than in JavaScript or Python, so a call to
/// `strings.Split` never points at the project's own `Split`.
fn narrow<'a>(
    lang: Option<Lang>,
    file: &str,
    class: Option<&str>,
    call: &symbols::Call,
    cands: &'a [Def],
) -> (Vec<&'a Def>, bool) {
    let dir = |f: &str| f.rsplit_once('/').map_or("", |(d, _)| d).to_string();
    let here = dir(file);
    // A project may hold several languages: a call stays in its own.
    let pick = |keep: &dyn Fn(&Def) -> bool| -> Vec<&'a Def> {
        cands
            .iter()
            .filter(|d| Lang::from_path(&d.file) == lang && keep(d))
            .collect()
    };
    let sure = |v: Vec<&'a Def>| {
        let one = v.len() == 1;
        (v, one)
    };
    let guess = |v: Vec<&'a Def>| {
        let few = v.len() <= MAX_GUESSES;
        (if few { v } else { vec![] }, false)
    };
    match call.receiver.as_deref() {
        Some("self") | Some("this") => {
            let mine = pick(&|d| &*d.file == file && d.class.as_deref() == class);
            if !mine.is_empty() {
                return sure(mine);
            }
            // A type's methods may be spread over its package's files.
            sure(pick(&|d| {
                class.is_some() && d.class.as_deref() == class && dir(&d.file) == here
            }))
        }
        None => {
            // Inside a class, Java's bare calls reach its own methods first.
            if lang == Some(Lang::Java) {
                let mine = pick(&|d| &*d.file == file && d.class.as_deref() == class);
                if !mine.is_empty() {
                    return sure(mine);
                }
            }
            // Java: inherited, or an outer class's. Which one takes types to tell.
            if lang == Some(Lang::Java) {
                return guess(pick(&|_| true));
            }
            let free = |d: &Def| d.class.is_none();
            let same_file = pick(&|d| &*d.file == file && free(d));
            if !same_file.is_empty() {
                return sure(same_file);
            }
            let same_dir = pick(&|d| dir(&d.file) == here && free(d));
            // Go: a bare name is this package's, or built in.
            if lang == Some(Lang::Go) {
                return sure(same_dir);
            }
            // Rust: imported by a `*`, as imports by name are written out.
            guess(pick(&free))
        }
        Some(on) if on.ends_with("::") => {
            let path = on.trim_end_matches("::");
            if lang == Some(Lang::Go) {
                // The package's folder is the end of its import path.
                let mut found = pick(&|d| {
                    let d_dir = dir(&d.file);
                    d.class.is_none()
                        && !d_dir.is_empty()
                        && path.strip_suffix(&d_dir).is_some_and(|p| p.ends_with('/'))
                });
                // Of `text` and `internal/text`, the longer one says more.
                let longest = found.iter().map(|d| dir(&d.file).len()).max();
                found.retain(|d| Some(dir(&d.file).len()) == longest);
                return sure(found);
            }
            if path.starts_with('<') {
                let name = format!("{path}.{}", call.name);
                return sure(pick(&|d| {
                    d.qualified == name || d.qualified.ends_with(&format!("::{name}"))
                }));
            }
            let path: Vec<&str> = path.split("::").collect();
            narrow_rust_path(file, &path, pick(&|_| true))
        }
        Some(on) => {
            let on_type = pick(&|d| d.class.as_deref() == Some(on));
            if !on_type.is_empty() {
                return sure(on_type);
            }
            // A type from outside the project.
            if lang == Some(Lang::Java) && on.starts_with(|c: char| c.is_ascii_uppercase()) {
                return (vec![], false);
            }
            guess(pick(&|d| d.class.is_some()))
        }
    }
}

/// Where a Rust file sits: its crate's source folder and its module path in it.
/// "crates/app/src/config/mod.rs" is ("crates/app/src", ["config"]).
fn rust_module(file: &str) -> (&str, Vec<&str>) {
    let start = match file.rfind("/src/") {
        Some(i) => i + "/src/".len(),
        None if file.starts_with("src/") => "src/".len(),
        None => 0,
    };
    let mut module: Vec<&str> = file[start..].trim_end_matches(".rs").split('/').collect();
    let last = module.last().copied();
    if last == Some("mod") || (module.len() == 1 && matches!(last, Some("lib" | "main"))) {
        module.pop();
    }
    (file[..start].trim_end_matches('/'), module)
}

/// What a call through a Rust path (`crate::config`, `util`, `Config`) reaches. Paths into
/// the standard library and other crates reach nothing in the project.
fn narrow_rust_path<'a>(file: &str, path: &[&str], cands: Vec<&'a Def>) -> (Vec<&'a Def>, bool) {
    let (root, here) = rust_module(file);
    // Each definition with its crate and full module path, inline modules included.
    let placed: Vec<(&'a Def, &str, Vec<&str>)> = cands
        .into_iter()
        .map(|d| {
            let (r, mut m) = rust_module(&d.file);
            let name = d.qualified.split(['.', '<']).next().unwrap_or_default();
            if let Some((inline, _)) = name.rsplit_once("::") {
                m.extend(inline.split("::"));
            }
            (d, r, m)
        })
        .collect();
    // "crates/my-app/src" is `my_app` to the other crates.
    let is_crate = |r: &str, name: &str| {
        let folder = r.trim_end_matches("src").trim_end_matches('/');
        let folder = folder.rsplit('/').next().unwrap_or_default();
        !folder.is_empty() && folder.replace('-', "_") == name
    };
    // The absolute module a path names, as seen from a definition's crate.
    let absolute = |r: &str, path: &[&str]| -> Option<Vec<String>> {
        let own = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let Some(first) = path.first() else {
            return (r == root).then(|| own(&here));
        };
        let up = path.iter().take_while(|p| **p == "super").count();
        match *first {
            "crate" => (r == root).then(|| own(&path[1..])),
            "self" => (r == root).then(|| [own(&here), own(&path[1..])].concat()),
            "super" => (r == root && up <= here.len())
                .then(|| [own(&here[..here.len() - up]), own(&path[up..])].concat()),
            name if is_crate(r, name) => Some(own(&path[1..])),
            _ => (r == root).then(|| [own(&here), own(path)].concat()),
        }
    };
    let sure = |v: Vec<&'a Def>| {
        let one = v.len() == 1;
        (v, one)
    };
    let last = path[path.len() - 1];
    let before = &path[..path.len() - 1];
    let methods: Vec<_> = placed
        .iter()
        .filter(|(d, _, _)| d.class.as_deref() == Some(last))
        .collect();
    if !methods.is_empty() {
        // A type named without its module: declared here, or brought in by a `*`.
        if before.is_empty() {
            return sure(methods.iter().map(|(d, _, _)| *d).collect());
        }
        // `use` may go through a re-export, so a parent module counts too.
        return sure(
            methods
                .iter()
                .filter(|(_, r, m)| absolute(r, before).is_some_and(|a| starts(m, &a)))
                .map(|(d, _, _)| *d)
                .collect(),
        );
    }
    let free: Vec<_> = placed
        .iter()
        .filter(|(d, _, _)| d.class.is_none())
        .collect();
    let exact: Vec<&Def> = free
        .iter()
        .filter(|(_, r, m)| absolute(r, path).is_some_and(|a| *m == a))
        .map(|(d, _, _)| *d)
        .collect();
    if !exact.is_empty() {
        return sure(exact);
    }
    let exported: Vec<&Def> = free
        .iter()
        .filter(|(_, r, m)| absolute(r, path).is_some_and(|a| starts(m, &a)))
        .map(|(d, _, _)| *d)
        .collect();
    let few = exported.len() <= MAX_GUESSES;
    (if few { exported } else { vec![] }, false)
}

fn starts(module: &[&str], with: &[String]) -> bool {
    module.len() >= with.len() && module.iter().zip(with).all(|(a, b)| a == b)
}

/// Below this many files, threads cost more than they save.
const PARALLEL_MIN_FILES: usize = 32;

type Parsed = (String, Option<SystemTime>, FileSymbols);

/// Reads and parses files, spread over the machine's cores. Unreadable files and
/// unsupported languages are left out, as in a one-thread scan.
fn parse_all(todo: Vec<(String, PathBuf, Option<SystemTime>)>) -> Vec<Parsed> {
    let one = |(rel, p, mtime): &(String, PathBuf, Option<SystemTime>)| -> Option<Parsed> {
        let src = std::fs::read_to_string(p).ok()?;
        parse(rel, &src).map(|fs| (rel.clone(), *mtime, fs))
    };
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(todo.len() / PARALLEL_MIN_FILES)
        .max(1);
    if threads == 1 {
        return todo.iter().filter_map(one).collect();
    }
    // Workers take the next file from a shared counter, so one slow file does not hold
    // up a fixed slice of the list.
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|s| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                s.spawn(|| {
                    let mut out = vec![];
                    loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(item) = todo.get(i) else { break };
                        out.extend(one(item));
                    }
                    out
                })
            })
            .collect();
        // A worker that panicked loses its files; the others still count.
        workers
            .into_iter()
            .flat_map(|w| w.join().unwrap_or_default())
            .collect()
    })
}

fn rel_path(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .unwrap_or(p)
        .to_string_lossy()
        .replace('\\', "/")
}

/// How a symbol changed between two versions of a file.
#[derive(Debug, Clone)]
pub struct SymbolChange {
    pub status: NodeStatus,
    pub before: Option<Symbol>,
    pub after: Option<Symbol>,
}

impl SymbolChange {
    pub fn current(&self) -> &Symbol {
        self.after.as_ref().or(self.before.as_ref()).unwrap()
    }
}

fn similarity(a: &str, b: &str) -> f32 {
    TextDiff::from_lines(a, b).ratio()
}

/// Diffs the symbols of a file before and after a change. Matches by qualified
/// name, then pairs leftovers by body similarity to catch renames.
pub fn diff_symbols(before: &FileSymbols, after: &FileSymbols) -> Vec<SymbolChange> {
    let mut out = vec![];
    // Java overloads share a name, and the first one goes without its parameters. A new one
    // above it takes that name over, so an overload that didn't change is found by its text.
    let base = |s: &Symbol| {
        s.qualified
            .split('(')
            .next()
            .unwrap_or_default()
            .to_string()
    };
    let same_text = |a: &Symbol, b: &Symbol| normalise(&a.text) == normalise(&b.text);
    let mut bmap: HashMap<&str, &Symbol> = before
        .symbols
        .iter()
        .map(|s| (s.qualified.as_str(), s))
        .collect();
    let mut moved: HashMap<&str, &Symbol> = HashMap::new();
    for a in &after.symbols {
        let name = a.qualified.as_str();
        let overloaded = |s: &Symbol| !s.qualified.starts_with('(') && base(s) == base(a);
        if bmap.get(name).is_some_and(|b| same_text(a, b)) || name.starts_with('(') {
            continue;
        }
        if let Some(b) = before
            .symbols
            .iter()
            .find(|b| b.qualified != name && overloaded(b) && same_text(a, b))
        {
            moved.insert(name, b);
        }
    }
    for b in moved.values() {
        bmap.remove(b.qualified.as_str());
    }
    for (name, b) in moved {
        // The name's old owner, if it lost it, is compared as removed below.
        bmap.insert(name, b);
    }
    let kept: HashSet<&str> = after
        .symbols
        .iter()
        .filter_map(|a| bmap.get(a.qualified.as_str()))
        .map(|b| b.qualified.as_str())
        .collect();
    let mut removed: Vec<&Symbol> = before
        .symbols
        .iter()
        .filter(|s| !kept.contains(s.qualified.as_str()))
        .collect();
    for a in &after.symbols {
        match bmap.get(a.qualified.as_str()) {
            Some(b) => {
                let status = if normalise(&b.text) == normalise(&a.text) {
                    NodeStatus::Unchanged
                } else {
                    NodeStatus::Modified
                };
                out.push(SymbolChange {
                    status,
                    before: Some((*b).clone()),
                    after: Some(a.clone()),
                });
            }
            None => {
                // Rename or move: the most similar removed symbol of the same kind.
                let best = removed
                    .iter()
                    .enumerate()
                    .filter(|(_, r)| r.kind == a.kind)
                    .map(|(i, r)| {
                        (
                            i,
                            similarity(
                                &r.text.replacen(&r.short, "", 1),
                                &a.text.replacen(&a.short, "", 1),
                            ),
                        )
                    })
                    .filter(|(_, s)| *s >= 0.7)
                    .max_by(|x, y| x.1.total_cmp(&y.1));
                match best {
                    Some((i, _)) => {
                        let r = removed.remove(i);
                        out.push(SymbolChange {
                            status: NodeStatus::Modified,
                            before: Some(r.clone()),
                            after: Some(a.clone()),
                        });
                    }
                    None => out.push(SymbolChange {
                        status: NodeStatus::Added,
                        before: None,
                        after: Some(a.clone()),
                    }),
                }
            }
        }
    }
    for r in removed {
        out.push(SymbolChange {
            status: NodeStatus::Removed,
            before: Some(r.clone()),
            after: None,
        });
    }
    out
}

fn normalise(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Per-node review counters supplied by the gate (decided, total, reason, step).
#[derive(Debug, Clone, Default)]
pub struct NodeReview {
    pub decided: u32,
    pub total: u32,
    pub reason: Option<String>,
    pub step_id: Option<String>,
}

/// One changed file, for a delta.
pub struct FileChange<'a> {
    pub file: &'a str,
    pub before: &'a str,
    pub after: &'a str,
}

/// Builds the Flow view graph for a set of file changes: changed symbols, plus one
/// hop of callers and callees from the rest of the project (the index should hold the
/// "after" state of the changed files). Uncertain edges are marked "maybe".
pub fn build_delta(
    index: &ProjectIndex,
    changes: &[FileChange],
    review: &HashMap<String, NodeReview>,
    scope: GraphScope,
    root_hint: Option<&str>,
) -> GraphDelta {
    let mut nodes: BTreeMap<String, GraphNode> = BTreeMap::new();
    let mut edges: BTreeMap<(String, String), EdgeStatus> = BTreeMap::new();
    let mut changed_ids: Vec<String> = vec![];

    for ch in changes {
        let (Some(b), Some(a)) = (parse(ch.file, ch.before), parse(ch.file, ch.after)) else {
            continue;
        };
        let diffs = diff_symbols(&b, &a);
        for d in &diffs {
            if d.status == NodeStatus::Unchanged || d.current().kind == NodeKind::Class {
                continue;
            }
            let cur = d.current();
            let id = node_id(ch.file, &cur.qualified);
            let r = review.get(&id).cloned().unwrap_or_default();
            let status = if r.total > r.decided {
                NodeStatus::Review
            } else {
                d.status
            };
            nodes.insert(
                id.clone(),
                GraphNode {
                    id: id.clone(),
                    name: cur.qualified.clone(),
                    file: ch.file.to_string(),
                    kind: cur.kind,
                    layer: Some(layer_of(ch.file)),
                    status,
                    decided: (r.total > 0).then_some(r.decided),
                    total: (r.total > 0).then_some(r.total),
                    signature_before: d.before.as_ref().map(|s| s.signature.clone()),
                    signature_after: d.after.as_ref().map(|s| s.signature.clone()),
                    reason: r.reason.clone(),
                    step_id: r.step_id.clone(),
                },
            );
            changed_ids.push(id.clone());

            // Callees: compare resolved calls before and after.
            let before_calls: HashMap<String, bool> = d
                .before
                .as_ref()
                .map(|s| resolve_with(index, ch.file, s).into_iter().collect())
                .unwrap_or_default();
            let after_calls: HashMap<String, bool> = d
                .after
                .as_ref()
                .map(|s| resolve_with(index, ch.file, s).into_iter().collect())
                .unwrap_or_default();
            for (t, certain) in &after_calls {
                let st = if !certain {
                    EdgeStatus::Maybe
                } else if before_calls.contains_key(t) {
                    EdgeStatus::Existing
                } else {
                    EdgeStatus::New
                };
                edges.insert((id.clone(), t.clone()), st);
            }
            for t in before_calls.keys() {
                if !after_calls.contains_key(t) {
                    edges.insert((id.clone(), t.clone()), EdgeStatus::Removed);
                }
            }
            // Callers (one hop up) from the rest of the project.
            if let Some(after) = &d.after {
                for (cf, cs, certain) in index.callers_of(ch.file, after) {
                    let cid = node_id(cf, &cs.qualified);
                    if cid == id {
                        continue;
                    }
                    edges.entry((cid, id.clone())).or_insert(if certain {
                        EdgeStatus::Existing
                    } else {
                        EdgeStatus::Maybe
                    });
                }
            }
        }
    }

    // Make sure every edge end has a node (unchanged neighbours in grey outline).
    let ends: Vec<String> = edges
        .keys()
        .flat_map(|(a, b)| [a.clone(), b.clone()])
        .collect();
    for id in ends {
        if nodes.contains_key(&id) {
            continue;
        }
        if let Some((file, q)) = id.split_once("::") {
            let sym = index
                .file(file)
                .and_then(|fs| fs.symbols.iter().find(|s| s.qualified == q));
            nodes.insert(
                id.clone(),
                GraphNode {
                    id: id.clone(),
                    name: q.to_string(),
                    file: file.to_string(),
                    kind: sym.map(|s| s.kind).unwrap_or(NodeKind::Function),
                    layer: Some(layer_of(file)),
                    status: NodeStatus::Unchanged,
                    decided: None,
                    total: None,
                    signature_before: None,
                    signature_after: sym.map(|s| s.signature.clone()),
                    reason: None,
                    step_id: None,
                },
            );
        }
    }

    let root_id = pick_root(&nodes, &edges, &changed_ids, root_hint);
    GraphDelta {
        scope,
        root_id,
        nodes: nodes.into_values().collect(),
        edges: edges
            .into_iter()
            .map(|((from, to), status)| GraphEdge {
                id: format!("{from}->{to}"),
                from,
                to,
                status,
            })
            .collect(),
    }
}

fn resolve_with(index: &ProjectIndex, file: &str, s: &Symbol) -> Vec<(String, bool)> {
    index.resolve_calls(file, s)
}

/// Root of the drawing: the hinted entry symbol if present, else a changed node with
/// no incoming edges (preferring routes and components), else the first changed node.
fn pick_root(
    nodes: &BTreeMap<String, GraphNode>,
    edges: &BTreeMap<(String, String), EdgeStatus>,
    changed: &[String],
    hint: Option<&str>,
) -> String {
    if let Some(h) = hint {
        if let Some(n) = nodes
            .values()
            .find(|n| n.id == h || n.name == h || n.id.ends_with(&format!("::{h}")))
        {
            return n.id.clone();
        }
    }
    let incoming: HashSet<&String> = edges.keys().map(|(_, b)| b).collect();
    let mut roots: Vec<&GraphNode> = nodes
        .values()
        .filter(|n| !incoming.contains(&n.id))
        .collect();
    roots.sort_by_key(|n| match n.kind {
        NodeKind::Route => 0,
        NodeKind::Component => 1,
        _ if changed.contains(&n.id) => 2,
        _ => 3,
    });
    roots
        .first()
        .map(|n| n.id.clone())
        .or_else(|| changed.first().cloned())
        .unwrap_or_default()
}

/// A coarse layer name for grouping: ui, routes, services, data, tests, or the top folder.
pub fn layer_of(file: &str) -> String {
    let f = file.to_ascii_lowercase();
    let has = |xs: &[&str]| xs.iter().any(|x| f.contains(x));
    if has(&["test", "spec"]) {
        "tests"
    } else if has(&[
        "component",
        "pages/",
        "views/",
        "ui/",
        ".tsx",
        ".jsx",
        "templates/",
    ]) {
        "ui"
    } else if has(&["route", "controller", "handler", "api/", "endpoints"]) {
        "routes"
    } else if has(&["model", "schema", "db", "repo", "migration", "store"]) {
        "data"
    } else if has(&["service", "lib/", "core/", "utils", "helpers"]) {
        "services"
    } else {
        return f
            .split('/')
            .next()
            .filter(|_| f.contains('/'))
            .unwrap_or("app")
            .to_string();
    }
    .to_string()
}

/// Graph of planned work, before any code exists: planned symbols become dashed nodes,
/// existing symbols they name keep their real neighbours.
pub fn plan_graph(
    index: &ProjectIndex,
    steps: &[(String, String, Vec<String>)],
    entry: &str,
) -> GraphDelta {
    // steps: (step id, file, planned symbols)
    let mut nodes: BTreeMap<String, GraphNode> = BTreeMap::new();
    let mut edges: BTreeMap<(String, String), EdgeStatus> = BTreeMap::new();
    let mut planned: Vec<String> = vec![];
    for (step_id, file, syms) in steps {
        for name in syms {
            let existing = index.file(file).and_then(|fs| {
                fs.symbols
                    .iter()
                    .find(|s| &s.qualified == name || &s.short == name)
            });
            let id = node_id(file, existing.map(|s| s.qualified.as_str()).unwrap_or(name));
            nodes.insert(
                id.clone(),
                GraphNode {
                    id: id.clone(),
                    name: existing
                        .map(|s| s.qualified.clone())
                        .unwrap_or_else(|| name.clone()),
                    file: file.clone(),
                    kind: existing
                        .map(|s| s.kind)
                        .unwrap_or_else(|| guess_kind(name, file)),
                    layer: Some(layer_of(file)),
                    status: if existing.is_some() {
                        NodeStatus::Modified
                    } else {
                        NodeStatus::Planned
                    },
                    decided: None,
                    total: None,
                    signature_before: existing.map(|s| s.signature.clone()),
                    signature_after: None,
                    reason: None,
                    step_id: Some(step_id.clone()),
                },
            );
            planned.push(id.clone());
            if let Some(s) = existing {
                for (cf, cs, certain) in index.callers_of(file, s) {
                    edges.insert(
                        (node_id(cf, &cs.qualified), id.clone()),
                        if certain {
                            EdgeStatus::Existing
                        } else {
                            EdgeStatus::Maybe
                        },
                    );
                }
            }
        }
    }
    // Planned flow: consecutive steps are assumed to call down the chain (dashed "maybe").
    for w in planned.windows(2) {
        if w[0].split("::").next() != w[1].split("::").next() {
            edges
                .entry((w[0].clone(), w[1].clone()))
                .or_insert(EdgeStatus::Maybe);
        }
    }
    let ends: Vec<String> = edges
        .keys()
        .flat_map(|(a, b)| [a.clone(), b.clone()])
        .collect();
    for id in ends {
        if let (false, Some((file, q))) = (nodes.contains_key(&id), id.split_once("::")) {
            nodes.insert(
                id.clone(),
                GraphNode {
                    id: id.clone(),
                    name: q.into(),
                    file: file.into(),
                    kind: NodeKind::Function,
                    layer: Some(layer_of(file)),
                    status: NodeStatus::Unchanged,
                    decided: None,
                    total: None,
                    signature_before: None,
                    signature_after: None,
                    reason: None,
                    step_id: None,
                },
            );
        }
    }
    let root_id = pick_root(&nodes, &edges, &planned, Some(entry));
    GraphDelta {
        scope: GraphScope::Plan,
        root_id,
        nodes: nodes.into_values().collect(),
        edges: edges
            .into_iter()
            .map(|((from, to), status)| GraphEdge {
                id: format!("{from}->{to}"),
                from,
                to,
                status,
            })
            .collect(),
    }
}

fn guess_kind(name: &str, file: &str) -> NodeKind {
    let up = name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
    if name.contains(' ') && name.contains('/') {
        NodeKind::Route
    } else if name.contains('.') {
        NodeKind::Method
    } else if up && (file.ends_with(".tsx") || file.ends_with(".jsx")) {
        NodeKind::Component
    } else if up {
        NodeKind::Class
    } else {
        NodeKind::Function
    }
}

/// Every symbol in the project and who calls it (for "who calls this?" and codebase tours).
pub fn symbol_graph(index: &ProjectIndex, file: &str, qualified: &str) -> GraphDelta {
    let Some(sym) = index
        .file(file)
        .and_then(|fs| fs.symbols.iter().find(|s| s.qualified == qualified))
        .cloned()
    else {
        return GraphDelta {
            scope: GraphScope::Symbol,
            root_id: node_id(file, qualified),
            nodes: vec![],
            edges: vec![],
        };
    };
    let mut d = GraphDelta {
        scope: GraphScope::Symbol,
        root_id: String::new(),
        nodes: vec![],
        edges: vec![],
    };
    let id = node_id(file, qualified);
    let mut edges: Vec<GraphEdge> = vec![];
    for (t, certain) in index.resolve_calls(file, &sym) {
        edges.push(GraphEdge {
            id: format!("{id}->{t}"),
            from: id.clone(),
            to: t,
            status: if certain {
                EdgeStatus::Existing
            } else {
                EdgeStatus::Maybe
            },
        });
    }
    for (cf, cs, certain) in index.callers_of(file, &sym) {
        let cid = node_id(cf, &cs.qualified);
        edges.push(GraphEdge {
            id: format!("{cid}->{id}"),
            from: cid,
            to: id.clone(),
            status: if certain {
                EdgeStatus::Existing
            } else {
                EdgeStatus::Maybe
            },
        });
    }
    let mut ids: Vec<String> = edges
        .iter()
        .flat_map(|e| [e.from.clone(), e.to.clone()])
        .collect();
    ids.push(id.clone());
    ids.sort();
    ids.dedup();
    for nid in ids {
        let (f, q) = nid.split_once("::").unwrap_or(("", &nid));
        let s = index
            .file(f)
            .and_then(|fs| fs.symbols.iter().find(|s| s.qualified == q));
        d.nodes.push(GraphNode {
            id: nid.clone(),
            name: q.into(),
            file: f.into(),
            kind: s.map(|s| s.kind).unwrap_or(NodeKind::Function),
            layer: Some(layer_of(f)),
            status: NodeStatus::Unchanged,
            decided: None,
            total: None,
            signature_before: None,
            signature_after: s.map(|s| s.signature.clone()),
            reason: None,
            step_id: None,
        });
    }
    d.edges = edges;
    d.root_id = id;
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, rel: &str, src: &str) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, src).unwrap();
    }

    #[test]
    fn parallel_refresh_matches_parsing_each_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut expect = ProjectIndex::new(root);
        for i in 0..(PARALLEL_MIN_FILES * 4) {
            let (rel, src) = if i % 2 == 0 {
                (
                    format!("src/m{i}.ts"),
                    format!("export function f{i}() {{ return g{i}(); }}\nfunction g{i}() {{ return {i}; }}\n"),
                )
            } else {
                (
                    format!("py/m{i}.py"),
                    format!("def h{i}():\n    return f{}()\n", i - 1),
                )
            };
            write(root, &rel, &src);
            expect.set_file(&rel, &src);
        }
        write(root, "README.md", "not code\n");
        let mut idx = ProjectIndex::new(root);
        idx.refresh();
        let got: Vec<_> = idx
            .files()
            .map(|(f, s)| (f.clone(), s.symbols.clone()))
            .collect();
        let want: Vec<_> = expect
            .files()
            .map(|(f, s)| (f.clone(), s.symbols.clone()))
            .collect();
        assert_eq!(got.len(), PARALLEL_MIN_FILES * 4);
        assert_eq!(got, want);

        // A second refresh keeps unchanged files and drops deleted ones.
        std::fs::remove_file(root.join("src/m0.ts")).unwrap();
        idx.refresh();
        assert!(idx.file("src/m0.ts").is_none());
        assert_eq!(idx.files().count(), PARALLEL_MIN_FILES * 4 - 1);
    }

    #[test]
    fn file_calls_count_each_call_site_and_module_level_calls() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "b.py", "def foo():\n    return 1\n");
        write(
            root,
            "a.py",
            "from b import foo\n\ndef run():\n    foo()\n    foo()\n",
        );
        write(root, "c.py", "from b import foo\n\nfoo()\n");
        let mut idx = ProjectIndex::new(root);
        idx.refresh();
        let calls: std::collections::HashMap<_, _> = idx.file_calls().into_iter().collect();
        assert_eq!(calls[&("a.py".to_string(), "b.py".to_string())].0, 2);
        assert_eq!(calls[&("c.py".to_string(), "b.py".to_string())].0, 1);
    }

    #[test]
    fn delta_for_a_multi_file_login_change() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(
            root,
            "src/db.ts",
            "export function findUser(email) { return db.query(email); }\n",
        );
        write(
            root,
            "src/routes.ts",
            "import { login } from './auth';\napp.post('/login', (req, res) => login(req, res));\n",
        );
        let before_auth = "export function login(req, res) {\n  res.json({ ok: true });\n}\n";
        let after_auth = "export function login(req, res) {\n  const u = findUser(req.body.email);\n  if (!checkPassword(u, req.body.password)) return res.status(401).end();\n  res.json({ ok: true });\n}\n\nfunction checkPassword(u, p) {\n  return u && u.hash === hash(p);\n}\n";
        write(root, "src/auth.ts", after_auth);
        let mut idx = ProjectIndex::new(root);
        idx.refresh();
        let delta = build_delta(
            &idx,
            &[FileChange {
                file: "src/auth.ts",
                before: before_auth,
                after: after_auth,
            }],
            &HashMap::new(),
            GraphScope::Step,
            None,
        );
        let find = |id: &str| {
            delta
                .nodes
                .iter()
                .find(|n| n.id == id)
                .unwrap_or_else(|| panic!("missing {id}: {:#?}", delta.nodes))
        };
        assert_eq!(find("src/auth.ts::login").status, NodeStatus::Modified);
        assert_eq!(find("src/auth.ts::checkPassword").status, NodeStatus::Added);
        assert_eq!(find("src/db.ts::findUser").status, NodeStatus::Unchanged);
        assert_eq!(find("src/routes.ts::POST /login").kind, NodeKind::Route);
        let edge = |a: &str, b: &str| {
            delta
                .edges
                .iter()
                .find(|e| e.from == a && e.to == b)
                .map(|e| e.status)
        };
        assert_eq!(
            edge("src/auth.ts::login", "src/db.ts::findUser"),
            Some(EdgeStatus::New)
        );
        assert_eq!(
            edge("src/auth.ts::login", "src/auth.ts::checkPassword"),
            Some(EdgeStatus::New)
        );
        assert_eq!(
            edge("src/routes.ts::POST /login", "src/auth.ts::login"),
            Some(EdgeStatus::Existing)
        );
        assert_eq!(delta.root_id, "src/routes.ts::POST /login");
    }

    #[test]
    fn renames_are_detected() {
        let b = parse("a.py", "def fetch_user(id):\n    row = db.get(id)\n    if not row:\n        raise KeyError(id)\n    return User(row)\n").unwrap();
        let a = parse("a.py", "def load_user(id):\n    row = db.get(id)\n    if not row:\n        raise KeyError(id)\n    return User(row)\n").unwrap();
        let d = diff_symbols(&b, &a);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].status, NodeStatus::Modified);
        assert_eq!(d[0].before.as_ref().unwrap().short, "fetch_user");
    }

    #[test]
    fn plan_graph_marks_new_symbols_planned() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "app.py", "def main():\n    run()\n");
        let mut idx = ProjectIndex::new(dir.path());
        idx.refresh();
        let g = plan_graph(
            &idx,
            &[
                ("s1".into(), "app.py".into(), vec!["main".into()]),
                ("s2".into(), "auth.py".into(), vec!["login".into()]),
            ],
            "main",
        );
        assert_eq!(
            g.nodes.iter().find(|n| n.name == "login").unwrap().status,
            NodeStatus::Planned
        );
        assert_eq!(
            g.nodes.iter().find(|n| n.name == "main").unwrap().status,
            NodeStatus::Modified
        );
        assert_eq!(g.root_id, "app.py::main");
    }

    #[test]
    fn lookups_follow_file_changes() {
        let mut idx = ProjectIndex::new("/nowhere");
        idx.set_file("a.py", "from b import foo\n\ndef run():\n    foo()\n");
        idx.set_file("b.py", "def foo():\n    return 1\n");
        let run = idx.file("a.py").unwrap().symbols[0].clone();
        let foo = idx.file("b.py").unwrap().symbols[0].clone();
        assert_eq!(
            idx.resolve_calls("a.py", &run),
            vec![("b.py::foo".to_string(), true)]
        );
        assert_eq!(idx.callers_of("b.py", &foo).len(), 1);

        // foo moves to c.py: the cached lookups must not keep the old answer.
        idx.set_file("b.py", "def bar():\n    return 1\n");
        idx.set_file("c.py", "def foo():\n    return 2\n");
        assert_eq!(
            idx.resolve_calls("a.py", &run),
            vec![("c.py::foo".to_string(), true)]
        );
        assert!(idx.callers_of("b.py", &foo).is_empty());
        assert_eq!(idx.callers_of("c.py", &foo)[0].0, "a.py");
        idx.remove("a.py");
        assert!(idx.callers_of("c.py", &foo).is_empty());
        assert!(idx.file_calls().is_empty());
    }

    #[test]
    fn file_calls_match_resolving_each_call_site() {
        let mut idx = ProjectIndex::new("/nowhere");
        let files = [
            ("a.ts", "export function get() { return load(); }\nfunction load() { return db.get(); }\nclass A { run() { this.get(); return helper(); } get() { return get(); } }\nsave();\n"),
            ("b.ts", "export function get() { return 1; }\nexport function helper() { return save(); }\n"),
            ("c.ts", "export function save() { return get(); }\nexport function helper() { return x.helper(); }\n"),
            ("d.py", "def save():\n    return get()\n\nclass D:\n    def get(self):\n        return self.get()\n"),
            ("e.rb", "def run\n  save()\nend\n"),
        ];
        for (f, src) in files {
            idx.set_file(f, src);
        }
        // The same answer, one call site at a time through `resolve`.
        let mut want: BTreeMap<(String, String), (u32, bool)> = BTreeMap::new();
        for (f, fs) in idx.files() {
            let sites = fs
                .symbols
                .iter()
                .flat_map(|s| s.calls.iter().map(move |c| (s.class.as_deref(), c)))
                .chain(fs.top_level_calls.iter().map(|c| (None, c)));
            for (class, call) in sites {
                let mut per_file: BTreeMap<String, bool> = BTreeMap::new();
                for (d, certain) in idx.resolve(f, class, std::slice::from_ref(call)) {
                    if &*d.file != f.as_str() {
                        *per_file.entry(d.file.to_string()).or_insert(false) |= certain;
                    }
                }
                for (to, certain) in per_file {
                    let e = want.entry((f.clone(), to)).or_insert((0, false));
                    e.0 += 1;
                    e.1 |= certain;
                }
            }
        }
        let want: Vec<_> = want.into_iter().collect();
        assert!(want.len() > 5, "{want:?}");
        assert_eq!(idx.file_calls(), want);
    }

    fn index(files: &[(&str, &str)]) -> ProjectIndex {
        let mut idx = ProjectIndex::new("/nowhere");
        for (f, src) in files {
            idx.set_file(f, src);
        }
        idx
    }

    fn calls_from(idx: &ProjectIndex, file: &str, sym: &str) -> Vec<(String, bool)> {
        let s = idx.file(file).unwrap().symbols.iter();
        let s = s.clone().find(|s| s.qualified == sym).unwrap();
        idx.resolve_calls(file, s)
    }

    #[test]
    fn go_calls_follow_imports() {
        let idx = index(&[
            (
                "main.go",
                "package main\nimport (\n\t\"strings\"\n\tstore \"example.com/app/internal/disk\"\n\t\"example.com/app/text/v2\"\n)\nfunc main() { strings.Split(); store.Open(); len(xs); text.Wrap() }\n",
            ),
            ("internal/strings/s.go", "package strings\nfunc Split() {}\n"),
            ("internal/disk/d.go", "package disk\nfunc Open() {}\n"),
            ("other/disk/d.go", "package disk\nfunc Open() {}\n"),
            ("text/v2/t.go", "package text\nfunc Wrap() {}\n"),
            ("len.rs", "fn len() {}\n"),
        ]);
        assert_eq!(
            calls_from(&idx, "main.go", "main"),
            vec![
                ("internal/disk/d.go::Open".into(), true),
                ("text/v2/t.go::Wrap".into(), true),
            ]
        );
    }

    #[test]
    fn rust_calls_follow_paths_and_imports() {
        let idx = index(&[
            (
                "crates/my-app/src/lib.rs",
                "mod util { pub fn run() {} }\nmod other { pub fn run() {} }\npub fn f() {}\npub fn main() { util::run(); std::fs::read(); }\n",
            ),
            (
                "crates/my-app/src/child.rs",
                "use std::fs;\nuse crate::disk::{self, open as start, Config};\nfn f() {}\nfn go() { super::f(); fs::read(); disk::read(); start(); Config::new(); <Config as Default>::default(); }\nfn own() { f(); self::f() }\n#[cfg(test)]\nmod tests { use super::*; fn t() { f(); super::go(); } }\n",
            ),
            (
                "crates/my-app/src/disk.rs",
                "pub fn read() {}\npub fn open() {}\npub struct Config;\nimpl Config { fn new() {} }\nimpl Default for Config { fn default() {} }\n",
            ),
            ("crates/my-app/src/fs.rs", "pub fn read() {}\n"),
            (
                "crates/cli/src/main.rs",
                "use my_app::disk::Config;\nfn main() { my_app::f(); Config::new(); serde::f(); }\n",
            ),
        ]);
        let app = |f: &str| format!("crates/my-app/src/{f}");
        assert_eq!(
            calls_from(&idx, &app("lib.rs"), "main"),
            vec![(app("lib.rs::util::run"), true)]
        );
        assert_eq!(
            calls_from(&idx, &app("child.rs"), "go"),
            vec![
                (app("lib.rs::f"), true),
                (app("disk.rs::read"), true),
                (app("disk.rs::open"), true),
                (app("disk.rs::Config.new"), true),
                (app("disk.rs::<Config as Default>.default"), true),
            ]
        );
        assert_eq!(
            calls_from(&idx, &app("child.rs"), "own"),
            vec![(app("child.rs::f"), true)]
        );
        assert_eq!(
            calls_from(&idx, &app("child.rs"), "tests::t"),
            vec![(app("child.rs::f"), true), (app("child.rs::go"), true)]
        );
        assert_eq!(
            calls_from(&idx, "crates/cli/src/main.rs", "main"),
            vec![(app("lib.rs::f"), true), (app("disk.rs::Config.new"), true),]
        );
    }

    #[test]
    fn java_inherited_calls_are_guesses() {
        let idx = index(&[
            (
                "b/Cart.java",
                "class Cart extends Base { int run() { return total(); } }\n",
            ),
            ("b/Tax.java", "class Tax { int total() { return 1; } }\n"),
            ("a/Base.java", "class Base { int total() { return 2; } }\n"),
        ]);
        let mut got = calls_from(&idx, "b/Cart.java", "Cart.run");
        got.sort();
        assert_eq!(
            got,
            vec![
                ("a/Base.java::Base.total".into(), false),
                ("b/Tax.java::Tax.total".into(), false),
            ]
        );
    }

    #[test]
    fn overloads_and_modules_are_compared_with_themselves() {
        let diff = |file: &str, b: &str, a: &str| {
            let (b, a) = (parse(file, b).unwrap(), parse(file, a).unwrap());
            let mut out: Vec<_> = diff_symbols(&b, &a)
                .into_iter()
                .filter(|d| {
                    d.status != NodeStatus::Unchanged && d.current().kind != NodeKind::Class
                })
                .map(|d| (d.status, d.current().qualified.clone()))
                .collect();
            out.sort_by(|x, y| x.1.cmp(&y.1));
            out
        };
        // A new overload above the old one takes its name over.
        let old = "int f(int a) { return a + 1; }";
        let new = "String f(String s) { log(s); return s.trim(); }";
        assert_eq!(
            diff(
                "A.java",
                &format!("class A {{\n{old}\n}}\n"),
                &format!("class A {{\n{new}\n{old}\n}}\n"),
            ),
            vec![(NodeStatus::Added, "A.f".into())]
        );
        // Varargs overloads have names of their own.
        assert_eq!(
            diff(
                "A.java",
                "class A {\nvoid f(int... a) {}\nvoid f(String... a) {}\nvoid f(Object a[]) {}\n}\n",
                "class A {\nvoid f(int... a) {}\nvoid f(String... a) { go(); }\nvoid f(Object a[]) {}\n}\n",
            ),
            vec![(NodeStatus::Modified, "A.f(String...)".into())]
        );
        assert_eq!(
            diff(
                "a.rs",
                "mod a { fn run() {} }\nmod b { fn run() {} }\n",
                "mod a { fn run() {} }\nmod b { }\n",
            ),
            vec![(NodeStatus::Removed, "b::run".into())]
        );
        assert_eq!(
            diff(
                "a.rs",
                "",
                "impl<'a, M: Load> Load for &'a M { fn load(&self) {} }\n"
            ),
            vec![(NodeStatus::Added, "<M as Load>.load".into())]
        );
        // A trait's required method is part of its API.
        assert_eq!(
            diff(
                "a.rs",
                "trait Load { fn load(&self) -> u32; }\n",
                "trait Load { fn load(&self) -> u64; }\n",
            ),
            vec![(NodeStatus::Modified, "Load.load".into())]
        );
    }

    #[test]
    fn java_signatures_leave_annotations_out() {
        let fs = parse(
            "A.java",
            "class A {\n@Get(\n  value = \"x\"\n)\npublic int a() { return 1; }\n@Override public int b() { return 1; }\n}\n",
        )
        .unwrap();
        let sig = |q: &str| {
            let s = fs.symbols.iter().find(|s| s.qualified == q).unwrap();
            s.signature.clone()
        };
        assert_eq!(sig("A.a"), "public int a() { return 1; }");
        assert_eq!(sig("A.b"), "public int b() { return 1; }");
    }

    #[test]
    fn go_calls_follow_packages_and_receivers() {
        let idx = index(&[
            (
                "cmd/main.go",
                "package main\nimport (\n\t\"strings\"\n\t\"example.com/app/api\"\n)\nfunc main() { s := api.New(); s.Start(); strings.Split(a); run() }\n",
            ),
            ("cmd/run.go", "package main\nfunc run() {}\n"),
            (
                "api/server.go",
                "package api\ntype Server struct{}\nfunc New() *Server { return nil }\nfunc (s *Server) Start() { s.routes() }\n",
            ),
            (
                "api/routes.go",
                "package api\nfunc (srv *Server) routes() { run() }\n",
            ),
            ("text/split.go", "package text\nfunc Split() {}\n"),
        ]);
        assert_eq!(
            calls_from(&idx, "cmd/main.go", "main"),
            vec![
                ("api/server.go::New".into(), true),
                ("api/server.go::Server.Start".into(), false),
                ("cmd/run.go::run".into(), true),
            ]
        );
        assert_eq!(
            calls_from(&idx, "api/server.go", "Server.Start"),
            vec![("api/routes.go::Server.routes".into(), true)]
        );
        // `run` belongs to another package.
        assert_eq!(calls_from(&idx, "api/routes.go", "Server.routes"), vec![]);
        // The code map and the callers agree with the call resolution.
        let pairs: Vec<_> = idx.file_calls().into_iter().map(|(p, _)| p).collect();
        assert!(pairs.contains(&("api/server.go".into(), "api/routes.go".into())));
        assert!(!pairs.iter().any(|(_, to)| to == "text/split.go"));
    }

    #[test]
    fn rust_and_java_calls_follow_types_and_modules() {
        let idx = index(&[
            (
                "src/main.rs",
                "fn main() { let c = Config::load(); config::check(&c); fs::read(p); String::new(); c.save(); }\n",
            ),
            (
                "src/config.rs",
                "pub struct Config;\nimpl Config { pub fn load() -> Self { Self::new() } fn new() -> Self { Config } fn save(&self) {} }\npub fn check(c: &Config) {}\n",
            ),
            ("src/disk.rs", "pub fn read() {}\n"),
        ]);
        assert_eq!(
            calls_from(&idx, "src/main.rs", "main"),
            vec![
                ("src/config.rs::Config.load".into(), true),
                ("src/config.rs::check".into(), true),
                ("src/config.rs::Config.save".into(), false),
            ]
        );
        assert_eq!(
            calls_from(&idx, "src/config.rs", "Config.load"),
            vec![("src/config.rs::Config.new".into(), true)]
        );
        let idx = index(&[
            (
                "shop/Cart.java",
                "class Cart {\n  int total() { return sum() + Tax.of(1) + Math.max(1, 2) + new Rate().value(); }\n  int sum() { return 0; }\n}\n",
            ),
            (
                "shop/Tax.java",
                "class Tax {\n  static int of(int n) { return n; }\n  static int max(int a) { return a; }\n}\n",
            ),
            (
                "shop/Rate.java",
                "class Rate {\n  Rate() {}\n  int value() { return 1; }\n}\n",
            ),
        ]);
        let mut got = calls_from(&idx, "shop/Cart.java", "Cart.total");
        got.sort();
        assert_eq!(
            got,
            vec![
                ("shop/Cart.java::Cart.sum".into(), true),
                ("shop/Rate.java::Rate.Rate".into(), true),
                ("shop/Rate.java::Rate.value".into(), false),
                ("shop/Tax.java::Tax.of".into(), true),
            ]
        );
    }

    #[test]
    fn search_symbols_ranks_and_limits() {
        let idx = index(&[
            (
                "src/auth.ts",
                "class AuthService {\n  loginUser() {}\n  login() {}\n}\nfunction preloginCheck() {}\n",
            ),
            ("src/other.ts", "function lgn() {}\nfunction unrelated() {}\n"),
        ]);
        let hits = idx.search_symbols("login", 10);
        let names: Vec<&str> = hits.iter().map(|h| h.qualified.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "AuthService.login",
                "AuthService.loginUser",
                "preloginCheck"
            ]
        );
        assert_eq!(hits[0].line, 3);
        assert_eq!(hits[0].kind, NodeKind::Method);
        assert_eq!(hits[0].class.as_deref(), Some("AuthService"));

        let limited = idx.search_symbols("", 2);
        assert_eq!(limited.len(), 2);

        let fuzzy = idx.search_symbols("lgn", 10);
        assert_eq!(fuzzy[0].name, "lgn");
        assert!(fuzzy.iter().any(|h| h.name == "login"));
    }

    #[test]
    fn search_symbols_reflects_disk_add_and_remove() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("app.ts");
        std::fs::write(&file, "export function firstFn() {}\n").unwrap();

        let mut idx = ProjectIndex::new(dir.path());
        idx.refresh();
        assert_eq!(idx.search_symbols("firstFn", 10).len(), 1);

        // Sleep briefly or bump mtime? Set file content + add a second file.
        let extra = dir.path().join("extra.ts");
        std::fs::write(&extra, "export class ExtraClass {}\n").unwrap();
        idx.refresh();
        let classes = idx.search_symbols("ExtraClass", 10);
        assert_eq!(classes.len(), 1);
        assert_eq!(classes[0].kind, NodeKind::Class);
        assert_eq!(classes[0].path, "extra.ts");

        std::fs::remove_file(&extra).unwrap();
        idx.refresh();
        assert!(idx.search_symbols("ExtraClass", 10).is_empty());
    }
}
