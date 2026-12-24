//! End-to-end engine tests with a scripted agent. The agent talks to the bridge over
//! HTTP the way OpenCode's veeria tools do (POST /call, then GET /wait/:id), and the
//! person's side calls the same engine methods the UI invokes. No model and no
//! OpenCode are involved.

use super::tests::engine_without_agent;
use super::*;
use serde_json::json;

const SESSION: &str = "ses_scripted";

/// The agent's side of the bridge.
struct Agent {
    http: reqwest::Client,
    url: String,
    token: String,
}

impl Agent {
    fn new(e: &Engine) -> Agent {
        Agent {
            http: reqwest::Client::builder().no_proxy().build().unwrap(),
            url: e.0.bridge.url.clone(),
            token: e.0.bridge.token.clone(),
        }
    }

    /// Starts a tool call and returns its id. The answer comes from `answer`.
    async fn call(&self, tool: &str, args: Value) -> String {
        let r: Value = self
            .http
            .post(format!("{}/call", self.url))
            .header("x-veeria-token", &self.token)
            .json(&json!({"tool": tool, "sessionID": SESSION, "args": args}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        r["id"].as_str().unwrap().to_string()
    }

    /// Waits for the answer to a call, as the tool's long poll does.
    async fn answer(&self, id: &str) -> String {
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        while std::time::Instant::now() < deadline {
            let r: Value = self
                .http
                .get(format!("{}/wait/{id}", self.url))
                .header("x-veeria-token", &self.token)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if r["done"] == true {
                return r["output"].as_str().unwrap_or("").to_string();
            }
        }
        panic!("no answer to {id} within 60 s");
    }
}

/// The next event that `pick` accepts, within 30 s.
async fn next<T>(
    rx: &mut broadcast::Receiver<ServerEvent>,
    what: &str,
    mut pick: impl FnMut(ServerEvent) -> Option<T>,
) -> T {
    let found = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    if let Some(t) = pick(ev) {
                        return t;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(e) => panic!("event stream ended: {e}"),
            }
        }
    })
    .await;
    found.unwrap_or_else(|_| panic!("no {what} event within 30 s"))
}

/// A copy of the Taskly sample, opened in a fresh engine, with one thread bound to
/// the scripted agent's session. The agent waits for each review.
async fn taskly(d: &Path) -> (Engine, PathBuf, Thread) {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/sample/taskly");
    let root = d.join("taskly");
    for rel in ["package.json", "src/tasks.js", "src/users.js", "src/db.js"] {
        let to = root.join(rel);
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        // Plain newlines everywhere: a Windows checkout has CRLF, which splits hunks differently.
        let text = std::fs::read_to_string(src.join(rel)).unwrap();
        std::fs::write(&to, text.replace("\r\n", "\n")).unwrap();
    }
    let e = engine_without_agent(d).await;
    let pid = e
        .open_project(root.to_str().unwrap())
        .await
        .unwrap()
        .project
        .id;
    e.gate(&pid).unwrap().lk().settings.work_ahead = false;
    let t = e.create_thread(&pid, None, ThreadMode::Review).unwrap();
    e.0.st
        .lk()
        .session_thread
        .insert(SESSION.into(), t.id.clone());
    (e, std::fs::canonicalize(&root).unwrap(), t)
}

/// The agent plans two steps and the person approves. Returns the plan.
async fn approved_plan(
    e: &Engine,
    agent: &Agent,
    rx: &mut broadcast::Receiver<ServerEvent>,
) -> Plan {
    let call = agent
        .call(
            "veeria_plan",
            json!({
                "goal": "Cap list sizes and tidy user lookups",
                "entrySymbol": "listTasks",
                "steps": [
                    {"file": "src/tasks.js", "intent": "Cap the list size", "plannedSymbols": ["listTasks", "clampLimit"]},
                    {"file": "src/users.js", "intent": "Tidy user lookups"},
                ],
            }),
        )
        .await;
    let plan = next(rx, "plan.proposed", |ev| match ev {
        ServerEvent::PlanProposed { plan, .. } => Some(plan),
        _ => None,
    })
    .await;
    assert_eq!(plan.steps.len(), 2);
    e.plan_approve(&plan.id).unwrap();
    let told = agent.answer(&call).await;
    assert!(told.contains("approved the plan"), "{told}");
    assert!(told.contains(&plan.steps[0].id), "{told}");
    plan
}

/// A proposal for `step`, and the hunks the person sees.
async fn propose(
    agent: &Agent,
    rx: &mut broadcast::Receiver<ServerEvent>,
    step: &Step,
    content: &str,
    changes: Value,
) -> (String, Vec<Hunk>) {
    let call = agent
        .call(
            "veeria_propose",
            json!({"stepId": step.id, "file": step.file, "content": content, "changes": changes}),
        )
        .await;
    let hunks = next(rx, "step.proposed", |ev| match ev {
        ServerEvent::StepProposed { step: s, hunks, .. } if s.id == step.id => Some(hunks),
        _ => None,
    })
    .await;
    (call, hunks)
}

