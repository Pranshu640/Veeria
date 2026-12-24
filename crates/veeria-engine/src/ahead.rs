//! Working ahead: while the person reviews one step, the agent drafts the next ones.
//!
//! `veeria_propose` normally answers once the person decided. When a later step can be
//! drafted already, it answers at once instead and asks for that draft. veeria keeps the
//! drafts out of sight and shows each one when the steps before it are applied, so the
//! person still reviews one file at a time, in the plan's order, without waiting.
//!
//! - The agent stays at most [`MAX_AHEAD`] drafts ahead, then its call waits.
//! - A draft was written as if the earlier steps went through unchanged. If one is
//!   rejected, edited or fails a check, the drafts after it are dropped and the agent
//!   hears why before it goes on.
//! - News for an agent that isn't waiting on a call travels with its next answer. If its
//!   turn ended meanwhile, veeria starts a new one with it.

use super::*;

/// Drafts the agent may have ready beyond the step in review.
pub(crate) const MAX_AHEAD: usize = 2;

/// A thread working ahead in its current plan.
#[derive(Default)]
pub(super) struct Ahead {
    /// Later steps' proposals, in plan order, with the file text they were made on.
    drafts: Vec<Draft>,
    /// What happened since the agent last got an answer.
    untold: Vec<String>,
    /// `untold` changes what the agent should be doing: its next proposal is stale.
    redo: bool,
    /// The agent's turn ended before the plan did.
    stopped: bool,
}

struct Draft {
    args: ProposeArgs,
    base: String,
}

/// What the agent can do now.
enum Todo {
    Draft(Step),
    Propose(Step),
    /// The plan is through: the closing task.
    WrapUp(String),
}

impl Todo {
    fn text(&self) -> String {
        match self {
            Todo::Draft(s) => format!(
                "Don't wait for the review: read {} now and call veeria_propose for step {} (stepId {}) as a draft. Write it as if the steps before it were applied exactly as you proposed them, although their changes may not be on disk yet. veeria shows the draft when its turn comes and tells you if an earlier step was rejected or changed.",
                s.file, s.order, s.id
            ),
            Todo::Propose(s) => format!(
                "Next: read {} and call veeria_propose for step {} (stepId {}).",
                s.file, s.order, s.id
            ),
            Todo::WrapUp(text) => text.clone(),
        }
    }
}

impl Engine {
    fn ahead_todo(&self, thread_id: &str) -> Option<(Plan, Option<Todo>)> {
        let pid = self.thread_project(thread_id).ok()?;
        let g = self.gate(&pid).ok()?;
        let gg = g.lk();
        let plan = gg.thread_plan(thread_id)?.clone();
        let Some(current) = gg.current_step(&plan.id).cloned() else {
            drop(gg);
            let text = self.wrap_up(&plan);
            return Some((plan, Some(Todo::WrapUp(text))));
        };
        let todo = if current.status == StepStatus::Planned || gg.is_stale(&current.id) {
            Some(Todo::Propose(current))
        } else {
            gg.next_to_draft(&plan.id).cloned().map(Todo::Draft)
        };
        Some((plan, todo))
    }

    /// Whether the thread works ahead in its current plan.
    pub(super) fn is_ahead(&self, thread_id: &str) -> bool {
        self.0.st.lk().ahead.contains_key(thread_id)
    }

    /// Whether the thread works ahead and a step is in front of the person right now.
    pub(super) fn ahead_in_review(&self, thread_id: &str) -> bool {
        self.is_ahead(thread_id)
            && self.ahead_todo(thread_id).is_some_and(|(p, todo)| {
                // A step the agent has to propose again is its turn, not the person's.
                !matches!(todo, Some(Todo::Propose(_)))
                    && p.steps.iter().any(|s| s.status == StepStatus::Reviewing)
            })
    }

