//! Why a function is the way it is: the steps veeria did and the commits behind it, in
//! the words written down at the time. Nothing here asks a model.

use super::*;
use crate::graph::ProjectIndex;
use crate::history::{self, Touch};
use crate::knowledge;
use crate::store::{LearningRows, StoredProposal};

/// Most changes shown for one function.
const CHANGES: usize = 12;

impl Engine {
    /// The changes behind the function at a line, newest first.
    pub async fn learn_story(&self, project_id: &str, file: &str, line: u32) -> Result<CodeStory> {
        let g = self.gate(project_id)?;
        let (symbol, lines, steps) = {
            let mut g = g.lk();
            g.index.refresh();
            let (symbol, lines) = at_line(&g.index, file, line)
                .ok_or_else(|| anyhow!("There is no function at line {line} of {file}."))?;
            let rows = self.learning_now(project_id, &g)?;
            let steps = steps_behind(&rows, file, &symbol);
            (symbol, lines, steps)
        };
        let root = self.project_root(project_id)?;
        let (at, name) = (file.to_string(), symbol.clone());
        let commits =
            tokio::task::spawn_blocking(move || history::touches(&root, &at, &name)).await?;
        // No repository, or no commits yet: veeria's own record still tells its part.
        let commits = commits.unwrap_or_default();
        let mut changes = join(steps, commits);
        for (c, thread) in &mut changes {
            c.thread_id = thread
                .take()
                .filter(|t| matches!(self.0.store.thread(t), Ok(Some(_))));
        }
        let mut changes: Vec<StoryChange> = changes.into_iter().map(|(c, _)| c).collect();
        let more = changes.len() > CHANGES;
        changes.truncate(CHANGES);
        Ok(CodeStory {
            file: file.into(),
            symbol,
            lines,
            changes,
            more,
        })
    }
}

fn at_line(index: &ProjectIndex, file: &str, line: u32) -> Option<(String, LineRange)> {
    let s = index
        .file(file)?
        .symbols
        .iter()
        .filter(|s| knowledge::is_function(s) && s.start_line <= line && line <= s.end_line)
        .min_by_key(|s| s.end_line - s.start_line)?;
    let lines = LineRange {
        start: s.start_line,
        end: s.end_line,
    };
    Some((s.qualified.clone(), lines))
}

/// A step that changed the function, and the fingerprint of what landed.
struct Landed {
    change: StoryChange,
    thread: Id,
    print: String,
}

fn steps_behind(rows: &LearningRows, file: &str, symbol: &str) -> Vec<Landed> {
    let text = |t: &str| {
        graph::parse(file, t)?
            .symbols
            .into_iter()
            .find(|s| s.qualified == symbol)
            .map(|s| knowledge::fingerprint(file, &s.text))
    };
    let mut out = vec![];
    for (plan, updated) in &rows.plans {
        // The plan's own copy of a step says whether it landed.
        for step in plan
            .steps
            .iter()
            .filter(|s| s.file == file && s.status == StepStatus::Applied)
        {
            let Some(p) = rows.proposals.iter().find(|p| p.step.id == step.id) else {
                continue;
            };
            // What landed can differ from what was proposed: some of it was turned down.
            let seen = rows.known.iter().find(|k| {
                k.step_id.as_ref() == Some(&step.id) && k.file == file && k.symbol == symbol
            });
            let before = text(&p.before);
            let print = match seen {
                Some(k) => k.hash.clone(),
                None if turned_down(p, symbol) => continue,
                None => match text(&p.after) {
                    Some(after) => after,
                    None => continue,
                },
            };
            if before.as_ref() == Some(&print) {
                continue;
            }
            out.push(Landed {
                change: StoryChange {
                    at: seen.map_or(*updated, |k| k.at),
                    title: step.intent.clone(),
                    why: why(p, symbol),
                    who: String::new(),
                    commit: String::new(),
                    task: Some(plan.goal.clone()).filter(|g| !g.is_empty()),
                    thread_id: None,
                },
                thread: plan.thread_id.clone(),
                print,
            });
        }
    }
    out
}

fn hunks_on<'a>(p: &'a StoredProposal, symbol: &'a str) -> impl Iterator<Item = &'a Hunk> {
    p.hunks.iter().filter(move |h| h.symbol == symbol)
}

fn turned_down(p: &StoredProposal, symbol: &str) -> bool {
    let mut on = hunks_on(p, symbol).peekable();
    on.peek().is_some() && on.all(|h| h.decision == HunkDecision::Rejected)
}

/// The reasons given for the parts that landed, or the step's own.
fn why(p: &StoredProposal, symbol: &str) -> String {
    let mut out: Vec<&str> = vec![];
    for h in hunks_on(p, symbol).filter(|h| h.decision != HunkDecision::Rejected) {
        let r = h.reason.trim();
        if !r.is_empty() && !out.contains(&r) {
            out.push(r);
        }
    }
    if out.is_empty() {
        p.step.why.trim().to_string()
    } else {
        out.join(" ")
    }
}

/// Steps and commits as one list, newest first, each with the thread it came from. The
/// commit that first held exactly what a step landed is the same change, so it is shown
/// on the step.
fn join(steps: Vec<Landed>, mut commits: Vec<Touch>) -> Vec<(StoryChange, Option<Id>)> {
    let mut out = vec![];
    for mut s in steps {
        // Commit times have whole seconds.
        let same = commits.iter().rposition(|c| {
            c.print.as_deref() == Some(s.print.as_str()) && c.at + 1000 > s.change.at
        });
        if let Some(c) = same.map(|i| commits.remove(i)) {
            s.change.commit = c.commit;
            s.change.who = c.who;
        }
        out.push((s.change, Some(s.thread)));
    }
    out.extend(commits.into_iter().map(|c| {
        let change = StoryChange {
            at: c.at,
            title: c.title,
            why: c.why,
            who: c.who,
            commit: c.commit,
            task: None,
            thread_id: None,
        };
        (change, None)
    }));
    out.sort_by_key(|(c, _)| std::cmp::Reverse(c.at));
    out
}
