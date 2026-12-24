//! Agent metrics: how well each model and harness version works in veeria,
//! measured locally from veeria.db.
//!
//! The engine records small rows in `agent_metrics` as a thread runs (which
//! model and harness answered, tool calls, plans, proposed steps, failing
//! checks, refused edits, tokens). [`report`] folds them, together with the
//! hunk decisions kept in `proposals`, into one row per model and harness:
//!
//! - keep rate: accepted / (accepted + edited + rejected) hunks a person decided
//!   (auto-applied mechanical hunks are counted apart, not in the rate)
//! - tokens per finished task (a task ends when its plan is done)
//! - tool calls before the first plan of a task
//! - steps that reached review with a failing check
//! - edits the gate refused (an invalid `veeria_propose`)
//!
//! Nothing leaves the machine.

use crate::store::{MetricRow, Store};
use crate::LockExt;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;
use veeria_protocol::{HunkDecision, PlanStatus, ServerEvent, ToolState};

/// Harness versions. Bump one when its inner loop changes in a way that should
/// be measured apart (prompt, context handling, tools, edit format).
pub const NATIVE_HARNESS: &str = "native-2";
pub const OPENCODE_HARNESS: &str = "opencode-1";

/// The harness a thread runs on: OpenCode, veeria's native loop, or a CLI.
pub fn harness_for(kind: Option<crate::agents::Kind>) -> String {
    match kind {
        None => OPENCODE_HARNESS.into(),
        Some(crate::agents::Kind::Api(_)) => NATIVE_HARNESS.into(),
        Some(k) => format!("{}-1", k.id()),
    }
}

/// Row kinds in `agent_metrics`.
pub mod kind {
    /// The person sent a message; `model` and `harness` say who answers it.
    pub const MESSAGE: &str = "message";
    /// A tool call that is not one of veeria's own tools (read, search, list...).
    pub const TOOL: &str = "tool";
    /// The agent posted a plan.
    pub const PLAN: &str = "plan";
    /// A plan finished: the task is done.
    pub const PLAN_DONE: &str = "plan_done";
    /// The agent proposed a step (`step_id`).
    pub const STEP: &str = "step";
    /// A check failed for a step (`detail`: the check's name).
    pub const CHECK_FAILED: &str = "check_failed";
    /// The gate refused a proposal (`detail`: why).
    pub const REFUSED: &str = "refused";
    /// One model call's tokens (`detail`: [`Tokens`] as JSON).
    pub const TOKENS: &str = "tokens";
    /// A proposal failed the checks before review and went back to the agent.
    pub const RETRY: &str = "retry";
}

/// Tokens one model call used. `input` counts every prompt token, cached or not.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    /// Prompt tokens served from the provider's cache.
    pub cached: u64,
}

impl Tokens {
    pub fn is_empty(&self) -> bool {
        self.input == 0 && self.output == 0
    }
}

/// Whether a tool activity label is one of veeria's own tools. Labels come from
/// every agent path (OpenCode, the native loop, the CLIs), see the test below.
pub fn is_veeria_label(label: &str) -> bool {
    const LABELS: [&str; 9] = [
        "Writing the plan",
        "Asking you a question",
        "Writing check questions",
        "proposed a plan",
        "proposed a change",
        "asked you a question",
        "asked comprehension questions",
        "asked to run a command",
        "Updating its notes",
    ];
    LABELS.contains(&label) || label.starts_with("Proposing ") || label.contains("veeria_")
}

/// Records metric rows as the engine runs. Holds only id lookups; rows go
/// straight to the store.
#[derive(Default)]
pub struct Recorder {
    st: Mutex<RecState>,
}