fn hunk<'a>(hunks: &'a [Hunk], symbol: &str) -> &'a Hunk {
    hunks
        .iter()
        .find(|h| h.symbol == symbol)
        .unwrap_or_else(|| panic!("no hunk for {symbol}: {hunks:#?}"))
}

fn tasks_after(original: &str) -> String {
    original
        .replace(
            "export function listTasks(userId, limit = 20) {",
            "function clampLimit(n) {\n  return Math.max(1, Math.min(100, n));\n}\n\n/** Newest first, at most `limit` (1 to 100). @param {string} userId */\nexport function listTasks(userId, limit = 20) {\n  limit = clampLimit(limit);",
        )
        .replace(
            "  if (!clean) throw new Error('A task needs a title');",
            "  if (!clean) throw new Error('A task needs a title');\n  if (clean.length > 200) throw new Error('A task title is at most 200 characters');",
        )
}

#[tokio::test]
async fn a_scripted_agent_is_reviewed_hunk_by_hunk_and_told_the_outcome() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let (s1, s2) = (plan.steps[0].clone(), plan.steps[1].clone());

    // The agent cannot skip ahead to step 2.
    let early = agent
        .call(
            "veeria_propose",
            json!({"stepId": s2.id, "file": s2.file, "content": "export {};\n"}),
        )
        .await;
    let told = agent.answer(&early).await;
    assert!(told.starts_with("veeria refused this call"), "{told}");

    let original = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    let after = tasks_after(&original);
    let (call, hunks) = propose(
        &agent,
        &mut rx,
        &s1,
        &after,
        json!([
            {"symbol": "createTask", "title": "Cap title length", "reason": "reject long titles", "tier": "risky", "tierReason": "changes validation"},
            {"symbol": "listTasks", "title": "Clamp the limit", "reason": "no huge pages", "tier": "routine", "tierReason": "bounds a number"},
            {"symbol": "clampLimit", "title": "Clamp helper", "reason": "shared bound", "tier": "routine", "tierReason": "pure function"},
        ]),
    )
    .await;
    let create = hunk(&hunks, "createTask").clone();
    let list = hunk(&hunks, "listTasks").clone();
    let clamp = hunk(&hunks, "clampLimit").clone();
    assert_eq!(create.tier, Tier::Risky);
    assert_eq!((list.tier, clamp.tier), (Tier::Routine, Tier::Routine));

    // Nothing is written while a decision is open.
    let err = e.step_apply(&s1.id).await.unwrap_err().to_string();
    assert!(err.contains("still need a decision"), "{err}");
    assert_eq!(
        std::fs::read_to_string(root.join("src/tasks.js")).unwrap(),
        original
    );

    // A risky change cannot be confirmed as a group; a routine one can.
    assert!(e
        .hunk_confirm_symbol(&s1.id, "createTask")
        .unwrap()
        .is_empty());
    assert_eq!(e.hunk_confirm_symbol(&s1.id, "listTasks").unwrap().len(), 1);
    // Raising a tier is the person's call, and it then needs its own decision.
    assert_eq!(e.hunk_raise(&clamp.id).unwrap().tier, Tier::Risky);
    assert!(e
        .hunk_confirm_symbol(&s1.id, "clampLimit")
        .unwrap()
        .is_empty());
    e.hunk_decide(&clamp.id, HunkDecision::Accepted, None, None)
        .unwrap();
    e.hunk_decide(
        &create.id,
        HunkDecision::Rejected,
        None,
        Some("keep long titles for now".into()),
    )
    .unwrap();

    e.step_apply(&s1.id).await.unwrap();
    let written = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    assert!(written.contains("limit = clampLimit(limit);"));
    assert!(written.contains("function clampLimit(n)"));
    assert!(!written.contains("at most 200 characters"));
    // The agent hears what was kept and what was rejected, with the reason.
    let report = agent.answer(&call).await;
    assert!(report.contains("REJECTED in createTask"), "{report}");
    assert!(report.contains("keep long titles for now"), "{report}");
    // A repeated apply (a double click) changes nothing.
    e.step_apply(&s1.id).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join("src/tasks.js")).unwrap(),
        written
    );

    // Step 2: the person edits the file while it is in review.
    let users = std::fs::read_to_string(root.join("src/users.js")).unwrap();
    let (call, hunks) = propose(
        &agent,
        &mut rx,
        &s2,
        &format!("{users}\nexport function countUsers() {{\n  return db.users.size;\n}}\n"),
        json!([]),
    )
    .await;
    for h in &hunks {
        e.hunk_decide(&h.id, HunkDecision::Accepted, None, None)
            .unwrap();
    }
    let mine = format!("{users}// mine\n");
    std::fs::write(root.join("src/users.js"), &mine).unwrap();
    let err = e.step_apply(&s2.id).await.unwrap_err().to_string();
    assert!(err.contains("changed on disk"), "{err}");
    assert_eq!(
        std::fs::read_to_string(root.join("src/users.js")).unwrap(),
        mine
    );
    let told = agent.answer(&call).await;
    assert!(told.contains("call veeria_propose again"), "{told}");

    // The thread's history holds the plan and the applied step.
    let feed = e.thread_load(&t.id).unwrap();
    let latest = feed.plan.expect("the plan is saved with the thread");
    assert_eq!(latest.steps[0].status, StepStatus::Applied);
    assert!(feed.items.iter().any(|i| matches!(
        i,
        FeedItem::Event { event: ServerEvent::StepApplied { step_id, .. }, .. } if step_id == &s1.id
    )));
    e.shutdown().await;
}

