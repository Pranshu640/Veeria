//! Tauri 2 plugin for veeria.
//!
//! ```ignore
//! tauri::Builder::default().plugin(tauri_plugin_veeria::init())
//! ```
//!
//! - Commands: `invoke("plugin:veeria|<name>", args)`; argument objects are the
//!   structs in `veeria_protocol::calls` (camelCase keys).
//! - Events: every `ServerEvent` is emitted on `veeria://event`.
//! - OpenCode: bundle it as a sidecar (`bundle.externalBin: ["binaries/opencode"]`) or
//!   set `VEERIA_OPENCODE_BIN`; the engine finds it next to the app executable.
//! - Capability: add `"veeria:default"` to the window's capability file.

use std::collections::BTreeMap;
use tauri::{
    plugin::{Builder, TauriPlugin},
    Emitter, Manager, Runtime, State,
};
use veeria_engine::{Engine, EngineConfig};
use veeria_protocol::*;

type Res<T> = Result<T, String>;

fn e<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

#[tauri::command]
async fn project_open(engine: State<'_, Engine>, root_path: String) -> Res<ProjectOpened> {
    engine.open_project(&root_path).await.map_err(e)
}

#[tauri::command]
async fn project_settings_update(
    engine: State<'_, Engine>,
    project_id: String,
    settings: ProjectSettings,
) -> Res<ProjectSettings> {
    engine.update_settings(&project_id, settings).map_err(e)
}

#[tauri::command]
async fn agent_start(engine: State<'_, Engine>, project_id: String) -> Res<()> {
    engine.agent_start(&project_id).await.map_err(e)
}

#[tauri::command]
async fn check_trust_set(
    engine: State<'_, Engine>,
    project_id: String,
    command: String,
    trust: bool,
) -> Res<SettingsSnapshot> {
    engine
        .check_trust_set(&project_id, &command, trust)
        .map_err(e)
}

#[tauri::command]
async fn thread_create(
    engine: State<'_, Engine>,
    project_id: String,
    title: Option<String>,
    mode: ThreadMode,
) -> Res<Thread> {
    engine.create_thread(&project_id, title, mode).map_err(e)
}

#[tauri::command]
async fn thread_send(
    engine: State<'_, Engine>,
    thread_id: String,
    text: String,
    mode: ThreadMode,
    context: Option<EditorContext>,
    files: Option<Vec<String>>,
) -> Res<()> {
    engine
        .send(&thread_id, &text, mode, context, &files.unwrap_or_default())
        .await
        .map_err(e)
}

#[tauri::command]
async fn thread_cancel(engine: State<'_, Engine>, thread_id: String) -> Res<()> {
    engine.cancel(&thread_id).await.map_err(e)
}

#[tauri::command]
async fn thread_rename(engine: State<'_, Engine>, thread_id: String, title: String) -> Res<Thread> {
    engine.thread_rename(&thread_id, &title).map_err(e)
}

#[tauri::command]
async fn thread_delete(engine: State<'_, Engine>, thread_id: String) -> Res<()> {
    engine.thread_delete(&thread_id).await.map_err(e)
}

#[tauri::command]
async fn projects_forget(engine: State<'_, Engine>, project_id: String) -> Res<()> {
    engine.projects_forget(&project_id).map_err(e)
}

#[tauri::command]
async fn worktree_create(
    engine: State<'_, Engine>,
    project_id: String,
    name: String,
) -> Res<Worktree> {
    engine.worktree_create(&project_id, &name).await.map_err(e)
}

#[tauri::command]
async fn worktrees_list(engine: State<'_, Engine>, project_id: String) -> Res<WorktreeList> {
    engine.worktrees_list(&project_id).await.map_err(e)
}

#[tauri::command]
async fn worktree_apply(engine: State<'_, Engine>, worktree_id: String) -> Res<WorktreeSync> {
    engine.worktree_apply(&worktree_id).await.map_err(e)
}

#[tauri::command]
async fn worktree_update(engine: State<'_, Engine>, worktree_id: String) -> Res<WorktreeSync> {
    engine.worktree_update(&worktree_id).await.map_err(e)
}

