//! Learn (VEE-028): how well you know your code, and a file-level code map.
//!
//! Ownership is scored from what veeria.db keeps: decided hunks (reviewed, or skimmed
//! when they landed without being opened), applied Coach steps (you wrote it) and
//! cleared question sets. Where knowledge.rs has a record of a function, that record
//! wins: it knows which version of the code you read, so a function that changed since
//! no longer counts as known.

use std::collections::{BTreeMap, HashMap, HashSet};

use veeria_protocol::*;

use crate::graph::{self, symbols::TOP_LEVEL, ProjectIndex};
use crate::knowledge::{self, rank, How, Standing};
use crate::store::LearningRows;

/// The most files the code map shows.
pub const MAX_MODULES: usize = 400;

#[derive(Default)]
struct Acc {
    wrote: u32,
    reviewed: u32,
    skimmed: u32,
    answered: u32,
    symbols: BTreeMap<String, OwnLevel>,
    at: u64,
}

impl Acc {
    fn bump(&mut self, level: OwnLevel, symbol: Option<&str>, at: u64) {
        match level {
            OwnLevel::Wrote | OwnLevel::Understood => self.wrote += 1,
            OwnLevel::Reviewed => self.reviewed += 1,
            OwnLevel::Skimmed => self.skimmed += 1,
            OwnLevel::Unseen => {}
        }
        self.at = self.at.max(at);
        if let Some(sym) = symbol.filter(|s| !s.is_empty() && *s != TOP_LEVEL) {
            let e = self.symbols.entry(sym.to_string()).or_insert(level);
            if rank(level) > rank(*e) {
                *e = level;
            }
        }
    }
}

/// Functions a file defines, by qualified name (what hunks and planned symbols use).
fn file_functions(index: &ProjectIndex, file: &str) -> Vec<String> {
    index
        .file(file)
        .map(|fs| {
            fs.symbols
                .iter()
                .filter(|s| s.kind != NodeKind::Class && s.qualified != TOP_LEVEL)
                .map(|s| s.qualified.clone())
                .collect()
        })
        .unwrap_or_default()
}

/// 0 to 100. With the file's functions known, every function counts (unseen = 0), so
/// reviewing one function of ten is not "mostly known". Otherwise falls back to the
/// activity counts. Answered questions add up to 20 points.
fn score(a: &Acc, functions: &[String]) -> u32 {
    let base = if !functions.is_empty() {
        let sum: u32 = functions
            .iter()
            .map(|f| a.symbols.get(f).map(|l| rank(*l)).unwrap_or(0))
            .sum();
        let known = functions
            .iter()
            .filter(|f| a.symbols.contains_key(*f))
            .count();
        if known == 0 && a.symbols.is_empty() {
            // Activity in the file but on nothing we can name (top level, renamed code).
            ((a.wrote * 3 + a.reviewed * 2 + a.skimmed) as f64 / 6.0).min(1.0) * 0.5
        } else {
            sum as f64 / (functions.len() as f64 * 3.0)
        }
    } else if !a.symbols.is_empty() {
        a.symbols.values().map(|l| rank(*l)).sum::<u32>() as f64 / (a.symbols.len() as f64 * 3.0)
    } else {
        ((a.wrote * 3 + a.reviewed * 2 + a.skimmed) as f64 / 6.0).min(1.0)
    };
    let bonus = (a.answered as f64 * 0.1).min(0.2);
    ((base + bonus).min(1.0) * 100.0).round() as u32
}

fn level(a: &Acc) -> OwnLevel {
    // The best-known function speaks for the file; the counts cover code with no name.
    if let Some(l) = a.symbols.values().copied().max_by_key(|l| rank(*l)) {
        if l != OwnLevel::Unseen {
            return l;
        }
    }
    if a.wrote > 0 {
        OwnLevel::Wrote
    } else if a.reviewed > 0 {
        OwnLevel::Reviewed
    } else if a.skimmed > 0 {
        OwnLevel::Skimmed
    } else {
        OwnLevel::Unseen
    }
}

