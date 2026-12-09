// Generates the allow-/deny- permissions for every command (Tauri 2 plugin ACL).
const COMMANDS: &[&str] = &[
    "project_open",
    "project_settings_update",
    "thread_create",
    "thread_send",
    "thread_cancel",
    "clarify_answer",
    "plan_update",
    "plan_approve",
    "hunk_decide",
    "hunk_confirm_symbol",
    "hunk_ask",
    "hunk_raise",
    "hunk_viewed",
    "step_apply",
    "step_set_mode",
    "coach_submit",
    "coach_handoff",
    "questions_answer",
    "checkpoint_rewind",
    "graph_get",
    "fs_read",
    "fs_list",
    "fs_write",
    "models_list",
    "models_set_key",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
