//! The engine's learning side: records what the person knows as they work, and writes
//! the short brief that catches them up on a function. The rules live in knowledge.rs.

use super::*;
use crate::graph::{node_id, symbols::Symbol, ProjectIndex};
use crate::history;
use crate::knowledge::{self, Change, How, Known};

/// Longest function text sent to the model, in lines.
const CODE_LINES: usize = 160;
/// How much of the code around a call shows how a caller uses the function.
const CALL_CONTEXT: usize = 3;
/// Most functions named to the agent at once.
const NAMED: usize = 5;

impl Engine {
    fn save_known(&self, project_id: &str, rows: Vec<Known>) {
        if rows.is_empty() {
            return;
        }
        // Losing a record only makes the catch-up list less exact, so work goes on.
        if let Err(e) = self.0.store.save_knowledge(project_id, &rows) {
            tracing::warn!("saving what you know: {e}");
        }
    }

    /// After a step landed: which functions were opened, skimmed or written.
    pub(super) fn learn_step(
        &self,
        project_id: &str,
        g: &Arc<Mutex<Gate>>,
        step_id: &str,
        text: &str,
        coached: bool,
    ) {
        let (file, before, hunks) = match g.lk().proposal(step_id) {
            Ok(p) => (p.step.file.clone(), p.before.clone(), p.hunks.clone()),
            Err(_) => return,
        };
        let change = if coached {
            Change::Coached { step_id }
        } else {
            Change::Reviewed {
                step_id,
                hunks: &hunks,
            }
        };
        self.learn_change(project_id, &file, &before, text, &change);
    }

    /// After the person saved their own edit.
    pub(super) fn learn_edit(&self, project_id: &str, file: &str, before: &str, after: &str) {
        if before != after {
            self.learn_change(project_id, file, before, after, &Change::ByHand);
        }
    }

    fn learn_change(&self, pid: &str, file: &str, before: &str, after: &str, change: &Change) {
        if graph::lang::Lang::from_path(file).is_none() {
            return;
        }
        let known = match self.0.store.knowledge(pid) {
            Ok(k) => k,
            Err(e) => {
                tracing::warn!("reading what you know: {e}");
                return;
            }
        };
        let rows = knowledge::after_change(file, before, after, change, &known, now_ms());
        self.save_known(pid, rows);
    }

    /// Graded answers say more than a review does: right ones count as understood, wrong
    /// ones bring the function back later.
    pub(super) fn learn_answers(&self, pid: &str, set: &QuestionSet, graded: &[AnswerFeedback]) {
        let Ok(g) = self.gate(pid) else { return };
        let at = now_ms();
        let mut rows = vec![];
        {
            let g = g.lk();
            for f in graded {
                let Some(correct) = f.correct else { continue };
                let Some(q) = set.questions.iter().find(|q| q.id == f.question_id) else {
                    continue;
                };
                let (Some(file), Some(range)) = (&q.file, &q.range) else {
                    continue;
                };
                let how = if correct { How::Right } else { How::Missed };
                for s in knowledge::in_range(&g.index, file, range) {
                    rows.extend(
                        knowledge::mark(&g.index, file, &s.qualified, how, at).unwrap_or_default(),
                    );
                }
            }
        }
        self.save_known(pid, rows);
    }

    /// What the agent hears when a plan is approved: functions in the plan's files that
    /// changed without the person reading them. Empty when there are none.
    pub(super) fn learn_before(&self, plan: &Plan) -> String {
        let gaps = self.unread(plan, |i| plan.steps.iter().any(|s| s.file == i.file));
        if gaps.is_empty() {
            return String::new();
        }
        format!(
            "The person has not read the current version of these functions:\n{}\nWhen a change edits or calls one, start its reason with what that function does today, in half a sentence. Do not mention that they have not read it.\n",
            named(&gaps)
        )
    }

    /// What the agent hears after a plan's last step: what to ask about.
    pub(super) fn learn_after(&self, plan: &Plan) -> String {
        let gaps = self.unread(plan, |i| i.plan_id.as_ref() == Some(&plan.id));
        if gaps.is_empty() {
            return "Now call veeria_questions with one comprehension question, about the change most likely to surprise someone later.".into();
        }
        format!(
            "Now call veeria_questions with one to three comprehension questions. These changes landed without the person opening them, most important first:\n{}\nAsk about these, and set each question's file, startLine and endLine to the function it is about.",
            named(&gaps)
        )
    }

    fn unread(&self, plan: &Plan, wanted: impl Fn(&CatchUpItem) -> bool) -> Vec<CatchUpItem> {
        let found = self
            .thread_project(&plan.thread_id)
            .and_then(|pid| self.ownership_get(&pid));
        match found {
            Ok(own) => own.catch_up.into_iter().filter(|i| wanted(i)).collect(),
            Err(e) => {
                tracing::warn!("reading what you know: {e}");
                vec![]
            }
        }
    }