#[derive(Default)]
struct RecState {
    /// thread -> (model, harness) answering it now
    thread_model: HashMap<String, (String, String)>,
    /// plan or step id -> thread
    owner: HashMap<String, String>,
    /// steps already counted as failing, so one step counts once
    failed: HashSet<String>,
    /// plans already counted as done
    done: HashSet<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl Recorder {
    /// The person sent a message to `thread`, answered by `model` on `harness`.
    pub fn message(&self, store: &Store, thread: &str, model: &str, harness: &str) {
        self.st
            .lk()
            .thread_model
            .insert(thread.into(), (model.into(), harness.into()));
        self.add(store, thread, None, kind::MESSAGE, None);
    }

    /// The thread moved to another model mid-turn (a free model hit its limit).
    pub fn switch_model(&self, store: &Store, thread: &str, model: &str, harness: &str) {
        self.message(store, thread, model, harness);
    }

    pub fn tokens(&self, store: &Store, thread: &str, t: Tokens) {
        if t.is_empty() {
            return;
        }
        let detail = serde_json::to_string(&t).ok();
        self.add(store, thread, None, kind::TOKENS, detail);
    }

    /// A proposal went back to the agent before review (`step`).
    pub fn retried(&self, store: &Store, thread: &str, step: &str) {
        self.add(store, thread, Some(step), kind::RETRY, None);
    }

    /// The gate refused a `veeria_propose` call.
    pub fn refused(&self, store: &Store, thread: &str, why: &str) {
        let why: String = why.chars().take(300).collect();
        self.add(store, thread, None, kind::REFUSED, Some(why));
    }

    /// Reads what it needs from an engine event.
    pub fn observe(&self, store: &Store, ev: &ServerEvent) {
        match ev {
            ServerEvent::AgentTool {
                thread_id,
                activity,
            } if activity.state != ToolState::Run && !is_veeria_label(&activity.label) => {
                self.add(store, thread_id, None, kind::TOOL, None);
            }
            ServerEvent::PlanProposed { plan, .. } => {
                self.own_plan(plan);
                self.add(store, &plan.thread_id, None, kind::PLAN, None);
            }
            ServerEvent::PlanUpdated { plan } => {
                self.own_plan(plan);
                if plan.status == PlanStatus::Done && self.st.lk().done.insert(plan.id.clone()) {
                    self.add(
                        store,
                        &plan.thread_id,
                        None,
                        kind::PLAN_DONE,
                        Some(plan.id.clone()),
                    );
                }
            }
            ServerEvent::StepProposed { step, .. } => {
                let thread = {
                    let mut st = self.st.lk();
                    st.failed.remove(&step.id);
                    let t = st.owner.get(&step.plan_id).cloned();
                    if let Some(t) = &t {
                        st.owner.insert(step.id.clone(), t.clone());
                    }
                    t
                };
                if let Some(t) = thread {
                    self.add(store, &t, Some(&step.id), kind::STEP, None);
                }
            }
            ServerEvent::CheckResult { result } if !result.passed => {
                let thread = {
                    let mut st = self.st.lk();
                    if !st.failed.insert(result.step_id.clone()) {
                        return;
                    }
                    st.owner.get(&result.step_id).cloned()
                };
                if let Some(t) = thread {
                    self.add(
                        store,
                        &t,
                        Some(&result.step_id),
                        kind::CHECK_FAILED,
                        Some(result.name.clone()),
                    );
                }
            }
            _ => {}
        }
    }

    fn own_plan(&self, plan: &veeria_protocol::Plan) {
        let mut st = self.st.lk();
        st.owner.insert(plan.id.clone(), plan.thread_id.clone());
        for s in &plan.steps {
            st.owner.insert(s.id.clone(), plan.thread_id.clone());
        }
    }

    /// The model and harness of a step's thread, for its Output panel line.
    pub fn step_model(&self, store: &Store, step_id: &str) -> Option<(String, String)> {
        let thread = self.st.lk().owner.get(step_id).cloned()?;
        self.current(store, &thread)
    }

    fn current(&self, store: &Store, thread: &str) -> Option<(String, String)> {
        if let Some(m) = self.st.lk().thread_model.get(thread).cloned() {
            return Some(m);
        }
        // After a restart: the thread's last recorded message.
        let m = store.metric_thread_model(thread).ok().flatten()?;
        self.st.lk().thread_model.insert(thread.into(), m.clone());
        Some(m)
    }

    fn add(
        &self,
        store: &Store,
        thread: &str,
        step: Option<&str>,
        kind: &str,
        detail: Option<String>,
    ) {
        let (model, harness) = self
            .current(store, thread)
            .unwrap_or_else(|| ("unknown".into(), "unknown".into()));
        let row = MetricRow {
            at: now_ms(),
            thread_id: thread.into(),
            step_id: step.map(String::from),
            model,
            harness,
            kind: kind.into(),
            detail,
        };
        if let Err(e) = store.add_metric(&row) {
            tracing::warn!("saving a metric: {e}");
        }
    }
}

// ---------------------------------------------------------------- the report

/// Which rows a report covers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    /// Only models whose id contains this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Only these threads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threads: Option<Vec<String>>,
    /// Only rows at or after this time (ms).
    #[serde(default)]
    pub since: u64,
}

