//! Child processes. veeria is a windowed app on Windows (no console of its own), so every
//! console program it starts (git, a shell, tsc, a language server, OpenCode, an agent CLI)
//! would open a console window of its own. These builders start them without one; on other
//! platforms they are plain `Command::new`.

use std::ffi::OsStr;

/// CREATE_NO_WINDOW: the child gets a console without a window, and its own children share it.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `std::process::Command::new(program)`, without a console window on Windows.
pub fn std_command(program: impl AsRef<OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

/// `tokio::process::Command::new(program)`, without a console window on Windows.
pub fn command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut c = tokio::process::Command::new(program);
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

/// `script` run by the platform shell: `sh -c` on unix, `cmd /d /s /c` on Windows.
///
/// On Windows the script goes to cmd.exe as typed. Rust's argument quoting writes `"` as
/// `\"`, which cmd does not understand, so `echo "a b"` would arrive as `echo \"a b\"`.
/// With `/s`, cmd strips the outer pair of quotes and runs the rest unchanged (the same
/// command line Node's `child_process` builds).
pub fn shell(script: &str) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut c = command("cmd");
        c.raw_arg(format!("/d /s /c \"{script}\""));
        c
    }
    #[cfg(not(windows))]
    {
        let mut c = command("sh");
        c.arg("-c").arg(script);
        c
    }
}

/// Stops the process `pid` and every process it started (`taskkill /T /F`). Windows has no
/// process groups to signal, and killing only the shell leaves a dev server it started running.
#[cfg(windows)]
pub async fn kill_tree(pid: u32) {
    use std::process::Stdio;
    let _ = command("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn builders_run_the_program() {
        let git = super::command("git")
            .arg("--version")
            .output()
            .await
            .unwrap();
        assert!(git.status.success());
        let git = super::std_command("git").arg("--version").output().unwrap();
        assert!(git.status.success());
    }

    #[tokio::test]
    async fn the_shell_gets_the_script_as_typed() {
        let out = super::shell(r#"echo "a  b" 'c'"#).output().await.unwrap();
        assert!(out.status.success());
        let text = String::from_utf8_lossy(&out.stdout);
        if cfg!(windows) {
            // cmd's echo prints its quotes; Rust's own quoting would have added backslashes.
            assert_eq!(text.trim(), r#""a  b" 'c'"#);
        } else {
            assert_eq!(text.trim(), "a  b c");
        }
    }

    /// A command that started a background child: stopping it stops the child too.
    #[cfg(windows)]
    #[tokio::test]
    async fn kill_tree_stops_what_the_shell_started() {
        let d = tempfile::tempdir().unwrap();
        let marker = d.path().join("late.txt");
        let script = format!(
            "start /b cmd /c \"ping -n 4 127.0.0.1 >nul & echo late> {}\" & ping -n 30 127.0.0.1 >nul",
            marker.display()
        );
        let mut child = super::shell(&script).spawn().unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        super::kill_tree(child.id().unwrap()).await;
        let _ = child.wait().await;
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        assert!(!marker.exists(), "the background child kept running");
    }
}
