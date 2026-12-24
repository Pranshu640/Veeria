//! Tells the person when a newer veeria is out and, once they ask for it, installs it.
//!
//! The check reads the public list of releases on GitHub and sends nothing about the person or
//! project. A download starts only from the person's click, and it is installed only if it was
//! signed with veeria's update key for exactly the version that was offered.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::UpdaterExt;

const RELEASES: &str = "https://api.github.com/repos/Pranshu640/Veeria/releases?per_page=20";
const PAGE: &str = "https://github.com/Pranshu640/Veeria/releases/";

/// The list to read. A debug build can be pointed at a local one to try an update.
fn releases_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("VEERIA_RELEASES_URL") {
        return url;
    }
    RELEASES.to_string()
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    #[serde(default)]
    browser_download_url: String,
}

#[derive(Serialize, PartialEq, Debug)]
pub struct Update {
    version: String,
    url: String,
    /// veeria can install it by itself; otherwise the person downloads it from the page.
    installs: bool,
    /// The signed description of this system's file, see scripts/update-manifest.mjs.
    #[serde(skip)]
    manifest: Option<String>,
}

/// A downloaded update waiting for the restart. The file is checked again before it is installed.
#[derive(Default)]
pub struct Downloaded(Mutex<Option<Waiting>>);

/// The flag says whether veeria already stopped its engine and hid its window for the installer.
type Waiting = (tauri_plugin_updater::Update, PathBuf, Arc<AtomicBool>);

