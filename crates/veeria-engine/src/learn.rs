//! Learn (VEE-028): how well you know your code.
//!
//! Ownership is scored from what veeria.db already keeps: every decided hunk
//! (reviewed, or skimmed when it applied on its own), every applied Coach step
//! (you wrote it) and every cleared question set (answered). Nothing extra is
//! recorded, so the score survives restarts and works for old projects too.

use std::collections::{BTreeMap, HashMap, HashSet};

use veeria_protocol::*;

use crate::graph::{symbols::TOP_LEVEL, ProjectIndex};
use crate::store::LearningRows;

fn rank(l: OwnLevel) -> u32 {
    match l {
        OwnLevel::Wrote => 3,
        OwnLevel::Reviewed => 2,
        OwnLevel::Skimmed => 1,
        OwnLevel::Unseen => 0,
    }
}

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
            OwnLevel::Wrote => self.wrote += 1,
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

/// Scores every file you touched in veeria. `index` should be fresh.
pub fn ownership(project_id: &str, rows: &LearningRows, index: &ProjectIndex) -> ProjectOwnership {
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
            let lvl = if h.auto == Some(true) {
                OwnLevel::Skimmed
            } else {
                OwnLevel::Reviewed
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

    let out: Vec<FileOwnership> = files
        .into_iter()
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
        };
        let own = ownership("p", &rows, &idx);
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
    }

    #[test]
    fn nothing_done_scores_zero() {
        let (_d, idx) = index();
        let rows = LearningRows {
            plans: vec![],
            proposals: vec![],
            question_sets: vec![],
        };
        let own = ownership("p", &rows, &idx);
        assert!(own.files.is_empty());
        assert_eq!((own.score, own.code_files), (0, 3));
    }
}