    /// Records what the person did with a function in its current form.
    pub fn learn_mark(
        &self,
        project_id: &str,
        file: &str,
        symbol: &str,
        mark: LearnMark,
    ) -> Result<()> {
        let g = self.gate(project_id)?;
        let rows = {
            let mut g = g.lk();
            g.index.refresh();
            knowledge::mark(&g.index, file, symbol, mark.into(), now_ms())
                .ok_or_else(|| anyhow!("{symbol} is no longer in {file}"))?
        };
        self.0.store.save_knowledge(project_id, &rows)
    }

    /// A function next to the last version of it the person knew. None when they never
    /// knew it, or know it as it is.
    pub async fn learn_since(
        &self,
        project_id: &str,
        file: &str,
        symbol: &str,
    ) -> Result<Option<KnownCode>> {
        let g = self.gate(project_id)?;
        let (mut code, end) = {
            let mut g = g.lk();
            g.index.refresh();
            let s = knowledge::function(&g.index, file, symbol)
                .ok_or_else(|| anyhow!("{symbol} is no longer in {file}"))?;
            let Some((known, at)) = self.known_before(project_id, file, s)? else {
                return Ok(None);
            };
            let code = KnownCode {
                known,
                now: s.text.clone(),
                start: s.start_line,
                at,
                commit: String::new(),
            };
            (code, s.end_line)
        };
        let root = self.project_root(project_id)?;
        code.commit = self
            .commit_behind(root, file, (code.start, end), code.at)
            .await;
        Ok(Some(code))
    }

    fn known_before(
        &self,
        project_id: &str,
        file: &str,
        s: &Symbol,
    ) -> Result<Option<(String, u64)>> {
        let same =
            |t: &str| knowledge::fingerprint(file, t) == knowledge::fingerprint(file, &s.text);
        Ok(self
            .0
            .store
            .known_code(project_id, file, &s.qualified)?
            .filter(|(t, _)| !same(t)))
    }

    /// Counts the functions the person changed in their own commits as known, from the
    /// last commit looked at on. Returns how many records are new, 0 when HEAD has not
    /// moved, so it is cheap to call often.
    pub async fn learn_history(&self, project_id: &str) -> Result<u32> {
        let root = self.project_root(project_id)?;
        let key = format!("history:{project_id}");
        let last = self.0.store.meta_get(&key)?;
        let (from, at) = (last.clone(), root.clone());
        let found = tokio::task::spawn_blocking(move || -> Result<_> {
            let Some(head) = history::head(&at).filter(|h| Some(h) != from.as_ref()) else {
                return Ok(None);
            };
            let rows = history::committed(&at, from.as_deref())
                // The last commit may be gone (a rebase, a fresh clone): look at them all.
                .or_else(|_| history::committed(&at, None))?;
            Ok(Some((head, rows)))
        })
        .await??;
        let Some((head, mut rows)) = found else {
            return Ok(0);
        };
        // veeria saw how this exact code landed, so its own record wins: committing a
        // change nobody opened is not reading it.
        let known = self.0.store.knowledge(project_id)?;
        let have: HashSet<(&str, &str, &str)> = known
            .iter()
            .map(|k| (k.file.as_str(), k.symbol.as_str(), k.hash.as_str()))
            .collect();
        rows.retain(|k| !have.contains(&(&k.file, &k.symbol, &k.hash)));
        self.0.store.save_knowledge(project_id, &rows)?;
        self.0.store.meta_set(&key, &head)?;
        Ok(rows.len() as u32)
    }

    /// The few functions to read first in a project the person does not know yet.
    pub fn learn_start(&self, project_id: &str) -> Result<Vec<CatchUpItem>> {
        let known = self.0.store.knowledge(project_id)?;
        let met: HashSet<(&str, &str)> = known
            .iter()
            .map(|k| (k.file.as_str(), k.symbol.as_str()))
            .collect();
        let g = self.gate(project_id)?;
        let mut g = g.lk();
        g.index.refresh();
        Ok(knowledge::start_here(&g.index, |file, symbol| {
            met.contains(&(file, symbol))
        }))
    }

    /// The commit that changed a function since `than`, when veeria did not change it.
    async fn commit_behind(&self, root: PathBuf, file: &str, s: (u32, u32), than: u64) -> String {
        let file = file.to_string();
        tokio::task::spawn_blocking(move || history::changed_by(&root, &file, s.0, s.1, than))
            .await
            .ok()
            .flatten()
            .unwrap_or_default()
    }

