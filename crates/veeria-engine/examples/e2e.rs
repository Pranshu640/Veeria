//! Live end-to-end run: drives a real OpenCode server with a free model through
//! veeria's whole loop (plan, one-file steps, review, apply, checks, questions).
//!
//!   VEERIA_OPENCODE_BIN=/path/to/opencode cargo run -p veeria-engine --example e2e -- [model] [--reject-one] [--coach]
//!
//! It plays the person: approves the plan, accepts routine functions with one
//! confirm, accepts risky hunks one by one (or rejects the first with
//! --reject-one), applies each step and answers the questions.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};
use veeria_engine::protocol::*;
use veeria_engine::{Engine, EngineConfig};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if std::env::var("RUST_LOG").is_ok() {
        tracing_subscriber::fmt()
            .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
            .with_writer(std::io::stderr)
            .init();
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let model = args
        .iter()
        .find(|a| !a.starts_with("--"))
        .cloned()
        .unwrap_or_else(|| "opencode/big-pickle".into());
    let reject_one = args.iter().any(|a| a == "--reject-one");
    let coach = args.iter().any(|a| a == "--coach");

    let mut dir = tempfile::tempdir()?;
    dir.disable_cleanup(std::env::var_os("VEERIA_KEEP_OPENCODE_RUNTIME").is_some());
    let root = dir.path().join("shop");
    std::fs::create_dir_all(root.join("app"))?;
    std::fs::write(
        root.join("app/cart.py"),
        "from app.pricing import unit_price\n\n\ndef cart_total(items):\n    total = 0\n    for item in items:\n        total += unit_price(item[\"sku\"]) * item[\"qty\"]\n    return total\n",
    )?;
    std::fs::write(root.join("app/pricing.py"), "PRICES = {\"apple\": 0.5, \"pear\": 0.75}\n\n\ndef unit_price(sku):\n    return PRICES[sku]\n")?;
    std::fs::write(root.join("app/__init__.py"), "")?;

    let engine = Engine::start(EngineConfig {
        data_dir: dir.path().join("data"),
        opencode_bin: None,
    })
    .await?;
    let mut rx = engine.subscribe();
    let opened = engine.open_project(root.to_str().unwrap()).await?;
    println!(
        "opened {} ({:?}), git init: {}",
        opened.project.name, opened.project.languages, opened.git_initialised
    );
    for l in engine.log_recent(None) {
        println!(
            "  [output {:?}/{:?}] {}",
            l.source,
            l.level,
            &l.text[..l.text.len().min(140)]
        );
    }
    let mut settings = opened.settings.clone();
    settings.model = model.clone();
    settings.check_command = Some("python3 -c 'from app.cart import cart_total; print(cart_total([{\"sku\": \"apple\", \"qty\": 2}]))'".into());
    engine.update_settings(&opened.project.id, settings)?;
    // Optional free OpenRouter key for the fallback chain (read from the environment, never logged).
    if let Ok(key) = std::env::var("VEERIA_OPENROUTER_KEY") {
        engine
            .models_set_key(&opened.project.id, "openrouter", key.trim())
            .await?;
        println!("openrouter key set");
    }

    let thread = engine.create_thread(
        &opened.project.id,
        Some("discount codes".into()),
        if coach {
            ThreadMode::Coach
        } else {
            ThreadMode::Review
        },
    )?;
    let task = "Add discount codes: a new function apply_discount(total, code) in a new file app/discounts.py \
                (codes: SAVE10 = 10% off, HALF = 50% off; unknown codes raise ValueError), and make cart_total in app/cart.py \
                accept an optional code argument and apply it.";
    println!("\n> {task}\n");
    engine
        .send(&thread.id, task, thread.mode, None, &[])
        .await?;

    let started = Instant::now();
    let mut rejected = false;
    let mut plan_done = false;
    let mut text = String::new();
    loop {
        if started.elapsed() > Duration::from_secs(600) {
            anyhow::bail!("timed out");
        }
        let ev = match tokio::time::timeout(Duration::from_secs(150), rx.recv()).await {
            Ok(Ok(ev)) => ev,
            Ok(Err(e)) => anyhow::bail!("event stream: {e}"),
            Err(_) => {
                let msgs = engine.debug_thread(&thread.id).await?;
                std::fs::write(
                    "/tmp/veeria-e2e-session.json",
                    serde_json::to_string_pretty(&msgs)?,
                )?;
                anyhow::bail!("no event for 240 s (session dumped to /tmp/veeria-e2e-session.json)")
            }
        };
        if std::env::var("VEERIA_E2E_VERBOSE").is_ok() {
            let j = serde_json::to_string(&ev).unwrap_or_default();
            eprintln!(
                "[{:>4.0}s] {}",
                started.elapsed().as_secs_f32(),
                &j[..j.len().min(160)]
            );
        }
        match ev {
            ServerEvent::AgentDelta { text: t, done, .. } => {
                text.push_str(&t);
                if done == Some(true) {
                    if !text.trim().is_empty() {
                        println!("veeria: {}\n", text.trim());
                    }
                    text.clear();
                    if plan_done {
                        break;
                    }
                }
            }
            ServerEvent::AgentTool { activity, .. } if activity.state != ToolState::Run => {
                println!("  · {} ({:?})", activity.label, activity.state)
            }
            ServerEvent::AgentStatus { line, .. } => println!("  [veeria: {line}]"),
            ServerEvent::AgentError { message, .. } => println!("  ! agent error: {message}"),
            ServerEvent::ProviderLimited { provider, .. } => {
                println!("  ! {provider} limited, falling back")
            }
            ServerEvent::ClarifyAsked {
                thread_id,
                questions,
            } => {
                println!(
                    "CLARIFY: {:?}",
                    questions.iter().map(|q| &q.question).collect::<Vec<_>>()
                );
                let answers: BTreeMap<_, _> = questions
                    .iter()
                    .map(|q| {
                        (
                            q.id.clone(),
                            q.suggestions.first().cloned().unwrap_or_default(),
                        )
                    })
                    .collect();
                engine.clarify_answer(&thread_id, answers)?;
            }
            ServerEvent::PlanProposed { plan, graph } => {
                println!("PLAN: {} (entry {})", plan.goal, plan.entry_symbol);
                for s in &plan.steps {
                    println!("  {}. {} [{:?}] {}", s.order, s.file, s.tier, s.intent);
                }
                println!(
                    "  flow: {} nodes, {} edges, root {}",
                    graph.nodes.len(),
                    graph.edges.len(),
                    graph.root_id
                );
                if plan.status == PlanStatus::Draft {
                    engine.plan_approve(&plan.id)?;
                    println!("  -> approved");
                }
            }
            ServerEvent::StepProposed {
                step, hunks, graph, ..
            } => {
                println!(
                    "STEP {} {} ({:?}): {} hunk(s)",
                    step.order,
                    step.file,
                    step.tier,
                    hunks.len()
                );
                for h in &hunks {
                    println!(
                        "  - [{:?}] {} :: {} | {}",
                        h.tier, h.symbol, h.title, h.tier_reason
                    );
                }
                println!(
                    "  flow: {:?}",
                    graph
                        .nodes
                        .iter()
                        .map(|n| format!("{}={:?}", n.name, n.status))
                        .collect::<Vec<_>>()
                );
                println!(
                    "  edges: {:?}",
                    graph
                        .edges
                        .iter()
                        .map(|e| format!(
                            "{}->{} {:?}",
                            e.from.rsplit("::").next().unwrap(),
                            e.to.rsplit("::").next().unwrap(),
                            e.status
                        ))
                        .collect::<Vec<_>>()
                );
                let mut symbols: Vec<String> = hunks
                    .iter()
                    .filter(|h| h.tier == Tier::Routine)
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
                    if reject_one && !rejected {
                        rejected = true;
                        engine.hunk_decide(
                            &h.id,
                            HunkDecision::Rejected,
                            None,
                            Some("keep error messages short, no f-strings with user input".into()),
                        )?;
                        println!("  -> rejected {}", h.title);
                    } else {
                        engine.hunk_decide(&h.id, HunkDecision::Accepted, None, None)?;
                    }
                }
                engine.step_apply(&step.id).await?;
                println!("  -> applied");
            }
            ServerEvent::CoachHints { step_id, hints, .. } => {
                println!(
                    "COACH hints for {step_id}: {:?}",
                    hints.iter().map(|h| &h.text).collect::<Vec<_>>()
                );
                // Simulate a person who types exactly the ghost code (worst-case honest learner).
                engine.coach_handoff(&step_id)?;
            }
            ServerEvent::StepApplied { step_id, .. } => println!("APPLIED {step_id}"),
            ServerEvent::CheckResult { result } => println!(
                "CHECK {} passed={} {}",
                result.name,
                result.passed,
                result
                    .detail
                    .unwrap_or_default()
                    .lines()
                    .last()
                    .unwrap_or("")
            ),
            ServerEvent::PlanUpdated { plan } if plan.status == PlanStatus::Done => {
                plan_done = true;
            }
            ServerEvent::QuestionsAsked { set } => {
                println!("QUESTIONS (required={}):", set.required);
                let mut answers = BTreeMap::new();
                for q in &set.questions {
                    println!("  ? {}", q.question);
                    answers.insert(q.id.clone(), "It raises ValueError for unknown codes, and SAVE10 multiplies the total by 0.9.".to_string());
                }
                let fb = engine.questions_answer(&set.id, answers).await?;
                for f in fb {
                    println!("  graded: {:?} {}", f.correct, f.feedback);
                }
            }
            ServerEvent::UsageUpdated { usage } => println!(
                "  (usage {}/{} today: {}, {:?})",
                usage.provider, usage.model, usage.requests_today, usage.privacy
            ),
            _ => {}
        }
    }
    println!("\n--- final files ---");
    for f in ["app/discounts.py", "app/cart.py"] {
        println!(
            "## {f}\n{}",
            std::fs::read_to_string(root.join(f)).unwrap_or_else(|_| "(missing)".into())
        );
    }
    let out = std::process::Command::new("git")
        .args(["for-each-ref", "refs/veeria"])
        .current_dir(&root)
        .output()?;
    println!("checkpoints:\n{}", String::from_utf8_lossy(&out.stdout));
    println!("took {:.0} s", started.elapsed().as_secs_f32());

    // veeria owns the history: OpenCode's run dirs are gone after the engine stops,
    // and a fresh engine on the same data dir can redraw the thread.
    let data = dir.path().join("data");
    drop(rx);
    engine.shutdown().await;
    drop(engine);
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let leftovers: Vec<_> = std::fs::read_dir(data.join("runtime"))
        .map(|r| r.flatten().map(|e| e.file_name()).collect())
        .unwrap_or_default();
    println!("opencode run dirs left after stop: {leftovers:?}");
    let engine2 = Engine::start(EngineConfig {
        data_dir: data,
        opencode_bin: None,
    })
    .await?;
    let recent = engine2.projects_recent()?;
    println!(
        "recent projects: {:?}",
        recent.iter().map(|p| &p.name).collect::<Vec<_>>()
    );
    let threads = engine2.threads_list(&opened.project.id)?;
    println!(
        "threads: {:?}",
        threads
            .iter()
            .map(|t| (&t.thread.title, t.thread.status))
            .collect::<Vec<_>>()
    );
    let feed = engine2.thread_load(&thread.id)?;
    let msgs = feed
        .items
        .iter()
        .filter(|i| matches!(i, FeedItem::Message { .. }))
        .count();
    println!(
        "reloaded feed: {} items ({msgs} messages), plan: {:?}",
        feed.items.len(),
        feed.plan.as_ref().map(|p| (p.status, p.steps.len()))
    );
    let hits = {
        engine2.open_project(root.to_str().unwrap()).await?;
        engine2.search_text(&opened.project.id, "apply_discount", false, false, None)?
    };
    println!("search apply_discount: {} hits", hits.hits.len());

    // Walkthrough of the finished feature, with veeria's notes.
    let mut rx2 = engine2.subscribe();
    let wt = engine2.walkthrough_create(&opened.project.id, "cart_total", None)?;
    println!(
        "walkthrough \"{}\": {:?}",
        wt.title,
        wt.stops
            .iter()
            .map(|s| (&s.name, s.depth))
            .collect::<Vec<_>>()
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(180);
    while std::time::Instant::now() < deadline {
        if let Ok(Ok(ServerEvent::WalkthroughUpdated { walkthrough })) =
            tokio::time::timeout(Duration::from_secs(5), rx2.recv()).await
        {
            if walkthrough.notes_ready {
                for s in &walkthrough.stops {
                    println!("  stop {}: {}", s.name, s.note);
                }
                break;
            }
        }
    }
    println!(
        "saved walkthroughs: {}",
        engine2.walkthrough_list(&opened.project.id)?.len()
    );
    // End-of-tour questions and what Learn scores from this run.
    match engine2.walkthrough_quiz(&wt.id, &thread.id).await {
        Ok(set) => {
            for q in &set.questions {
                println!(
                    "  quiz: {} ({:?} {:?})",
                    q.question,
                    q.file,
                    q.range.as_ref().map(|r| (r.start, r.end))
                );
            }
        }
        Err(e) => println!("  quiz failed: {e:#}"),
    }
    let own = engine2.ownership_get(&opened.project.id)?;
    println!(
        "ownership: project {} over {} files; {:?}",
        own.score,
        own.code_files,
        own.files
            .iter()
            .map(|f| (&f.file, f.score, f.level))
            .collect::<Vec<_>>()
    );
    let map = engine2.module_graph(&opened.project.id, None)?;
    println!(
        "code map: {} files, edges {:?}",
        map.modules.len(),
        map.edges
            .iter()
            .map(|e| (&e.from, &e.to, e.calls))
            .collect::<Vec<_>>()
    );

    // History: list checkpoints, preview a rewind to the first step, rewind, undo.
    let cps = engine2.checkpoints_list(&thread.id)?;
    println!(
        "checkpoints: {:?}",
        cps.iter()
            .map(|c| (c.order, &c.file, c.status))
            .collect::<Vec<_>>()
    );
    if let Some(first) = cps.iter().min_by_key(|c| c.order) {
        let before_files: Vec<(String, Option<String>)> = ["app/discounts.py", "app/cart.py"]
            .iter()
            .map(|f| (f.to_string(), std::fs::read_to_string(root.join(f)).ok()))
            .collect();
        let pv = engine2.checkpoint_preview(&first.step_id, false).await?;
        println!(
            "rewind preview: {:?}",
            pv.files
                .iter()
                .map(|f| (&f.path, f.current.is_some(), f.restored.is_some()))
                .collect::<Vec<_>>()
        );
        let restored = engine2.checkpoint_rewind(&first.step_id).await?;
        println!(
            "rewound: {restored:?}; discounts.py exists: {}",
            root.join("app/discounts.py").exists()
        );
        assert!(engine2
            .checkpoints_list(&thread.id)?
            .iter()
            .any(|c| c.can_undo_rewind));
        let back = engine2
            .checkpoint_undo_rewind(&first.step_id, &[], &[])
            .await?;
        let same = before_files
            .iter()
            .all(|(f, t)| std::fs::read_to_string(root.join(f)).ok() == *t);
        println!("undo rewind: {back:?}; files identical to before the rewind: {same}");
    }
    engine2.shutdown().await;
    Ok(())
}