#[tokio::test]
async fn applied_steps_rewind_and_the_rewind_can_be_undone() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let read = |f: &str| std::fs::read_to_string(root.join(f)).unwrap();
    let tasks0 = read("src/tasks.js");
    let users0 = read("src/users.js");

    // Both steps are accepted and applied.
    let mut applied = vec![];
    for (step, content) in [
        (&plan.steps[0], tasks_after(&tasks0)),
        (
            &plan.steps[1],
            format!("{users0}\nexport const MAX_USERS = 1000;\n"),
        ),
    ] {
        let (call, hunks) = propose(&agent, &mut rx, step, &content, json!([])).await;
        for h in &hunks {
            e.hunk_decide(&h.id, HunkDecision::Accepted, None, None)
                .unwrap();
        }
        e.step_apply(&step.id).await.unwrap();
        agent.answer(&call).await;
        assert_eq!(read(&step.file), content);
        applied.push(content);
    }

    let list = e.checkpoints_list(&t.id).unwrap();
    let ids: Vec<_> = list.iter().map(|c| c.step_id.clone()).collect();
    assert_eq!(
        ids,
        vec![plan.steps[1].id.clone(), plan.steps[0].id.clone()]
    );
    assert!(list.iter().all(|c| !c.can_undo_rewind));

    // Rewinding to step 1 shows, then restores, both files as they were before it.
    let s1 = &plan.steps[0].id;
    let preview = e.checkpoint_preview(s1, false).await.unwrap();
    let mut files: Vec<_> = preview.files.iter().map(|f| f.path.clone()).collect();
    files.sort();
    assert_eq!(files, vec!["src/tasks.js", "src/users.js"]);
    assert_eq!(preview.steps.len(), 2);
    let mut restored = e.checkpoint_rewind(s1).await.unwrap();
    restored.sort();
    assert_eq!(restored, files);
    assert_eq!(
        (read("src/tasks.js"), read("src/users.js")),
        (tasks0.clone(), users0.clone())
    );
    assert!(e
        .checkpoints_list(&t.id)
        .unwrap()
        .iter()
        .any(|c| &c.step_id == s1 && c.can_undo_rewind));
    // A second rewind (a double click) changes nothing.
    assert!(e.checkpoint_rewind(s1).await.is_err());

    // The person edits one file after the rewind: undo asks before touching it.
    let mine = format!("{users0}// mine\n");
    std::fs::write(root.join("src/users.js"), &mine).unwrap();
    let err = e
        .checkpoint_undo_rewind(s1, &[], &[])
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("src/users.js"), "{err}");
    assert_eq!(read("src/tasks.js"), tasks0);
    // Keeping their edit undoes the rest.
    e.checkpoint_undo_rewind(s1, &["src/users.js".to_string()], &[])
        .await
        .unwrap();
    assert_eq!(read("src/tasks.js"), applied[0]);
    assert_eq!(read("src/users.js"), mine);
    e.shutdown().await;
}

/// Like `taskly`, with the agent allowed to draft ahead, a plan approved and its first
/// step in review. Returns the plan, the step's hunks and the new texts of both files.
struct AheadCase {
    e: Engine,
    root: PathBuf,
    thread: Thread,
    agent: Agent,
    rx: broadcast::Receiver<ServerEvent>,
    plan: Plan,
    hunks: Vec<Hunk>,
    texts: [String; 2],
}

async fn ahead_case(d: &Path) -> AheadCase {
    let (e, root, thread) = taskly(d).await;
    e.gate(&thread.project_id).unwrap().lk().settings.work_ahead = true;
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let read = |f: &str| std::fs::read_to_string(root.join(f)).unwrap();
    let texts = [
        tasks_after(&read("src/tasks.js")),
        format!("{}\nexport const MAX_USERS = 1000;\n", read("src/users.js")),
    ];
    let (call, hunks) = propose(&agent, &mut rx, &plan.steps[0], &texts[0], json!([])).await;
    // The agent isn't held up by the review: it is asked for the next step.
    let told = agent.answer(&call).await;
    assert!(told.contains("is with the person now"), "{told}");
    assert!(told.contains("as a draft"), "{told}");
    assert!(told.contains(&plan.steps[1].id), "{told}");
    AheadCase {
        e,
        root,
        thread,
        agent,
        rx,
        plan,
        hunks,
        texts,
    }
}