/// Scores every file you touched in veeria and lists what is worth catching up on.
/// `index` should be fresh.
pub fn ownership(
    project_id: &str,
    rows: &LearningRows,
    index: &ProjectIndex,
    now: u64,
) -> ProjectOwnership {
    let mut files: BTreeMap<String, Acc> = BTreeMap::new();
    let plan_at: HashMap<&str, u64> = rows
        .plans
        .iter()
        .map(|(p, at)| (p.id.as_str(), *at))
        .collect();

    // Hunks you decided. A rejected hunk was read but its code is not in the file, so it
    // counts as reviewed for the file and gives no function credit.
    for p in &rows.proposals {
        let at = plan_at.get(p.step.plan_id.as_str()).copied().unwrap_or(0);
        let coach = p.step.mode == ThreadMode::Coach;
        for h in &p.hunks {
            if h.decision == HunkDecision::Pending || coach {
                continue;
            }
            let lvl = if knowledge::opened(h) {
                OwnLevel::Reviewed
            } else {
                OwnLevel::Skimmed
            };
            let sym = (h.decision != HunkDecision::Rejected).then_some(h.symbol.as_str());
            files
                .entry(p.step.file.clone())
                .or_default()
                .bump(lvl, sym, at);
        }
    }

    // Code you wrote in Coach mode.
    for (plan, at) in &rows.plans {
        for st in &plan.steps {
            if st.mode != ThreadMode::Coach || st.status != StepStatus::Applied {
                continue;
            }
            let acc = files.entry(st.file.clone()).or_default();
            if st.planned_symbols.is_empty() {
                acc.bump(OwnLevel::Wrote, None, *at);
            }
            for s in &st.planned_symbols {
                acc.bump(OwnLevel::Wrote, Some(s), *at);
            }
        }
    }

    // Questions you cleared.
    for (set, cleared) in &rows.question_sets {
        if !cleared {
            continue;
        }
        let mut seen = HashSet::new();
        for q in &set.questions {
            if let Some(f) = &q.file {
                if seen.insert(f.clone()) {
                    files.entry(f.clone()).or_default().answered += 1;
                }
            }
        }
    }

    // What is known about the code as it is now replaces what past reviews say.
    let standings: HashMap<(String, String), Standing> =
        knowledge::standings(&rows.known, index, now);
    for ((file, symbol), st) in &standings {
        let acc = files.entry(file.clone()).or_default();
        acc.symbols.insert(symbol.clone(), st.level);
        acc.at = acc.at.max(st.at);
    }
    for k in &rows.known {
        // Your own edits have no step, so they are counted here.
        if k.how == How::Wrote && k.step_id.is_none() {
            files.entry(k.file.clone()).or_default().wrote += 1;
        }
    }

    // History outlives files: drop paths that no longer exist, keeping indexed code files
    // and anything else still on disk (config, docs).
    let out: Vec<FileOwnership> = files
        .into_iter()
        .filter(|(file, _)| index.file(file).is_some() || index.root().join(file).is_file())
        .map(|(file, a)| {
            let functions = file_functions(index, &file);
            FileOwnership {
                score: score(&a, &functions),
                level: level(&a),
                wrote: a.wrote,
                reviewed: a.reviewed,
                skimmed: a.skimmed,
                answered: a.answered,
                symbols: a
                    .symbols
                    .iter()
                    .map(|(s, l)| SymbolOwnership {
                        symbol: s.clone(),
                        level: *l,
                    })
                    .collect(),
                at: a.at,
                file,
            }
        })
        .collect();

    let code_files = index.files().count() as u32;
    let by_file: HashMap<&str, u32> = out.iter().map(|f| (f.file.as_str(), f.score)).collect();
    let total: u32 = index
        .files()
        .map(|(f, _)| by_file.get(f.as_str()).copied().unwrap_or(0))
        .sum();
    ProjectOwnership {
        project_id: project_id.into(),
        score: if code_files == 0 {
            0
        } else {
            (total as f64 / code_files as f64).round() as u32
        },
        code_files,
        files: out,
        catch_up: knowledge::catch_up(&rows.known, &standings, &rows.proposals, index),
    }
}

