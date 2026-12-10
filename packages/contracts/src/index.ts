// Shared contracts between the veeria desktop UI and the veeria core.
// The wire types are generated from the Rust crate crates/veeria-protocol (ts-rs) into ./generated.
// This file only adds what the UI needs on top: the command map and the event channel name.

export * from './generated/veeria';

import type {
  CheckpointRewind, ClarifyAnswer, CoachHandoff, CoachSubmit, FsCreate, FsDelete, FsList, FsRename, FsRead, FsWrite, GraphGet, HunkAsk, HunkConfirmSymbol,
  HunkDecide, HunkRaise, HunkViewed, ModelsList, ModelsSetKey, StepSetMode, PlanApprove, PlanUpdate, ProjectOpen, ProjectSettingsUpdate, QuestionsAnswer, StepApply, ThreadCancel,
  ThreadCreate, ThreadLoad, ThreadSend, ThreadsList, ProjectsRecent, SearchText, UsageSummary,
} from './generated/veeria';

export type Id = string;

/** Calls from the UI to the core, invoked as "plugin:veeria|<key>" (crate tauri-plugin-veeria). */
export interface ClientCalls {
  project_open: ProjectOpen;
  project_settings_update: ProjectSettingsUpdate;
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
  questions_answer: QuestionsAnswer;
  checkpoint_rewind: CheckpointRewind;
  graph_get: GraphGet;
  fs_read: FsRead;
  fs_list: FsList;
  fs_write: FsWrite;
  models_list: ModelsList;
  models_set_key: ModelsSetKey;
  fs_create: FsCreate;
  fs_rename: FsRename;
  fs_delete: FsDelete;
  search_text: SearchText;
  threads_list: ThreadsList;
  thread_load: ThreadLoad;
  projects_recent: ProjectsRecent;
  usage_summary: UsageSummary;
  walkthrough_start: WalkthroughStart;
}

/* ---------- Provisional: walkthroughs (VEE-029) ----------
 * Written by the UI so the player can be built before the core command exists.
 * The core's generated types replace these; keep the field names if you can. */

/** One stop of a walkthrough: a function or block, in the order the code runs. */
export interface TourStop {
  id: string;
  /** Project-relative path. */
  file: string;
  /** Function or block name shown on the card, e.g. "requireSession" or "GET /tasks handler". */
  symbol: string;
  /** 1-based, inclusive. */
  line: number;
  endLine: number;
  /** Short explanation: what it does and why it matters here. */
  note: string;
  /** Graph node id of the symbol, when the core has one (Flow view sync). */
  nodeId?: string;
}

export interface Walkthrough {
  id: string;
  projectId: string;
  title: string;
  /** What was asked for: a route, a file, a folder or a question. */
  target: string;
  createdAt: number;
  stops: TourStop[];
}

/** Build (or reuse) a walkthrough of `target`. Returns it whole. */
export interface WalkthroughStart {
  projectId: string;
  target: string;
}

export const EVENT_CHANNEL = 'veeria://event';