impl AheadCase {
    async fn draft_second(&self) -> String {
        let s = &self.plan.steps[1];
        let call = self
            .agent
            .call(
                "veeria_propose",
                json!({"stepId": s.id, "file": s.file, "content": self.texts[1], "changes": []}),
            )
            .await;
        for _ in 0..200 {
            if self.status_of(1) == StepStatus::Proposed {
                return call;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("step 2 was not drafted");
    }

    fn status_of(&self, i: usize) -> StepStatus {
        let g = self.e.gate(&self.thread.project_id).unwrap();
        let s = g.lk().step(&self.plan.steps[i].id).unwrap();
        s.status
    }

    fn thread_status(&self) -> ThreadStatus {
        self.e.0.st.lk().threads[&self.thread.id].thread.status
    }

    /// A change the rest of the step works without, and that rest.
    fn one_and_rest(&self) -> (Hunk, Vec<Hunk>) {
        let one = hunk(&self.hunks, "createTask").clone();
        let rest = self.hunks.iter().filter(|h| h.id != one.id);
        (one.clone(), rest.cloned().collect())
    }

    fn accept(&self, hunks: &[Hunk]) {
        for h in hunks {
            self.e
                .hunk_decide(&h.id, HunkDecision::Accepted, None, None)
                .unwrap();
        }
    }

    async fn second_shown(&mut self) -> Vec<Hunk> {
        let id = self.plan.steps[1].id.clone();
        next(&mut self.rx, "step.proposed", |ev| match ev {
            ServerEvent::StepProposed { step, hunks, .. } if step.id == id => Some(hunks),
            _ => None,
        })
        .await
    }
}

#[tokio::test]
async fn a_drafted_step_is_shown_once_the_one_before_it_is_applied() {
    let d = tempfile::tempdir().unwrap();
    let mut c = ahead_case(d.path()).await;
    assert_eq!(c.thread_status(), ThreadStatus::AwaitingYou);

    // A step under review can't be swapped out.
    let s1 = c.plan.steps[0].clone();
    let again = c
        .agent
        .call(
            "veeria_propose",
            json!({"stepId": s1.id, "file": s1.file, "content": c.texts[0], "changes": []}),
        )
        .await;
    let told = c.agent.answer(&again).await;
    assert!(told.contains("is with the person already"), "{told}");

    let call = c.draft_second().await;
    assert_eq!(c.status_of(0), StepStatus::Reviewing);
    let users = std::fs::read_to_string(c.root.join("src/users.js")).unwrap();
    assert!(!users.contains("MAX_USERS"));

    c.accept(&c.hunks);
    c.e.step_apply(&s1.id).await.unwrap();
    let hunks = c.second_shown().await;
    assert_eq!(c.status_of(1), StepStatus::Reviewing);
    c.accept(&hunks);
    c.e.step_apply(&c.plan.steps[1].id).await.unwrap();
    let users = std::fs::read_to_string(c.root.join("src/users.js")).unwrap();
    assert!(users.contains("MAX_USERS"));

    // One answer carries both outcomes and the last task.
    let told = c.agent.answer(&call).await;
    assert_eq!(told.matches("src/").count().min(2), 2, "{told}");
    assert!(told.contains("veeria_questions"), "{told}");
    assert!(!c.e.is_ahead(&c.thread.id));
    c.e.shutdown().await;
}

#[tokio::test]
async fn a_rejection_drops_the_drafts_written_on_top_of_it() {
    let d = tempfile::tempdir().unwrap();
    let mut c = ahead_case(d.path()).await;
    let call = c.draft_second().await;
    let (first, rest) = c.one_and_rest();
    c.e.hunk_decide(
        &first.id,
        HunkDecision::Rejected,
        None,
        Some("not like this".into()),
    )
    .unwrap();
    c.accept(&rest);
    c.e.step_apply(&c.plan.steps[0].id).await.unwrap();

    let told = c.agent.answer(&call).await;
    assert!(told.contains("not like this"), "{told}");
    assert!(told.contains("were dropped"), "{told}");
    let s2 = c.plan.steps[1].clone();
    assert!(told.contains(&s2.id), "{told}");
    assert_eq!(c.status_of(1), StepStatus::Planned);

    // Proposed again, it goes to the person directly.
    let text = c.texts[1].clone();
    let (_, hunks) = propose(&c.agent, &mut c.rx, &s2, &text, json!([])).await;
    assert!(!hunks.is_empty());
    c.e.shutdown().await;
}

#[tokio::test]
async fn a_draft_in_progress_when_an_edit_lands_is_not_shown() {
    let d = tempfile::tempdir().unwrap();
    let c = ahead_case(d.path()).await;
    // The person rejects something while the agent is still writing step 2.
    let (first, rest) = c.one_and_rest();
    c.e.hunk_decide(&first.id, HunkDecision::Rejected, None, None)
        .unwrap();
    c.accept(&rest);
    c.e.step_apply(&c.plan.steps[0].id).await.unwrap();
    assert_eq!(c.thread_status(), ThreadStatus::Working);

    let s2 = &c.plan.steps[1];
    let call = c
        .agent
        .call(
            "veeria_propose",
            json!({"stepId": s2.id, "file": s2.file, "content": c.texts[1], "changes": []}),
        )
        .await;
    let told = c.agent.answer(&call).await;
    assert!(told.contains("was not shown"), "{told}");
    assert!(told.contains("REJECTED"), "{told}");
    assert_eq!(c.status_of(1), StepStatus::Planned);
    c.e.shutdown().await;
}

#[tokio::test]
async fn cancelling_drops_the_drafts_and_frees_the_agent() {
    let d = tempfile::tempdir().unwrap();
    let c = ahead_case(d.path()).await;
    let call = c.draft_second().await;
    c.e.cancel(&c.thread.id).await.unwrap();
    let told = c.agent.answer(&call).await;
    assert!(told.contains("Cancelled by the person"), "{told}");
    assert_eq!(c.status_of(0), StepStatus::Reviewing);
    assert_eq!(c.status_of(1), StepStatus::Planned);
    c.e.shutdown().await;
}

#[tokio::test]
async fn a_draft_survives_the_agents_turn_ending() {
    let d = tempfile::tempdir().unwrap();
    let mut c = ahead_case(d.path()).await;
    // The agent stops instead of drafting: the thread still waits for the person.
    c.e.turn_idle(&c.thread.id);
    assert_eq!(c.thread_status(), ThreadStatus::AwaitingYou);
    // It comes back and drafts.
    c.draft_second().await;
    c.accept(&c.hunks);
    c.e.step_apply(&c.plan.steps[0].id).await.unwrap();
    assert!(!c.second_shown().await.is_empty());
    c.e.shutdown().await;
}

#[tokio::test]
async fn news_after_the_agents_turn_ended_starts_the_next_one() {
    let d = tempfile::tempdir().unwrap();
    let c = ahead_case(d.path()).await;
    c.e.turn_idle(&c.thread.id);
    c.accept(&c.hunks);
    c.e.step_apply(&c.plan.steps[0].id).await.unwrap();
    // No model can answer here, so the new turn fails and the news is kept for the
    // person's next message instead of getting lost.
    for _ in 0..500 {
        let note = c.e.0.st.lk().threads[&c.thread.id].note.clone();
        if let Some(n) = note.filter(|n| n.contains("Carry on with the plan")) {
            assert!(n.contains(&c.plan.steps[1].id), "{n}");
            c.e.shutdown().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the agent never heard that step 1 was applied");
}

#[tokio::test]
async fn changes_you_never_opened_are_offered_for_catching_up() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let pid = e.thread_project(&t.id).unwrap();
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let s1 = plan.steps[0].clone();
    let original = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    let (call, hunks) = propose(
        &agent,
        &mut rx,
        &s1,
        &tasks_after(&original),
        json!([{"symbol": "createTask", "tier": "risky"}, {"symbol": "listTasks", "tier": "routine"}, {"symbol": "clampLimit", "tier": "routine", "reason": "keeps lists small"}]),
    )
    .await;
    // One change is opened; the rest land with "accept all", which opens nothing.
    e.hunk_viewed(&hunk(&hunks, "listTasks").id).unwrap();
    for h in &hunks {
        if e.hunk_confirm_symbol(&s1.id, &h.symbol).unwrap().is_empty() {
            let _ = e.hunk_decide(&h.id, HunkDecision::Accepted, None, None);
        }
    }
    e.step_apply(&s1.id).await.unwrap();
    agent.answer(&call).await;

    let own = e.ownership_get(&pid).unwrap();
    let names: Vec<&str> = own.catch_up.iter().map(|i| i.symbol.as_str()).collect();
    assert_eq!(names, ["clampLimit"], "{:#?}", own.catch_up);
    assert_eq!(own.catch_up[0].why, "keeps lists small");
    assert_eq!(own.catch_up[0].plan_id.as_ref(), Some(&plan.id));

    e.learn_mark(&pid, "src/tasks.js", "clampLimit", LearnMark::Read)
        .unwrap();
    assert!(e.ownership_get(&pid).unwrap().catch_up.is_empty());
    assert!(e
        .learn_mark(&pid, "src/tasks.js", "gone", LearnMark::Read)
        .is_err());

    // Their own edit to it is not something to catch up on.
    let now = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    e.fs_write(
        &pid,
        "src/tasks.js",
        &now.replace("Math.min(100", "Math.min(50"),
    )
    .unwrap();
    let own = e.ownership_get(&pid).unwrap();
    assert!(own.catch_up.is_empty(), "{:#?}", own.catch_up);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_brief_is_written_once_from_the_code_and_its_callers() {
    use axum::{routing::post, Json, Router};
    let asked: Arc<Mutex<Vec<String>>> = Arc::default();
    let seen = asked.clone();
    let app = Router::new().route(
        "/chat/completions",
        post(move |Json(body): Json<Value>| {
            seen.lk().push(body["messages"].to_string());
            async {
                let brief = json!({"what": "Adds a task for a user.", "change": "", "watch": "An empty title throws.",
                    "question": "What does a title of spaces do?", "choices": ["Throws", "Saves it"], "answer": 0, "because": "It is trimmed first."});
                Json(json!({"choices": [{"message": {"role": "assistant", "content": brief.to_string()}, "finish_reason": "stop"}], "usage": {}}))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    // GMI's base URL is only overridden by this test.
    std::env::set_var("VEERIA_API_BASE_GMI", format!("http://{addr}"));

    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    std::fs::write(
        root.join("src/seed.js"),
        "import { createTask } from './tasks.js';\n\nexport function seed(user) {\n  createTask(user, 'Say hello');\n}\n",
    )
    .unwrap();
    let pid = e.thread_project(&t.id).unwrap();
    e.save_key("gmi", "k").unwrap();
    let settings = ProjectSettings {
        fast_model: "gmi/fake".into(),
        ..e.gate(&pid).unwrap().lk().settings.clone()
    };
    e.update_settings(&pid, settings).unwrap();

    let b = e
        .learn_brief(&pid, "src/tasks.js", "createTask")
        .await
        .unwrap();
    assert_eq!(b.what, "Adds a task for a user.");
    assert_eq!(b.callers, ["src/seed.js::seed"]);
    let c = b.check.as_ref().unwrap();
    assert_eq!(c.choices[c.answer as usize], "Throws");
    {
        let asked = asked.lk();
        assert!(asked[0].contains("A task needs a title"), "{}", asked[0]);
        assert!(asked[0].contains("CALLED BY seed"), "{}", asked[0]);
    }

    // The same code: no second model call. Changed code: a new brief, against the version
    // they last knew even when the change came from outside veeria.
    let again = e
        .learn_brief(&pid, "src/tasks.js", "createTask")
        .await
        .unwrap();
    assert_eq!((again, asked.lk().len()), (b, 1));
    let text = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    let since = || async {
        e.learn_since(&pid, "src/tasks.js", "createTask")
            .await
            .unwrap()
    };
    assert_eq!(since().await, None, "never known");
    e.learn_mark(&pid, "src/tasks.js", "createTask", LearnMark::Read)
        .unwrap();
    assert_eq!(since().await, None, "known as it is");
    std::fs::write(
        root.join("src/tasks.js"),
        text.replace("A task needs a title", "Give the task a title"),
    )
    .unwrap();
    let code = since().await.unwrap();
    assert!(code.known.contains("A task needs a title"), "{code:?}");
    assert!(code.now.contains("Give the task a title"), "{code:?}");
    e.learn_brief(&pid, "src/tasks.js", "createTask")
        .await
        .unwrap();
    let asked = asked.lk();
    assert_eq!(asked.len(), 2);
    assert!(asked[1].contains("LAST KNEW IT"), "{}", asked[1]);
    assert!(asked[1].contains("A task needs a title"), "{}", asked[1]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_that_stops_early_is_told_the_next_step() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let owed = e.owed_by(&t.id);
    assert_eq!(owed(), None, "no plan");
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let (s1, s2) = (plan.steps[0].clone(), plan.steps[1].clone());
    assert!(owed().unwrap().contains(&format!("step 1 ({})", s1.file)));
    let original = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    let (call, hunks) = propose(&agent, &mut rx, &s1, &tasks_after(&original), json!([])).await;
    assert_eq!(owed(), None, "the step is with the person");
    for h in &hunks {
        if e.hunk_confirm_symbol(&s1.id, &h.symbol).unwrap().is_empty() {
            let _ = e.hunk_decide(&h.id, HunkDecision::Accepted, None, None);
        }
    }
    e.step_apply(&s1.id).await.unwrap();
    agent.answer(&call).await;
    assert!(owed().unwrap().contains(&format!("step 2 ({})", s2.file)));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_hears_what_the_person_has_not_read() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let (s1, s2) = (plan.steps[0].clone(), plan.steps[1].clone());
    let original = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    let (call, hunks) = propose(
        &agent,
        &mut rx,
        &s1,
        &tasks_after(&original),
        json!([{"symbol": "createTask", "tier": "risky"}, {"symbol": "listTasks", "tier": "routine"}, {"symbol": "clampLimit", "tier": "routine", "reason": "keeps lists small"}]),
    )
    .await;
    e.hunk_viewed(&hunk(&hunks, "listTasks").id).unwrap();
    for h in &hunks {
        if e.hunk_confirm_symbol(&s1.id, &h.symbol).unwrap().is_empty() {
            let _ = e.hunk_decide(&h.id, HunkDecision::Accepted, None, None);
        }
    }
    e.step_apply(&s1.id).await.unwrap();
    agent.answer(&call).await;

    let plan = e
        .gate_for_plan(&plan.id)
        .unwrap()
        .1
        .lk()
        .thread_plan(&t.id)
        .unwrap()
        .clone();
    let ask = e.learn_after(&plan);
    assert!(
        ask.contains("- clampLimit in src/tasks.js, lines "),
        "{ask}"
    );
    assert!(!ask.contains("listTasks"), "{ask}");
    assert!(e.learn_before(&plan).contains("- clampLimit in"));

    // A plan that stays out of that file says nothing about it.
    let mut elsewhere = plan.clone();
    elsewhere.steps = vec![s2];
    assert_eq!(e.learn_before(&elsewhere), "");

    // Once it is read, one question is enough.
    let pid = e.thread_project(&t.id).unwrap();
    e.learn_mark(&pid, "src/tasks.js", "clampLimit", LearnMark::Read)
        .unwrap();
    assert!(e.learn_after(&plan).contains("one comprehension question"));
    assert_eq!(e.learn_before(&plan), "");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_you_committed_yourself_counts_as_known() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let pid = e.thread_project(&t.id).unwrap();
    let git = |args: &[&str]| {
        let o = std::process::Command::new("git")
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(&root)
            .output()
            .unwrap();
        assert!(o.status.success(), "{args:?}: {o:?}");
    };
    git(&["config", "user.name", "Ada"]);
    git(&["config", "user.email", "ada@x.dev"]);
    let commit = |author: &str, from: &str, to: &str| {
        let p = root.join("src/tasks.js");
        let text = std::fs::read_to_string(&p).unwrap();
        assert!(text.contains(from));
        std::fs::write(&p, text.replace(from, to)).unwrap();
        git(&["commit", "-qam", "Reword the error", "--author", author]);
    };
    git(&["add", "-A"]);
    git(&[
        "commit",
        "-qm",
        "Start",
        "--allow-empty",
        "--author",
        "Dana <dana@x.dev>",
    ]);
    commit("Ada <ada@x.dev>", "A task needs a title", "Give it a title");
    assert_eq!(e.learn_history(&pid).await.unwrap(), 1);
    assert_eq!(
        e.learn_history(&pid).await.unwrap(),
        0,
        "HEAD has not moved"
    );
    assert!(e.ownership_get(&pid).unwrap().catch_up.is_empty());

    // A teammate changes it later: the list says so, and names the commit.
    // Commit times have whole seconds.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    commit("Dana <dana@x.dev>", "Give it a title", "Title missing");
    assert_eq!(e.learn_history(&pid).await.unwrap(), 0);
    let own = e.ownership_get(&pid).unwrap();
    assert_eq!(own.catch_up.len(), 1, "{:#?}", own.catch_up);
    assert_eq!(own.catch_up[0].reason, CatchUpReason::Outside);
    let code = e
        .learn_since(&pid, "src/tasks.js", "createTask")
        .await
        .unwrap()
        .unwrap();
    assert!(code.known.contains("Give it a title"), "{code:?}");
    assert_eq!(code.commit, "Reword the error, by Dana");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_function_tells_which_steps_and_commits_made_it() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let pid = e.thread_project(&t.id).unwrap();
    let git = |args: &[&str]| {
        let o = std::process::Command::new("git")
            .args(["-c", "commit.gpgsign=false"])
            .args(["-c", "user.name=Ada", "-c", "user.email=ada@x.dev"])
            .args(args)
            .current_dir(&root)
            .output()
            .unwrap();
        assert!(o.status.success(), "{args:?}: {o:?}");
    };
    git(&["add", "-A"]);
    git(&["commit", "-qm", "Start", "--allow-empty"]);
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let s1 = plan.steps[0].clone();
    let original = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
    let (call, hunks) = propose(
        &agent,
        &mut rx,
        &s1,
        &tasks_after(&original),
        json!([{"symbol": "createTask", "tier": "risky"}, {"symbol": "listTasks", "tier": "routine"}, {"symbol": "clampLimit", "tier": "routine", "reason": "keeps lists small"}]),
    )
    .await;
    for h in &hunks {
        if e.hunk_confirm_symbol(&s1.id, &h.symbol).unwrap().is_empty() {
            let _ = e.hunk_decide(&h.id, HunkDecision::Accepted, None, None);
        }
    }
    e.step_apply(&s1.id).await.unwrap();
    agent.answer(&call).await;

    let story = |symbol: &'static str| {
        let (e, pid, root) = (e.clone(), pid.clone(), root.clone());
        async move {
            let text = std::fs::read_to_string(root.join("src/tasks.js")).unwrap();
            let line = text
                .lines()
                .position(|l| l.contains(&format!("function {symbol}(")))
                .unwrap() as u32
                + 1;
            let s = e.learn_story(&pid, "src/tasks.js", line).await.unwrap();
            assert_eq!((s.symbol.as_str(), s.more), (symbol, false));
            s.changes
        }
    };
    let new = story("clampLimit").await;
    assert_eq!(new.len(), 1, "{new:#?}");
    assert_eq!(new[0].title, s1.intent);
    assert!(new[0].why.contains("keeps lists small"), "{new:#?}");
    assert_eq!(new[0].task.as_ref(), Some(&plan.goal));
    assert_eq!(new[0].thread_id.as_ref(), Some(&t.id));
    assert_eq!(new[0].commit, "");

    // Committing the step adds the commit to it, not a second entry.
    git(&["commit", "-qam", "Limit lists"]);
    let new = story("clampLimit").await;
    assert_eq!(new.len(), 1, "{new:#?}");
    assert_eq!(
        (new[0].title.as_str(), new[0].who.as_str()),
        (s1.intent.as_str(), "Ada")
    );
    assert!(!new[0].commit.is_empty());
    let old = story("createTask").await;
    assert_eq!(old.len(), 2, "{old:#?}");
    assert_eq!(
        (old[1].title.as_str(), old[1].task.is_none()),
        ("Start", true)
    );

    assert!(e.learn_story(&pid, "src/tasks.js", 100_000).await.is_err());
}

#[tokio::test]
async fn autopilot_applies_routine_changes_and_lists_them_for_later() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, t) = taskly(d.path()).await;
    let pid = t.project_id.clone();
    e.gate(&pid).unwrap().lk().settings.folder_trust = vec![FolderTrust {
        path: "src".into(),
        level: TrustLevel::Autopilot,
    }];
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let read = |f: &str| std::fs::read_to_string(root.join(f)).unwrap();

    // A step with one risky change waits; its routine ones are already accepted.
    let tasks = tasks_after(&read("src/tasks.js"));
    let (call, hunks) = propose(
        &agent,
        &mut rx,
        &plan.steps[0],
        &tasks,
        json!([
            {"symbol": "createTask", "title": "Cap title length", "reason": "reject long titles", "tier": "risky", "tierReason": "changes validation"},
            {"symbol": "listTasks", "title": "Clamp the limit", "reason": "no huge pages", "tier": "routine", "tierReason": "bounds a number"},
            {"symbol": "clampLimit", "title": "Clamp helper", "reason": "shared bound", "tier": "routine", "tierReason": "pure function"},
        ]),
    )
    .await;
    let create = hunk(&hunks, "createTask");
    assert_eq!(create.decision, HunkDecision::Pending);
    let list = hunk(&hunks, "listTasks");
    assert_eq!(
        (list.decision, list.auto),
        (HunkDecision::Accepted, Some(true))
    );
    e.hunk_decide(&create.id, HunkDecision::Accepted, None, None)
        .unwrap();
    e.step_apply(&plan.steps[0].id).await.unwrap();
    assert!(agent.answer(&call).await.contains("without review 2"));

    // Only routine changes: applied without the person.
    let users = format!(
        "{}\nexport function firstOf(list) {{\n  if (!list) return null;\n  const [first] = list;\n  return first;\n}}\n",
        read("src/users.js")
    );
    let (call, _) = propose(
        &agent,
        &mut rx,
        &plan.steps[1],
        &users,
        json!([{"symbol": "firstOf", "title": "First of a list", "reason": "shared helper", "tier": "routine", "tierReason": "pure function"}]),
    )
    .await;
    let told = agent.answer(&call).await;
    assert!(told.contains("All steps are applied"), "{told}");
    assert!(read("src/users.js").contains("firstOf"));

    // What nobody read is on the list to catch up on; the risky one was reviewed.
    let own = e.ownership_get(&pid).unwrap();
    let later: Vec<&str> = own.catch_up.iter().map(|i| i.symbol.as_str()).collect();
    assert!(later.contains(&"firstOf"), "{later:?}");
    assert!(later.contains(&"listTasks"), "{later:?}");
    assert!(!later.contains(&"createTask"), "{later:?}");
    e.shutdown().await;
}

#[tokio::test]
async fn the_agent_can_ask_who_calls_a_function() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, _) = taskly(d.path()).await;
    let agent = Agent::new(&e);
    std::fs::write(
        root.join("src/report.js"),
        "import { listTasks } from './tasks.js';\nexport function weekly(user) {\n  return listTasks(user, 5);\n}\n",
    )
    .unwrap();
    let call = agent
        .call("veeria_map", json!({"target": "listTasks"}))
        .await;
    let told = agent.answer(&call).await;
    assert!(told.contains("src/tasks.js::listTasks"), "{told}");
    assert!(told.contains("src/report.js::weekly:2"), "{told}");
    e.shutdown().await;
}

#[tokio::test]
async fn sloppy_edits_are_understood_or_explained() {
    let d = tempfile::tempdir().unwrap();
    let (e, root, _) = taskly(d.path()).await;
    let agent = Agent::new(&e);
    let mut rx = e.subscribe();
    let plan = approved_plan(&e, &agent, &mut rx).await;
    let s1 = &plan.steps[0];
    let miss = json!({"stepId": s1.id, "file": s1.file, "edits": [{"oldString": "no such line here", "newString": "x"}]});
    let first = agent.call("veeria_propose", miss.clone()).await;
    let told = agent.answer(&first).await;
    assert!(
        told.contains("was not found") && !told.contains("content instead"),
        "{told}"
    );
    let second = agent.call("veeria_propose", miss).await;
    let told = agent.answer(&second).await;
    assert!(
        told.contains("send the whole new file in content"),
        "{told}"
    );

    // Edits as quoted JSON, other argument names, indentation lost.
    let edits = json!([{"old_string": "if (!clean) throw new Error('A task needs a title');", "new_string": "if (!clean) throw new Error('Give the task a title');"}]);
    agent
        .call(
            "veeria_propose",
            json!({"step_id": s1.id, "file": s1.file, "edits": edits.to_string(), "changes": {"symbol": "createTask", "title": "Clearer message", "reason": "says what to do", "tier": "routine", "tierReason": "text only"}}),
        )
        .await;
    let hunks = next(&mut rx, "step.proposed", |ev| match ev {
        ServerEvent::StepProposed { hunks, .. } => Some(hunks),
        _ => None,
    })
    .await;
    assert_eq!(hunks.len(), 1);
    assert_eq!(hunks[0].title, "Clearer message");
    assert!(std::fs::read_to_string(root.join(&s1.file))
        .unwrap()
        .contains("needs a title"));
    e.shutdown().await;
}