fn folder_of(file: &str) -> &str {
    file.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

fn in_folder(file: &str, folder: &str) -> bool {
    let folder = folder.trim_matches('/');
    folder.is_empty()
        || file
            .strip_prefix(folder)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// The file-level code map: each file with its function count and your score, and an
/// edge wherever one file's functions call another's. `folder` keeps one subtree.
pub fn module_graph(
    index: &ProjectIndex,
    own: &ProjectOwnership,
    folder: Option<&str>,
) -> ModuleGraph {
    let scores: HashMap<&str, u32> = own
        .files
        .iter()
        .map(|f| (f.file.as_str(), f.score))
        .collect();
    let mut files: Vec<&String> = index
        .files()
        .map(|(f, _)| f)
        .filter(|f| folder.is_none_or(|d| in_folder(f, d)))
        .collect();
    let truncated = files.len() > MAX_MODULES;
    files.truncate(MAX_MODULES);
    let shown: HashSet<&str> = files.iter().map(|f| f.as_str()).collect();

    let modules = files
        .iter()
        .map(|f| {
            let fs = index.file(f);
            ModuleNode {
                id: (*f).clone(),
                name: f.rsplit('/').next().unwrap_or(f).to_string(),
                folder: folder_of(f).to_string(),
                language: graph::lang::language_label(f).map(str::to_string),
                symbols: fs
                    .map(|fs| {
                        fs.symbols
                            .iter()
                            .filter(|s| s.kind != NodeKind::Class && s.qualified != TOP_LEVEL)
                            .count() as u32
                    })
                    .unwrap_or(0),
                score: scores.get(f.as_str()).copied().unwrap_or(0),
            }
        })
        .collect();

    let mut edges: BTreeMap<(String, String), (u32, bool)> = BTreeMap::new();
    for ((from, to), (n, certain)) in index.file_calls() {
        if !shown.contains(from.as_str()) || !shown.contains(to.as_str()) {
            continue;
        }
        let e = edges.entry((from, to)).or_insert((0, false));
        e.0 += n;
        e.1 |= certain;
    }
    ModuleGraph {
        modules,
        edges: edges
            .into_iter()
            .map(|((from, to), (calls, certain))| ModuleEdge {
                from,
                to,
                calls,
                certain,
            })
            .collect(),
        truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::StoredProposal;

    fn index() -> (tempfile::TempDir, ProjectIndex) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("app")).unwrap();
        std::fs::write(
            dir.path().join("app/cart.py"),
            "from app.prices import price\n\ndef total(items):\n    return sum(price(i) for i in items)\n\ndef empty():\n    return []\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("app/prices.py"),
            "def price(item):\n    return item.cost\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("main.py"),
            "from app.cart import total\n\ndef run():\n    total([])\n",
        )
        .unwrap();
        let mut idx = ProjectIndex::new(dir.path());
        idx.refresh();
        (dir, idx)
    }

    fn step(id: &str, file: &str, mode: ThreadMode, status: StepStatus, symbols: &[&str]) -> Step {
        let mut st: Step = serde_json::from_value(serde_json::json!({
            "id": id, "planId": "plan_1", "order": 0, "file": file, "intent": "", "why": "",
            "plannedSymbols": symbols, "tier": "routine", "status": "planned", "mode": "review"
        }))
        .unwrap();
        st.mode = mode;
        st.status = status;
        st
    }

    fn hunk(id: &str, step: &str, symbol: &str, decision: HunkDecision, auto: bool) -> Hunk {
        let mut h: Hunk = serde_json::from_value(serde_json::json!({
            "id": id, "stepId": step, "symbol": symbol,
            "range": {"start": 1, "end": 1}, "oldText": "", "newText": "",
            "title": "", "reason": "", "tags": [], "concepts": [],
            "tier": "routine", "tierReason": "", "decision": "pending"
        }))
        .unwrap();
        h.decision = decision;
        h.auto = Some(auto);
        h.viewed_at = Some(1);
        h
    }

    #[test]
    fn scores_from_decisions_coach_steps_and_questions() {
        let (_d, idx) = index();
        let review = step(
            "s1",
            "app/cart.py",
            ThreadMode::Review,
            StepStatus::Applied,
            &[],
        );
        let coach = step(
            "s2",
            "app/prices.py",
            ThreadMode::Coach,
            StepStatus::Applied,
            &["price"],
        );
        let plan: Plan = serde_json::from_value(serde_json::json!({
            "id": "plan_1", "threadId": "t", "goal": "", "entrySymbol": "",
            "steps": [], "status": "done"
        }))
        .unwrap();
        let plan = Plan {
            steps: vec![review.clone(), coach.clone()],
            ..plan
        };
        let set: QuestionSet = serde_json::from_value(serde_json::json!({
            "id": "qs", "threadId": "t", "required": false,
            "questions": [{"id": "q1", "question": "?", "choices": [], "file": "app/cart.py"}]
        }))
        .unwrap();
        let rows = LearningRows {
            plans: vec![(plan, 42)],
            proposals: vec![StoredProposal {
                step: review,
                before: String::new(),
                after: String::new(),
                hunks: vec![
                    hunk("h1", "s1", "total", HunkDecision::Accepted, false),
                    hunk("h2", "s1", "empty", HunkDecision::Rejected, false),
                ],
            }],
            question_sets: vec![(set, true)],
            known: vec![],
        };
        let own = ownership("p", &rows, &idx, 0);
        let cart = own.files.iter().find(|f| f.file == "app/cart.py").unwrap();
        assert_eq!((cart.reviewed, cart.answered), (2, 1));
        assert_eq!(cart.level, OwnLevel::Reviewed);
        // total reviewed (2 of 3) + empty unseen (0) over two functions, plus 10 for the answer.
        assert_eq!(cart.score, 43);
        assert_eq!(
            cart.symbols.len(),
            1,
            "a rejected hunk gives no function credit"
        );
        let prices = own
            .files
            .iter()
            .find(|f| f.file == "app/prices.py")
            .unwrap();
        assert_eq!(
            (prices.level, prices.score, prices.at),
            (OwnLevel::Wrote, 100, 42)
        );
        assert_eq!(own.code_files, 3);
        assert_eq!(own.score, 48, "(43 + 100 + 0) / 3");

        let g = module_graph(&idx, &own, None);
        assert_eq!(g.modules.len(), 3);
        assert!(!g.truncated);
        let edges: Vec<(&str, &str)> = g
            .edges
            .iter()
            .map(|e| (e.from.as_str(), e.to.as_str()))
            .collect();
        assert!(
            edges.contains(&("app/cart.py", "app/prices.py")),
            "{edges:?}"
        );
        assert!(edges.contains(&("main.py", "app/cart.py")), "{edges:?}");
        let cart_node = g.modules.iter().find(|m| m.id == "app/cart.py").unwrap();
        assert_eq!(
            (
                cart_node.folder.as_str(),
                cart_node.symbols,
                cart_node.score
            ),
            ("app", 2, 43)
        );

        let sub = module_graph(&idx, &own, Some("app"));
        assert_eq!(sub.modules.len(), 2);
        assert_eq!(sub.edges.len(), 1);
    }

    #[test]
    fn nothing_done_scores_zero() {
        let (_d, idx) = index();
        let rows = LearningRows {
            plans: vec![],
            proposals: vec![],
            question_sets: vec![],
            known: vec![],
        };
        let own = ownership("p", &rows, &idx, 0);
        assert!(own.files.is_empty());
        assert_eq!((own.score, own.code_files), (0, 3));
    }

    #[test]
    fn deleted_files_drop_out() {
        let (d, mut idx) = index();
        std::fs::write(d.path().join("notes.md"), "# notes\n").unwrap();
        let set = |f: &str| -> QuestionSet {
            serde_json::from_value(serde_json::json!({
                "id": f, "threadId": "t", "required": false,
                "questions": [{"id": "q", "question": "?", "choices": [], "file": f}]
            }))
            .unwrap()
        };
        let rows = LearningRows {
            plans: vec![],
            proposals: vec![],
            question_sets: vec![
                (set("app/cart.py"), true),
                (set("notes.md"), true),
                (set("gone.py"), true),
            ],
            known: vec![],
        };
        std::fs::remove_file(d.path().join("app/prices.py")).unwrap();
        idx.refresh();
        let own = ownership("p", &rows, &idx, 0);
        let files: Vec<&str> = own.files.iter().map(|f| f.file.as_str()).collect();
        assert_eq!(files, vec!["app/cart.py", "notes.md"]);
    }

    #[test]
    fn folder_match_is_by_path_segment() {
        assert!(in_folder("app/x.py", "app"));
        assert!(in_folder("app/x.py", "app/"));
        assert!(!in_folder("apps/x.py", "app"));
        assert!(in_folder("x.py", ""));
    }
}
