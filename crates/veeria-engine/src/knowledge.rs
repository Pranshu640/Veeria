//! What the person knows, per function, and what is worth catching up on.
//!
//! Every record names the exact code it was about (a fingerprint of the function's
//! text), so knowledge goes stale by itself: when the function changes, records about
//! the old version stop counting, and when a rewind brings the old version back they
//! count again. Records come from things the person did anyway: reviewing a hunk,
//! writing code, following a walkthrough, answering a question, reading a brief, and
//! committing changes before or outside veeria.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use veeria_protocol::*;

use crate::graph::{
    self, diff_symbols, node_id,
    symbols::{Symbol, TOP_LEVEL},
    ProjectIndex,
};
use crate::store::StoredProposal;

/// The most functions the catch-up list holds. More than this is a wall, not a list.
pub const MAX_ITEMS: usize = 30;
/// How many functions to start with in new code, and the shortest one worth it, in lines.
const START_ITEMS: usize = 7;
const START_LINES: u32 = 6;
/// A missed question comes back after this long, not at once.
const MISSED_AGAIN_MS: u64 = 20 * 60 * 60 * 1000;

/// How the person came to know one version of a function.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum How {
    /// Wrote it by hand or in Coach mode.
    Wrote,
    /// Answered a question about it right.
    Right,
    /// Said "I know this".
    Known,
    /// Opened and decided its change, or edited it by hand.
    Reviewed,
    /// Read its brief or its walkthrough stop.
    Read,
    /// Changed it in one of their own commits, outside veeria (see history.rs).
    Committed,
    /// Its change landed without being opened.
    Skimmed,
    /// Answered a question about it wrong.
    Missed,
    /// Put it off until it changes again.
    Later,
}

impl How {
    fn level(self) -> OwnLevel {
        match self {
            How::Right | How::Known => OwnLevel::Understood,
            How::Wrote => OwnLevel::Wrote,
            How::Reviewed | How::Read | How::Committed => OwnLevel::Reviewed,
            How::Skimmed | How::Missed => OwnLevel::Skimmed,
            How::Later => OwnLevel::Unseen,
        }
    }

    /// Whether this means the person has actually read the code.
    fn knows(self) -> bool {
        rank(self.level()) >= rank(OwnLevel::Reviewed)
    }
}

impl From<LearnMark> for How {
    fn from(m: LearnMark) -> How {
        match m {
            LearnMark::Read => How::Read,
            LearnMark::Known => How::Known,
            LearnMark::Later => How::Later,
            LearnMark::Right => How::Right,
            LearnMark::Missed => How::Missed,
        }
    }
}

/// Points a level is worth: 3 for code you understand, 0 for code you never saw.
pub fn rank(l: OwnLevel) -> u32 {
    match l {
        OwnLevel::Understood | OwnLevel::Wrote => 3,
        OwnLevel::Reviewed => 2,
        OwnLevel::Skimmed => 1,
        OwnLevel::Unseen => 0,
    }
}

/// One record: the person met this version of this function in this way.
#[derive(Debug, Clone, PartialEq)]
pub struct Known {
    pub file: String,
    /// Qualified name, `Cart.total`.
    pub symbol: String,
    pub hash: String,
    pub how: How,
    pub at: u64,
    /// The step whose change this is about, if any.
    pub step_id: Option<Id>,
    /// The function itself, to show a later change against. Set on records of code the
    /// person knows as they are made; left out when records are read back.
    pub text: Option<String>,
}

/// Identifies one version of a function. Formatting does not change it, except
/// indentation in Python, where it carries meaning.
pub fn fingerprint(file: &str, text: &str) -> String {
    let python = file.ends_with(".py") || file.ends_with(".pyi");
    // FNV-1a: stable across runs and versions, unlike the standard library's hasher.
    let mut h: u64 = 0xcbf29ce484222325;
    let mut eat = |b: u8| {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    };
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        if python {
            let indent = line.len() - line.trim_start().len();
            eat(b'\n');
            indent.to_le_bytes().into_iter().for_each(&mut eat);
        }
        line.bytes()
            .filter(|b| !b.is_ascii_whitespace())
            .for_each(&mut eat);
    }
    format!("{h:016x}")
}

