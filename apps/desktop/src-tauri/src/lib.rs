//! veeria desktop shell. The window renders the web UI in apps/desktop/src; all project state,
//! the agent and file writes live in the veeria core, reached through the veeria Tauri plugin.

mod crash;
mod files;
mod git;
mod preview;
mod pty;
mod pull_request;
mod sample;
mod updates;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    pty::adopt_login_path();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_veeria::init())
        .manage(pty::Ptys::default())
        .manage(updates::Downloaded::default())
        .setup(|app| {
            use tauri::Manager;
            // Crash reports (VEE-067) go under the app's log folder.
            if let Ok(dir) = app.path().app_log_dir() {
                crash::install(dir.join("crashes"));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            git::git_status,
            git::git_head_text,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_log,
            git::git_branches,
            git::git_checkout,
            git::git_discard,
            git::git_sync,
            pull_request::pr_info,
            pull_request::pr_find,
            pull_request::pr_create,
            files::files_index,
            preview::file_bytes,
            preview::file_probe,
            sample::sample_create,
            crash::crash_record,
            crash::crash_unseen,
            crash::crash_mark_seen,
            crash::diagnostics,
            updates::update_check,
            updates::update_download,
            updates::update_restart
        ])
        .run(tauri::generate_context!())
        .expect("error while running veeria");
}