    /// The brief for one function. Written once per version of the function by a light
    /// free model, from its code, its callers and the change that last touched it.
    pub async fn learn_brief(
        &self,
        project_id: &str,
        file: &str,
        symbol: &str,
    ) -> Result<LearnBrief> {
        let node = node_id(file, symbol);
        let g = self.gate(project_id)?;
        let since = self.learn_since(project_id, file, symbol).await?;
        let (hash, callers, prompt) = {
            let mut g = g.lk();
            g.index.refresh();
            let s = knowledge::function(&g.index, file, symbol)
                .ok_or_else(|| anyhow!("{symbol} is no longer in {file}"))?;
            let hash = knowledge::fingerprint(file, &s.text);
            if let Some(b) = self.0.store.brief(project_id, &node, &hash)? {
                return Ok(b);
            }
            let rows = self.learning_now(project_id, &g)?;
            let change = Past {
                since,
                last: last_change(&rows, file, symbol, &hash),
            };
            let callers: Vec<Id> = g
                .index
                .callers_of(file, s)
                .iter()
                .map(|(f, c, _)| node_id(f, &c.qualified))
                .collect();
            let prompt = brief_prompt(&g.index, file, s, change);
            (hash, callers, prompt)
        };
        let answer = self.oneshot_light(project_id, &prompt).await?;
        let b = parse_brief(file, symbol, &hash, callers, &answer)
            .ok_or_else(|| anyhow!("the explain model did not return a brief"))?;
        self.0
            .store
            .save_brief(project_id, &node, &hash, &b, now_ms())?;
        Ok(b)
    }
}

/// What a brief can say a function changed from.
struct Past {
    /// The last version the person knew, if there is one.
    since: Option<KnownCode>,
    /// The last step that changed it: the text before, and why.
    last: Option<(Option<String>, String)>,
}

/// The function's text before the step that produced this version of it, and why that
/// step was made. The text is None when the step added the function.
fn last_change(
    rows: &crate::store::LearningRows,
    file: &str,
    symbol: &str,
    hash: &str,
) -> Option<(Option<String>, String)> {
    let step = rows
        .known
        .iter()
        .rev()
        .filter(|k| k.file == file && k.symbol == symbol && k.hash == hash)
        .find_map(|k| k.step_id.as_deref())?;
    let p = rows.proposals.iter().find(|p| p.step.id == step)?;
    let before = graph::parse(file, &p.before).and_then(|fs| {
        fs.symbols
            .into_iter()
            .find(|s| s.qualified == symbol)
            .map(|s| s.text)
    });
    let mut why = format!("{}. {}", p.step.intent, p.step.why);
    for h in p.hunks.iter().filter(|h| h.symbol == symbol) {
        why.push_str(&format!(" {}", h.reason));
    }
    Some((before, why))
}

