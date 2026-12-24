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
    EdgeStatus, GraphDelta, GraphEdge, GraphNode, GraphScope, NodeKind, NodeStatus,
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
    let pick = |keep: &dyn Fn(&Def) -> bool| -> Vec<&'a Def> {
        cands.iter().filter(|d| keep(d)).collect()
    };
    let sure = |v: Vec<&'a Def>| {
        let one = v.len() == 1;
        (v, one)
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
            let free = |d: &Def| lang == Some(Lang::Java) || d.class.is_none();
            let same_file = pick(&|d| &*d.file == file && free(d));
            if !same_file.is_empty() {
                return sure(same_file);
            }
            let same_dir = pick(&|d| dir(&d.file) == here && free(d));
            // Go: a bare name is this package's, or built in.
            if !same_dir.is_empty() || lang == Some(Lang::Go) {
                return sure(same_dir);
            }
            sure(pick(&free))
        }
        Some(on) => {
            let scoped = on.ends_with("::");
            let on = on.trim_end_matches("::");
            let on_type = pick(&|d| d.class.as_deref() == Some(on));
            if !on_type.is_empty() {
                return sure(on_type);
            }
            let in_module = pick(&|d| {
                let d_dir = dir(&d.file);
                let name = d.file.rsplit('/').next().unwrap_or_default();
                let stem = name.split('.').next().unwrap_or_default();
                d.class.is_none()
                    && match lang {
                        Some(Lang::Go) => d_dir != here && d_dir.rsplit('/').next() == Some(on),
                        Some(Lang::Rust) => {
                            scoped && (stem == on || d_dir.rsplit('/').next() == Some(on))
                        }
                        _ => false,
                    }
            });
            if !in_module.is_empty() {
                return sure(in_module);
            }
            // A type or module from outside the project.
            let outside = scoped
                || (lang == Some(Lang::Java) && on.starts_with(|c: char| c.is_ascii_uppercase()));
            let guesses = if outside {
                vec![]
            } else {
                pick(&|d| d.class.is_some())
            };
            if guesses.len() > MAX_GUESSES {
                return (vec![], false);
            }
            (guesses, false)
        }
    }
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
    let bmap: HashMap<&str, &Symbol> = before
        .symbols
        .iter()
        .map(|s| (s.qualified.as_str(), s))
        .collect();
    let amap: HashMap<&str, &Symbol> = after
        .symbols
        .iter()
        .map(|s| (s.qualified.as_str(), s))
        .collect();
    let mut removed: Vec<&Symbol> = before
        .symbols
        .iter()
        .filter(|s| !amap.contains_key(s.qualified.as_str()))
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
    fn go_calls_follow_packages_and_receivers() {
        let idx = index(&[
            (
                "cmd/main.go",
                "package main\nfunc main() { s := api.New(); s.Start(); strings.Split(a); run() }\n",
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
}
