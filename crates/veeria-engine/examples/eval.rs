//! Headless agent eval: runs veeria's fixed task set (`eval/tasks.json`) with
//! one model, plays the person (approves plans, accepts every hunk, applies
//! each step), then runs a hidden check per task and prints the metrics table.
//!
//!   cargo run -p veeria-engine --example eval -- --model opencode/big-pickle --out run.json
//!   cargo run -p veeria-engine --example eval -- --tasks taskly-delete,py-tax
//!   cargo run -p veeria-engine --example eval -- --diff before.json after.json
//!   cargo run -p veeria-engine --example eval -- --db [path/to/veeria.db] [--model groq]
//!   cargo run -p veeria-engine --example eval -- --list
//!
//! A throwaway warm-up message goes first (a fresh OpenCode can take a minute
//! and a half to answer its first prompt); `--no-warmup` skips it.
//!
//! `--db` prints the metrics of real use from a copy of the app's veeria.db
//! (the default path is the macOS app data folder). A native provider's key
//! comes from VEERIA_<PROVIDER>_KEY (VEERIA_ANTHROPIC_KEY, VEERIA_GROQ_KEY...).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use veeria_engine::metrics::{self, Filter, Report, Row};
use veeria_engine::protocol::*;
use veeria_engine::{Engine, EngineConfig};

#[derive(Debug, Clone, Deserialize)]
struct Task {
    id: String,
    project: String,
    prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskResult {
    id: String,
    /// The hidden check and the project's own tests passed.
    passed: bool,
    /// The plan finished.
    finished: bool,
    seconds: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    metrics: Row,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EvalRun {
    model: String,
    started_at: u64,
    tasks: Vec<TaskResult>,
    report: Report,
}

fn eval_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("eval")
}

fn project_source(name: &str) -> PathBuf {
    match name {
        "taskly" => Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/sample/taskly"),
        other => eval_dir().join("projects").join(other),
    }
}

fn check_command(project: &str) -> &'static str {
    match project {
        "taskly" => "node --test",
        _ => "python3 -m unittest discover -q",
    }
}

/// Where the task's hidden check goes in the project.
fn check_target(task: &Task) -> (PathBuf, PathBuf) {
    let checks = eval_dir().join("checks");
    if task.project == "taskly" {
        (
            checks.join(format!("{}.test.js", task.id)),
            PathBuf::from("test/eval-check.test.js"),
        )
    } else {
        (
            checks.join(format!("{}_test.py", task.id)),
            PathBuf::from("test_eval_check.py"),
        )
    }
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let name = e.file_name();
        if name == "node_modules" || name == ".git" || name == "__pycache__" {
            continue;
        }
        let p = e.path();
        if e.file_type()?.is_dir() {
            copy_dir(&p, &to.join(&name))?;
        } else {
            std::fs::copy(&p, to.join(&name))?;
        }
    }
    Ok(())
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .filter(|v| !v.starts_with("--"))
        .cloned()
}