/// One model on one harness.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Row {
    pub model: String,
    pub harness: String,
    /// Steps the agent proposed.
    pub steps: u64,
    pub accepted: u64,
    /// The person rewrote the hunk.
    pub edited: u64,
    pub rejected: u64,
    /// Mechanical hunks veeria applied without asking.
    pub auto: u64,
    /// accepted / (accepted + edited + rejected); None with no decided hunk.
    pub keep_rate: Option<f64>,
    /// Tasks whose plan finished.
    pub tasks: u64,
    /// Mean tokens (input + output) per finished task.
    pub tokens_per_task: Option<f64>,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub tokens_cached: u64,
    /// tokens_cached / tokens_in.
    pub cached_share: Option<f64>,
    /// Mean non-veeria tool calls before a task's first plan.
    pub tools_before_plan: Option<f64>,
    /// Steps with a failing check (syntax, types, the project's check command).
    pub steps_failing: u64,
    pub failing_share: Option<f64>,
    /// Proposals the gate refused as invalid.
    pub refused: u64,
    /// Proposals sent back to the agent once for failing the checks before review.
    pub retries: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub generated_at: u64,
    pub filter: Filter,
    pub rows: Vec<Row>,
    /// Every row summed.
    pub total: Row,
}

#[derive(Default)]
struct Acc {
    row: Row,
    task_tokens: Vec<u64>,
    tools_before_plan: Vec<u64>,
}

/// Folds metric rows and stored hunk decisions into a report.
pub fn report(store: &Store, filter: &Filter) -> Result<Report> {
    let rows = store.metrics_since(filter.since)?;
    let keep: Option<HashSet<&String>> = filter.threads.as_ref().map(|t| t.iter().collect());
    let rows: Vec<MetricRow> = rows
        .into_iter()
        .filter(|r| keep.as_ref().is_none_or(|k| k.contains(&r.thread_id)))
        .collect();
    let step_ids: Vec<String> = {
        let mut seen = HashSet::new();
        rows.iter()
            .filter(|r| r.kind == kind::STEP)
            .filter_map(|r| r.step_id.clone())
            .filter(|s| seen.insert(s.clone()))
            .collect()
    };
    let proposals = store.proposals_for_steps(&step_ids)?;
    let decisions: HashMap<String, Vec<(HunkDecision, bool)>> = proposals
        .into_iter()
        .map(|p| {
            let d = p
                .hunks
                .iter()
                .map(|h| (h.decision, h.auto == Some(true)))
                .collect();
            (p.step.id, d)
        })
        .collect();
    Ok(fold(&rows, &decisions, filter))
}