pub(crate) fn is_function(s: &Symbol) -> bool {
    s.kind != NodeKind::Class && s.qualified != TOP_LEVEL
}

/// Looks a function up by qualified name.
pub fn function<'a>(index: &'a ProjectIndex, file: &str, symbol: &str) -> Option<&'a Symbol> {
    index
        .file(file)?
        .symbols
        .iter()
        .find(|s| is_function(s) && s.qualified == symbol)
}

/// Who changed a file, and so what the change says about the person.
pub enum Change<'a> {
    /// A reviewed step: what counts is whether each hunk was opened.
    Reviewed { step_id: &'a str, hunks: &'a [Hunk] },
    /// A Coach step: the person wrote it.
    Coached { step_id: &'a str },
    /// The person saved their own edit.
    ByHand,
}

/// The records to add after a file changed from `before` to `after`.
pub fn after_change(
    file: &str,
    before: &str,
    after: &str,
    change: &Change,
    known: &[Known],
    at: u64,
) -> Vec<Known> {
    let (Some(old), Some(new)) = (graph::parse(file, before), graph::parse(file, after)) else {
        return vec![];
    };
    // Code that did not parse a moment ago hides its functions, so they look new now.
    let old_broken = !old.syntax_errors.is_empty();
    let mut out = vec![];
    for c in diff_symbols(&old, &new) {
        let Some(s) = c.after.as_ref().filter(|s| is_function(s)) else {
            continue;
        };
        if c.status == NodeStatus::Unchanged {
            continue;
        }
        let hash = fingerprint(file, &s.text);
        let record = |how: How, step_id: Option<&str>, at| Known {
            file: file.into(),
            symbol: s.qualified.clone(),
            hash: hash.clone(),
            how,
            at,
            step_id: step_id.map(Into::into),
            text: how.knows().then(|| s.text.clone()),
        };
        // What was known about the version this one replaces.
        let prior: Vec<&Known> = match &c.before {
            Some(b) => {
                let was = fingerprint(file, &b.text);
                known
                    .iter()
                    .filter(|k| k.file == file && k.symbol == b.qualified && k.hash == was)
                    .collect()
            }
            None => vec![],
        };
        match change {
            Change::Coached { step_id } => out.push(record(How::Wrote, Some(step_id), at)),
            Change::ByHand => {
                let carried: Vec<Known> = prior
                    .iter()
                    .filter(|k| k.how.knows())
                    .map(|k| record(k.how, k.step_id.as_deref(), at))
                    .collect();
                if !carried.is_empty() {
                    out.extend(carried);
                } else if c.status == NodeStatus::Added && !old_broken {
                    out.push(record(How::Wrote, None, at));
                } else {
                    // Touching a line of a long function is not writing it.
                    out.push(record(How::Reviewed, None, at));
                }
            }
            Change::Reviewed { step_id, hunks } => {
                let mine: Vec<&Hunk> = hunks_of(s, hunks)
                    .into_iter()
                    .filter(|h| h.tier != Tier::Mechanical)
                    .collect();
                if mine.is_empty() {
                    // A rename, or an edit inside a nested function that has its own
                    // record: what the person knew before still holds.
                    out.extend(
                        prior
                            .iter()
                            .map(|k| record(k.how, k.step_id.as_deref(), k.at)),
                    );
                } else if mine.iter().all(|h| opened(h)) {
                    out.push(record(How::Reviewed, Some(step_id), at));
                } else {
                    out.push(record(How::Skimmed, Some(step_id), at));
                }
            }
        }
    }
    out
}