    /// The part of `veeria_propose` that is about working ahead. None: the call is for the
    /// current step and goes the usual way.
    pub(super) fn ahead_propose(
        &self,
        thread_id: &str,
        g: &Arc<Mutex<Gate>>,
        call: &ToolCall,
        args: &ProposeArgs,
    ) -> Result<Option<Option<String>>> {
        let stale = {
            let mut st = self.0.st.lk();
            let Some(a) = st.ahead.get_mut(thread_id) else {
                return Ok(None);
            };
            a.stopped = false;
            a.redo
        };
        if stale {
            let why = "This proposal was not shown: something changed while you wrote it.";
            let todo = self.ahead_todo(thread_id).and_then(|(_, t)| t);
            return Ok(Some(Some(self.with_news(thread_id, why, todo))));
        }
        let (step, before) = {
            let mut gg = g.lk();
            let step = gg.approved_step(&args.step_id).map_err(gate_err)?;
            let is_current = gg
                .current_step(&step.plan_id)
                .is_some_and(|c| c.id == step.id);
            if step.status == StepStatus::Reviewing && !gg.is_stale(&step.id) {
                let next = gg.next_to_draft(&step.plan_id).cloned().map(Todo::Draft);
                bail!(
                    "step {} is with the person already; it can't be replaced while they review it. {}",
                    step.order,
                    next.map(|t| t.text()).unwrap_or_default()
                );
            }
            if is_current && step.status != StepStatus::Proposed {
                return Ok(None);
            }
            if step.status != StepStatus::Proposed
                && gg.next_to_draft(&step.plan_id).map(|s| &s.id) != Some(&step.id)
            {
                // The gate's own message names the step that is due.
                return Ok(None);
            }
            let (file, before, after) = gg.resolve(&step, args).map_err(gate_err)?;
            if let Some(r) = checks::syntax(&step.id, &file, &after).filter(|r| !r.passed) {
                bail!(
                    "the draft fails the syntax check: {}. Fix it and call veeria_propose again for stepId {}",
                    r.detail.unwrap_or_default(),
                    step.id
                );
            }
            gg.set_drafted(&step.id).map_err(gate_err)?;
            (step, before)
        };
        {
            let mut st = self.0.st.lk();
            if let Some(a) = st.ahead.get_mut(thread_id) {
                a.drafts.retain(|d| d.args.step_id != step.id);
                a.drafts.push(Draft {
                    args: args.clone(),
                    base: before,
                });
            }
            st.waits
                .insert(Wait::Ahead(thread_id.into()), call.id.clone());
        }
        if let Ok(plan) = g.lk().plan_of_step(&step.id).cloned() {
            self.emit(ServerEvent::PlanUpdated { plan });
        }
        self.log(
            self.thread_project(thread_id).ok().as_deref(),
            LogSource::Engine,
            LogLevel::Info,
            format!(
                "step {} ({}) is drafted and waits for its turn",
                step.order, step.file
            ),
        );
        self.pump(thread_id);
        Ok(Some(None))
    }

    /// Called with a proposal that is about to be shown to the person. True when the
    /// thread works ahead: its call then waits on [`Wait::Ahead`] and `pump` answers it.
    pub(super) fn ahead_shown(&self, thread_id: &str, call_id: &str) -> bool {
        let can = matches!(self.ahead_todo(thread_id), Some((_, Some(Todo::Draft(_)))));
        let mut st = self.0.st.lk();
        if can {
            st.ahead.entry(thread_id.into()).or_default();
        }
        if !st.ahead.contains_key(thread_id) {
            return false;
        }
        st.waits
            .insert(Wait::Ahead(thread_id.into()), call_id.into());
        true
    }

