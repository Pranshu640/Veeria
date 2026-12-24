//! Child processes. veeria is a windowed app on Windows (no console of its own), so every
//! console program it starts (git, a shell, tsc, a language server, OpenCode, an agent CLI)
//! would open a console window of its own. These builders start them without one. Started
//! from an AppImage on Linux, they also undo the AppImage's environment (see
//! [`appimage_env`]). Elsewhere they are plain `Command::new`.

use std::ffi::OsStr;
use std::sync::OnceLock;

/// CREATE_NO_WINDOW: the child gets a console without a window, and its own children share it.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `std::process::Command::new(program)`, without a console window on Windows.
pub fn std_command(program: impl AsRef<OsStr>) -> std::process::Command {
    let mut c = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    for (k, v) in env_fixes() {
        match v {
            Some(v) => c.env(k, v),
            None => c.env_remove(k),
        };
    }
    c
}

/// `tokio::process::Command::new(program)`, without a console window on Windows.
pub fn command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    let mut c = tokio::process::Command::new(program);
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    for (k, v) in env_fixes() {
        match v {
            Some(v) => c.env(k, v),
            None => c.env_remove(k),
        };
    }
    c
}

/// [`appimage_env`] for this process, worked out once.
pub fn env_fixes() -> &'static [(String, Option<String>)] {
    static FIXES: OnceLock<Vec<(String, Option<String>)>> = OnceLock::new();
    FIXES.get_or_init(|| {
        // vars() panics on a value that is not UTF-8; such a variable is not one of these.
        let vars = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)));
        appimage_env(vars)
    })
}

/// Variables the AppImage launcher set for veeria's own GTK and WebKit, which the person's
/// programs must not inherit: GTK would load modules and schemas from inside the image
/// (gone once veeria quits), and `GDK_BACKEND=x11` would push every GUI program started from
/// the terminal off Wayland. Returns what to change (`None` removes the variable); empty when
/// veeria does not run from an AppImage.
pub fn appimage_env(vars: impl Iterator<Item = (String, String)>) -> Vec<(String, Option<String>)> {
    let vars: Vec<(String, String)> = vars.collect();
    let get = |k: &str| vars.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    let (Some(appdir), Some(_)) = (get("APPDIR"), get("APPIMAGE")) else {
        return vec![];
    };
    let appdir = appdir.trim_end_matches('/');
    if appdir.is_empty() {
        return vec![];
    }
    let inside = |p: &str| p == appdir || p.starts_with(&format!("{appdir}/"));
    // Set by the AppImage runtime and the GTK hook without pointing into the image.
    const LAUNCHER: &[&str] = &[
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
        "GDK_BACKEND",
        "GTK_THEME",
    ];
    let mut out = vec![];
    for (k, v) in &vars {
        if LAUNCHER.contains(&k.as_str()) {
            out.push((k.clone(), None));
        } else if v.contains(':') && v.split(':').any(inside) {
            // A search path: keep the person's entries.
            let kept: Vec<&str> = v.split(':').filter(|p| !inside(p)).collect();
            let kept = kept.join(":");
            out.push((k.clone(), (!kept.is_empty()).then_some(kept)));
        } else if inside(v) {
            out.push((k.clone(), None));
        }
    }
    out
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

/// Ties a server process to this one: when veeria ends for any reason, a crash or a
/// SIGKILL included, the process is stopped. `kill_on_drop` and the app's exit handler
/// only cover the ends veeria lives to see.
///
/// On unix a tiny `sh` waits on a pipe that only veeria holds open. The kernel closes the
/// pipe when veeria dies, which wakes the shell to stop the process. On Windows the process
/// joins a job object that kills its members when its last handle closes.
#[must_use = "dropping the leash stops watching the process"]
pub struct Leash {
    #[cfg(unix)]
    guard: std::process::Child,
}

#[cfg(unix)]
impl Leash {
    /// Watches `pid`, whose command line must contain `marker` when it is stopped (pids are
    /// reused, so a number alone is not enough).
    pub fn tie(child: &tokio::process::Child, marker: &str) -> std::io::Result<Leash> {
        use std::os::unix::process::CommandExt;
        use std::process::Stdio;
        let pid = child
            .id()
            .ok_or_else(|| std::io::Error::other("the process already ended"))?;
        const SCRIPT: &str = r#"trap '' HUP INT TERM
read -r _
ours() { ps -p "$1" -o command= 2>/dev/null | grep -qF -- "$2"; }
ours "$1" "$2" || exit 0
kill -TERM "$1"
sleep 2
ours "$1" "$2" && kill -KILL "$1"
exit 0"#;
        let guard = std::process::Command::new("sh")
            .args(["-c", SCRIPT, "veeria-leash", &pid.to_string(), marker])
            // Its own group: Ctrl+C in a terminal must not take the guard first.
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Leash { guard })
    }
}

#[cfg(unix)]
impl Drop for Leash {
    /// The process was stopped the normal way: the guard goes without acting.
    fn drop(&mut self) {
        let _ = self.guard.kill();
        let _ = self.guard.wait();
    }
}

