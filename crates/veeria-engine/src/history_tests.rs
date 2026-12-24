use std::sync::atomic::{AtomicU64, Ordering};

use super::*;

fn run(root: &Path, args: &[&str]) {
    let o = std_command("git")
        .args(args)
        .current_dir(root)
        .output()
        .unwrap();
    assert!(o.status.success(), "{args:?}: {o:?}");
}

fn commit(root: &Path, author: &str, message: &str, files: &[(&str, &str)]) {
    for (f, text) in files {
        let p = root.join(f);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
    run(root, &["add", "-A"]);
    let author = format!("--author={author}");
    // Each commit a minute after the last: git keeps whole seconds.
    static MINUTE: AtomicU64 = AtomicU64::new(0);
    let start = std::time::UNIX_EPOCH.elapsed().unwrap().as_secs() - 86_400;
    let date = start + MINUTE.fetch_add(1, Ordering::Relaxed) * 60;
    let date = format!("--date={date} +0000");
    run(root, &["commit", "-q", "-m", message, &author, &date]);
}

const ME: &str = "Ada <ada@x.dev>";
const DANA: &str = "Dana <dana@x.dev>";

fn repo() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    run(d.path(), &["init", "-q"]);
    run(d.path(), &["config", "user.name", "Ada"]);
    run(d.path(), &["config", "user.email", "ada@x.dev"]);
    run(d.path(), &["config", "commit.gpgsign", "false"]);
    d
}

fn names(k: &[Known]) -> Vec<&str> {
    let mut n: Vec<&str> = k.iter().map(|k| k.symbol.as_str()).collect();
    n.sort();
    n
}

#[test]
fn only_functions_from_your_own_commits_count() {
    let d = repo();
    let root = d.path();
    assert_eq!(head(root), None);
    let mine = "function one(a) {\n  return a + 1;\n}\n";
    commit(root, ME, "Add one", &[("src/a.js", mine)]);
    let first = head(root).unwrap();
    let dana = format!("{mine}\nfunction two(a) {{\n  return a + 2;\n}}\n");
    commit(root, DANA, "Add two", &[("src/a.js", &dana)]);
    let agent = format!("{dana}\nfunction three(a) {{\n  return a + 3;\n}}\n");
    commit(
        root,
        ME,
        "Add three\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
        &[("src/a.js", &agent)],
    );
    // The same name with another address, as a squash merge on the host leaves it.
    commit(
        root,
        "Ada <1+ada@users.noreply.github.com>",
        "Add four",
        &[("src/b.py", "def four(a):\n    return a + 4\n")],
    );

    let all = committed(root, None).unwrap();
    assert_eq!(names(&all), ["four", "one"]);
    assert!(all.iter().all(|k| k.how == How::Committed && k.at > 0));
    assert!(all
        .iter()
        .any(|k| k.text.as_deref() == Some(mine.trim_end())));
    assert_eq!(names(&committed(root, Some(&first)).unwrap()), ["four"]);

    // A project that is a folder inside the repository uses its own paths.
    let inside = committed(&root.join("src"), None).unwrap();
    assert!(inside.iter().all(|k| !k.file.contains('/')), "{inside:?}");
    assert_eq!(names(&inside), ["four", "one"]);
}

#[test]
fn the_last_version_you_committed_is_the_one_you_know() {
    let d = repo();
    let root = d.path();
    let v = |n: u32| format!("function f(a) {{\n  const b = a * {n};\n  return b;\n}}\n");
    commit(root, ME, "One", &[("a.js", &v(1))]);
    commit(root, ME, "Two", &[("a.js", &v(2))]);
    run(root, &["mv", "a.js", "moved.js"]);
    commit(root, ME, "Move", &[]);
    commit(root, DANA, "Three", &[("moved.js", &v(3))]);
    let all = committed(root, None).unwrap();
    // Moving a file is not a change to its functions.
    assert_eq!(all.len(), 1, "{all:?}");
    assert_eq!(all[0].file, "moved.js");
    assert_eq!(all[0].text.as_deref(), Some(v(2).trim_end()));

    let by = |than| changed_by(root, "moved.js", 1, 4, than);
    assert_eq!(by(0).as_deref(), Some("Three, by Dana"));
    assert_eq!(by(u64::MAX), None);
    std::fs::write(root.join("moved.js"), v(4)).unwrap();
    assert_eq!(by(0), None);
}

#[test]
fn the_commits_behind_a_function_skip_moves_and_reformatting() {
    let d = repo();
    let root = d.path();
    let one = "function one(a) {\n  return a + 1;\n}\n";
    commit(root, ME, "Add one", &[("app/a.js", one)]);
    let top = format!("// A line above.\n{one}");
    commit(root, ME, "Add a comment", &[("app/a.js", &top)]);
    let wide = top.replace("  return", "    return");
    commit(root, ME, "Reindent", &[("app/a.js", &wide)]);
    let two = wide.replace("a + 1", "a + 2");
    let message = "Count from two\n\nThe first slot\nis reserved.\n\nMore detail.\n\nSigned-off-by: Dana <dana@x.dev>";
    commit(root, DANA, message, &[("app/a.js", &two)]);

    // Paths are relative to the project, which may be a folder of the repository.
    let t = touches(&root.join("app"), "a.js", "one").unwrap();
    let titles: Vec<&str> = t.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(titles, ["Count from two", "Add one"]);
    assert_eq!(
        (t[0].who.as_str(), t[0].why.as_str()),
        ("Dana", "The first slot is reserved.")
    );
    assert_eq!(t[1].why, "");
    let now = "function one(a) {\n    return a + 2;\n}";
    assert_eq!(
        t[0].print.as_deref(),
        Some(fingerprint("a.js", now).as_str())
    );
    assert!(touches(&root.join("app"), "a.js", "two")
        .unwrap()
        .is_empty());
    assert!(touches(&root.join("app"), "gone.js", "one")
        .unwrap()
        .is_empty());
}

#[test]
fn trailers_are_not_a_reason() {
    assert_eq!(first_paragraph("Co-Authored-By: Ada <a@x.dev>\n"), "");
    assert_eq!(first_paragraph("Fixes: the crash\n"), "Fixes: the crash");
    assert_eq!(
        first_paragraph(&"é".repeat(400)).chars().count(),
        MAX_WHY + 1
    );
}
