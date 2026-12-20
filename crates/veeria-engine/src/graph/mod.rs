//! Call-graph engine: per-file symbols, a project index, and graph deltas for
//! the Flow view (the function-level picture of a change, instead of a git diff).

pub mod lang;
pub mod symbols;
pub mod walk;

use lang::Lang;
use similar::TextDiff;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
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
}

impl ProjectIndex {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            files: BTreeMap::new(),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Rescans the project, re-parsing only files whose mtime changed. Parsing runs on
    /// all cores; the walk and the result are the same as a one-thread scan.
    pub fn refresh(&mut self) {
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
    }

    pub fn remove(&mut self, rel: &str) {
        self.files.remove(rel);
    }

    pub fn file(&self, rel: &str) -> Option<&FileSymbols> {
        self.files.get(rel).map(|(_, f)| f)
    }

    pub fn files(&self) -> impl Iterator<Item = (&String, &FileSymbols)> {
        self.files.iter().map(|(k, (_, v))| (k, v))
    }

    /// All symbols in the project, by short name.
    fn by_short(&self) -> HashMap<&str, Vec<(&str, &Symbol)>> {
        let mut m: HashMap<&str, Vec<(&str, &Symbol)>> = HashMap::new();
        for (f, fs) in self.files() {
            for s in &fs.symbols {
                if s.kind != NodeKind::Class && s.kind != NodeKind::Route {
                    m.entry(s.short.as_str()).or_default().push((f.as_str(), s));
                }
            }
        }
        m
    }

    /// Resolves the calls of `sym` (in `file`) to node ids. Returns (target id, certain).
    pub fn resolve_calls(&self, file: &str, sym: &Symbol) -> Vec<(String, bool)> {
        resolve(&self.by_short(), file, sym.class.as_deref(), &sym.calls)
    }

    /// Cross-file calls, per (caller file, callee file): (call sites, any certain).
    /// Each call site counts once per callee file, so `foo(); foo();` is two calls.
    /// Module-level calls count too.
    pub fn file_calls(&self) -> Vec<((String, String), (u32, bool))> {
        let idx = self.by_short();
        let mut m: BTreeMap<(String, String), (u32, bool)> = BTreeMap::new();
        for (f, fs) in self.files() {
            let sites = fs
                .symbols
                .iter()
                .flat_map(|s| s.calls.iter().map(move |c| (s.class.as_deref(), c)))
                .chain(fs.top_level_calls.iter().map(|c| (None, c)));
            for (class, call) in sites {
                // Per callee file: whether any target there is certain.
                let mut per_file: BTreeMap<String, bool> = BTreeMap::new();
                for (id, certain) in resolve(&idx, f, class, std::slice::from_ref(call)) {
                    let Some((to, _)) = id.split_once("::") else {
                        continue;
                    };
                    if to == f {
                        continue;
                    }
                    *per_file.entry(to.to_string()).or_insert(false) |= certain;
                }
                for (to, certain) in per_file {
                    let e = m.entry((f.clone(), to)).or_insert((0, false));
                    e.0 += 1;
                    e.1 |= certain;
                }
            }
        }
        m.into_iter().collect()
    }

    /// Who calls `short`? Returns (caller file, caller symbol, certain).
    pub fn callers_of(&self, target_file: &str, target: &Symbol) -> Vec<(String, Symbol, bool)> {
        let idx = self.by_short();
        let tid = node_id(target_file, &target.qualified);
        let mut out = vec![];
        for (f, fs) in self.files() {
            for s in &fs.symbols {
                if !s.calls.iter().any(|c| c.name == target.short) {
                    continue;
                }
                for (id, certain) in resolve(&idx, f, s.class.as_deref(), &s.calls) {
                    if id == tid {
                        out.push((f.clone(), s.clone(), certain));
                    }
                }
            }
        }
        out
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

fn resolve(
    idx: &HashMap<&str, Vec<(&str, &Symbol)>>,
    file: &str,
    class: Option<&str>,
    calls: &[symbols::Call],
) -> Vec<(String, bool)> {
    let mut out: Vec<(String, bool)> = vec![];
    let mut seen = HashSet::new();
    for c in calls {
        let Some(cands) = idx.get(c.name.as_str()) else {
            continue;
        };
        let self_call = matches!(
            c.receiver.as_deref(),
            Some("this") | Some("self") | Some("cls")
        );
        let picked: Vec<&(&str, &Symbol)> = if self_call {
            cands
                .iter()
                .filter(|(f, s)| *f == file && s.class.as_deref() == class)
                .collect()
        } else {
            let same_file: Vec<_> = cands.iter().filter(|(f, _)| *f == file).collect();
            if !same_file.is_empty() && c.receiver.is_none() {
                same_file
            } else {
                cands.iter().collect()
            }
        };
        let lang_ok = Lang::from_path(file).is_some_and(|l| l.is_first_class());
        // Certain only for an unambiguous plain or self call in a first-class language.
        let certain = lang_ok && picked.len() == 1 && (c.receiver.is_none() || self_call);
        for (f, s) in picked {
            let id = node_id(f, &s.qualified);
            if seen.insert(id.clone()) {
                out.push((id, certain));
            }
        }
    }
    out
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
                    let cid = node_id(&cf, &cs.qualified);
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
                        (node_id(&cf, &cs.qualified), id.clone()),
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
        let cid = node_id(&cf, &cs.qualified);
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
}