#[tauri::command]
async fn worktree_remove(engine: State<'_, Engine>, worktree_id: String, discard: bool) -> Res<()> {
    engine
        .worktree_remove(&worktree_id, discard)
        .await
        .map_err(e)
}

#[tauri::command]
async fn clarify_answer(
    engine: State<'_, Engine>,
    thread_id: String,
    answers: BTreeMap<String, String>,
) -> Res<()> {
    engine.clarify_answer(&thread_id, answers).map_err(e)
}

#[tauri::command]
async fn plan_update(
    engine: State<'_, Engine>,
    plan_id: String,
    steps: Vec<Step>,
    comment: Option<String>,
) -> Res<Plan> {
    engine.plan_update(&plan_id, steps, comment).map_err(e)
}

#[tauri::command]
async fn plan_approve(engine: State<'_, Engine>, plan_id: String) -> Res<Plan> {
    engine.plan_approve(&plan_id).map_err(e)
}

#[tauri::command]
async fn hunk_decide(
    engine: State<'_, Engine>,
    hunk_id: String,
    decision: HunkDecision,
    user_text: Option<String>,
    reason: Option<String>,
) -> Res<Hunk> {
    engine
        .hunk_decide(&hunk_id, decision, user_text, reason)
        .map_err(e)
}

#[tauri::command]
async fn hunk_reject_with_dependents(
    engine: State<'_, Engine>,
    hunk_id: String,
    reason: Option<String>,
) -> Res<Vec<Hunk>> {
    engine
        .hunk_reject_with_dependents(&hunk_id, reason)
        .map_err(e)
}

#[tauri::command]
async fn hunk_confirm_symbol(
    engine: State<'_, Engine>,
    step_id: String,
    symbol: String,
) -> Res<Vec<Hunk>> {
    engine.hunk_confirm_symbol(&step_id, &symbol).map_err(e)
}

#[tauri::command]
async fn hunk_ask(engine: State<'_, Engine>, hunk_id: String, question: String) -> Res<String> {
    engine.hunk_ask(&hunk_id, &question).await.map_err(e)
}

#[tauri::command]
async fn hunk_raise(engine: State<'_, Engine>, hunk_id: String) -> Res<Hunk> {
    engine.hunk_raise(&hunk_id).map_err(e)
}

#[tauri::command]
async fn hunk_viewed(engine: State<'_, Engine>, hunk_id: String) -> Res<Hunk> {
    engine.hunk_viewed(&hunk_id).map_err(e)
}

#[tauri::command]
async fn step_apply(engine: State<'_, Engine>, step_id: String) -> Res<()> {
    engine.step_apply(&step_id).await.map_err(e)
}

#[tauri::command]
async fn step_set_mode(engine: State<'_, Engine>, step_id: String, mode: ThreadMode) -> Res<Step> {
    engine.step_set_mode(&step_id, mode).map_err(e)
}

#[tauri::command]
async fn coach_submit(
    engine: State<'_, Engine>,
    step_id: String,
    text: String,
    apply_ungraded: Option<bool>,
    finish_rest: Option<bool>,
) -> Res<CoachFeedback> {
    engine
        .coach_submit(
            &step_id,
            &text,
            apply_ungraded.unwrap_or(false),
            finish_rest.unwrap_or(false),
        )
        .await
        .map_err(e)
}

#[tauri::command]
async fn coach_check(engine: State<'_, Engine>, step_id: String, text: String) -> Res<CoachLive> {
    engine.coach_check(&step_id, &text).map_err(e)
}

#[tauri::command]
async fn coach_hint_ask(
    engine: State<'_, Engine>,
    step_id: String,
    hint_id: String,
    level: u8,
) -> Res<String> {
    engine
        .coach_hint_ask(&step_id, &hint_id, level)
        .await
        .map_err(e)
}

#[tauri::command]
async fn coach_handoff(engine: State<'_, Engine>, step_id: String) -> Res<()> {
    engine.coach_handoff(&step_id).map_err(e)
}