#[cfg(windows)]
impl Leash {
    pub fn tie(child: &tokio::process::Child, _marker: &str) -> std::io::Result<Leash> {
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        let process = child
            .raw_handle()
            .ok_or_else(|| std::io::Error::other("the process already ended"))?;
        let job = kill_on_close_job()?;
        // SAFETY: both handles are open: the job lives as long as veeria, the process
        // handle belongs to `child`.
        if unsafe { AssignProcessToJobObject(job as _, process as _) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Leash {})
    }
}

/// The one job every leashed process joins. Its handle is never closed by veeria, so
/// Windows closes it (and stops the members) when veeria's process ends.
#[cfg(windows)]
fn kill_on_close_job() -> std::io::Result<isize> {
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: OnceLock<Result<isize, i32>> = OnceLock::new();
    JOB.get_or_init(|| {
        let last = || std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
        // SAFETY: plain Win32 calls; `info` outlives the call that reads it.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(last());
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                return Err(last());
            }
            Ok(job as isize)
        }
    })
    .map_err(std::io::Error::from_raw_os_error)
}

/// Writes a script that can be started right away. Writing it here instead would leave a
/// moment where a process another test starts holds the file open for writing, and running
/// it then fails with "text file busy".
#[cfg(all(test, unix))]
pub(crate) fn write_program(path: &std::path::Path, text: impl AsRef<[u8]>) {
    use std::io::Write;
    let mut sh = std::process::Command::new("sh")
        .args(["-c", "cat > \"$0\" && chmod 755 \"$0\""])
        .arg(path)
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    sh.stdin.take().unwrap().write_all(text.as_ref()).unwrap();
    assert!(sh.wait().unwrap().success());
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

    /// The environment linuxdeploy's AppRun and GTK hook give a Tauri AppImage.
    #[test]
    fn undoes_the_appimage_environment() {
        let app = "/tmp/.mount_veeriaX1";
        let env = [
            ("APPDIR", app.to_string()),
            ("APPIMAGE", "/home/u/veeria.AppImage".into()),
            ("ARGV0", "./veeria.AppImage".into()),
            ("OWD", "/home/u".into()),
            ("GDK_BACKEND", "x11".into()),
            ("GTK_THEME", "Adwaita:dark".into()),
            ("GTK_DATA_PREFIX", app.into()),
            ("GTK_PATH", format!("{app}/usr/lib/gtk-3.0")),
            (
                "GSETTINGS_SCHEMA_DIR",
                format!("{app}/usr/share/glib-2.0/schemas"),
            ),
            (
                "XDG_DATA_DIRS",
                format!("{app}/usr/share:/usr/share:/usr/local/share"),
            ),
            ("GI_TYPELIB_PATH", format!("{app}/usr/lib/girepository-1.0")),
            ("PATH", "/home/u/.cargo/bin:/usr/bin".into()),
            ("HOME", "/home/u".into()),
            ("LANG", "en_US.UTF-8".into()),
        ];
        let fixes = super::appimage_env(env.iter().map(|(k, v)| (k.to_string(), v.clone())));
        let fix = |k: &str| fixes.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        for k in [
            "APPDIR",
            "APPIMAGE",
            "ARGV0",
            "OWD",
            "GDK_BACKEND",
            "GTK_THEME",
            "GTK_DATA_PREFIX",
            "GTK_PATH",
            "GSETTINGS_SCHEMA_DIR",
            "GI_TYPELIB_PATH",
        ] {
            assert_eq!(fix(k), Some(None), "{k} is removed");
        }
        assert_eq!(
            fix("XDG_DATA_DIRS"),
            Some(Some("/usr/share:/usr/local/share".into()))
        );
        for k in ["PATH", "HOME", "LANG"] {
            assert_eq!(fix(k), None, "{k} is left alone");
        }
        // Not an AppImage: nothing changes.
        let plain = env.iter().filter(|(k, _)| *k != "APPIMAGE");
        assert!(super::appimage_env(plain.map(|(k, v)| (k.to_string(), v.clone()))).is_empty());
    }

    /// The test stands in for a dead veeria by closing the pipe the way the kernel does.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_leashed_process_ends_with_its_owner() {
        let spawn = || super::command("sleep").arg("41.5").spawn().unwrap();
        let ended = |c: &mut tokio::process::Child| c.try_wait().unwrap().is_some();

        let mut child = spawn();
        let mut leash = super::Leash::tie(&child, "sleep 41.5").unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!ended(&mut child), "it runs while its owner does");
        drop(leash.guard.stdin.take());
        tokio::time::timeout(std::time::Duration::from_secs(5), child.wait())
            .await
            .expect("stopped once the owner is gone")
            .unwrap();

        // A process that is not the one tied (a reused pid) is left alone, and so is one
        // whose leash was dropped.
        let mut other = spawn();
        let mut wrong = super::Leash::tie(&other, "opencode serve").unwrap();
        drop(wrong.guard.stdin.take());
        let _ = wrong.guard.wait();
        drop(super::Leash::tie(&other, "sleep 41.5").unwrap());
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!ended(&mut other));
        other.kill().await.unwrap();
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