fn load_report(path: &str) -> anyhow::Result<Report> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let r = if v.get("report").is_some() {
        v["report"].clone()
    } else {
        v
    };
    Ok(serde_json::from_value(r)?)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if std::env::var("RUST_LOG").is_ok() {
        tracing_subscriber::fmt()
            .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
            .with_writer(std::io::stderr)
            .init();
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let tasks: Vec<Task> =
        serde_json::from_str(&std::fs::read_to_string(eval_dir().join("tasks.json"))?)?;

    if args.iter().any(|a| a == "--list") {
        for t in &tasks {
            println!("{:<22} {:<8} {}", t.id, t.project, t.prompt);
        }
        return Ok(());
    }
    if let Some(i) = args.iter().position(|a| a == "--diff") {
        let (a, b) = match (args.get(i + 1), args.get(i + 2)) {
            (Some(a), Some(b)) => (a, b),
            _ => anyhow::bail!("--diff needs two JSON files"),
        };
        let (ra, rb) = (load_report(a)?, load_report(b)?);
        println!("{a} -> {b}\n");
        print!("{}", metrics::diff(&ra, &rb));
        return Ok(());
    }
    if args.iter().any(|a| a == "--db") {
        return report_db(&args);
    }

    let model = arg(&args, "--model").unwrap_or_else(|| "opencode/big-pickle".into());
    let only: Option<Vec<String>> =
        arg(&args, "--tasks").map(|t| t.split(',').map(|s| s.trim().to_string()).collect());
    let tasks: Vec<Task> = tasks
        .into_iter()
        .filter(|t| only.as_ref().is_none_or(|o| o.contains(&t.id)))
        .collect();
    if tasks.is_empty() {
        anyhow::bail!("no task matches --tasks");
    }
    let started_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis() as u64;

    let mut dir = tempfile::tempdir()?;
    dir.disable_cleanup(std::env::var_os("VEERIA_EVAL_KEEP").is_some());
    let engine = Engine::start(EngineConfig {
        data_dir: dir.path().join("data"),
        opencode_bin: None,
    })
    .await?;
    engine.stop_on_signals();

    if !args.iter().any(|a| a == "--no-warmup") {
        warm_up(&engine, &model, &dir.path().join("warmup")).await;
    }

    let mut results = vec![];
    let mut threads = vec![];
    for task in &tasks {
        eprintln!("== {} ({model})", task.id);
        let t0 = Instant::now();
        let root = dir.path().join(&task.id).join(&task.project);
        copy_dir(&project_source(&task.project), &root)?;
        let run = run_task(&engine, task, &model, &root).await;
        let (thread, finished, error) = match run {
            Ok((t, f)) => (Some(t), f, None),
            Err(e) => (None, false, Some(format!("{e:#}"))),
        };
        let passed = if error.is_none() {
            hidden_check(task, &root).await
        } else {
            false
        };
        let row = match &thread {
            Some(t) => {
                threads.push(t.clone());
                let r = engine.metrics_report(&Filter {
                    threads: Some(vec![t.clone()]),
                    ..Default::default()
                })?;
                r.total
            }
            None => Row::default(),
        };
        let res = TaskResult {
            id: task.id.clone(),
            passed,
            finished,
            seconds: t0.elapsed().as_secs_f64(),
            error,
            metrics: row,
        };
        eprintln!(
            "   passed={} finished={} {:.0}s {}",
            res.passed,
            res.finished,
            res.seconds,
            res.error.as_deref().unwrap_or("")
        );
        results.push(res);
    }
    let report = engine.metrics_report(&Filter {
        threads: Some(threads),
        ..Default::default()
    })?;
    engine.shutdown().await;

    println!("\ntasks ({model}):");
    let w = tasks.iter().map(|t| t.id.len()).max().unwrap_or(4);
    println!(
        "{:<w$}  pass  done  secs  tokens  tools<plan  steps  failing  refused",
        "task"
    );
    for r in &results {
        println!(
            "{:<w$}  {:<4}  {:<4}  {:>4.0}  {:>6}  {:>10}  {:>5}  {:>7}  {:>7}",
            r.id,
            if r.passed { "yes" } else { "no" },
            if r.finished { "yes" } else { "no" },
            r.seconds,
            r.metrics.tokens_in + r.metrics.tokens_out,
            r.metrics
                .tools_before_plan
                .map_or("-".into(), |v| format!("{v:.0}")),
            r.metrics.steps,
            r.metrics.steps_failing,
            r.metrics.refused,
        );
    }
    let passed = results.iter().filter(|r| r.passed).count();
    println!("\npassed {passed}/{}\n", results.len());
    print!("{}", metrics::table(&report));
    let out = EvalRun {
        model: model.clone(),
        started_at,
        tasks: results,
        report,
    };
    let path = arg(&args, "--out")
        .unwrap_or_else(|| format!("eval-{}-{started_at}.json", model.replace(['/', ':'], "_")));
    std::fs::write(&path, serde_json::to_string_pretty(&out)?)?;
    println!("\nsaved {path}");
    Ok(())
}

/// Prints the metrics table from a copy of a real veeria.db.
fn report_db(args: &[String]) -> anyhow::Result<()> {
    let path = arg(args, "--db").map(PathBuf::from).unwrap_or_else(|| {
        let home = std::env::var("HOME").unwrap_or_default();
        Path::new(&home).join("Library/Application Support/dev.veeria.desktop/engine/veeria.db")
    });
    // A copy: opening the store migrates it, and the app's file stays as it is.
    let tmp = tempfile::tempdir()?;
    let copy = tmp.path().join("veeria.db");
    std::fs::copy(&path, &copy)?;
    for ext in ["-wal", "-shm"] {
        let side = PathBuf::from(format!("{}{ext}", path.display()));
        if side.exists() {
            std::fs::copy(&side, tmp.path().join(format!("veeria.db{ext}")))?;
        }
    }
    let store = veeria_engine::store::Store::open(&copy)?;
    let report = metrics::report(
        &store,
        &Filter {
            model: arg(args, "--model"),
            ..Default::default()
        },
    )?;
    println!("{}\n", path.display());
    print!("{}", metrics::table(&report));
    if let Some(out) = arg(args, "--out") {
        std::fs::write(&out, serde_json::to_string_pretty(&report)?)?;
        println!("\nsaved {out}");
    }
    Ok(())
}