impl Downloaded {
    #[allow(clippy::disallowed_methods)]
    fn get(&self) -> MutexGuard<'_, Option<Waiting>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The newest release above `current` that has an installer for this system. A release is
/// published before its files are built, so one without them doesn't count yet.
fn newest(list: Vec<Release>, current: &str, os: &str, arch: &str) -> Option<Update> {
    let current = semver::Version::parse(current).ok()?;
    let std_arch = arch;
    let arch: &[&str] = match arch {
        "aarch64" => &["arm64", "aarch64"],
        "x86_64" => &["x64", "x86_64", "amd64"],
        _ => return None,
    };
    list.into_iter()
        .filter(|r| !r.draft && r.html_url.starts_with(PAGE))
        .filter(|r| {
            r.assets.iter().any(|a| {
                a.name.contains(&format!("-{os}-")) && arch.iter().any(|x| a.name.contains(x))
            })
        })
        .filter_map(|r| {
            let v = semver::Version::parse(r.tag_name.trim_start_matches('v')).ok()?;
            // Someone on a finished version isn't asked to try an unfinished one.
            let wanted = v > current && (v.pre.is_empty() || !current.pre.is_empty());
            let name = format!("update-{os}-{std_arch}.json");
            let manifest = r
                .assets
                .into_iter()
                .find(|a| a.name == name)
                .map(|a| a.browser_download_url)
                .filter(|u| !u.is_empty());
            wanted.then_some((v, r.html_url, manifest))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(v, url, manifest)| Update {
            version: v.to_string(),
            url,
            installs: manifest.is_some(),
            manifest,
        })
}

/// Whether this copy can replace itself. Packages from a Linux package manager belong to it, and
/// a build without the public key could not tell a real update from a fake one.
fn can_install(app: &AppHandle) -> bool {
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .unwrap_or_default();
    let own = match bundle_type() {
        // The AppImage runtime sets this to the file the person started.
        Some(BundleType::AppImage) => std::env::var_os("APPIMAGE").is_some(),
        Some(BundleType::App | BundleType::Dmg | BundleType::Nsis | BundleType::Msi) => true,
        _ => false,
    };
    !key.is_empty() && own
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<Update>, String> {
    let mut found = look(&app).await?;
    if let Some(u) = found.as_mut() {
        u.installs = u.manifest.is_some() && can_install(&app);
    }
    Ok(found)
}

async fn look(app: &AppHandle) -> Result<Option<Update>, String> {
    let get = async {
        let r = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent("veeria")
            .build()?
            .get(releases_url())
            .header("Accept", "application/vnd.github+json")
            .send()
            .await?
            .error_for_status()?;
        r.json::<Vec<Release>>().await
    };
    let list = get.await.map_err(|e| match e.status() {
        Some(s) => format!("GitHub answered with {s}."),
        None => "GitHub could not be reached.".to_string(),
    })?;
    Ok(newest(
        list,
        &app.package_info().version.to_string(),
        std::env::consts::OS,
        std::env::consts::ARCH,
    ))
}

/// Longest wait for the update's description, and for the next piece of the download.
const STALLED: Duration = Duration::from_secs(60);

/// Downloads the offered version and checks its signature. Nothing is installed yet. When another
/// version came out since the offer, nothing is downloaded and that one is returned to offer instead.
#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    downloaded: State<'_, Downloaded>,
    version: String,
    progress: Channel<u8>,
) -> Result<Option<Update>, String> {
    if !can_install(&app) {
        return Err("This copy of veeria can't update itself.".into());
    }
    let mut found = look(&app)
        .await?
        .ok_or("This is already the newest version.")?;
    if found.version != version {
        found.installs = found.manifest.is_some();
        return Ok(Some(found));
    }
    let manifest = found
        .manifest
        .ok_or("This version has no file veeria can install by itself.")?;
    let manifest = tauri::Url::parse(&manifest).map_err(|e| e.to_string())?;
    let engine_app = app.clone();
    let stopped = Arc::new(AtomicBool::new(false));
    let stopping = stopped.clone();
    let update = app
        .updater_builder()
        .endpoints(vec![manifest])
        .map_err(|e| e.to_string())?
        // Windows can't replace files in use, so OpenCode stops before the installer starts.
        .on_before_exit(move || {
            stopping.store(true, Ordering::SeqCst);
            if let Some(engine) = engine_app.try_state::<veeria_engine::Engine>() {
                tauri::async_runtime::block_on(engine.shutdown());
            }
            engine_app.cleanup_before_exit();
        })
        .build()
        .map_err(|e| e.to_string())?;
    let update = tokio::time::timeout(STALLED, update.check())
        .await
        .map_err(|_| "The download server did not answer.")?
        .map_err(|e| e.to_string())?
        .ok_or("This is already the newest version.")?;

    let received = AtomicU64::new(0);
    let mut shown = 0u8;
    let download = update.download(
        |chunk, total| {
            let got = received.fetch_add(chunk as u64, Ordering::Relaxed) + chunk as u64;
            let percent = total
                .filter(|t| *t > 0)
                .map_or(0, |t| (got * 100 / t).min(100) as u8);
            if percent != shown {
                shown = percent;
                let _ = progress.send(percent);
            }
        },
        || {},
    );
    let bytes = tokio::select! {
        done = download => done.map_err(|e| e.to_string())?,
        () = stalled(&received, STALLED) => return Err("The download stopped halfway.".into()),
    };

    // On disk, not in memory: the person may keep working for hours before restarting.
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let file = dir.join("update.bin");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::write(&file, bytes)
        .await
        .map_err(|e| format!("Could not save the update: {e}"))?;
    *downloaded.get() = Some((update, file, stopped));
    Ok(None)
}

/// Ends once a whole `wait` passes without anything new received. A slow download goes on.
async fn stalled(received: &AtomicU64, wait: Duration) {
    let mut last = received.load(Ordering::Relaxed);
    loop {
        tokio::time::sleep(wait).await;
        let now = received.load(Ordering::Relaxed);
        if now == last {
            return;
        }
        last = now;
    }
}

/// Installs the downloaded version and starts it. On Windows the installer closes veeria itself.
#[tauri::command]
pub async fn update_restart(
    app: AppHandle,
    downloaded: State<'_, Downloaded>,
) -> Result<(), String> {
    let (update, file, stopped) = downloaded
        .get()
        .take()
        .ok_or("Download the update first.")?;
    let installed = tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&file).map_err(|e| format!("Could not read the update: {e}"))?;
        let _ = std::fs::remove_file(&file);
        update.install(bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    // If the Windows installer could not start, veeria has already stopped its engine and hidden
    // its window. Starting the current version again is the way back.
    if installed.is_ok() || stopped.load(Ordering::SeqCst) {
        app.request_restart();
    }
    installed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_a_download_that_stops_counts_as_stalled() {
        let received = AtomicU64::new(0);
        let wait = Duration::from_millis(200);
        let slow = async {
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(40)).await;
                received.fetch_add(1, Ordering::Relaxed);
            }
        };
        tokio::select! {
            () = slow => {}
            () = stalled(&received, wait) => panic!("a slow download was given up"),
        }
        tokio::time::timeout(wait * 5, stalled(&received, wait))
            .await
            .expect("a stopped download is given up");
    }

