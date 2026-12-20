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
}
