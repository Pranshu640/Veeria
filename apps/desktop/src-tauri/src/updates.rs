//! Tells the person when a newer veeria is out. It reads the public list of releases on GitHub
//! and nothing else: no file is downloaded and nothing about the person or project is sent.

use serde::{Deserialize, Serialize};
use std::time::Duration;

const RELEASES: &str = "https://api.github.com/repos/Pranshu640/Veeria/releases?per_page=20";
const PAGE: &str = "https://github.com/Pranshu640/Veeria/releases/";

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
}

#[derive(Serialize, PartialEq, Debug)]
pub struct Update {
    version: String,
    url: String,
}

/// The newest release above `current` that has an installer for this system. A release is
/// published before its files are built, so one without them doesn't count yet.
fn newest(list: Vec<Release>, current: &str, os: &str, arch: &str) -> Option<Update> {
    let current = semver::Version::parse(current).ok()?;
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
            wanted.then_some((v, r.html_url))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(v, url)| Update {
            version: v.to_string(),
            url,
        })
}

#[tauri::command]
pub async fn update_check() -> Result<Option<Update>, String> {
    let get = async {
        let r = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent("veeria")
            .build()?
            .get(RELEASES)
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
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, assets: &[&str]) -> Release {
        Release {
            tag_name: tag.into(),
            html_url: format!("{PAGE}tag/{tag}"),
            draft: false,
            assets: assets
                .iter()
                .map(|a| Asset {
                    name: a.to_string(),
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

        let mut other = release("v9.0.0", &["veeria-9.0.0-linux-amd64.deb"]);
        other.html_url = "https://example.com/veeria".into();
        assert_eq!(newest(vec![other], "0.1.0", "linux", "x86_64"), None);
    }
}