/// [`report`] without the store: rows oldest first, and each step's hunk
/// decisions with whether veeria applied the hunk on its own.
pub fn fold(
    rows: &[MetricRow],
    decisions: &HashMap<String, Vec<(HunkDecision, bool)>>,
    filter: &Filter,
) -> Report {
    let mut accs: BTreeMap<(String, String), Acc> = BTreeMap::new();
    let mut by_thread: BTreeMap<&str, Vec<&MetricRow>> = BTreeMap::new();
    for r in rows {
        by_thread.entry(&r.thread_id).or_default().push(r);
    }
    // A step's decisions count once, for the model that proposed it last.
    let mut step_owner: HashMap<&str, (String, String)> = HashMap::new();
    for rs in by_thread.values() {
        // The task running now in this thread: tokens so far, tools before its plan.
        // A finished task still owns the tokens of the agent's closing reply,
        // up to the person's next message.
        let mut tokens: u64 = 0;
        let mut tools: u64 = 0;
        let mut planned = false;
        let mut closing: Option<(String, String)> = None;
        let close = |accs: &mut BTreeMap<(String, String), Acc>, key, tokens: &mut u64| {
            let a: &mut Acc = accs.entry(key).or_default();
            a.row.tasks += 1;
            a.task_tokens.push(*tokens);
            *tokens = 0;
        };
        for r in rs {
            let key = (r.model.clone(), r.harness.clone());
            if r.kind == kind::MESSAGE {
                if let Some(k) = closing.take() {
                    close(&mut accs, k, &mut tokens);
                }
            }
            let a = accs.entry(key.clone()).or_default();
            match r.kind.as_str() {
                kind::TOOL if !planned => tools += 1,
                kind::PLAN if !planned => {
                    planned = true;
                    a.tools_before_plan.push(tools);
                }
                kind::TOKENS => {
                    let t: Tokens = r
                        .detail
                        .as_deref()
                        .and_then(|d| serde_json::from_str(d).ok())
                        .unwrap_or_default();
                    a.row.tokens_in += t.input;
                    a.row.tokens_out += t.output;
                    a.row.tokens_cached += t.cached;
                    tokens += t.input + t.output;
                }
                kind::STEP => {
                    a.row.steps += 1;
                    if let Some(s) = &r.step_id {
                        step_owner.insert(s, key);
                    }
                }
                kind::CHECK_FAILED => a.row.steps_failing += 1,
                kind::REFUSED => a.row.refused += 1,
                kind::RETRY => a.row.retries += 1,
                kind::PLAN_DONE => {
                    if let Some(k) = closing.replace(key) {
                        close(&mut accs, k, &mut tokens);
                    }
                    tools = 0;
                    planned = false;
                }
                _ => {}
            }
        }
        if let Some(k) = closing.take() {
            close(&mut accs, k, &mut tokens);
        }
    }
    for (step, key) in &step_owner {
        let Some(ds) = decisions.get(*step) else {
            continue;
        };
        let a = accs.entry(key.clone()).or_default();
        for (d, auto) in ds {
            match (d, auto) {
                (HunkDecision::Accepted, true) => a.row.auto += 1,
                (HunkDecision::Accepted, false) => a.row.accepted += 1,
                (HunkDecision::Edited, _) => a.row.edited += 1,
                (HunkDecision::Rejected, _) => a.row.rejected += 1,
                (HunkDecision::Pending, _) => {}
            }
        }
    }
    let mut total = Acc::default();
    let mut out = vec![];
    for ((model, harness), mut a) in accs {
        if filter.model.as_deref().is_some_and(|m| !model.contains(m)) {
            continue;
        }
        // Rows only about attribution (messages) carry nothing to show.
        if a.row == Row::default() && a.task_tokens.is_empty() && a.tools_before_plan.is_empty() {
            continue;
        }
        a.row.model = model;
        a.row.harness = harness;
        add_into(&mut total, &a);
        out.push(finish(a));
    }
    total.row.model = "all".into();
    total.row.harness = "all".into();
    Report {
        generated_at: now_ms(),
        filter: filter.clone(),
        rows: out,
        total: finish(total),
    }
}