    /// The outcome of a reviewed step, for a thread working ahead (false: it doesn't, tell
    /// the agent the usual way). `clean`: applied exactly as proposed, checks passed.
    pub(super) fn ahead_outcome(&self, plan: &Plan, report: String, clean: bool) -> bool {
        let thread_id = &plan.thread_id;
        {
            let mut st = self.0.st.lk();
            let Some(a) = st.ahead.get_mut(thread_id) else {
                return false;
            };
            a.untold.push(report);
            if !clean {
                a.redo = true;
                if !a.drafts.is_empty() {
                    a.untold.push("Your drafts of the later steps were dropped, since they were written before this. Propose those steps again when their turn comes.".into());
                }
                a.drafts.clear();
            }
        }
        if !clean {
            self.undraft(&plan.id);
        }
        self.pump(thread_id);
        true
    }

    /// Marks drafted steps as planned again.
    fn undraft(&self, plan_id: &str) {
        let Ok((_, g)) = self.gate_for_plan(plan_id) else {
            return;
        };
        let changed = g.lk().undraft(plan_id);
        if let Some(plan) = changed {
            self.emit(ServerEvent::PlanUpdated { plan });
        }
    }

    /// The thread stops working ahead: the person wrote, cancelled, rewound or a new plan
    /// came. A call that still waits is answered with `reason`.
    pub(super) fn drop_ahead(&self, thread_id: &str, reason: &str) {
        let (had, call) = {
            let mut st = self.0.st.lk();
            let had = st.ahead.remove(thread_id);
            (had, st.waits.remove(&Wait::Ahead(thread_id.into())))
        };
        let Some(a) = had else { return };
        if let Some(call) = call {
            self.0.bridge.resolve(&call, reason.into());
        } else if !a.untold.is_empty() {
            self.add_note(thread_id, &a.untold.join("\n\n"));
        }
        if !a.drafts.is_empty() {
            self.add_note(thread_id, "Your drafts of later steps were dropped. Propose those steps again when their turn comes.");
            if let Some((plan, _)) = self.ahead_todo(thread_id) {
                self.undraft(&plan.id);
            }
        }
    }

    /// `text` for the agent, after everything it hasn't heard yet.
    fn with_news(&self, thread_id: &str, text: &str, todo: Option<Todo>) -> String {
        let mut parts = {
            let mut st = self.0.st.lk();
            match st.ahead.get_mut(thread_id) {
                Some(a) => {
                    a.redo = false;
                    std::mem::take(&mut a.untold)
                }
                None => vec![],
            }
        };
        if !text.is_empty() {
            parts.insert(0, text.into());
        }
        parts.extend(todo.map(|t| t.text()));
        parts.join("\n\n")
    }

    /// Moves a thread that works ahead on: shows the draft whose turn it is, and answers
    /// the agent's waiting call as soon as there is something for it to do.
    pub(super) fn pump(&self, thread_id: &str) {
        if !self.is_ahead(thread_id) {
            return;
        }
        let Some((plan, todo)) = self.ahead_todo(thread_id) else {
            return;
        };
        let current = plan
            .steps
            .iter()
            .find(|s| !matches!(s.status, StepStatus::Applied | StepStatus::Skipped));
        if let Some(s) = current.filter(|s| s.status == StepStatus::Proposed) {
            let draft = {
                let mut st = self.0.st.lk();
                st.ahead.get_mut(thread_id).and_then(|a| {
                    let i = a.drafts.iter().position(|d| d.args.step_id == s.id)?;
                    Some(a.drafts.remove(i))
                })
            };
            if let Some(d) = draft {
                let (e, tid) = (self.clone(), thread_id.to_string());
                tokio::spawn(async move { e.show_draft(&tid, d).await });
            }
        }
        let Some(todo) = todo else { return };
        let wrap = matches!(todo, Todo::WrapUp(_));
        if let Some(call) = self.take_wait(&Wait::Ahead(thread_id.into())) {
            let intro = match current {
                Some(s) if s.status == StepStatus::Reviewing && matches!(todo, Todo::Draft(_)) => {
                    format!("Step {} ({}) is with the person now.", s.order, s.file)
                }
                _ => String::new(),
            };
            let text = self.with_news(thread_id, &intro, Some(todo));
            self.0.bridge.resolve(&call, text);
        } else {
            // The agent's turn is over although the plan isn't, and there is news.
            let resume = !matches!(todo, Todo::Draft(_))
                && self.0.st.lk().ahead.get_mut(thread_id).is_some_and(|a| {
                    let due = a.stopped && !a.untold.is_empty();
                    a.stopped &= !due;
                    due
                });
            if !resume {
                return;
            }
            let text = self.with_news(thread_id, "[veeria] Carry on with the plan.", Some(todo));
            let (e, tid) = (self.clone(), thread_id.to_string());
            tokio::spawn(async move { e.resume(&tid, text).await });
        }
        if wrap {
            self.0.st.lk().ahead.remove(thread_id);
        }
    }