#[tauri::command]
async fn questions_answer(
    engine: State<'_, Engine>,
    set_id: String,
    answers: BTreeMap<String, String>,
) -> Res<Vec<AnswerFeedback>> {
    engine.questions_answer(&set_id, answers).await.map_err(e)
}

#[tauri::command]
async fn checkpoint_rewind(engine: State<'_, Engine>, step_id: String) -> Res<Vec<String>> {
    engine.checkpoint_rewind(&step_id).await.map_err(e)
}

#[tauri::command]
async fn graph_get(engine: State<'_, Engine>, scope: GraphScope, id: String) -> Res<GraphDelta> {
    engine.graph_get(scope, &id).map_err(e)
}

#[tauri::command]
async fn attach_paste(engine: State<'_, Engine>, name: String, data: String) -> Res<String> {
    engine.attach_paste(&name, &data).map_err(e)
}

#[tauri::command]
async fn fs_read(engine: State<'_, Engine>, project_id: String, path: String) -> Res<String> {
    engine.fs_read(&project_id, &path).map_err(e)
}

#[tauri::command]
async fn fs_list(engine: State<'_, Engine>, project_id: String, path: String) -> Res<Vec<FsEntry>> {
    engine.fs_list(&project_id, &path).map_err(e)
}

#[tauri::command]
async fn fs_write(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    text: String,
) -> Res<()> {
    engine.fs_write(&project_id, &path, &text).map_err(e)
}

#[tauri::command]
async fn fs_create(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    dir: Option<bool>,
) -> Res<()> {
    engine
        .fs_create(&project_id, &path, dir.unwrap_or(false))
        .map_err(e)
}

#[tauri::command]
async fn fs_rename(
    engine: State<'_, Engine>,
    project_id: String,
    from: String,
    to: String,
) -> Res<()> {
    engine.fs_rename(&project_id, &from, &to).map_err(e)
}

#[tauri::command]
async fn fs_delete(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    permanent: Option<bool>,
) -> Res<()> {
    engine
        .fs_delete(&project_id, &path, permanent.unwrap_or(false))
        .map_err(e)
}

#[tauri::command]
async fn fs_copy(
    engine: State<'_, Engine>,
    project_id: String,
    from: String,
    to: String,
) -> Res<()> {
    engine.fs_copy(&project_id, &from, &to).map_err(e)
}

#[tauri::command]
async fn fs_import(
    engine: State<'_, Engine>,
    project_id: String,
    paths: Vec<String>,
    dir: String,
) -> Res<Vec<String>> {
    engine.fs_import(&project_id, &paths, &dir).map_err(e)
}

#[tauri::command]
async fn search_text(
    engine: State<'_, Engine>,
    project_id: String,
    query: String,
    regex: Option<bool>,
    case_sensitive: Option<bool>,
    glob: Option<String>,
) -> Res<SearchResult> {
    let engine = engine.inner().clone();
    // Walking a big project is blocking work: keep it off the async runtime.
    tauri::async_runtime::spawn_blocking(move || {
        engine.search_text(
            &project_id,
            &query,
            regex.unwrap_or(false),
            case_sensitive.unwrap_or(false),
            glob.as_deref(),
        )
    })
    .await
    .map_err(|err| err.to_string())?
    .map_err(e)
}

#[tauri::command]
async fn search_symbols(
    engine: State<'_, Engine>,
    project_id: String,
    query: String,
    limit: Option<u32>,
) -> Res<Vec<SymbolHit>> {
    let engine = engine.inner().clone();
    // Refreshing the index on a big project is blocking work: keep it off the async runtime.
    tauri::async_runtime::spawn_blocking(move || {
        engine.search_symbols(&project_id, &query, limit.map(|n| n as usize))
    })
    .await
    .map_err(|err| err.to_string())?
    .map_err(e)
}

#[tauri::command]
async fn threads_list(engine: State<'_, Engine>, project_id: String) -> Res<Vec<ThreadSummary>> {
    engine.threads_list(&project_id).map_err(e)
}

#[tauri::command]
async fn thread_load(engine: State<'_, Engine>, thread_id: String) -> Res<ThreadFeed> {
    engine.thread_load(&thread_id).map_err(e)
}

