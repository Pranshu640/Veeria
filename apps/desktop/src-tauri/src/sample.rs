//! The sample project for onboarding: written once into the app's data folder, so a first
//! run can try veeria on real files without picking a folder.

use std::collections::BTreeMap;
use std::path::{Component, Path};
use tauri::Manager;

/// Writes `files` under `<app data>/sample/<name>` unless it already exists, and returns the folder.
/// `fresh` replaces an existing copy (Help > Reset the sample project).
#[tauri::command]
pub async fn sample_create(
    app: tauri::AppHandle,
    name: String,
    files: BTreeMap<String, String>,
    fresh: bool,
) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err("bad sample name".into());
    }
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("sample");
    let root = base.join(&name);
    if root.exists() {
        if !fresh {
            return Ok(root.to_string_lossy().into_owned());
        }
        std::fs::remove_dir_all(&root).map_err(|e| e.to_string())?;
    }
    for (rel, text) in &files {
        let p = Path::new(rel);
        // Only plain relative paths inside the sample folder.
        if p.is_absolute() || p.components().any(|c| !matches!(c, Component::Normal(_))) {
            return Err(format!("bad path in sample: {rel}"));
        }
        let dest = root.join(p);
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&dest, text).map_err(|e| e.to_string())?;
    }
    // Start with a clean history so the git panel only shows lumi's changes. Best effort:
    // without git the core still opens the folder.
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .current_dir(&root)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
    };
    let _ = git(&["init", "-q"]);
    let _ = git(&["add", "-A"]);
    let _ = git(&[
        "-c",
        "user.name=veeria",
        "-c",
        "user.email=sample@veeria.local",
        "commit",
        "-q",
        "-m",
        "Sample project",
    ]);
    Ok(root.to_string_lossy().into_owned())
}