fn add_into(t: &mut Acc, a: &Acc) {
    let (r, x) = (&mut t.row, &a.row);
    r.steps += x.steps;
    r.accepted += x.accepted;
    r.edited += x.edited;
    r.rejected += x.rejected;
    r.auto += x.auto;
    r.tasks += x.tasks;
    r.tokens_in += x.tokens_in;
    r.tokens_out += x.tokens_out;
    r.tokens_cached += x.tokens_cached;
    r.steps_failing += x.steps_failing;
    r.refused += x.refused;
    r.retries += x.retries;
    t.task_tokens.extend(&a.task_tokens);
    t.tools_before_plan.extend(&a.tools_before_plan);
}

fn mean(v: &[u64]) -> Option<f64> {
    (!v.is_empty()).then(|| v.iter().sum::<u64>() as f64 / v.len() as f64)
}

fn share(n: u64, of: u64) -> Option<f64> {
    (of > 0).then_some(n as f64 / of as f64)
}

fn finish(a: Acc) -> Row {
    let mut r = a.row;
    r.keep_rate = share(r.accepted, r.accepted + r.edited + r.rejected);
    r.tokens_per_task = mean(&a.task_tokens);
    r.cached_share = share(r.tokens_cached, r.tokens_in);
    r.tools_before_plan = mean(&a.tools_before_plan);
    r.failing_share = share(r.steps_failing, r.steps);
    r
}

// ---------------------------------------------------------------- printing

fn pct(v: Option<f64>) -> String {
    v.map_or("-".into(), |v| format!("{:.0}%", v * 100.0))
}

fn num(v: Option<f64>) -> String {
    v.map_or("-".into(), |v| {
        if v >= 100.0 {
            format!("{v:.0}")
        } else {
            format!("{v:.1}")
        }
    })
}

/// The report as a plain text table.
pub fn table(r: &Report) -> String {
    let head = [
        "model",
        "harness",
        "steps",
        "keep",
        "acc/edit/rej",
        "auto",
        "tasks",
        "tok/task",
        "cached",
        "tools<plan",
        "failing",
        "refused",
        "retries",
    ];
    let line = |x: &Row| -> Vec<String> {
        vec![
            x.model.clone(),
            x.harness.clone(),
            x.steps.to_string(),
            pct(x.keep_rate),
            format!("{}/{}/{}", x.accepted, x.edited, x.rejected),
            x.auto.to_string(),
            x.tasks.to_string(),
            num(x.tokens_per_task),
            pct(x.cached_share),
            num(x.tools_before_plan),
            format!("{} ({})", x.steps_failing, pct(x.failing_share)),
            x.refused.to_string(),
            x.retries.to_string(),
        ]
    };
    let mut lines: Vec<Vec<String>> = vec![head.iter().map(|s| s.to_string()).collect()];
    lines.extend(r.rows.iter().map(line));
    if r.rows.len() > 1 {
        lines.push(line(&r.total));
    }
    render(&lines)
}

fn render(lines: &[Vec<String>]) -> String {
    let cols = lines.first().map_or(0, |l| l.len());
    let widths: Vec<usize> = (0..cols)
        .map(|c| {
            lines
                .iter()
                .map(|l| l[c].chars().count())
                .max()
                .unwrap_or(0)
        })
        .collect();
    let mut out = String::new();
    for l in lines {
        let cells: Vec<String> = l
            .iter()
            .zip(&widths)
            .map(|(c, w)| format!("{c:<w$}"))
            .collect();
        out.push_str(cells.join("  ").trim_end());
        out.push('\n');
    }
    out
}

/// One line for the Output panel: a model's keep rate so far.
pub fn keep_line(r: &Row) -> Option<String> {
    let decided = r.accepted + r.edited + r.rejected;
    let k = r.keep_rate?;
    Some(format!(
        "keep rate for {} ({}): {:.0}% of {decided} reviewed hunks kept ({} rewritten, {} rejected)",
        r.model,
        r.harness,
        k * 100.0,
        r.edited,
        r.rejected
    ))
}