/// Runs one task to the end of its plan. Returns the thread and whether the
/// plan finished.
async fn run_task(
    engine: &Engine,
    task: &Task,
    model: &str,
    root: &Path,
) -> anyhow::Result<(String, bool)> {
    let mut rx = engine.subscribe();
    let opened = engine
        .open_project(root.to_str().unwrap_or_default())
        .await?;
    let pid = opened.project.id.clone();
    let mut settings = opened.settings.clone();
    settings.model = model.to_string();
    // Only the free pool may take over from a limited model: a fallback on a
    // provider without a key would end the task with an error.
    settings.fallback_models.clear();
    let check = check_command(&task.project);
    settings.check_command = Some(check.into());
    engine.update_settings(&pid, settings)?;
    engine.check_trust_set(&pid, check, true)?;
    if let Some((provider, _)) = model.split_once('/') {
        let var = format!("VEERIA_{}_KEY", provider.to_uppercase().replace('-', "_"));
        if let Ok(key) = std::env::var(var) {
            engine.models_set_key(&pid, provider, key.trim()).await?;
        }
    }
    let thread = engine.create_thread(&pid, Some(task.id.clone()), ThreadMode::Review)?;
    let tid = thread.id.clone();
    engine
        .send(&tid, &task.prompt, ThreadMode::Review, None, &[])
        .await?;

    let started = Instant::now();
    let mut plan_done = false;
    let mut planned = false;
    let mut nudged = false;
    let mut plan_id: Option<String> = None;
    // When the agent last went quiet, and when the thread last did anything.
    let mut idle_at: Option<Instant> = None;
    let mut active_at = Instant::now();
    loop {
        if started.elapsed() > Duration::from_secs(900) {
            anyhow::bail!("timed out after 900 s");
        }
        if active_at.elapsed() > Duration::from_secs(300) {
            anyhow::bail!("no agent activity for 300 s");
        }
        // A turn can end and another start right away (a model rotation, a
        // retry): the agent counts as stopped after 15 quiet seconds.
        if idle_at.is_some_and(|t| t.elapsed() > Duration::from_secs(15)) {
            idle_at = None;
            if plan_done {
                return Ok((tid, true));
            }
            if nudged {
                return Ok((tid, false));
            }
            // The agent stopped early: one nudge, as a person would.
            nudged = true;
            let nudge = if planned {
                "Carry on with the next step of the plan."
            } else {
                "Go ahead: post the plan with veeria_plan and propose the changes."
            };
            engine
                .send(&tid, nudge, ThreadMode::Review, None, &[])
                .await?;
            continue;
        }
        let ev = match tokio::time::timeout(Duration::from_secs(2), rx.recv()).await {
            Ok(Ok(ev)) => ev,
            Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => continue,
            Ok(Err(e)) => anyhow::bail!("event stream: {e}"),
            Err(_) => continue,
        };
        let mine = match &ev {
            ServerEvent::AgentDelta { thread_id, .. }
            | ServerEvent::AgentTool { thread_id, .. }
            | ServerEvent::AgentStatus { thread_id, .. } => thread_id == &tid,
            ServerEvent::PlanProposed { plan, .. } | ServerEvent::PlanUpdated { plan } => {
                plan.thread_id == tid
            }
            ServerEvent::StepProposed { step, .. } => {
                plan_id.as_deref() == Some(step.plan_id.as_str())
            }
            _ => false,
        };
        if mine {
            active_at = Instant::now();
            let quiet = matches!(
                &ev,
                ServerEvent::AgentDelta {
                    done: Some(true),
                    ..
                }
            ) || matches!(&ev, ServerEvent::AgentStatus { status, .. } if *status != ThreadStatus::Working);
            if !quiet {
                idle_at = None;
            }
        }
        if std::env::var("VEERIA_E2E_VERBOSE").is_ok() {
            let j = serde_json::to_string(&ev).unwrap_or_default();
            eprintln!(
                "   [{:>4.0}s] {}",
                started.elapsed().as_secs_f32(),
                &j[..j.len().min(200)]
            );
        }
        match ev {
            ServerEvent::AgentDelta {
                thread_id, done, ..
            } if thread_id == tid && done == Some(true) => {
                idle_at = Some(Instant::now());
            }
            ServerEvent::AgentError { thread_id, message } if thread_id == tid => {
                eprintln!("   ! {message}");
            }
            ServerEvent::ClarifyAsked {
                thread_id,
                questions,
            } if thread_id == tid => {
                let answers: BTreeMap<_, _> = questions
                    .iter()
                    .map(|q| {
                        (
                            q.id.clone(),
                            q.suggestions
                                .first()
                                .cloned()
                                .unwrap_or_else(|| "Use your best judgement.".into()),
                        )
                    })
                    .collect();
                engine.clarify_answer(&thread_id, answers)?;
            }
            ServerEvent::PlanProposed { plan, .. } if plan.thread_id == tid => {
                planned = true;
                plan_id = Some(plan.id.clone());
                if plan.status == PlanStatus::Draft {
                    engine.plan_approve(&plan.id)?;
                }
            }
            ServerEvent::StepProposed { step, hunks, .. }
                if plan_id.as_deref() == Some(step.plan_id.as_str()) =>
            {
                let mut symbols: Vec<String> = hunks
                    .iter()
                    .filter(|h| h.tier == Tier::Routine && h.decision == HunkDecision::Pending)
                    .map(|h| h.symbol.clone())
                    .collect();
                symbols.dedup();
                for s in symbols {
                    engine.hunk_confirm_symbol(&step.id, &s)?;
                }
                for h in hunks
                    .iter()
                    .filter(|h| h.tier == Tier::Risky && h.decision == HunkDecision::Pending)
                {
                    engine.hunk_decide(&h.id, HunkDecision::Accepted, None, None)?;
                }
                if hunks.iter().any(|h| h.decision == HunkDecision::Pending) {
                    engine.step_apply(&step.id).await?;
                }
            }
            ServerEvent::PlanUpdated { plan }
                if plan.thread_id == tid && plan.status == PlanStatus::Done =>
            {
                plan_done = true;
            }
            ServerEvent::QuestionsAsked { set } if set.thread_id == tid => {
                let answers = set
                    .questions
                    .iter()
                    .map(|q| {
                        (
                            q.id.clone(),
                            "I reviewed the change and it does what the plan said.".to_string(),
                        )
                    })
                    .collect();
                let _ = engine.questions_answer(&set.id, answers).await;
            }
            ServerEvent::CommandRequested { run }
                if run.thread_id == tid && run.status == CommandStatus::Pending =>
            {
                engine.command_answer(
                    &run.id,
                    false,
                    Some("Not needed here: veeria runs the checks. Carry on with the plan.".into()),
                )?;
            }
            _ => {}
        }
    }
}