    /// Starts a new turn with news for the agent, not from the person.
    // Boxed: a turn can end up here again.
    fn resume<'a>(
        &'a self,
        thread_id: &'a str,
        text: String,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let mode = self
                .0
                .st
                .lk()
                .threads
                .get(thread_id)
                .map(|t| t.thread.mode)
                .unwrap_or(ThreadMode::Review);
            if let Err(e) = self
                .send_inner(thread_id, &text, mode, None, &[], false)
                .await
            {
                tracing::warn!("carrying on with the plan: {e:#}");
                self.add_note(thread_id, &text);
                self.status(thread_id, ThreadStatus::Idle, LumiMood::Sleep, "resting");
            }
        })
    }

    /// The agent's turn ended while the thread works ahead. True when a step is still in
    /// review, so the thread waits for the person.
    pub(super) fn ahead_idle(&self, thread_id: &str) -> bool {
        match self.0.st.lk().ahead.get_mut(thread_id) {
            Some(a) => a.stopped = true,
            None => return false,
        }
        let review = self.ahead_in_review(thread_id);
        self.pump(thread_id);
        review
    }

    /// Turns a draft into the proposal in review, now that the steps before it are done.
    async fn show_draft(&self, thread_id: &str, d: Draft) {
        let step_id = d.args.step_id.clone();
        let Ok((pid, g)) = self.gate_for_step(&step_id) else {
            return;
        };
        let failed = match self.draft_proposal(&g, d) {
            Ok(p) => {
                let flagged = self.pre_review(&pid, &p).await;
                // The person may have cancelled or written during the check.
                if !self.is_ahead(thread_id) {
                    let _ = g.lk().withdraw(&step_id);
                    return;
                }
                match self.send_back(&pid, thread_id, &g, &p, &flagged) {
                    Ok(None) => {
                        if let Err(e) = self.show_proposal(&pid, thread_id, &g, &p, flagged).await {
                            tracing::warn!("showing the draft of {step_id}: {e:#}");
                        }
                        self.pump(thread_id);
                        return;
                    }
                    Ok(Some(problem)) => problem,
                    Err(e) => format!("{e:#}"),
                }
            }
            Err(e) => {
                self.0
                    .metrics
                    .refused(&self.0.store, thread_id, &format!("{e:#}"));
                format!("Your draft for stepId {step_id} no longer fits: {e:#}. The person has not seen it.")
            }
        };
        let plan = g.lk().plan_of_step(&step_id).cloned();
        if let Ok(plan) = plan {
            self.ahead_outcome(&plan, failed, false);
        }
    }

    fn draft_proposal(&self, g: &Arc<Mutex<Gate>>, d: Draft) -> Result<crate::gate::Proposal> {
        let mut gg = g.lk();
        gg.index.refresh();
        let file = gg.step(&d.args.step_id).map_err(gate_err)?.file;
        // Edits are placed on the text as it is now; a whole file would undo what
        // changed since.
        if d.args.content.is_some() && gg.read_file(&file) != d.base {
            bail!("{file} changed after you drafted it");
        }
        gg.propose(d.args).map_err(gate_err)
    }
}