/// Whether the person looked at a change before it landed. Confirming a whole step at
/// once leaves the hunks they never opened without a `viewedAt`; risky and edited ones
/// always needed their own decision.
pub fn opened(h: &Hunk) -> bool {
    h.auto != Some(true)
        && (h.viewed_at.is_some()
            || h.tier == Tier::Risky
            || matches!(h.decision, HunkDecision::Edited | HunkDecision::Rejected))
}

/// The hunks that made it into `s`: named after it, or adding it as part of a class or a
/// new block of code.
fn hunks_of<'a>(s: &Symbol, hunks: &'a [Hunk]) -> Vec<&'a Hunk> {
    let landed = || {
        hunks
            .iter()
            .filter(|h| matches!(h.decision, HunkDecision::Accepted | HunkDecision::Edited))
    };
    let named: Vec<&Hunk> = landed().filter(|h| h.symbol == s.qualified).collect();
    if !named.is_empty() || s.signature.is_empty() {
        return named;
    }
    landed()
        .filter(|h| {
            h.user_text
                .as_deref()
                .unwrap_or(&h.new_text)
                .contains(&s.signature)
        })
        .collect()
}

/// Where the person stands with one function as it is now.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Standing {
    pub level: OwnLevel,
    pub reason: Option<CatchUpReason>,
    pub at: u64,
}

fn standing(rows: &[&Known], hash: &str, now: u64) -> Standing {
    let (current, older): (Vec<&Known>, Vec<&Known>) = rows.iter().partition(|k| k.hash == hash);
    let at = rows.iter().map(|k| k.at).max().unwrap_or(0);
    let knew = older.iter().any(|k| k.how.knows());
    if current.is_empty() {
        // Changed by something veeria did not see: another editor, a pull, a script.
        return Standing {
            level: if knew {
                OwnLevel::Skimmed
            } else {
                OwnLevel::Unseen
            },
            reason: knew.then_some(CatchUpReason::Outside),
            at,
        };
    }
    let level = current
        .iter()
        .map(|k| k.how.level())
        .max_by_key(|l| rank(*l))
        .unwrap_or(OwnLevel::Unseen);
    let last = |pick: fn(How) -> bool| current.iter().filter(|k| pick(k.how)).map(|k| k.at).max();
    let put_off = last(|h| h == How::Later);
    let missed = last(|h| h == How::Missed);
    let learned = last(How::knows);
    let at = current.iter().map(|k| k.at).max().unwrap_or(at);
    let reason = if put_off.is_some() {
        None
    } else if missed.is_some() && missed >= learned {
        (now.saturating_sub(at) >= MISSED_AGAIN_MS).then_some(CatchUpReason::Missed)
    } else if learned.is_some() {
        None
    } else if knew {
        Some(CatchUpReason::Changed)
    } else {
        Some(CatchUpReason::Unread)
    };
    Standing { level, reason, at }
}

/// Where the person stands with every function there is a record of, by file and name.
pub fn standings(
    known: &[Known],
    index: &ProjectIndex,
    now: u64,
) -> HashMap<(String, String), Standing> {
    let mut by: HashMap<(&str, &str), Vec<&Known>> = HashMap::new();
    for k in known {
        by.entry((&k.file, &k.symbol)).or_default().push(k);
    }
    by.into_iter()
        .filter_map(|((file, symbol), rows)| {
            let s = function(index, file, symbol)?;
            let hash = fingerprint(file, &s.text);
            Some((
                (file.to_string(), symbol.to_string()),
                standing(&rows, &hash, now),
            ))
        })
        .collect()
}

/// Test code explains itself by running; nobody needs a brief on it.
pub(crate) fn is_test(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    file.split('/')
        .any(|d| matches!(d, "test" | "tests" | "__tests__" | "spec" | "e2e"))
        || name.contains(".test.")
        || name.contains(".spec.")
        || name.starts_with("test_")
        || name.contains("_test.")
}

