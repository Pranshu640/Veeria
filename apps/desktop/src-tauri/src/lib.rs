//! veeria desktop shell. The window renders the web UI in apps/desktop/src; all project state,
//! the agent and file writes live in the veeria core, reached through the veeria Tauri plugin.

mod pty;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_veeria::init())
        .manage(pty::Ptys::default())
        .invoke_handler(tauri::generate_handler![pty::pty_open, pty::pty_write, pty::pty_resize, pty::pty_close])
        .run(tauri::generate_context!())
        .expect("error while running veeria");
}