fn named(items: &[CatchUpItem]) -> String {
    items
        .iter()
        .take(NAMED)
        .map(|i| {
            format!(
                "- {} in {}, lines {}-{}",
                i.symbol, i.file, i.lines.start, i.lines.end
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn cut(text: &str, lines: usize) -> String {
    let mut out: Vec<&str> = text.lines().take(lines).collect();
    if text.lines().count() > lines {
        out.push("... (cut)");
    }
    out.join("\n")
}

fn brief_prompt(index: &ProjectIndex, file: &str, s: &Symbol, past: Past) -> String {
    let mut body = format!(
        "FUNCTION {} in {file}, lines {}-{}\n```\n{}\n```\n",
        s.qualified,
        s.start_line,
        s.end_line,
        cut(&s.text, CODE_LINES)
    );
    let (stepped, why) = match past.last {
        Some((before, why)) => (before, Some(why)),
        // Not veeria's change: the commit says what it was for.
        None => (
            None,
            past.since
                .as_ref()
                .map(|s| s.commit.clone())
                .filter(|c| !c.is_empty()),
        ),
    };
    let before = match (past.since, stepped) {
        (Some(s), _) => Some(("AS THE DEVELOPER LAST KNEW IT", s.known)),
        (None, Some(t)) => Some(("BEFORE THE LAST CHANGE", t)),
        (None, None) => None,
    };
    match (&before, &why) {
        (Some((title, text)), _) => {
            body.push_str(&format!("\n{title}\n```\n{}\n```\n", cut(text, CODE_LINES)));
            if let Some(why) = &why {
                body.push_str(&format!("WHY IT LAST CHANGED: {why}\n"));
            }
        }
        (None, Some(why)) => body.push_str(&format!("\nIT IS NEW. WHY: {why}\n")),
        (None, None) => {}
    }
    for (f, c, _) in index.callers_of(file, s).into_iter().take(3) {
        let at = c
            .calls
            .iter()
            .find(|k| k.name == s.short)
            .map_or(0, |k| k.line.saturating_sub(c.start_line) as usize);
        let around: Vec<&str> = c
            .text
            .lines()
            .skip(at.saturating_sub(CALL_CONTEXT))
            .take(CALL_CONTEXT * 2 + 1)
            .collect();
        body.push_str(&format!(
            "\nCALLED BY {} in {f}\n```\n{}\n```\n",
            c.qualified,
            around.join("\n")
        ));
    }
    let uses: Vec<String> = index
        .resolve_calls(file, s)
        .into_iter()
        .take(6)
        .filter_map(|(id, _)| {
            let (f, name) = id.split_once("::")?;
            Some(format!(
                "{} ({f})",
                knowledge::function(index, f, name)?.signature
            ))
        })
        .collect();
    if !uses.is_empty() {
        body.push_str(&format!("\nIT CALLS\n{}\n", uses.join("\n")));
    }
    format!(
        "You are veeria. A professional developer owns this code but has not read this function as it is now. Catch them up in the fewest words that let them work on it safely. Everything you need is below; do not read files. Only say what the code shows. If you are not sure of something, leave it out.\n\n{body}\n\
Reply with JSON only:\n\
{{\"what\": \"what it does for its callers, one sentence, at most 25 words\",\n\
 \"change\": \"what is different in behaviour from the earlier version above, one sentence, at most 25 words; empty if there is no earlier version above\",\n\
 \"watch\": \"the one thing most likely to bite someone editing or calling it: an edge case, a side effect, an order that matters. One sentence, at most 25 words; empty if nothing stands out\",\n\
 \"question\": \"one question about what happens in a concrete case, answerable from the code above\",\n\
 \"choices\": [\"three short, plausible answers\", \"...\", \"...\"],\n\
 \"answer\": 0,\n\
 \"because\": \"why that choice is right, one sentence that points at the code\"}}\n\
`answer` is the index of the right choice. Exactly one choice may be right. Do not ask about names or syntax. Plain words, no emoji, no exclamation marks, no praise."
    )
}

fn parse_brief(
    file: &str,
    symbol: &str,
    hash: &str,
    callers: Vec<Id>,
    answer: &str,
) -> Option<LearnBrief> {
    let v = extract_json(answer)?;
    let text = |k: &str| v[k].as_str().unwrap_or("").trim().to_string();
    let what = text("what");
    if what.is_empty() {
        return None;
    }
    Some(LearnBrief {
        file: file.into(),
        symbol: symbol.into(),
        what,
        change: text("change"),
        watch: text("watch"),
        callers,
        check: parse_check(&v, hash),
    })
}

/// A question is only kept when it can be marked: a few different choices, one answer.
fn parse_check(v: &Value, hash: &str) -> Option<QuickCheck> {
    let question = v["question"].as_str()?.trim();
    let because = v["because"].as_str()?.trim();
    let mut choices: Vec<String> = v["choices"]
        .as_array()?
        .iter()
        .filter_map(|c| c.as_str().map(|c| c.trim().to_string()))
        .collect();
    let right = choices.get(v["answer"].as_u64()? as usize)?.clone();
    let different: HashSet<String> = choices.iter().map(|c| c.to_lowercase()).collect();
    if question.is_empty()
        || because.is_empty()
        || different.contains("")
        || !(2..=4).contains(&choices.len())
        || different.len() != choices.len()
    {
        return None;
    }
    // Models like to put the right answer first: turn the list by the code's fingerprint.
    let turn = hash.bytes().map(usize::from).sum::<usize>() % choices.len();
    choices.rotate_left(turn);
    let answer = choices.iter().position(|c| *c == right)? as u32;
    Some(QuickCheck {
        question: question.into(),
        choices,
        answer,
        because: because.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_question_that_cannot_be_marked_is_dropped() {
        let ok = json!({"question": "What if it is empty?", "choices": ["0", "null", "it throws"], "answer": 1, "because": "line 2 returns null"});
        for hash in ["a", "b", "c"] {
            let c = parse_check(&ok, hash).unwrap();
            assert_eq!(c.choices[c.answer as usize], "null");
        }
        let mut twice = ok.clone();
        twice["choices"] = json!(["null", "Null", "0"]);
        assert!(parse_check(&twice, "a").is_none());
        let mut out_of_range = ok.clone();
        out_of_range["answer"] = json!(3);
        assert!(parse_check(&out_of_range, "a").is_none());
        let mut no_reason = ok;
        no_reason["because"] = json!("");
        assert!(parse_check(&no_reason, "a").is_none());
    }

    #[test]
    fn a_brief_survives_without_a_question() {
        let b = parse_brief(
            "a.py",
            "f",
            "h",
            vec![],
            "```json\n{\"what\": \"Adds tax.\", \"watch\": \"\"}\n```",
        )
        .unwrap();
        assert_eq!((b.what.as_str(), b.check.is_none()), ("Adds tax.", true));
        assert!(parse_brief("a.py", "f", "h", vec![], "sorry").is_none());
    }
}
