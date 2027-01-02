// Shared contracts between the veeria desktop UI and the veeria core.
// The wire types are generated from the Rust crate crates/veeria-protocol (ts-rs) into ./generated.
// This file only adds what the UI needs on top: the command map and the event channel name.

export * from './generated/veeria';

import type {
  CheckpointRewind, ClarifyAnswer, CoachHandoff, CoachSubmit, CoachCheck, CoachHintAsk, FsCreate, FsDelete, FsList, FsRename, FsRead, FsWrite, GraphGet, HunkAsk, HunkConfirmSymbol,
  HunkDecide, HunkRaise, HunkViewed, ModelsList, ModelsSetKey, AgentsStatus, StepSetMode, PlanApprove, PlanUpdate, ProjectOpen, ProjectSettingsUpdate, QuestionsAnswer, StepApply, ThreadCancel,
  ThreadCreate, ThreadLoad, ThreadSend, ThreadsList, ProjectsRecent, SearchText, SearchSymbols,
  WorktreeApply, WorktreeCreate, WorktreeRemove, WorktreesList, WorktreeUpdate, UsageSummary,
  FsCopy, FsImport, SettingsGet, SettingsUpdate, LogRecent, CheckpointsList, CheckpointPreview, CheckpointUndoRewind,
  WalkthroughCreate, WalkthroughList, WalkthroughGet, WalkthroughQuiz, OwnershipGet, ModuleGraphGet, LearnBriefGet, LearnMarkSet, LearnSinceGet, LearnStoryGet, LearnHistoryScan, LearnStart,
  CommandAnswer, CommandCancel, CommandsList,
  HunkRejectWithDependents, AgentStart, CheckTrustSet,
  LspSync, LspClose, LspHover, LspDefinition, LspCompletionArgs, LspCompletionResolve, LspSignatureHelpArgs, LspReferences, LspRename, LspDocumentSymbols, LspFormat, LspCodeActions, LspCodeActionResolve,
  AttachPaste,
  ThreadRename, ThreadDelete,
} from './generated/veeria';

export type Id = string;

/** Calls from the UI to the core, invoked as "plugin:veeria|<key>" (crate tauri-plugin-veeria). */
export interface ClientCalls {
  project_open: ProjectOpen;
  project_settings_update: ProjectSettingsUpdate;
  agent_start: AgentStart;
  check_trust_set: CheckTrustSet;
  thread_create: ThreadCreate;
  thread_send: ThreadSend;
  thread_cancel: ThreadCancel;
  clarify_answer: ClarifyAnswer;
  plan_update: PlanUpdate;
  plan_approve: PlanApprove;
  hunk_decide: HunkDecide;
  hunk_ask: HunkAsk;
  hunk_confirm_symbol: HunkConfirmSymbol;
  hunk_raise: HunkRaise;
  hunk_viewed: HunkViewed;
  step_apply: StepApply;
  step_set_mode: StepSetMode;
  coach_handoff: CoachHandoff;
  coach_submit: CoachSubmit;
  coach_check: CoachCheck;
  coach_hint_ask: CoachHintAsk;
  questions_answer: QuestionsAnswer;
  checkpoint_rewind: CheckpointRewind;
  graph_get: GraphGet;
  fs_read: FsRead;
  fs_list: FsList;
  fs_write: FsWrite;
  models_list: ModelsList;
  models_set_key: ModelsSetKey;
  agents_status: AgentsStatus;
  models_keys: Record<string, never>;
  models_remove_key: { provider: string };
  fs_create: FsCreate;
  fs_rename: FsRename;
  fs_delete: FsDelete;
  search_text: SearchText;
  search_symbols: SearchSymbols;
  threads_list: ThreadsList;
  thread_load: ThreadLoad;
  projects_recent: ProjectsRecent;
  worktree_create: WorktreeCreate;
  worktrees_list: WorktreesList;
  worktree_apply: WorktreeApply;
  worktree_update: WorktreeUpdate;
  worktree_remove: WorktreeRemove;
  usage_summary: UsageSummary;
  fs_copy: FsCopy;
  fs_import: FsImport;
  settings_get: SettingsGet;
  settings_update: SettingsUpdate;
  log_recent: LogRecent;
  checkpoints_list: CheckpointsList;
  checkpoint_preview: CheckpointPreview;
  checkpoint_undo_rewind: CheckpointUndoRewind;
  walkthrough_create: WalkthroughCreate;
  walkthrough_list: WalkthroughList;
  walkthrough_get: WalkthroughGet;
  walkthrough_quiz: WalkthroughQuiz;
  command_answer: CommandAnswer;
  command_cancel: CommandCancel;
  commands_list: CommandsList;
  hunk_reject_with_dependents: HunkRejectWithDependents;
  lsp_sync: LspSync;
  lsp_close: LspClose;
  lsp_hover: LspHover;
  lsp_definition: LspDefinition;
  ownership_get: OwnershipGet;
  module_graph: ModuleGraphGet;
  learn_brief: LearnBriefGet;
  learn_mark: LearnMarkSet;
  learn_since: LearnSinceGet;
  learn_story: LearnStoryGet;
  learn_history: LearnHistoryScan;
  learn_start: LearnStart;
  lsp_completion: LspCompletionArgs;
  lsp_completion_resolve: LspCompletionResolve;
  lsp_signature_help: LspSignatureHelpArgs;
  lsp_references: LspReferences;
  lsp_rename: LspRename;
  lsp_document_symbols: LspDocumentSymbols;
  lsp_format: LspFormat;
  lsp_code_actions: LspCodeActions;
  lsp_code_action_resolve: LspCodeActionResolve;
  attach_paste: AttachPaste;
  thread_rename: ThreadRename;
  thread_delete: ThreadDelete;
}

export const EVENT_CHANNEL = 'veeria://event';
