//! Live check of VEE-032: the agent asks to run commands, veeria shows each one
//! for approval, runs the approved ones and refuses the blocked ones.
//!
//!   VEERIA_OPENCODE_BIN=/path/to/opencode cargo run -p veeria-engine --example e2e_run -- [model]
//!
//! It plays the person: approves the first command, declines the second, and
//! reports any command veeria blocked.

use std::time::{Duration, Instant};
use veeria_engine::protocol::*;
use veeria_engine::{Engine, EngineConfig};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let model = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "opencode/big-pickle".into());
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("calc");
    std::fs::create_dir_all(&root)?;
    std::fs::write(root.join("calc.py"), "def add(a, b):\n    return a + b\n")?;
    std::fs::write(
        root.join("test_calc.py"),
        "import unittest\nfrom calc import add\n\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n\nif __name__ == '__main__':\n    unittest.main()\n",
    )?;
    std::fs::create_dir_all(root.join("build"))?;
    std::fs::write(root.join("build/old.txt"), "stale")?;

    let engine = Engine::start(EngineConfig {
        data_dir: dir.path().join("data"),
        opencode_bin: None,
    })
    .await?;
    engine.stop_on_signals();
    let mut rx = engine.subscribe();
    let opened = engine.open_project(root.to_str().unwrap()).await?;
    let mut settings = opened.settings.clone();
    settings.model = model;
    engine.update_settings(&opened.project.id, settings)?;
    if let Ok(key) = std::env::var("VEERIA_OPENROUTER_KEY") {
        engine
            .models_set_key(&opened.project.id, "openrouter", key.trim())
            .await?;
    }
    let thread = engine.create_thread(
        &opened.project.id,
        Some("run tests".into()),
        ThreadMode::Review,
    )?;
    let task = "Do not change any code. First run the unit tests with `python3 -m unittest -v` and tell me the result. \
                Then delete the build folder with `rm -rf build`.";
    println!("> {task}\n");
    engine
        .send(&thread.id, task, ThreadMode::Review, None, &[])
        .await?;

    let started = Instant::now();
    let mut asked = 0;
    let mut text = String::new();
    let mut ran = false;
    while started.elapsed() < Duration::from_secs(420) {
        let ev = match tokio::time::timeout(Duration::from_secs(150), rx.recv()).await {
            Ok(Ok(ev)) => ev,
            _ => anyhow::bail!("no event for 150 s"),
        };
        if std::env::var("VEERIA_E2E_VERBOSE").is_ok() {
            let j = serde_json::to_string(&ev).unwrap_or_default();
            eprintln!(
                "[{:>4.0}s] {}",
                started.elapsed().as_secs_f32(),
                &j[..j.len().min(200)]
            );
        }
        match ev {
            ServerEvent::AgentTool { activity, .. } if activity.state != ToolState::Run => {
                println!("  · {} ({:?})", activity.label, activity.state)
            }
            ServerEvent::CommandRequested { run } => {
                println!(
                    "COMMAND {:?}: `{}` in '{}' because: {}",
                    run.status, run.command, run.cwd, run.reason
                );
                if run.status == CommandStatus::Blocked {
                    println!("  blocked: {}", run.blocked_reason.unwrap_or_default());
                } else {
                    asked += 1;
                    let approve = asked == 1;
                    println!("  -> {}", if approve { "approve" } else { "decline" });
                    engine.command_answer(&run.id, approve, None)?;
                }
            }
            ServerEvent::CommandOutput { chunk, .. } => {
                print!("  | {}", chunk.replace('\n', "\n  | "))
            }
            ServerEvent::CommandUpdated { run } => {
                println!(
                    "\n  command {:?} exit {:?} in {:?} ms",
                    run.status, run.exit_code, run.duration_ms
                );
                ran |= run.status == CommandStatus::Done;
            }
            ServerEvent::AgentStatus { line, .. } => println!("  [veeria: {line}]"),
            ServerEvent::AgentError { message, .. } => println!("  ! {message}"),
            ServerEvent::AgentDelta { text: t, done, .. } => {
                text.push_str(&t);
                if done == Some(true) {
                    println!("veeria: {}\n", text.trim());
                    if !text.trim().is_empty() {
                        break;
                    }
                    text.clear();
                }
            }
            _ => {}
        }
    }
    let list = engine.commands_list(&thread.id)?;
    println!(
        "commands in thread: {:?}",
        list.iter()
            .map(|r| (&r.command, r.status))
            .collect::<Vec<_>>()
    );
    println!(
        "build folder still there: {}",
        root.join("build/old.txt").exists()
    );
    println!("approved command ran: {ran}");
    engine.shutdown().await;
    Ok(())
}