#[tauri::command]
async fn usage_summary(engine: State<'_, Engine>, days: Option<u32>) -> Res<Vec<UsageDay>> {
    engine.usage_summary(days).map_err(e)
}

#[tauri::command]
async fn settings_get(
    engine: State<'_, Engine>,
    project_id: Option<String>,
) -> Res<SettingsSnapshot> {
    engine.settings_get(project_id.as_deref()).map_err(e)
}

#[tauri::command]
async fn settings_update(
    engine: State<'_, Engine>,
    project_id: Option<String>,
    app: Option<AppSettings>,
    project: Option<ProjectSettings>,
) -> Res<SettingsSnapshot> {
    engine
        .settings_update(project_id.as_deref(), app, project)
        .map_err(e)
}

#[tauri::command]
async fn log_recent(engine: State<'_, Engine>, project_id: Option<String>) -> Res<Vec<LogLine>> {
    Ok(engine.log_recent(project_id.as_deref()))
}

#[tauri::command]
async fn walkthrough_create(
    engine: State<'_, Engine>,
    project_id: String,
    entry: String,
    title: Option<String>,
) -> Res<Walkthrough> {
    engine
        .walkthrough_create(&project_id, &entry, title)
        .map_err(e)
}

#[tauri::command]
async fn walkthrough_list(engine: State<'_, Engine>, project_id: String) -> Res<Vec<Walkthrough>> {
    engine.walkthrough_list(&project_id).map_err(e)
}

#[tauri::command]
async fn walkthrough_quiz(
    engine: State<'_, Engine>,
    walkthrough_id: String,
    thread_id: String,
) -> Res<QuestionSet> {
    engine
        .walkthrough_quiz(&walkthrough_id, &thread_id)
        .await
        .map_err(e)
}

#[tauri::command]
async fn ownership_get(engine: State<'_, Engine>, project_id: String) -> Res<ProjectOwnership> {
    engine.ownership_get(&project_id).map_err(e)
}

#[tauri::command]
async fn module_graph(
    engine: State<'_, Engine>,
    project_id: String,
    folder: Option<String>,
) -> Res<ModuleGraph> {
    engine
        .module_graph(&project_id, folder.as_deref())
        .map_err(e)
}

#[tauri::command]
async fn learn_brief(
    engine: State<'_, Engine>,
    project_id: String,
    file: String,
    symbol: String,
) -> Res<LearnBrief> {
    engine
        .learn_brief(&project_id, &file, &symbol)
        .await
        .map_err(e)
}

#[tauri::command]
async fn learn_since(
    engine: State<'_, Engine>,
    project_id: String,
    file: String,
    symbol: String,
) -> Res<Option<KnownCode>> {
    engine
        .learn_since(&project_id, &file, &symbol)
        .await
        .map_err(e)
}

#[tauri::command]
async fn learn_story(
    engine: State<'_, Engine>,
    project_id: String,
    file: String,
    line: u32,
) -> Res<CodeStory> {
    engine
        .learn_story(&project_id, &file, line)
        .await
        .map_err(e)
}

#[tauri::command]
async fn learn_start(engine: State<'_, Engine>, project_id: String) -> Res<Vec<CatchUpItem>> {
    engine.learn_start(&project_id).map_err(e)
}

#[tauri::command]
async fn learn_history(engine: State<'_, Engine>, project_id: String) -> Res<u32> {
    engine.learn_history(&project_id).await.map_err(e)
}

#[tauri::command]
async fn learn_mark(
    engine: State<'_, Engine>,
    project_id: String,
    file: String,
    symbol: String,
    mark: LearnMark,
) -> Res<()> {
    engine
        .learn_mark(&project_id, &file, &symbol, mark)
        .map_err(e)
}

#[tauri::command]
async fn walkthrough_get(engine: State<'_, Engine>, walkthrough_id: String) -> Res<Walkthrough> {
    engine.walkthrough_get(&walkthrough_id).map_err(e)
}

#[tauri::command]
async fn command_answer(
    engine: State<'_, Engine>,
    run_id: String,
    approve: bool,
    note: Option<String>,
) -> Res<()> {
    engine.command_answer(&run_id, approve, note).map_err(e)
}

