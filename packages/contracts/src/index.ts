// Shared contracts between the veeria desktop UI and the veeria core.
// The wire types are generated from the Rust crate crates/veeria-protocol (ts-rs) into ./generated.
// This file only adds what the UI needs on top: the command map and the event channel name.

export * from './generated/veeria';

import type {
  CheckpointRewind, ClarifyAnswer, CoachReveal, CoachSubmit, FsList, FsRead, GraphGet, HunkAsk, HunkDecide, HunkRaise,
  HunkViewed, PlanApprove, PlanUpdate, ProjectOpen, ProjectSettingsUpdate, QuestionsAnswer, StepApply, ThreadCancel,
  ThreadCreate, ThreadSend,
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
  hunk_raise: HunkRaise;
  hunk_viewed: HunkViewed;
  step_apply: StepApply;
  coach_submit: CoachSubmit;
  coach_reveal: CoachReveal;
  questions_answer: QuestionsAnswer;
  checkpoint_rewind: CheckpointRewind;
  graph_get: GraphGet;
  fs_read: FsRead;
  fs_list: FsList;
}

export const EVENT_CHANNEL = 'veeria://event';
