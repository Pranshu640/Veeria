//! The Change Gate: plans, one-file steps, hunks and decisions. This is pure,
//! synchronous state; the engine wraps it in a lock and does the waiting.
//!
//! Rules enforced here (not requested of the model):
//! - every plan step names exactly one file inside the project;
//! - only one step is in review at a time, and a proposal must be for that step's file;
//! - nothing is written until every hunk is decided (mechanical hunks decide themselves);
//! - a file changed on disk since the proposal makes its hunks stale.

use crate::graph::{self, symbols::TOP_LEVEL, FileChange, NodeReview, ProjectIndex};
use crate::hunks::{self, Decided, RawHunk};
use crate::risk::{self, Annotation, HunkFacts};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use veeria_protocol::*;

pub const MAX_STEPS_PER_PHASE: usize = 8;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanStepArgs {
    pub file: String,
    pub intent: String,
    pub why: String,
    pub planned_symbols: Vec<String>,
    pub tier: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanArgs {
    pub goal: String,
    pub entry_symbol: String,
    pub steps: Vec<PlanStepArgs>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditArgs {
    #[serde(alias = "old_string", alias = "search", alias = "oldText")]
    pub old_string: String,
    #[serde(alias = "new_string", alias = "replace", alias = "newText")]
    pub new_string: String,
    #[serde(default, alias = "replace_all")]
    pub replace_all: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProposeArgs {
    #[serde(alias = "step_id")]
    pub step_id: String,
    pub file: String,
    /// Whole new file content (for new files or rewrites).
    pub content: Option<String>,
    /// Or search/replace edits on the current file.
    pub edits: Vec<EditArgs>,
    /// One annotation per changed function/method/component.
    pub changes: Vec<Annotation>,
}

#[derive(Debug, Clone)]
pub struct Proposal {
    pub step: Step,
    pub before: String,
    pub after: String,
    pub hunks: Vec<Hunk>,
    /// Hunks raised by veeria's own checks (for the tuning log).
    pub raised: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum GateError {
    #[error("{0}")]
    Refused(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

type R<T> = Result<T, GateError>;

fn refuse<T>(msg: impl Into<String>) -> R<T> {
    Err(GateError::Refused(msg.into()))
}

fn id(prefix: &str) -> String {
    format!(
        "{prefix}_{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    )
}

pub struct Gate {
    pub root: PathBuf,
    pub settings: ProjectSettings,
    pub index: ProjectIndex,
    plans: HashMap<Id, Plan>,
    step_plan: HashMap<Id, Id>,
    proposals: HashMap<Id, Proposal>,
    hunk_step: HashMap<Id, Id>,
    thread_latest: HashMap<Id, Id>,
}

impl Gate {
    pub fn new(root: impl Into<PathBuf>, settings: ProjectSettings) -> Self {
        let root = root.into();
        let mut index = ProjectIndex::new(&root);
        index.refresh();
        Self {
            root,
            settings,
            index,
            plans: HashMap::new(),
            step_plan: HashMap::new(),
            proposals: HashMap::new(),
            hunk_step: HashMap::new(),
            thread_latest: HashMap::new(),
        }
    }

    /// Reloads plans and proposals saved in veeria's store (after a restart).
    /// Plans must come oldest first so each thread's latest plan wins.
    pub fn restore(&mut self, plans: Vec<Plan>, proposals: Vec<crate::store::StoredProposal>) {
        for mut plan in plans {
            // Drafts live only as long as the run that made them.
            for s in &mut plan.steps {
                if s.status == StepStatus::Proposed {
                    s.status = StepStatus::Planned;
                }
            }
            for s in &plan.steps {
                self.step_plan.insert(s.id.clone(), plan.id.clone());
            }
            self.thread_latest
                .insert(plan.thread_id.clone(), plan.id.clone());
            self.plans.insert(plan.id.clone(), plan);
        }
        for p in proposals {
            for h in &p.hunks {
                self.hunk_step.insert(h.id.clone(), p.step.id.clone());
            }
            self.step_plan
                .entry(p.step.id.clone())
                .or_insert_with(|| p.step.plan_id.clone());
            self.proposals.insert(
                p.step.id.clone(),
                Proposal {
                    step: p.step,
                    before: p.before,
                    after: p.after,
                    hunks: p.hunks,
                    raised: vec![],
                },
            );
        }
    }

    /// Ids of every plan the gate holds.
    pub fn plan_ids(&self) -> Vec<Id> {
        self.plans.keys().cloned().collect()
    }

    /// The plan and its proposals, for saving to the store.
    pub fn snapshot(&self, plan_id: &str) -> Option<(Plan, Vec<crate::store::StoredProposal>)> {
        let plan = self.plans.get(plan_id)?.clone();
        let props = self
            .proposals
            .values()
            .filter(|p| {
                self.step_plan
                    .get(&p.step.id)
                    .map(|x| x == plan_id)
                    .unwrap_or(false)
            })
            .map(|p| crate::store::StoredProposal {
                step: p.step.clone(),
                before: p.before.clone(),
                after: p.after.clone(),
                hunks: p.hunks.clone(),
            })
            .collect();
        Some((plan, props))
    }

    /// Plans of a thread, oldest first.
    pub fn thread_plans(&self, thread_id: &str) -> Vec<Plan> {
        let mut v: Vec<Plan> = self
            .plans
            .values()
            .filter(|p| p.thread_id == thread_id)
            .cloned()
            .collect();
        v.sort_by(|a, b| a.id.cmp(&b.id));
        v
    }

    pub fn plan_id_of_step(&self, step_id: &str) -> Option<Id> {
        self.step_plan.get(step_id).cloned()
    }

    pub fn step_of_hunk(&self, hunk_id: &str) -> Option<Id> {
        self.hunk_step.get(hunk_id).cloned()
    }

    pub fn latest_plan(&self, thread_id: &str) -> Option<Plan> {
        self.thread_latest
            .get(thread_id)
            .and_then(|p| self.plans.get(p))
            .cloned()
    }

    /// Normalises a project-relative path and refuses anything outside the project.
    pub fn rel(&self, file: &str) -> R<String> {
        rel_in(&self.root, file)
    }

    // ---------- plans ----------

    pub fn create_plan(
        &mut self,
        thread_id: &str,
        mode: ThreadMode,
        args: PlanArgs,
    ) -> R<(Plan, GraphDelta)> {
        if args.steps.is_empty() {
            return refuse("a plan needs at least one step");
        }
        let plan_id = id("plan");
        let mut steps = vec![];
        for (i, s) in args.steps.iter().enumerate() {
            let f = s.file.trim();
            if f.contains(',') || f.contains(' ') && !Path::new(f).exists() || f.contains('*') {
                return refuse(format!(
                    "step {} names more than one file ({f}). veeria edits one file per step: split it into one step per file",
                    i + 1
                ));
            }
            let file = self.rel(f)?;
            steps.push(Step {
                id: id("step"),
                plan_id: plan_id.clone(),
                order: i as u32 + 1,
                file,
                intent: s.intent.trim().to_string(),
                why: s.why.trim().to_string(),
                planned_symbols: s.planned_symbols.clone(),
                tier: if s.tier.as_deref() == Some("risky") {
                    Tier::Risky
                } else {
                    Tier::Routine
                },
                status: StepStatus::Planned,
                mode,
            });
        }
        // Abandon any earlier unfinished plan of this thread.
        for p in self.plans.values_mut().filter(|p| p.thread_id == thread_id) {
            if matches!(
                p.status,
                PlanStatus::Draft | PlanStatus::Approved | PlanStatus::InProgress
            ) {
                p.status = PlanStatus::Abandoned;
            }
        }
        let plan = Plan {
            id: plan_id.clone(),
            thread_id: thread_id.to_string(),
            goal: args.goal.trim().to_string(),
            entry_symbol: args.entry_symbol.trim().to_string(),
            steps,
            status: PlanStatus::Draft,
        };
        for s in &plan.steps {
            self.step_plan.insert(s.id.clone(), plan_id.clone());
        }
        let graph = self.plan_graph(&plan);
        self.thread_latest
            .insert(thread_id.to_string(), plan_id.clone());
        self.plans.insert(plan_id, plan.clone());
        Ok((plan, graph))
    }

    pub fn plan_graph(&self, plan: &Plan) -> GraphDelta {
        let steps: Vec<(String, String, Vec<String>)> = plan
            .steps
            .iter()
            .filter(|s| s.status != StepStatus::Skipped)
            .map(|s| (s.id.clone(), s.file.clone(), s.planned_symbols.clone()))
            .collect();
        graph::plan_graph(&self.index, &steps, &plan.entry_symbol)
    }

    pub fn plan(&self, plan_id: &str) -> R<&Plan> {
        self.plans
            .get(plan_id)
            .ok_or_else(|| GateError::NotFound(plan_id.into()))
    }

    pub fn plan_of_step(&self, step_id: &str) -> R<&Plan> {
        let pid = self
            .step_plan
            .get(step_id)
            .ok_or_else(|| GateError::NotFound(step_id.into()))?;
        self.plan(pid)
    }

    pub fn thread_plan(&self, thread_id: &str) -> Option<&Plan> {
        self.thread_latest
            .get(thread_id)
            .and_then(|id| self.plans.get(id))
            .filter(|p| p.status != PlanStatus::Abandoned)
    }

    /// The person reorders, removes (status skipped) or edits steps before approving.
    pub fn update_plan(&mut self, plan_id: &str, steps: Vec<Step>) -> R<Plan> {
        let root = self.root.clone();
        let plan = self
            .plans
            .get_mut(plan_id)
            .ok_or_else(|| GateError::NotFound(plan_id.into()))?;
        if plan.status != PlanStatus::Draft {
            return refuse("only a draft plan can be edited");
        }
        let mut new_steps = vec![];
        for (i, mut s) in steps.into_iter().enumerate() {
            s.plan_id = plan_id.to_string();
            s.order = i as u32 + 1;
            if s.id.is_empty() {
                s.id = id("step");
            }
            s.file = rel_in(&root, &s.file)?;
            new_steps.push(s);
        }
        plan.steps = new_steps;
        let plan = plan.clone();
        for s in &plan.steps {
            self.step_plan.insert(s.id.clone(), plan_id.to_string());
        }
        Ok(plan)
    }

    pub fn approve_plan(&mut self, plan_id: &str) -> R<Plan> {
        let plan = self
            .plans
            .get_mut(plan_id)
            .ok_or_else(|| GateError::NotFound(plan_id.into()))?;
        if plan.status != PlanStatus::Draft {
            return refuse("plan is not a draft");
        }
        plan.status = PlanStatus::Approved;
        Ok(plan.clone())
    }

    pub fn abandon_plan(&mut self, plan_id: &str) -> R<Plan> {
        let plan = self
            .plans
            .get_mut(plan_id)
            .ok_or_else(|| GateError::NotFound(plan_id.into()))?;
        plan.status = PlanStatus::Abandoned;
        Ok(plan.clone())
    }

    fn step_mut(&mut self, step_id: &str) -> R<&mut Step> {
        let pid = self
            .step_plan
            .get(step_id)
            .cloned()
            .ok_or_else(|| GateError::NotFound(step_id.into()))?;
        let plan = self
            .plans
            .get_mut(&pid)
            .ok_or_else(|| GateError::NotFound(pid.clone()))?;
        plan.steps
            .iter_mut()
            .find(|s| s.id == step_id)
            .ok_or_else(|| GateError::NotFound(step_id.into()))
    }

    pub fn step(&self, step_id: &str) -> R<Step> {
        self.plan_of_step(step_id)?
            .steps
            .iter()
            .find(|s| s.id == step_id)
            .cloned()
            .ok_or_else(|| GateError::NotFound(step_id.into()))
    }

    /// The step the agent may work on now: the first planned/proposed step of the plan.
    pub fn current_step(&self, plan_id: &str) -> Option<&Step> {
        self.plans.get(plan_id)?.steps.iter().find(|s| {
            matches!(
                s.status,
                StepStatus::Planned | StepStatus::Proposed | StepStatus::Reviewing
            )
        })
    }

    // ---------- proposals ----------

    pub fn read_file(&self, rel: &str) -> String {
        std::fs::read_to_string(self.root.join(rel)).unwrap_or_default()
    }

    /// The step a proposal names, when its plan is approved.
    pub fn approved_step(&self, step_id: &str) -> R<Step> {
        let step = self.step(step_id).map_err(|_| {
            GateError::Refused(format!(
                "unknown stepId {step_id}. Use a stepId from the approved plan"
            ))
        })?;
        if !matches!(
            self.plan_of_step(step_id)?.status,
            PlanStatus::Approved | PlanStatus::InProgress
        ) {
            return refuse("the plan is not approved yet; wait for the person to approve it");
        }
        Ok(step)
    }

    /// The step the agent may draft while the ones before it are in review or drafted:
    /// the first planned one, when it is close enough, both sides are written by the agent
    /// and its file isn't changed by a step still open (the draft would be made on old
    /// text).
    pub fn next_to_draft(&self, plan_id: &str) -> Option<&Step> {
        if !self.settings.work_ahead {
            return None;
        }
        let mut open: Vec<&Step> = vec![];
        for s in &self.plans.get(plan_id)?.steps {
            match s.status {
                StepStatus::Applied | StepStatus::Skipped => {}
                StepStatus::Reviewing | StepStatus::Proposed => open.push(s),
                StepStatus::Planned => {
                    let ready = !open.is_empty()
                        && open.len() <= crate::engine::MAX_AHEAD
                        && s.mode == ThreadMode::Review
                        && open
                            .iter()
                            .all(|o| o.mode == ThreadMode::Review && o.file != s.file);
                    return ready.then_some(s);
                }
            }
        }
        None
    }

    pub fn set_drafted(&mut self, step_id: &str) -> R<()> {
        self.step_mut(step_id)?.status = StepStatus::Proposed;
        Ok(())
    }

    /// Drafted steps go back to planned. The plan, when that changed it.
    pub fn undraft(&mut self, plan_id: &str) -> Option<Plan> {
        let plan = self.plans.get_mut(plan_id)?;
        let mut changed = false;
        for s in &mut plan.steps {
            if s.status == StepStatus::Proposed {
                s.status = StepStatus::Planned;
                changed = true;
            }
        }
        changed.then(|| plan.clone())
    }

    /// The step's proposal was made on text that has changed on disk since.
    pub fn is_stale(&self, step_id: &str) -> bool {
        self.proposals
            .get(step_id)
            .is_some_and(|p| p.hunks.iter().any(|h| h.stale == Some(true)))
    }

    /// Places a proposal on its step's file: the file, its text now and the text proposed.
    pub fn resolve(&self, step: &Step, args: &ProposeArgs) -> R<(String, String, String)> {
        let file = self.rel(if args.file.trim().is_empty() {
            &step.file
        } else {
            &args.file
        })?;
        if file != step.file {
            return refuse(format!(
                "one file per step: step {} is for {}, not {}. If {} needs changes too, finish this step, then ask for a plan update",
                step.order, step.file, file, file
            ));
        }
        let before = self.read_file(&file);
        let after = match (&args.content, args.edits.is_empty()) {
            // Agents see and write plain newlines; the file keeps its own.
            (Some(c), _) if before.contains("\r\n") => hunks::crlf(c),
            (Some(c), _) => c.clone(),
            (None, false) => {
                let e: Vec<(String, String, bool)> = args
                    .edits
                    .iter()
                    .map(|e| (e.old_string.clone(), e.new_string.clone(), e.replace_all))
                    .collect();
                hunks::apply_edits(&before, &e).map_err(GateError::Refused)?
            }
            (None, true) => {
                return refuse("give either content (whole file) or edits (search/replace)")
            }
        };
        let after = if !after.is_empty()
            && !after.ends_with('\n')
            && (before.ends_with('\n') || before.is_empty())
        {
            let end = if before.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            format!("{after}{end}")
        } else {
            after
        };
        if after == before {
            return refuse("the proposal does not change the file");
        }
        Ok((file, before, after))
    }

    pub fn propose(&mut self, args: ProposeArgs) -> R<Proposal> {
        let step = self.approved_step(&args.step_id)?;
        let plan = self.plan_of_step(&step.id)?.clone();
        let current = self.current_step(&plan.id).map(|s| s.id.clone());
        if current.as_deref() != Some(step.id.as_str()) {
            let cur = current.and_then(|c| plan.steps.iter().find(|s| s.id == c).cloned());
            return refuse(match cur {
                Some(c) => format!(
                    "one step at a time: the current step is {} ({}, {}). Propose that step first",
                    c.order, c.id, c.file
                ),
                None => "every step of this plan is finished".to_string(),
            });
        }
        let (file, before, after) = self.resolve(&step, &args)?;
        let raw = hunks::compute(&before, &after);
        let before_syms = graph::parse(&file, &before).unwrap_or_default();
        let after_syms = graph::parse(&file, &after).unwrap_or_default();
        let typed = graph::lang::Lang::from_path(&file).is_some_and(|l| l.is_typed());
        let raw = split_by_symbol(raw, &after_syms, typed);
        // Removed functions that other files still call.
        let removed_called: Vec<String> = graph::diff_symbols(&before_syms, &after_syms)
            .into_iter()
            .filter(|d| d.status == NodeStatus::Removed)
            .filter_map(|d| d.before)
            .filter(|s| {
                self.index
                    .callers_of(&file, s)
                    .iter()
                    .any(|(f, _, _)| *f != file)
            })
            .map(|s| s.qualified)
            .collect();

        // A second change to a file in the same plan is mostly a fix for a failed check.
        // The person looks at it, so the agent can't go round in circles on its own.
        let again = plan
            .steps
            .iter()
            .any(|s| s.order < step.order && s.file == step.file);
        let autopilot =
            step.mode == ThreadMode::Review && !again && risk::on_autopilot(&file, &self.settings);
        let mut out = vec![];
        let mut raised = vec![];
        for rh in raw {
            let symbol = symbol_for(&rh, &before_syms, &after_syms);
            let ann = match_annotation(&args.changes, &symbol);
            // The proof parses the file twice per hunk; skip it when it cannot be used.
            let mech = if self.settings.auto_apply_mechanical && !self.settings.review_everything {
                hunks::mechanical_reason(&rh, &before, &file)
            } else {
                None
            };
            let removes: Vec<String> = removed_called
                .iter()
                .filter(|q| {
                    before_syms.symbols.iter().any(|s| {
                        &&s.qualified == q
                            && s.start_line <= rh.range.end
                            && s.end_line >= rh.range.start
                    })
                })
                .cloned()
                .collect();
            let facts = HunkFacts {
                file: &file,
                old_text: &rh.old_text,
                new_text: &rh.new_text,
                mechanical: mech,
                removes_called: &removes,
            };
            let t = risk::decide(ann, &facts, &self.settings);
            let hid = id("hunk");
            if t.raised_by_core {
                raised.push(hid.clone());
            }
            let mechanical = t.tier == Tier::Mechanical;
            let auto = mechanical || (autopilot && t.tier == Tier::Routine);
            out.push(Hunk {
                id: hid,
                step_id: step.id.clone(),
                symbol: symbol.clone(),
                range: rh.range.clone(),
                old_text: rh.old_text.clone(),
                new_text: rh.new_text.clone(),
                title: hunk_title(ann, &symbol, &rh, mechanical),
                reason: ann
                    .map(|a| a.reason.trim())
                    .filter(|t| !t.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| {
                        mech.map(|m| format!("{m}; applied by veeria"))
                            .unwrap_or_else(|| "The agent gave no reason for this change.".into())
                    }),
                focus_line: None,
                tags: ann.map(|a| a.tags.clone()).unwrap_or_default(),
                concepts: ann.map(|a| a.concepts.clone()).unwrap_or_default(),
                tier: t.tier,
                tier_reason: clean_reason(&t.reason),
                decision: if auto {
                    HunkDecision::Accepted
                } else {
                    HunkDecision::Pending
                },
                auto: auto.then_some(true),
                user_text: None,
                reject_reason: None,
                viewed_at: None,
                stale: None,
                depends_on: None,
            });
        }
        // Drop the previous proposal for this step, if any (re-proposal).
        if let Some(old) = self.proposals.remove(&step.id) {
            for h in old.hunks {
                self.hunk_step.remove(&h.id);
            }
        }
        for h in &out {
            self.hunk_step.insert(h.id.clone(), step.id.clone());
        }
        let step_tier = if out.iter().any(|h| h.tier == Tier::Risky) {
            Tier::Risky
        } else if out.iter().all(|h| h.tier == Tier::Mechanical) {
            Tier::Mechanical
        } else {
            Tier::Routine
        };
        {
            let s = self.step_mut(&step.id)?;
            s.status = StepStatus::Reviewing;
            s.tier = step_tier;
        }
        if let Some(p) = self.plans.get_mut(&plan.id) {
            p.status = PlanStatus::InProgress;
        }
        let triples: Vec<(String, String, String)> = out
            .iter()
            .map(|h| (h.id.clone(), h.old_text.clone(), h.new_text.clone()))
            .collect();
        for (h, deps) in out.iter_mut().zip(hunks::dependencies(&before, &triples)) {
            if !deps.is_empty() {
                h.depends_on = Some(
                    deps.into_iter()
                        .map(|(hunk_id, names)| HunkDependency { hunk_id, names })
                        .collect(),
                );
            }
        }
        let step = self.step(&step.id)?;
        let proposal = Proposal {
            step,
            before,
            after,
            hunks: out,
            raised,
        };
        self.proposals
            .insert(proposal.step.id.clone(), proposal.clone());
        Ok(proposal)
    }

    /// Takes back a proposal the person has not seen (it failed veeria's checks
    /// before review): the step is planned again and its hunks are gone.
    pub fn withdraw(&mut self, step_id: &str) -> R<()> {
        if let Some(old) = self.proposals.remove(step_id) {
            for h in old.hunks {
                self.hunk_step.remove(&h.id);
            }
        }
        self.step_mut(step_id)?.status = StepStatus::Planned;
        Ok(())
    }

    pub fn proposal(&self, step_id: &str) -> R<&Proposal> {
        self.proposals
            .get(step_id)
            .ok_or_else(|| GateError::NotFound(step_id.into()))
    }

    fn hunk_mut(&mut self, hunk_id: &str) -> R<&mut Hunk> {
        let sid = self
            .hunk_step
            .get(hunk_id)
            .cloned()
            .ok_or_else(|| GateError::NotFound(hunk_id.into()))?;
        let p = self
            .proposals
            .get_mut(&sid)
            .ok_or_else(|| GateError::NotFound(sid.clone()))?;
        p.hunks
            .iter_mut()
            .find(|h| h.id == hunk_id)
            .ok_or_else(|| GateError::NotFound(hunk_id.into()))
    }

    pub fn hunk(&self, hunk_id: &str) -> R<Hunk> {
        let sid = self
            .hunk_step
            .get(hunk_id)
            .ok_or_else(|| GateError::NotFound(hunk_id.into()))?;
        self.proposal(sid)?
            .hunks
            .iter()
            .find(|h| h.id == hunk_id)
            .cloned()
            .ok_or_else(|| GateError::NotFound(hunk_id.into()))
    }

    pub fn decide(
        &mut self,
        hunk_id: &str,
        decision: HunkDecision,
        user_text: Option<String>,
        reason: Option<String>,
    ) -> R<Hunk> {
        let h = self.hunk_mut(hunk_id)?;
        if h.tier == Tier::Routine {
            h.auto = None;
        }
        if h.stale == Some(true) {
            return refuse(
                "this hunk is stale: the file changed underneath; the agent will re-propose it",
            );
        }
        match decision {
            HunkDecision::Pending => {
                h.decision = HunkDecision::Pending;
                h.user_text = None;
                h.reject_reason = None;
            }
            HunkDecision::Accepted => h.decision = decision,
            HunkDecision::Rejected => {
                h.decision = decision;
                h.reject_reason = reason.filter(|r| !r.trim().is_empty());
            }
            HunkDecision::Edited => {
                let Some(t) = user_text else {
                    return refuse("an edit needs the person's text");
                };
                h.decision = decision;
                h.user_text = Some(t);
            }
        }
        Ok(h.clone())
    }

    /// One confirm for a routine function: accepts every pending routine hunk of the symbol.
    /// Risky hunks cannot be confirmed as a group.
    pub fn confirm_symbol(&mut self, step_id: &str, symbol: &str) -> R<Vec<Hunk>> {
        let p = self
            .proposals
            .get_mut(step_id)
            .ok_or_else(|| GateError::NotFound(step_id.into()))?;
        let mut out = vec![];
        for h in p
            .hunks
            .iter_mut()
            .filter(|h| h.symbol == symbol && h.decision == HunkDecision::Pending)
        {
            if h.tier == Tier::Risky {
                continue;
            }
            h.decision = HunkDecision::Accepted;
            out.push(h.clone());
        }
        Ok(out)
    }

    /// Autopilot's changes wait for the person after all. Returns the hunks that do now.
    pub fn hold(&mut self, step_id: &str) -> R<Vec<Hunk>> {
        let p = self
            .proposals
            .get_mut(step_id)
            .ok_or_else(|| GateError::NotFound(step_id.into()))?;
        let mut out = vec![];
        for h in &mut p.hunks {
            if h.tier == Tier::Routine && h.auto == Some(true) {
                h.auto = None;
                h.decision = HunkDecision::Pending;
                out.push(h.clone());
            }
        }
        Ok(out)
    }

    pub fn raise(&mut self, hunk_id: &str) -> R<Hunk> {
        let h = self.hunk_mut(hunk_id)?;
        if h.tier != Tier::Risky {
            h.tier = Tier::Risky;
            h.tier_reason = format!("raised by you (was: {})", h.tier_reason);
            if h.auto == Some(true) {
                h.auto = None;
                h.decision = HunkDecision::Pending;
            }
        }
        Ok(h.clone())
    }

    pub fn mark_viewed(&mut self, hunk_id: &str, now_ms: u64) -> R<Hunk> {
        let h = self.hunk_mut(hunk_id)?;
        h.viewed_at.get_or_insert(now_ms);
        Ok(h.clone())
    }

    pub fn pending(&self, step_id: &str) -> R<usize> {
        Ok(self
            .proposal(step_id)?
            .hunks
            .iter()
            .filter(|h| h.decision == HunkDecision::Pending)
            .count())
    }

    /// Marks the proposal stale if the file changed on disk since it was proposed.
    pub fn check_stale(&mut self, step_id: &str) -> R<bool> {
        let p = self.proposal(step_id)?;
        let now = self.read_file(&p.step.file);
        if now == p.before {
            return Ok(false);
        }
        let p = self.proposals.get_mut(step_id).unwrap();
        for h in p.hunks.iter_mut() {
            h.stale = Some(true);
        }
        Ok(true)
    }

    /// The text the file will have after applying the decisions.
    pub fn result_text(&self, step_id: &str) -> R<String> {
        let p = self.proposal(step_id)?;
        let decided: Vec<Decided> = p
            .hunks
            .iter()
            .map(|h| Decided {
                range: &h.range,
                old_text: &h.old_text,
                new_text: &h.new_text,
                decision: h.decision,
                user_text: h.user_text.as_deref(),
            })
            .collect();
        Ok(hunks::apply(&p.before, &decided))
    }

    /// Writes the decided file. Refuses while a hunk is pending or the file is stale.
    /// When the decisions leave the file exactly as it was (every hunk rejected),
    /// nothing is written, no empty file is created, and the step is Skipped rather
    /// than Applied (audit #12). Returns None in that case.
    pub fn apply(&mut self, step_id: &str) -> R<Option<String>> {
        // A second apply (a double click, ⌘↵ twice) would see its own write as a change on
        // disk, mark the step stale and ask for a re-proposal. Refuse it plainly instead.
        if matches!(
            self.step(step_id)?.status,
            StepStatus::Applied | StepStatus::Skipped
        ) {
            return refuse("this step was already applied");
        }
        let pending = self.pending(step_id)?;
        if pending > 0 {
            return refuse(format!("{pending} change(s) still need a decision"));
        }
        if self.check_stale(step_id)? {
            return refuse("the file changed on disk since this step was proposed; the agent will re-propose it");
        }
        let text = self.result_text(step_id)?;
        let p = self.proposal(step_id)?;
        if text == p.before {
            self.finish_step(step_id, StepStatus::Skipped)?;
            return Ok(None);
        }
        let file = p.step.file.clone();
        self.write_file(&file, &text)?;
        self.finish_step(step_id, StepStatus::Applied)?;
        Ok(Some(text))
    }

    /// Coach mode: writes the person's own version with the same version check as a
    /// reviewed step (audit #10). Refuses, writing nothing, if the file changed on
    /// disk since the step was proposed.
    pub fn apply_coached(&mut self, step_id: &str, text: &str) -> R<()> {
        if self.check_stale(step_id)? {
            return refuse("the file changed on disk since this step was proposed");
        }
        let file = self.proposal(step_id)?.step.file.clone();
        self.write_file(&file, text)?;
        self.finish_step(step_id, StepStatus::Applied)?;
        Ok(())
    }

    pub fn write_file(&mut self, rel: &str, text: &str) -> R<()> {
        let path = self.root.join(rel);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&path, text)?;
        self.index.set_file(rel, text);
        Ok(())
    }

    pub fn finish_step(&mut self, step_id: &str, status: StepStatus) -> R<Plan> {
        self.step_mut(step_id)?.status = status;
        let pid = self.step_plan.get(step_id).cloned().unwrap();
        let plan = self.plans.get_mut(&pid).unwrap();
        if plan
            .steps
            .iter()
            .all(|s| matches!(s.status, StepStatus::Applied | StepStatus::Skipped))
        {
            plan.status = PlanStatus::Done;
        }
        Ok(plan.clone())
    }

    /// A step for this file is being reviewed or coached right now (the person must not
    /// edit it underneath).
    pub fn file_in_review(&self, rel: &str) -> Option<Step> {
        self.proposals
            .values()
            .find(|p| {
                p.step.file == rel
                    && self
                        .step(&p.step.id)
                        .map(|s| s.status == StepStatus::Reviewing)
                        .unwrap_or(false)
            })
            .map(|p| p.step.clone())
    }

    /// A step in review for this file, or for any file under this folder.
    pub fn path_in_review(&self, rel: &str) -> Option<Step> {
        let prefix = format!("{}/", rel.trim_end_matches('/'));
        self.proposals
            .values()
            .find(|p| {
                (p.step.file == rel || p.step.file.starts_with(&prefix))
                    && self
                        .step(&p.step.id)
                        .map(|s| s.status == StepStatus::Reviewing)
                        .unwrap_or(false)
            })
            .map(|p| p.step.clone())
    }

    /// After a failed check: a new step for the same file, right after `step_id`.
    pub fn add_fix_step(&mut self, step_id: &str, problem: &str) -> R<Step> {
        let intent = format!(
            "Fix the failed check: {}",
            problem.lines().next().unwrap_or(problem)
        );
        self.add_follow_step(
            step_id,
            intent,
            "a check failed after the previous step".into(),
            None,
        )
    }

    /// A step right after `step_id`, on the same file. `mode` defaults to the base step's.
    pub fn add_follow_step(
        &mut self,
        step_id: &str,
        intent: String,
        why: String,
        mode: Option<ThreadMode>,
    ) -> R<Step> {
        let pid = self
            .step_plan
            .get(step_id)
            .cloned()
            .ok_or_else(|| GateError::NotFound(step_id.into()))?;
        let plan = self
            .plans
            .get_mut(&pid)
            .ok_or_else(|| GateError::NotFound(pid.clone()))?;
        let pos = plan
            .steps
            .iter()
            .position(|s| s.id == step_id)
            .ok_or_else(|| GateError::NotFound(step_id.into()))?;
        let base = plan.steps[pos].clone();
        let fix = Step {
            id: id("step"),
            plan_id: pid.clone(),
            order: 0,
            file: base.file.clone(),
            intent,
            why,
            planned_symbols: vec![],
            tier: Tier::Routine,
            status: StepStatus::Planned,
            mode: mode.unwrap_or(base.mode),
        };
        plan.steps.insert(pos + 1, fix.clone());
        for (i, s) in plan.steps.iter_mut().enumerate() {
            s.order = i as u32 + 1;
        }
        plan.status = PlanStatus::InProgress;
        self.step_plan.insert(fix.id.clone(), pid);
        self.step(&fix.id)
    }

    /// Files written by this step and every later applied step of its plan (for rewind).
    /// Files and steps a rewind to `step_id` touches, without changing anything.
    pub fn rewind_scope(&self, step_id: &str) -> R<(Vec<String>, Vec<Id>)> {
        let plan = self.plan_of_step(step_id)?;
        let pos = plan.steps.iter().position(|s| s.id == step_id).unwrap();
        let later: Vec<&Step> = plan.steps[pos..]
            .iter()
            .filter(|s| s.status == StepStatus::Applied)
            .collect();
        let mut files: Vec<String> = later.iter().map(|s| s.file.clone()).collect();
        files.sort();
        files.dedup();
        let ids: Vec<Id> = later.iter().map(|s| s.id.clone()).collect();
        Ok((files, ids))
    }

    pub fn rewind_targets(&mut self, step_id: &str) -> R<(Vec<String>, Vec<Id>)> {
        let plan = self.plan_of_step(step_id)?.clone();
        let (files, ids) = self.rewind_scope(step_id)?;
        for sid in &ids {
            self.step_mut(sid)?.status = StepStatus::Skipped;
        }
        if let Some(p) = self.plans.get_mut(&plan.id) {
            p.status = PlanStatus::Abandoned;
        }
        for f in &files {
            let text = self.read_file(f);
            self.index.set_file(f, &text);
        }
        Ok((files, ids))
    }

    /// Switches a step between review and coach mode (from the composer).
    pub fn set_step_mode(&mut self, step_id: &str, mode: ThreadMode) -> R<Step> {
        self.step_mut(step_id)?.mode = mode;
        if let Some(p) = self.proposals.get_mut(step_id) {
            p.step.mode = mode;
        }
        self.step(step_id)
    }

    /// What the agent hears back after a step: per function, what was accepted,
    /// rejected (with reason) or rewritten by the person (with their text).
    /// Rejects a hunk and, transitively, every hunk of the step that uses names
    /// it defines (VEE-031). Returns all hunks that changed, the given one first.
    pub fn reject_with_dependents(
        &mut self,
        hunk_id: &str,
        reason: Option<String>,
    ) -> R<Vec<Hunk>> {
        let first = self.decide(hunk_id, HunkDecision::Rejected, None, reason)?;
        let sid = first.step_id.clone();
        let mut rejected: HashSet<String> = HashSet::from([first.id.clone()]);
        let mut changed = vec![first];
        loop {
            let p = self.proposal(&sid)?;
            let next: Vec<(String, String)> = p
                .hunks
                .iter()
                .filter(|h| h.decision != HunkDecision::Rejected && h.stale != Some(true))
                .filter_map(|h| {
                    let d = h
                        .depends_on
                        .as_ref()?
                        .iter()
                        .find(|d| rejected.contains(&d.hunk_id))?;
                    Some((h.id.clone(), d.names.join(", ")))
                })
                .collect();
            if next.is_empty() {
                break;
            }
            for (id, names) in next {
                let h = self.decide(
                    &id,
                    HunkDecision::Rejected,
                    None,
                    Some(format!("uses {names} from a rejected change")),
                )?;
                rejected.insert(id);
                changed.push(h);
            }
        }
        Ok(changed)
    }

    pub fn report(&self, step_id: &str, applied_text: &str) -> R<String> {
        let p = self.proposal(step_id)?;
        let mut lines = vec![format!(
            "Step {} ({}) was reviewed and written to disk.",
            p.step.order, p.step.file
        )];
        let (mut acc, mut rej, mut edi, mut auto) = (0, 0, 0, 0);
        for h in &p.hunks {
            match (h.decision, h.auto) {
                (HunkDecision::Accepted, Some(true)) => auto += 1,
                (HunkDecision::Accepted, _) => acc += 1,
                (HunkDecision::Rejected, _) => {
                    rej += 1;
                    lines.push(format!(
                        "- REJECTED in {} (lines {}-{}): \"{}\". Reason: {}",
                        h.symbol,
                        h.range.start,
                        h.range.end,
                        h.title,
                        h.reject_reason.as_deref().unwrap_or("none given")
                    ));
                }
                (HunkDecision::Edited, _) => {
                    edi += 1;
                    lines.push(format!("- EDITED BY THE PERSON in {}: they replaced your version with:\n```\n{}\n```", h.symbol, h.user_text.as_deref().unwrap_or("")));
                }
                (HunkDecision::Pending, _) => {}
            }
        }
        lines.insert(
            1,
            format!(
                "Accepted {acc}, rejected {rej}, edited by the person {edi}, applied without review {auto}."
            ),
        );
        for (h, from, names) in broken_dependencies(&p.hunks) {
            lines.push(format!(
                "- KEPT BUT DEPENDS ON A REJECTED CHANGE: \"{}\" in {} uses {} from the rejected \"{}\". Unless the checks below pass, make the kept code work without it (the person chose to keep it).",
                h.title, h.symbol, names.join(", "), from.title
            ));
        }
        lines.push(format!(
            "The file now reads:\n```\n{}\n```",
            truncate(applied_text, 6000)
        ));
        lines.push("Adapt the next steps to these decisions. Do not re-add rejected code unless the person asks.".into());
        Ok(lines.join("\n"))
    }

    /// Flow view for a step's proposal, with review counters on each node.
    pub fn step_graph(&mut self, step_id: &str) -> R<GraphDelta> {
        let p = self.proposal(step_id)?.clone();
        let plan = self.plan_of_step(step_id)?.clone();
        let after_syms = graph::parse(&p.step.file, &p.after).unwrap_or_default();
        let before_syms = graph::parse(&p.step.file, &p.before).unwrap_or_default();
        let mut review: HashMap<String, NodeReview> = HashMap::new();
        for h in &p.hunks {
            let sym = after_syms
                .symbols
                .iter()
                .chain(before_syms.symbols.iter())
                .find(|s| s.qualified == h.symbol);
            let Some(sym) = sym else { continue };
            let r = review
                .entry(graph::node_id(&p.step.file, &sym.qualified))
                .or_default();
            r.total += 1;
            if h.decision != HunkDecision::Pending {
                r.decided += 1;
            }
            r.reason.get_or_insert_with(|| h.reason.clone());
            r.step_id = Some(step_id.to_string());
        }
        // The index holds the proposal's "after" text while it is being reviewed.
        let disk = self.read_file(&p.step.file);
        self.index.set_file(&p.step.file, &p.after);
        let g = graph::build_delta(
            &self.index,
            &[FileChange {
                file: &p.step.file,
                before: &p.before,
                after: &p.after,
            }],
            &review,
            GraphScope::Step,
            Some(&plan.entry_symbol),
        );
        self.index.set_file(&p.step.file, &disk);
        Ok(g)
    }

    /// Flow view for a whole plan so far: every applied or proposed step's change.
    pub fn plan_delta(&mut self, plan_id: &str) -> R<GraphDelta> {
        let plan = self.plan(plan_id)?.clone();
        let changes: Vec<(String, String, String)> = plan
            .steps
            .iter()
            .filter_map(|s| {
                self.proposals
                    .get(&s.id)
                    .map(|p| (s.file.clone(), p.before.clone(), p.after.clone()))
            })
            .collect();
        if changes.is_empty() {
            return Ok(self.plan_graph(&plan));
        }
        self.index.refresh();
        let fc: Vec<FileChange> = changes
            .iter()
            .map(|(f, b, a)| FileChange {
                file: f,
                before: b,
                after: a,
            })
            .collect();
        Ok(graph::build_delta(
            &self.index,
            &fc,
            &HashMap::new(),
            GraphScope::Plan,
            Some(&plan.entry_symbol),
        ))
    }
}

/// Normalises a project-relative path and refuses anything outside the project.
pub fn rel_in(root: &Path, file: &str) -> R<String> {
    let f = file.trim().trim_start_matches("./");
    let p = Path::new(f);
    let p = if p.is_absolute() {
        match p.strip_prefix(root) {
            Ok(r) => r.to_path_buf(),
            Err(_) => return refuse(format!("{file} is outside the project")),
        }
    } else {
        p.to_path_buf()
    };
    if p.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return refuse(format!("{file} is outside the project"));
    }
    let s = p.to_string_lossy().replace('\\', "/");
    if s.is_empty() {
        return refuse("a step must name one file");
    }
    if s.starts_with(".git/") || s == ".git" {
        return refuse("veeria does not edit .git");
    }
    Ok(s)
}

fn truncate(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    let mut end = n;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n... (truncated)", &s[..end])
}

/// Splits hunks that span several top-level symbols of the new file, so each card
/// belongs to one function. Pieces after the first become insertions. With `methods`, a type's
/// methods are split too: in Go, Rust and Java nearly every function is one.
fn split_by_symbol(
    raw: Vec<RawHunk>,
    after: &graph::symbols::FileSymbols,
    methods: bool,
) -> Vec<RawHunk> {
    let mut out = vec![];
    for h in raw {
        if h.new_len < 2 {
            out.push(h);
            continue;
        }
        let new_end = h.new_start + h.new_len - 1;
        // Top-level symbol starts strictly inside the hunk's new lines.
        let mut cuts: Vec<u32> = after
            .symbols
            .iter()
            .filter(|s| s.class.is_none() || (methods && s.kind == NodeKind::Method))
            .filter(|s| s.start_line > h.new_start && s.start_line <= new_end)
            .map(|s| s.start_line)
            .collect();
        // Include leading comments/decorators/blank lines with the symbol that follows.
        cuts.sort();
        cuts.dedup();
        if cuts.is_empty() {
            out.push(h);
            continue;
        }
        let lines: Vec<&str> = h.new_text.split('\n').collect();
        let mut bounds = vec![h.new_start];
        for c in cuts {
            // Pull the cut up over blank lines, comments and decorators directly above it.
            let mut c2 = c;
            while c2 > h.new_start + 1 {
                let l = lines[(c2 - 1 - h.new_start) as usize].trim();
                if l.is_empty()
                    || l.starts_with("//")
                    || l.starts_with('#')
                    || l.starts_with('@')
                    || l.starts_with("/*")
                    || l.starts_with('*')
                {
                    c2 -= 1;
                } else {
                    break;
                }
            }
            if c2 > *bounds.last().unwrap() {
                bounds.push(c2);
            }
        }
        bounds.push(new_end + 1);
        // A piece of only blank lines joins the piece after it.
        let mut k = 0;
        while k + 2 < bounds.len() {
            let piece =
                &lines[(bounds[k] - h.new_start) as usize..(bounds[k + 1] - h.new_start) as usize];
            // One empty line on its own would have the empty text, which reads as a deletion.
            let lone_blank = piece.len() == 1 && piece[0].is_empty();
            if piece.iter().all(|l| l.trim().is_empty())
                && (k > 0 || h.old_text.trim().is_empty() || lone_blank)
            {
                bounds.remove(k + 1);
            } else {
                k += 1;
            }
        }
        for (k, w) in bounds.windows(2).enumerate() {
            let (s, e) = (w[0], w[1]);
            let text = lines[(s - h.new_start) as usize..(e - h.new_start) as usize].join("\n");
            if k == 0 {
                out.push(RawHunk {
                    range: h.range.clone(),
                    old_text: h.old_text.clone(),
                    new_text: text,
                    new_start: s,
                    new_len: e - s,
                });
            } else {
                let at = h.range.end + 1;
                out.push(RawHunk {
                    range: LineRange {
                        start: at,
                        end: at - 1,
                    },
                    old_text: String::new(),
                    new_text: text,
                    new_start: s,
                    new_len: e - s,
                });
            }
        }
    }
    out
}

/// Card title. Import-only hunks get their own title instead of borrowing the
/// annotation of the function they serve.
fn hunk_title(ann: Option<&Annotation>, symbol: &str, h: &RawHunk, auto: bool) -> String {
    let lines: Vec<&str> = h
        .new_text
        .lines()
        .chain(h.old_text.lines())
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let imports = !lines.is_empty()
        && lines.iter().all(|l| {
            l.starts_with("import ")
                || l.starts_with("from ")
                || l.contains("= require(")
                || l.starts_with("use ")
        });
    if symbol == TOP_LEVEL && imports {
        let names: Vec<String> = h
            .new_text
            .lines()
            .filter_map(|l| {
                let l = l.trim();
                let part = l
                    .split(" import ")
                    .nth(1)
                    .or_else(|| l.strip_prefix("import "))
                    .unwrap_or("");
                let part = part.split(" from ").next().unwrap_or(part);
                let cleaned = part
                    .trim_matches(|c: char| c == '{' || c == '}' || c == ';' || c.is_whitespace());
                (!cleaned.is_empty()).then(|| cleaned.to_string())
            })
            .collect();
        return if names.is_empty() {
            "Update imports".into()
        } else {
            format!("Import {}", names.join(", "))
        };
    }
    ann.map(|a| a.title.trim())
        .filter(|t| !t.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            if auto {
                format!("Tidy {symbol}")
            } else {
                format!("Change {symbol}")
            }
        })
}

/// Tier reasons read as noun phrases: drop a leading "it"/"this"/"because".
fn clean_reason(r: &str) -> String {
    let mut t = r.trim();
    for p in ["because ", "it's ", "it is ", "it ", "this is ", "this "] {
        if t.len() > p.len() && t.is_char_boundary(p.len()) && t[..p.len()].eq_ignore_ascii_case(p)
        {
            t = &t[p.len()..];
            break;
        }
    }
    t.to_string()
}

fn symbol_for(
    h: &RawHunk,
    before: &graph::symbols::FileSymbols,
    after: &graph::symbols::FileSymbols,
) -> String {
    // First non-blank new line decides, else the old range.
    let pick = |fs: &graph::symbols::FileSymbols, start: u32, len: u32| -> Option<String> {
        (start..start + len.max(1)).find_map(|l| fs.enclosing(l).map(|s| s.qualified.clone()))
    };
    if h.new_len > 0 {
        if let Some(s) = pick(after, h.new_start, h.new_len) {
            return s;
        }
    }
    let old_len = (h.range.end + 1).saturating_sub(h.range.start);
    if old_len > 0 {
        if let Some(s) = pick(before, h.range.start, old_len) {
            return s;
        }
    }
    TOP_LEVEL.to_string()
}

fn match_annotation<'a>(anns: &'a [Annotation], symbol: &str) -> Option<&'a Annotation> {
    // `Cart.total(int)`, a Java overload, is "Cart.total" to the agent.
    let symbol = match symbol.split_once('(') {
        Some((name, _)) if !name.is_empty() => name,
        _ => symbol,
    };
    let short = symbol.rsplit('.').next().unwrap_or(symbol);
    let norm = |s: &str| s.trim().trim_end_matches("()").to_string();
    anns.iter()
        .find(|a| norm(&a.symbol) == symbol)
        .or_else(|| anns.iter().find(|a| norm(&a.symbol) == short))
        .or_else(|| {
            anns.iter().find(|a| {
                !a.symbol.is_empty()
                    && (symbol.ends_with(&norm(&a.symbol)) || norm(&a.symbol).ends_with(short))
            })
        })
        .or_else(|| {
            // Imports and module-level code: accept an annotation that says so.
            (symbol == TOP_LEVEL)
                .then(|| {
                    anns.iter().find(|a| {
                        let s = a.symbol.to_ascii_lowercase();
                        s.contains("import")
                            || s.contains("top")
                            || s.contains("module")
                            || s.is_empty()
                    })
                })
                .flatten()
        })
        .or_else(|| (anns.len() == 1).then(|| &anns[0]))
}

/// Kept hunks that use names from a rejected hunk of the same step:
/// (kept hunk, rejected hunk, names).
pub fn broken_dependencies(hunks: &[Hunk]) -> Vec<(&Hunk, &Hunk, Vec<String>)> {
    let mut out = vec![];
    for h in hunks
        .iter()
        .filter(|h| h.decision != HunkDecision::Rejected)
    {
        for d in h.depends_on.iter().flatten() {
            if let Some(from) = hunks
                .iter()
                .find(|o| o.id == d.hunk_id && o.decision == HunkDecision::Rejected)
            {
                out.push((h, from, d.names.clone()));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(files: &[(&str, &str)]) -> (tempfile::TempDir, Gate) {
        let dir = tempfile::tempdir().unwrap();
        for (f, s) in files {
            let p = dir.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, s).unwrap();
        }
        let g = Gate::new(dir.path(), ProjectSettings::default());
        (dir, g)
    }

    fn plan2(g: &mut Gate) -> Plan {
        let (plan, _) = g
            .create_plan(
                "t1",
                ThreadMode::Review,
                PlanArgs {
                    goal: "login".into(),
                    entry_symbol: "login".into(),
                    steps: vec![
                        PlanStepArgs {
                            file: "src/auth.ts".into(),
                            intent: "add login".into(),
                            planned_symbols: vec!["login".into(), "checkPassword".into()],
                            ..Default::default()
                        },
                        PlanStepArgs {
                            file: "src/routes.ts".into(),
                            intent: "route".into(),
                            ..Default::default()
                        },
                    ],
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap()
    }

    #[test]
    fn neighbouring_methods_get_their_own_cards() {
        let before = "class A {\n  int a() { return 1; }\n  int b() { return 1; }\n}\n";
        let after = "class A {\n  int a() { return 2; }\n  int b() { return 2; }\n}\n";
        let syms = graph::parse("A.java", after).unwrap();
        let old = graph::parse("A.java", before).unwrap();
        let names = |methods| {
            split_by_symbol(hunks::compute(before, after), &syms, methods)
                .iter()
                .map(|h| symbol_for(h, &old, &syms))
                .collect::<Vec<_>>()
        };
        assert_eq!(names(true), ["A.a", "A.b"]);
        assert_eq!(names(false), ["A.a"]);
    }

    #[test]
    fn follow_step_goes_right_after_and_can_switch_mode() {
        let (_d, mut g) = setup(&[("src/auth.ts", "")]);
        let plan = plan2(&mut g);
        let fin = g
            .add_follow_step(
                &plan.steps[0].id,
                "Finish step 1".into(),
                "asked".into(),
                Some(ThreadMode::Coach),
            )
            .unwrap();
        let p = g.plan(&plan.id).unwrap();
        assert_eq!(p.steps.len(), 3);
        assert_eq!(p.steps[1].id, fin.id);
        assert_eq!(fin.order, 2);
        assert_eq!(fin.mode, ThreadMode::Coach);
        assert_eq!(fin.file, "src/auth.ts");
    }

    #[test]
    fn path_in_review_covers_files_and_their_folders() {
        let (_d, mut g) = setup(&[("src/auth.ts", "export function login() {}\n")]);
        let plan = plan2(&mut g);
        assert!(g.path_in_review("src/auth.ts").is_none());
        g.propose(ProposeArgs {
            step_id: plan.steps[0].id.clone(),
            file: "src/auth.ts".into(),
            content: Some("export function login() { return 1; }\n".into()),
            ..Default::default()
        })
        .unwrap();
        assert!(g.path_in_review("src/auth.ts").is_some());
        assert!(g.path_in_review("src").is_some());
        assert!(g.path_in_review("src/").is_some());
        assert!(g.path_in_review("src/routes.ts").is_none());
        assert!(g.path_in_review("sr").is_none());
    }

    #[test]
    fn refuses_multi_file_steps_and_paths_outside() {
        let (_d, mut g) = setup(&[]);
        let r = g.create_plan(
            "t",
            ThreadMode::Review,
            PlanArgs {
                steps: vec![PlanStepArgs {
                    file: "a.ts, b.ts".into(),
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert!(matches!(r, Err(GateError::Refused(m)) if m.contains("one file per step")));
        let r = g.create_plan(
            "t",
            ThreadMode::Review,
            PlanArgs {
                steps: vec![PlanStepArgs {
                    file: "../etc/passwd".into(),
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert!(matches!(r, Err(GateError::Refused(m)) if m.contains("outside")));
    }

    #[test]
    fn one_step_one_file_and_decisions_apply() {
        let (_d, mut g) = setup(&[(
            "src/auth.ts",
            "export function login(req, res) {\n  res.json({ ok: true });\n}\n",
        )]);
        let plan = plan2(&mut g);
        let s1 = plan.steps[0].id.clone();
        let s2 = plan.steps[1].id.clone();

        // Wrong order and wrong file are refused.
        let r = g.propose(ProposeArgs {
            step_id: s2.clone(),
            file: "src/routes.ts".into(),
            content: Some("x\n".into()),
            ..Default::default()
        });
        assert!(matches!(r, Err(GateError::Refused(m)) if m.contains("one step at a time")));
        let r = g.propose(ProposeArgs {
            step_id: s1.clone(),
            file: "src/routes.ts".into(),
            content: Some("x\n".into()),
            ..Default::default()
        });
        assert!(matches!(r, Err(GateError::Refused(m)) if m.contains("one file per step")));

        let after = "export function login(req, res) {\n  const u = findUser(req.body.email);\n  if (!checkPassword(u, req.body.password)) return res.status(401).end();\n  res.json({ ok: true });\n}\n\nfunction fmt(n) {\n  return `${n}`;\n}\n";
        let p = g
            .propose(ProposeArgs {
                step_id: s1.clone(),
                file: "src/auth.ts".into(),
                content: Some(after.into()),
                changes: vec![
                    Annotation {
                        symbol: "login".into(),
                        title: "Check the password".into(),
                        reason: "reject bad logins".into(),
                        tier: Some("risky".into()),
                        tier_reason: "checks passwords (rule 1)".into(),
                        ..Default::default()
                    },
                    Annotation {
                        symbol: "fmt".into(),
                        title: "Format helper".into(),
                        reason: "display".into(),
                        tier: Some("routine".into()),
                        tier_reason: "pure string formatting".into(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(p.hunks.len(), 2, "{:#?}", p.hunks);
        let login = p
            .hunks
            .iter()
            .find(|h| h.symbol == "login")
            .unwrap()
            .clone();
        let fmt = p.hunks.iter().find(|h| h.symbol == "fmt").unwrap().clone();
        assert_eq!(login.tier, Tier::Risky);
        assert_eq!(fmt.tier, Tier::Routine);
        assert!(g.apply(&s1).is_err(), "pending hunks block apply");

        // Group confirm skips risky hunks.
        assert!(g.confirm_symbol(&s1, "login").unwrap().is_empty());
        assert_eq!(g.confirm_symbol(&s1, "fmt").unwrap().len(), 1);
        g.decide(
            &login.id,
            HunkDecision::Rejected,
            None,
            Some("use the existing auth helper".into()),
        )
        .unwrap();
        let text = g.apply(&s1).unwrap().unwrap();
        assert!(text.contains("function fmt"));
        assert!(!text.contains("checkPassword"));
        let report = g.report(&s1, &text).unwrap();
        assert!(report.contains("REJECTED in login"));
        assert!(report.contains("use the existing auth helper"));
        assert_eq!(g.step(&s1).unwrap().status, StepStatus::Applied);
        assert_eq!(g.current_step(&plan.id).unwrap().id, s2);

        // Graph for the step exists and is rooted.
        let gd = g.step_graph(&s1).unwrap();
        assert!(gd.nodes.iter().any(|n| n.name == "fmt"));
    }

    /// A step that only adds the missing final newline, or only blank lines, has
    /// a card, and applying it writes exactly the proposal.
    #[test]
    fn whitespace_only_lines_reach_review_and_disk() {
        for (before, after) in [
            ("export function login() {}", "export function login() {}\n"),
            (
                "export function login() {}\nexport const x = 1\n",
                "export function login() {}\n\nexport const x = 1\n",
            ),
            (
                "export function login() {}\nlet a = 1\n",
                "export function login() {}\n\nfunction b() {}\n",
            ),
        ] {
            let (_d, mut g) = setup(&[("src/auth.ts", before)]);
            let plan = plan2(&mut g);
            let s1 = plan.steps[0].id.clone();
            let p = g
                .propose(ProposeArgs {
                    step_id: s1.clone(),
                    file: "src/auth.ts".into(),
                    content: Some(after.into()),
                    ..Default::default()
                })
                .unwrap();
            assert!(!p.hunks.is_empty(), "{before:?} -> {after:?}");
            for h in &p.hunks {
                g.decide(&h.id, HunkDecision::Accepted, None, None).unwrap();
            }
            assert_eq!(
                g.apply(&s1).unwrap().unwrap(),
                after,
                "{before:?} -> {after:?}: {:#?}",
                p.hunks
            );
        }
    }

    /// Audit #10: a Coach write is version-checked like a reviewed step.
    #[test]
    fn coach_write_refuses_a_file_changed_on_disk() {
        let (d, mut g) = setup(&[("a.py", "x = 1\n")]);
        let (plan, _) = g
            .create_plan(
                "t",
                ThreadMode::Coach,
                PlanArgs {
                    steps: vec![PlanStepArgs {
                        file: "a.py".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap();
        let sid = plan.steps[0].id.clone();
        g.propose(ProposeArgs {
            step_id: sid.clone(),
            file: "a.py".into(),
            content: Some("x = 2\n".into()),
            changes: vec![],
            ..Default::default()
        })
        .unwrap();
        // Someone edits the file while veeria grades the person's version.
        std::fs::write(d.path().join("a.py"), "x = 3\n").unwrap();
        assert!(g.apply_coached(&sid, "x = 2\n").is_err());
        assert_eq!(
            std::fs::read_to_string(d.path().join("a.py")).unwrap(),
            "x = 3\n"
        );
        assert_ne!(g.step(&sid).unwrap().status, StepStatus::Applied);
    }

    /// Audit #12: rejecting every hunk of a new file creates nothing and the step is
    /// Skipped, not Applied.
    #[test]
    fn rejecting_everything_writes_nothing() {
        let (d, mut g) = setup(&[]);
        let (plan, _) = g
            .create_plan(
                "t",
                ThreadMode::Review,
                PlanArgs {
                    steps: vec![PlanStepArgs {
                        file: "src/new.ts".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap();
        let sid = plan.steps[0].id.clone();
        let p = g
            .propose(ProposeArgs {
                step_id: sid.clone(),
                file: "src/new.ts".into(),
                content: Some("export function a() {\n  return 1\n}\n".into()),
                changes: vec![],
                ..Default::default()
            })
            .unwrap();
        for h in &p.hunks {
            g.decide(&h.id, HunkDecision::Rejected, None, None).unwrap();
        }
        assert_eq!(g.apply(&sid).unwrap(), None);
        assert!(!d.path().join("src/new.ts").exists(), "no empty file");
        assert_eq!(g.step(&sid).unwrap().status, StepStatus::Skipped);
    }

    #[test]
    fn new_file_splits_into_one_card_per_function() {
        let (_d, mut g) = setup(&[]);
        let (plan, _) = g
            .create_plan(
                "t",
                ThreadMode::Review,
                PlanArgs {
                    steps: vec![PlanStepArgs {
                        file: "util.py".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap();
        let p = g
            .propose(ProposeArgs {
                step_id: plan.steps[0].id.clone(),
                file: "util.py".into(),
                content: Some("import os\n\n\ndef a():\n    return 1\n\n\n# helper\ndef b():\n    return a()\n".into()),
                changes: vec![],
                ..Default::default()
            })
            .unwrap();
        let syms: Vec<_> = p.hunks.iter().map(|h| h.symbol.as_str()).collect();
        assert_eq!(syms, vec![TOP_LEVEL, "a", "b"], "{:#?}", p.hunks);
        // No annotations: all risky.
        assert!(p.hunks.iter().all(|h| h.tier == Tier::Risky));
        for h in &p.hunks {
            g.decide(&h.id, HunkDecision::Accepted, None, None).unwrap();
        }
        let text = g.apply(&plan.steps[0].id).unwrap().unwrap();
        assert_eq!(
            text,
            "import os\n\n\ndef a():\n    return 1\n\n\n# helper\ndef b():\n    return a()\n"
        );
        assert!(p.hunks[2].new_text.trim_start().starts_with("# helper"));
        assert_eq!(p.hunks[0].title, "Import os");
        assert_eq!(
            clean_reason("it new SQL query on users"),
            "new SQL query on users"
        );
    }

    #[test]
    fn rejecting_a_definition_rejects_its_users() {
        let before = "def total(items):\n    return sum(items)\n";
        let (_d, mut g) = setup(&[("cart.py", before)]);
        let (plan, _) = g
            .create_plan(
                "t",
                ThreadMode::Review,
                PlanArgs {
                    steps: vec![PlanStepArgs {
                        file: "cart.py".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap();
        let after = "TAX = 0.2\n\n\ndef total(items):\n    return sum(items) * (1 + TAX)\n\n\ndef shipping():\n    return 5\n";
        let p = g
            .propose(ProposeArgs {
                step_id: plan.steps[0].id.clone(),
                file: "cart.py".into(),
                content: Some(after.into()),
                ..Default::default()
            })
            .unwrap();
        let tax = p
            .hunks
            .iter()
            .find(|h| h.new_text.contains("TAX = 0.2"))
            .unwrap();
        let user = p
            .hunks
            .iter()
            .find(|h| h.new_text.contains("(1 + TAX)"))
            .unwrap();
        let dep = user.depends_on.as_ref().expect("total depends on TAX");
        assert_eq!(dep[0].hunk_id, tax.id);
        assert_eq!(dep[0].names, vec!["TAX".to_string()]);

        // Keeping the user while rejecting TAX is reported to the agent.
        g.decide(&user.id, HunkDecision::Accepted, None, None)
            .unwrap();
        g.decide(&tax.id, HunkDecision::Rejected, None, None)
            .unwrap();
        let hs = g.proposal(&plan.steps[0].id).unwrap().hunks.clone();
        assert_eq!(broken_dependencies(&hs).len(), 1);

        // Rejecting with dependents takes the user along, and nothing else.
        let changed = g.reject_with_dependents(&tax.id, None).unwrap();
        let ids: Vec<_> = changed.iter().map(|h| h.id.clone()).collect();
        assert_eq!(ids, vec![tax.id.clone(), user.id.clone()]);
        assert!(changed[1].reject_reason.as_deref().unwrap().contains("TAX"));
        let hs = g.proposal(&plan.steps[0].id).unwrap().hunks.clone();
        assert!(broken_dependencies(&hs).is_empty());
        assert!(
            hs.iter()
                .filter(|h| h.decision == HunkDecision::Rejected)
                .count()
                == 2
        );
    }

    #[test]
    fn stale_file_blocks_apply() {
        let (d, mut g) = setup(&[("a.py", "x = 1\n")]);
        let (plan, _) = g
            .create_plan(
                "t",
                ThreadMode::Review,
                PlanArgs {
                    steps: vec![PlanStepArgs {
                        file: "a.py".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap();
        let p = g
            .propose(ProposeArgs {
                step_id: plan.steps[0].id.clone(),
                edits: vec![EditArgs {
                    old_string: "x = 1".into(),
                    new_string: "x = 2".into(),
                    replace_all: false,
                }],
                ..Default::default()
            })
            .unwrap();
        g.decide(&p.hunks[0].id, HunkDecision::Accepted, None, None)
            .unwrap();
        std::fs::write(d.path().join("a.py"), "x = 3\n").unwrap();
        assert!(
            matches!(g.apply(&plan.steps[0].id), Err(GateError::Refused(m)) if m.contains("changed on disk"))
        );
    }

    #[test]
    fn second_apply_is_refused_without_marking_the_step_stale() {
        let (d, mut g) = setup(&[("a.py", "x = 1\n")]);
        let (plan, _) = g
            .create_plan(
                "t",
                ThreadMode::Review,
                PlanArgs {
                    steps: vec![PlanStepArgs {
                        file: "a.py".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        g.approve_plan(&plan.id).unwrap();
        let sid = plan.steps[0].id.clone();
        let p = g
            .propose(ProposeArgs {
                step_id: sid.clone(),
                edits: vec![EditArgs {
                    old_string: "x = 1".into(),
                    new_string: "x = 2".into(),
                    replace_all: false,
                }],
                ..Default::default()
            })
            .unwrap();
        g.decide(&p.hunks[0].id, HunkDecision::Accepted, None, None)
            .unwrap();
        assert!(g.apply(&sid).unwrap().is_some());
        assert!(
            matches!(g.apply(&sid), Err(GateError::Refused(m)) if m.contains("already applied"))
        );
        assert_eq!(
            std::fs::read_to_string(d.path().join("a.py")).unwrap(),
            "x = 2\n"
        );
        assert_eq!(g.step(&sid).unwrap().status, StepStatus::Applied);
        assert!(g
            .proposal(&sid)
            .unwrap()
            .hunks
            .iter()
            .all(|h| h.stale != Some(true)));
    }
}