/// Functions the person has not really read as they are now, the most important first:
/// risky changes, code many others call, and code they used to know come before the rest.
pub fn catch_up(
    known: &[Known],
    standings: &HashMap<(String, String), Standing>,
    proposals: &[StoredProposal],
    index: &ProjectIndex,
) -> Vec<CatchUpItem> {
    let steps: HashMap<&str, &StoredProposal> =
        proposals.iter().map(|p| (p.step.id.as_str(), p)).collect();
    // The last step that landed each function.
    let mut landed: HashMap<(&str, &str), (&StoredProposal, u64)> = HashMap::new();
    for k in known {
        let Some(p) = k.step_id.as_deref().and_then(|id| steps.get(id)) else {
            continue;
        };
        let e = landed.entry((&k.file, &k.symbol)).or_insert((p, k.at));
        if k.at >= e.1 {
            *e = (p, k.at);
        }
    }
    let mut out: Vec<(f64, CatchUpItem)> = vec![];
    for ((file, symbol), st) in standings {
        let Some(reason) = st.reason.filter(|_| !is_test(file)) else {
            continue;
        };
        let Some(s) = function(index, file, symbol) else {
            continue;
        };
        // An outside change is not the step's change, so its reason would mislead.
        let step = landed
            .get(&(file.as_str(), symbol.as_str()))
            .map(|(p, _)| *p)
            .filter(|_| reason != CatchUpReason::Outside);
        let hunks = step.map(|p| hunks_of(s, &p.hunks)).unwrap_or_default();
        let tier = step.map(|p| {
            if hunks.iter().any(|h| h.tier == Tier::Risky) {
                Tier::Risky
            } else if hunks.is_empty() {
                p.step.tier
            } else {
                Tier::Routine
            }
        });
        let callers = index.callers_of(file, s).len() as u32;
        let size = s.end_line + 1 - s.start_line.min(s.end_line);
        if size <= 3 && callers == 0 && tier != Some(Tier::Risky) {
            continue;
        }
        let mut weight = (callers as f64).ln_1p() * 2.0 + (size as f64).ln() * 0.5;
        if tier == Some(Tier::Risky) {
            weight += 5.0;
        }
        weight += match reason {
            CatchUpReason::Missed => 3.0,
            CatchUpReason::Changed => 2.0,
            CatchUpReason::Unread | CatchUpReason::Central => 0.0,
            CatchUpReason::Outside => -3.0,
        };
        let why = hunks
            .iter()
            .map(|h| h.reason.trim())
            .find(|r| !r.is_empty())
            .or(step.map(|p| p.step.why.trim()))
            .unwrap_or("")
            .to_string();
        out.push((
            weight,
            CatchUpItem {
                id: node_id(file, symbol),
                file: file.clone(),
                symbol: symbol.clone(),
                lines: LineRange {
                    start: s.start_line,
                    end: s.end_line,
                },
                signature: s.signature.clone(),
                reason,
                tier,
                callers,
                why,
                plan_id: step.map(|p| p.step.plan_id.clone()),
                at: st.at,
            },
        ));
    }
    // A function defined inside another one on the list is read along with it.
    let spans: HashSet<(String, u32, u32)> = out
        .iter()
        .map(|(_, i)| (i.file.clone(), i.lines.start, i.lines.end))
        .collect();
    out.retain(|(_, i)| {
        !spans.iter().any(|(f, a, b)| {
            *f == i.file
                && *a <= i.lines.start
                && i.lines.end <= *b
                && (*a, *b) != (i.lines.start, i.lines.end)
        })
    });
    out.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then(b.1.at.cmp(&a.1.at))
            .then(a.1.id.cmp(&b.1.id))
    });
    out.into_iter().take(MAX_ITEMS).map(|(_, i)| i).collect()
}