    fn release(tag: &str, assets: &[&str]) -> Release {
        Release {
            tag_name: tag.into(),
            html_url: format!("{PAGE}tag/{tag}"),
            draft: false,
            assets: assets
                .iter()
                .map(|a| Asset {
                    name: a.to_string(),
                    browser_download_url: format!("{PAGE}download/{tag}/{a}"),
                })
                .collect(),
        }
    }

    #[test]
    fn finds_the_newest_release_with_an_installer() {
        let list = || {
            vec![
                release("v0.1.0-prelaunch", &["veeria-0.1.0-macos-arm64.dmg"]),
                release("v0.10.0", &["veeria-0.10.0-linux-amd64.deb"]),
                release(
                    "v0.9.0",
                    &[
                        "veeria-0.9.0-macos-arm64.dmg",
                        "veeria-0.9.0-linux-amd64.deb",
                    ],
                ),
                release("v0.11.0-beta.1", &["veeria-0.11.0-linux-amd64.deb"]),
                release("nightly", &["veeria-1-linux-amd64.deb"]),
            ]
        };
        let v = |cur: &str, os: &str, arch: &str| newest(list(), cur, os, arch).map(|u| u.version);
        assert_eq!(v("0.1.0", "linux", "x86_64").as_deref(), Some("0.10.0"));
        // 0.10.0 has no Mac file yet, and none of them has one for Intel Macs.
        assert_eq!(v("0.1.0", "macos", "aarch64").as_deref(), Some("0.9.0"));
        assert_eq!(v("0.1.0", "macos", "x86_64"), None);
        assert_eq!(v("0.10.0", "linux", "x86_64"), None);
        assert_eq!(
            v("0.11.0-alpha", "linux", "x86_64").as_deref(),
            Some("0.11.0-beta.1")
        );

        // Only a release with this system's signed manifest can be installed from inside veeria.
        let signed = || {
            vec![release(
                "v0.2.0",
                &[
                    "veeria-0.2.0-linux-x86_64.AppImage",
                    "veeria-0.2.0-macos-arm64.dmg",
                    "update-macos-aarch64.json",
                ],
            )]
        };
        let mac = newest(signed(), "0.1.0", "macos", "aarch64").unwrap();
        assert!(mac.installs);
        assert_eq!(
            mac.manifest.as_deref(),
            Some("https://github.com/Pranshu640/Veeria/releases/download/v0.2.0/update-macos-aarch64.json")
        );
        assert!(
            !newest(signed(), "0.1.0", "linux", "x86_64")
                .unwrap()
                .installs
        );

        let mut other = release("v9.0.0", &["veeria-9.0.0-linux-amd64.deb"]);
        other.html_url = "https://example.com/veeria".into();
        assert_eq!(newest(vec![other], "0.1.0", "linux", "x86_64"), None);
    }

    /// Crash reports show one, updates compare the other: a release that raises only one of them
    /// would offer itself again and again or never be offered.
    #[test]
    fn both_version_numbers_agree() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["version"], env!("CARGO_PKG_VERSION"));
    }
}