#[tauri::command]
async fn command_cancel(engine: State<'_, Engine>, run_id: String) -> Res<()> {
    engine.command_cancel(&run_id).map_err(e)
}

#[tauri::command]
async fn commands_list(engine: State<'_, Engine>, thread_id: String) -> Res<Vec<CommandRun>> {
    engine.commands_list(&thread_id).map_err(e)
}

#[tauri::command]
async fn checkpoints_list(
    engine: State<'_, Engine>,
    thread_id: String,
) -> Res<Vec<CheckpointInfo>> {
    engine.checkpoints_list(&thread_id).map_err(e)
}

#[tauri::command]
async fn checkpoint_preview(
    engine: State<'_, Engine>,
    step_id: String,
    undo: Option<bool>,
) -> Res<RewindPreview> {
    engine
        .checkpoint_preview(&step_id, undo.unwrap_or(false))
        .await
        .map_err(e)
}

#[tauri::command]
async fn checkpoint_undo_rewind(
    engine: State<'_, Engine>,
    step_id: String,
    keep: Option<Vec<String>>,
    replace: Option<Vec<String>>,
) -> Res<Vec<String>> {
    engine
        .checkpoint_undo_rewind(
            &step_id,
            &keep.unwrap_or_default(),
            &replace.unwrap_or_default(),
        )
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_sync(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    text: String,
) -> Res<()> {
    engine.lsp_sync(&project_id, &path, &text).await.map_err(e)
}

#[tauri::command]
async fn lsp_close(engine: State<'_, Engine>, project_id: String, path: String) -> Res<()> {
    engine.lsp_close(&project_id, &path).await.map_err(e)
}

#[tauri::command]
async fn lsp_hover(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    line: u32,
    col: u32,
) -> Res<Option<String>> {
    engine
        .lsp_hover(&project_id, &path, line, col)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_definition(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    line: u32,
    col: u32,
) -> Res<Vec<LspLocation>> {
    engine
        .lsp_definition(&project_id, &path, line, col)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_completion(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    line: u32,
    col: u32,
) -> Res<LspCompletionList> {
    engine
        .lsp_completion(&project_id, &path, line, col)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_signature_help(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    line: u32,
    col: u32,
) -> Res<Option<LspSignatureHelp>> {
    engine
        .lsp_signature_help(&project_id, &path, line, col)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_references(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    line: u32,
    col: u32,
) -> Res<Vec<LspLocation>> {
    engine
        .lsp_references(&project_id, &path, line, col)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_document_symbols(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
) -> Res<Vec<LspSymbol>> {
    engine
        .lsp_document_symbols(&project_id, &path)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_format(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    range: Option<LspRange>,
    tab_size: Option<u32>,
    insert_spaces: Option<bool>,
) -> Res<Vec<LspTextEdit>> {
    engine
        .lsp_format(&project_id, &path, range, tab_size, insert_spaces)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_code_actions(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    start: TextPos,
    end: TextPos,
    diagnostics: Option<Vec<LspDiagnostic>>,
) -> Res<Vec<LspCodeAction>> {
    engine
        .lsp_code_actions(&project_id, &path, start, end, diagnostics)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_code_action_resolve(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    resolve: String,
) -> Res<LspCodeAction> {
    engine
        .lsp_code_action_resolve(&project_id, &path, &resolve)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_completion_resolve(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    resolve: String,
) -> Res<LspCompletion> {
    engine
        .lsp_completion_resolve(&project_id, &path, &resolve)
        .await
        .map_err(e)
}

#[tauri::command]
async fn lsp_rename(
    engine: State<'_, Engine>,
    project_id: String,
    path: String,
    line: u32,
    col: u32,
    new_name: String,
) -> Res<LspRenameResult> {
    engine
        .lsp_rename(&project_id, &path, line, col, &new_name)
        .await
        .map_err(e)
}

#[tauri::command]
async fn projects_recent(engine: State<'_, Engine>) -> Res<Vec<ProjectSummary>> {
    engine.projects_recent().map_err(e)
}

#[tauri::command]
async fn models_list(engine: State<'_, Engine>, project_id: String) -> Res<Vec<ModelInfo>> {
    engine.models_list(&project_id).await.map_err(e)
}

#[tauri::command]
async fn models_keys(engine: State<'_, Engine>) -> Res<Vec<ProviderKey>> {
    Ok(engine.models_keys())
}

#[tauri::command]
async fn models_remove_key(engine: State<'_, Engine>, provider: String) -> Res<()> {
    engine.models_remove_key(&provider).await.map_err(e)
}

#[tauri::command]
async fn agents_status(engine: State<'_, Engine>, refresh: Option<bool>) -> Res<Vec<AgentCli>> {
    Ok(engine.agents_status(refresh.unwrap_or(false)).await)
}

#[tauri::command]
async fn models_set_key(
    engine: State<'_, Engine>,
    project_id: String,
    provider: String,
    key: String,
) -> Res<()> {
    engine
        .models_set_key(&project_id, &provider, &key)
        .await
        .map_err(e)
}

/// Initialises the plugin: starts the engine and forwards its events to the webview.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("veeria")
        .invoke_handler(tauri::generate_handler![
            project_open,
            project_settings_update,
            agent_start,
            check_trust_set,
            thread_create,
            thread_send,
            thread_cancel,
            thread_rename,
            thread_delete,
            projects_forget,
            worktree_create,
            worktrees_list,
            worktree_apply,
            worktree_update,
            worktree_remove,
            clarify_answer,
            plan_update,
            plan_approve,
            hunk_decide,
            hunk_reject_with_dependents,
            hunk_confirm_symbol,
            hunk_ask,
            hunk_raise,
            hunk_viewed,
            step_apply,
            step_set_mode,
            coach_submit,
            coach_check,
            coach_hint_ask,
            coach_handoff,
            questions_answer,
            checkpoint_rewind,
            graph_get,
            fs_read,
            fs_list,
            attach_paste,
            fs_write,
            fs_create,
            fs_rename,
            fs_delete,
            fs_copy,
            fs_import,
            search_text,
            search_symbols,
            threads_list,
            thread_load,
            projects_recent,
            usage_summary,
            settings_get,
            settings_update,
            log_recent,
            walkthrough_create,
            walkthrough_list,
            walkthrough_get,
            walkthrough_quiz,
            ownership_get,
            module_graph,
            learn_brief,
            learn_mark,
            learn_since,
            learn_story,
            learn_history,
            learn_start,
            checkpoints_list,
            command_answer,
            command_cancel,
            commands_list,
            checkpoint_preview,
            checkpoint_undo_rewind,
            lsp_sync,
            lsp_close,
            lsp_hover,
            lsp_definition,
            lsp_completion,
            lsp_completion_resolve,
            lsp_signature_help,
            lsp_references,
            lsp_rename,
            lsp_document_symbols,
            lsp_format,
            lsp_code_actions,
            lsp_code_action_resolve,
            models_list,
            models_set_key,
            models_keys,
            models_remove_key,
            agents_status,
        ])
        .setup(|app, _api| {
            let data_dir = app.path().app_data_dir()?.join("engine");
            let engine = tauri::async_runtime::block_on(Engine::start(EngineConfig {
                data_dir,
                opencode_bin: None,
            }))
            .map_err(|err| -> Box<dyn std::error::Error> { err.into() })?;
            // A `kill`, a logout or a closed terminal skips RunEvent::Exit: stop the
            // sidecars on those signals too, so none are left running (VEE-050).
            let e2 = engine.clone();
            tauri::async_runtime::spawn(async move { e2.stop_on_signals() });
            let mut rx = engine.subscribe();
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = handle.emit(EVENT_CHANNEL, ev);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
            });
            app.manage(engine);
            Ok(())
        })
        .on_event(|app, event| {
            // Stop OpenCode and wipe its run dirs when the app quits.
            if let tauri::RunEvent::Exit = event {
                if let Some(engine) = app.try_state::<Engine>() {
                    tauri::async_runtime::block_on(engine.shutdown());
                }
            }
        })
        .build()
}