/// Where to start in code that is new to you: functions much of the project runs
/// through and that do real work, most telling first. `skip` says which ones the person
/// has already met.
pub fn start_here(index: &ProjectIndex, skip: impl Fn(&str, &str) -> bool) -> Vec<CatchUpItem> {
    #[derive(Default)]
    struct Links<'a> {
        callers: u32,
        from: HashSet<&'a str>,
        calls: u32,
    }
    // Tests and tooling around the project are not how it works.
    let aside = |f: &str| {
        let tool = |d| matches!(d, "scripts" | "tooling" | "tools" | "examples");
        is_test(f) || f.split('/').any(tool)
    };
    let mut by: HashMap<(&str, &str), Links> = HashMap::new();
    for (file, s, to_file, to) in index.links() {
        if aside(file) || (file, &s.qualified) == (to_file, &to.qualified) {
            continue;
        }
        by.entry((file, &s.qualified)).or_default().calls += 1;
        let e = by.entry((to_file, &to.qualified)).or_default();
        e.callers += 1;
        e.from.insert(file);
    }
    let mut found: Vec<(f64, CatchUpItem)> = by
        .into_iter()
        .filter(|((file, symbol), l)| l.callers >= 2 && !aside(file) && !skip(file, symbol))
        .filter_map(|((file, symbol), l)| {
            let s = function(index, file, symbol)?;
            let size = s.end_line + 1 - s.start_line.min(s.end_line);
            if size < START_LINES {
                return None;
            }
            // Many callers alone finds small helpers; a function that also calls others
            // shows how the parts fit together. Length counts up to a point.
            let weight = (l.from.len() as f64 + l.callers as f64 / 4.0).ln_1p()
                * (1.0 + (l.calls as f64).ln_1p())
                * (size.min(80) as f64).ln();
            let item = CatchUpItem {
                id: node_id(file, symbol),
                file: file.into(),
                symbol: symbol.into(),
                lines: LineRange {
                    start: s.start_line,
                    end: s.end_line,
                },
                signature: s.signature.clone(),
                reason: CatchUpReason::Central,
                tier: None,
                callers: l.callers,
                why: String::new(),
                plan_id: None,
                at: 0,
            };
            Some((weight, item))
        })
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.id.cmp(&b.1.id)));
    // Two from one file is enough to know what it is for.
    let mut per_file: HashMap<String, u32> = HashMap::new();
    found
        .into_iter()
        .map(|(_, i)| i)
        .filter(|i| {
            let n = per_file.entry(i.file.clone()).or_default();
            *n += 1;
            *n <= 2
        })
        .take(START_ITEMS)
        .collect()
}

/// Records a mark on a function and on the ones defined inside it.
pub fn mark(
    index: &ProjectIndex,
    file: &str,
    symbol: &str,
    how: How,
    at: u64,
) -> Option<Vec<Known>> {
    let s = function(index, file, symbol)?;
    let inside = |x: &&Symbol| {
        is_function(x)
            && (x.qualified == s.qualified
                || (how != How::Missed && s.start_line <= x.start_line && x.end_line <= s.end_line))
    };
    Some(
        index
            .file(file)?
            .symbols
            .iter()
            .filter(inside)
            .map(|x| Known {
                file: file.into(),
                symbol: x.qualified.clone(),
                hash: fingerprint(file, &x.text),
                how,
                at,
                step_id: None,
                text: how.knows().then(|| x.text.clone()),
            })
            .collect(),
    )
}

/// The functions a line range is about: those inside it, or the one around its start.
pub fn in_range<'a>(index: &'a ProjectIndex, file: &str, range: &LineRange) -> Vec<&'a Symbol> {
    let Some(fs) = index.file(file) else {
        return vec![];
    };
    let inside: Vec<&Symbol> = fs
        .symbols
        .iter()
        .filter(|s| is_function(s) && range.start <= s.start_line && s.end_line <= range.end)
        .collect();
    if !inside.is_empty() {
        return inside;
    }
    fs.enclosing(range.start)
        .filter(|s| is_function(s))
        .into_iter()
        .collect()
}

#[cfg(test)]
#[path = "knowledge_tests.rs"]
mod tests;