/// [`keep_line`] for one model on one harness, from everything stored.
pub fn keep_line_for(store: &Store, model: &str, harness: &str) -> Option<String> {
    let f = Filter {
        model: Some(model.into()),
        ..Default::default()
    };
    let r = report(store, &f).ok()?;
    let row = r
        .rows
        .iter()
        .find(|x| x.model == model && x.harness == harness)?;
    keep_line(row)
}

/// What changed from `a` to `b`, metric by metric, for the totals and for
/// each model in both.
pub fn diff(a: &Report, b: &Report) -> String {
    let mut lines = vec![vec![
        "metric".to_string(),
        "before".into(),
        "after".into(),
        "change".into(),
    ]];
    let mut pairs: Vec<(String, &Row, &Row)> = vec![("all".into(), &a.total, &b.total)];
    let by_model = |r: &Report| -> BTreeMap<String, Row> {
        // Harness versions differ between runs: compare by model.
        let mut m: BTreeMap<String, Acc> = BTreeMap::new();
        for x in &r.rows {
            let acc = m.entry(x.model.clone()).or_default();
            let mut one = Acc {
                row: x.clone(),
                ..Default::default()
            };
            // Means can't be re-derived from rows: weight by tasks.
            one.task_tokens = x
                .tokens_per_task
                .map(|t| vec![t as u64; x.tasks.max(1) as usize])
                .unwrap_or_default();
            one.tools_before_plan = x
                .tools_before_plan
                .map(|t| vec![t as u64])
                .unwrap_or_default();
            add_into(acc, &one);
        }
        m.into_iter().map(|(k, a)| (k, finish(a))).collect()
    };
    let (ma, mb) = (by_model(a), by_model(b));
    let models: Vec<&String> = ma.keys().filter(|k| mb.contains_key(*k)).collect();
    if models.len() > 1 || a.rows.len() != 1 || b.rows.len() != 1 {
        for m in &models {
            pairs.push(((*m).clone(), &ma[*m], &mb[*m]));
        }
    }
    for (name, x, y) in pairs {
        let prefix = if name == "all" {
            String::new()
        } else {
            format!("{name}: ")
        };
        let f = |label: &str, u: Option<f64>, v: Option<f64>, as_pct: bool| {
            let show = |o: Option<f64>| if as_pct { pct(o) } else { num(o) };
            let change = match (u, v) {
                (Some(u), Some(v)) if as_pct => format!("{:+.0} pts", (v - u) * 100.0),
                (Some(u), Some(v)) if u != 0.0 => format!("{:+.0}%", (v - u) / u * 100.0),
                (Some(u), Some(v)) => format!("{:+.1}", v - u),
                _ => "-".into(),
            };
            vec![format!("{prefix}{label}"), show(u), show(v), change]
        };
        let n = |v: u64| Some(v as f64);
        lines.push(f("keep rate", x.keep_rate, y.keep_rate, true));
        lines.push(f("tasks finished", n(x.tasks), n(y.tasks), false));
        lines.push(f(
            "tokens per task",
            x.tokens_per_task,
            y.tokens_per_task,
            false,
        ));
        lines.push(f("cached share", x.cached_share, y.cached_share, true));
        lines.push(f(
            "tool calls before plan",
            x.tools_before_plan,
            y.tools_before_plan,
            false,
        ));
        lines.push(f(
            "steps with failing checks",
            x.failing_share,
            y.failing_share,
            true,
        ));
        lines.push(f("refused edits", n(x.refused), n(y.refused), false));
        lines.push(f("silent retries", n(x.retries), n(y.retries), false));
    }
    render(&lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use veeria_protocol::*;

    fn row(
        thread: &str,
        model: &str,
        kind: &str,
        step: Option<&str>,
        detail: Option<&str>,
    ) -> MetricRow {
        MetricRow {
            at: 1,
            thread_id: thread.into(),
            step_id: step.map(String::from),
            model: model.into(),
            harness: NATIVE_HARNESS.into(),
            kind: kind.into(),
            detail: detail.map(String::from),
        }
    }

    #[test]
    fn veeria_labels_are_recognised_on_every_path() {
        for t in [
            "veeria_plan",
            "veeria_propose",
            "veeria_clarify",
            "veeria_questions",
            "veeria_run",
        ] {
            assert!(
                is_veeria_label(&crate::agents::claude::veeria_tool_label(t)),
                "{t}"
            );
            assert!(
                is_veeria_label(&crate::engine::tool_label(
                    t,
                    &serde_json::json!({"file": "a/b.ts"})
                )),
                "{t}"
            );
            assert!(is_veeria_label(&crate::agents::claude::veeria_tool_label(
                &format!("mcp__veeria__{t}")
            )));
        }
        for l in [
            "read app/cart.py",
            "Reading cart.py",
            "searched for x",
            "listed .",
            "Listing files",
        ] {
            assert!(!is_veeria_label(l), "{l}");
        }
    }

    #[test]
    fn folds_tasks_tokens_tools_and_decisions() {
        let tok = |i: u64, o: u64, c: u64| {
            serde_json::to_string(&Tokens {
                input: i,
                output: o,
                cached: c,
            })
            .unwrap()
        };
        let (t1, t2) = (tok(1000, 100, 600), tok(500, 50, 0));
        let rows = vec![
            row("a", "m1", kind::MESSAGE, None, None),
            row("a", "m1", kind::TOOL, None, None),
            row("a", "m1", kind::TOOL, None, None),
            row("a", "m1", kind::TOKENS, None, Some(&t1)),
            row("a", "m1", kind::PLAN, None, None),
            row("a", "m1", kind::TOOL, None, None),
            row("a", "m1", kind::STEP, Some("s1"), None),
            row("a", "m1", kind::REFUSED, None, Some("bad")),
            row("a", "m1", kind::STEP, Some("s2"), None),
            row("a", "m1", kind::CHECK_FAILED, Some("s2"), Some("syntax")),
            row("a", "m1", kind::PLAN_DONE, None, None),
            // The closing reply after the plan finished still belongs to the task.
            row("a", "m1", kind::TOKENS, None, Some(&t2)),
            row("a", "m1", kind::MESSAGE, None, None),
            // A second task in the same thread, never finished.
            row("a", "m1", kind::TOOL, None, None),
            row("a", "m1", kind::PLAN, None, None),
            // Another model in another thread.
            row("b", "m2", kind::MESSAGE, None, None),
            row("b", "m2", kind::STEP, Some("s3"), None),
        ];
        let mut d = HashMap::new();
        d.insert(
            "s1".to_string(),
            vec![
                (HunkDecision::Accepted, false),
                (HunkDecision::Accepted, true),
                (HunkDecision::Edited, false),
            ],
        );
        d.insert(
            "s2".to_string(),
            vec![
                (HunkDecision::Rejected, false),
                (HunkDecision::Pending, false),
            ],
        );
        d.insert("s3".to_string(), vec![(HunkDecision::Accepted, false)]);
        let r = fold(&rows, &d, &Filter::default());
        assert_eq!(r.rows.len(), 2);
        let m1 = &r.rows[0];
        assert_eq!(m1.model, "m1");
        assert_eq!((m1.accepted, m1.edited, m1.rejected, m1.auto), (1, 1, 1, 1));
        assert!((m1.keep_rate.unwrap() - 1.0 / 3.0).abs() < 1e-9);
        assert_eq!(m1.steps, 2);
        assert_eq!(m1.tasks, 1);
        assert_eq!(m1.tokens_per_task, Some(1650.0));
        assert_eq!(m1.cached_share, Some(0.4));
        // Two tools before the first plan, one before the second task's plan.
        assert_eq!(m1.tools_before_plan, Some(1.5));
        assert_eq!((m1.steps_failing, m1.refused), (1, 1));
        assert_eq!(m1.failing_share, Some(0.5));
        assert_eq!(r.total.steps, 3);
        assert_eq!(r.total.accepted, 2);

        let only = fold(
            &rows,
            &d,
            &Filter {
                model: Some("m2".into()),
                ..Default::default()
            },
        );
        assert_eq!(only.rows.len(), 1);
        assert_eq!(only.rows[0].keep_rate, Some(1.0));
        let t = table(&r);
        assert!(t.lines().count() == 4 && t.contains("33%"), "{t}");
        assert!(keep_line(m1).unwrap().contains("33% of 3 reviewed hunks"));
        let dd = diff(&r, &only);
        assert!(dd.contains("keep rate"), "{dd}");
    }

    #[test]
    fn recorder_writes_rows_the_report_reads() {
        let s = Store::memory().unwrap();
        let rec = Recorder::default();
        rec.message(&s, "thr", "groq/x", NATIVE_HARNESS);
        rec.observe(
            &s,
            &ServerEvent::AgentTool {
                thread_id: "thr".into(),
                activity: ToolActivity {
                    id: "1".into(),
                    label: "read a.py".into(),
                    state: ToolState::Done,
                },
            },
        );
        // Still running, and one of veeria's own: neither counts.
        for (label, state) in [
            ("read b.py", ToolState::Run),
            ("proposed a plan", ToolState::Done),
        ] {
            rec.observe(
                &s,
                &ServerEvent::AgentTool {
                    thread_id: "thr".into(),
                    activity: ToolActivity {
                        id: "2".into(),
                        label: label.into(),
                        state,
                    },
                },
            );
        }
        rec.tokens(
            &s,
            "thr",
            Tokens {
                input: 10,
                output: 5,
                cached: 0,
            },
        );
        let step = Step {
            id: "stp".into(),
            plan_id: "pln".into(),
            order: 1,
            file: "a.py".into(),
            intent: "x".into(),
            why: "y".into(),
            planned_symbols: vec![],
            tier: Tier::Routine,
            status: StepStatus::Planned,
            mode: ThreadMode::Review,
        };
        let mut plan = Plan {
            id: "pln".into(),
            thread_id: "thr".into(),
            goal: "g".into(),
            entry_symbol: "f".into(),
            steps: vec![step.clone()],
            status: PlanStatus::Draft,
        };
        rec.observe(
            &s,
            &ServerEvent::PlanProposed {
                plan: plan.clone(),
                graph: GraphDelta {
                    nodes: vec![],
                    edges: vec![],
                    root_id: String::new(),
                    scope: GraphScope::Plan,
                },
            },
        );
        rec.refused(&s, "thr", "the file does not match");
        for _ in 0..2 {
            rec.observe(
                &s,
                &ServerEvent::CheckResult {
                    result: CheckResult {
                        step_id: "stp".into(),
                        name: "syntax".into(),
                        passed: false,
                        detail: None,
                    },
                },
            );
        }
        plan.status = PlanStatus::Done;
        // Reported twice, counted once.
        rec.observe(&s, &ServerEvent::PlanUpdated { plan: plan.clone() });
        rec.observe(&s, &ServerEvent::PlanUpdated { plan });
        let r = report(&s, &Filter::default()).unwrap();
        assert_eq!(r.rows.len(), 1, "{r:?}");
        let x = &r.rows[0];
        assert_eq!(
            (x.model.as_str(), x.harness.as_str()),
            ("groq/x", NATIVE_HARNESS)
        );
        assert_eq!(x.tools_before_plan, Some(1.0));
        assert_eq!(x.tokens_per_task, Some(15.0));
        assert_eq!((x.tasks, x.refused, x.steps_failing), (1, 1, 1));
        // A fresh recorder (after a restart) still knows the thread's model.
        let rec2 = Recorder::default();
        assert_eq!(
            rec2.current(&s, "thr"),
            Some(("groq/x".to_string(), NATIVE_HARNESS.to_string()))
        );
        let json = serde_json::to_string(&r).unwrap();
        let back: Report = serde_json::from_str(&json).unwrap();
        assert_eq!(back, r);
    }
}