/// The first prompt to a fresh OpenCode can take a minute and a half (model
/// lists, the sidecar's own start): send one throwaway message first, so the
/// first task is measured like the others. Its thread is not in the report.
async fn warm_up(engine: &Engine, model: &str, root: &Path) {
    eprintln!("== warm-up ({model})");
    let t0 = Instant::now();
    let go = async {
        std::fs::create_dir_all(root)?;
        std::fs::write(root.join("README.md"), "warm-up\n")?;
        let mut rx = engine.subscribe();
        let opened = engine
            .open_project(root.to_str().unwrap_or_default())
            .await?;
        let mut settings = opened.settings.clone();
        settings.model = model.to_string();
        engine.update_settings(&opened.project.id, settings)?;
        let t = engine.create_thread(
            &opened.project.id,
            Some("warm-up".into()),
            ThreadMode::Review,
        )?;
        engine
            .send(
                &t.id,
                "Reply with the single word OK. Do not call any tool.",
                ThreadMode::Review,
                None,
                &[],
            )
            .await?;
        loop {
            match tokio::time::timeout(Duration::from_secs(240), rx.recv()).await {
                Ok(Ok(ServerEvent::AgentDelta {
                    thread_id,
                    done: Some(true),
                    ..
                })) if thread_id == t.id => {
                    return anyhow::Ok(());
                }
                Ok(Ok(_)) | Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => {}
                Ok(Err(e)) => anyhow::bail!("{e}"),
                Err(_) => anyhow::bail!("no answer within 240 s"),
            }
        }
    };
    match go.await {
        Ok(()) => eprintln!("   ready in {:.0}s", t0.elapsed().as_secs_f64()),
        Err(e) => eprintln!(
            "   warm-up failed after {:.0}s: {e:#}",
            t0.elapsed().as_secs_f64()
        ),
    }
}

/// Adds the task's hidden check and runs the project's tests with it.
async fn hidden_check(task: &Task, root: &Path) -> bool {
    let (src, dest) = check_target(task);
    let dest = root.join(dest);
    if let Some(d) = dest.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    if std::fs::copy(&src, &dest).is_err() {
        return false;
    }
    let out = tokio::process::Command::new("sh")
        .arg("-c")
        .arg(check_command(&task.project))
        .current_dir(root)
        .output()
        .await;
    match out {
        Ok(o) if o.status.success() => true,
        Ok(o) => {
            let err = format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            let tail: Vec<&str> = err.lines().rev().take(12).collect();
            eprintln!(
                "   check failed:\n     {}",
                tail.into_iter().rev().collect::<Vec<_>>().join("\n     ")
            );
            false
        }
        Err(_) => false,
    }
}
