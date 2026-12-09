// Shared contracts between the veeria desktop UI and the veeria core (Rust/Tauri + engine).
// Mirrors the data model in the product spec v1.0 ("Data model, events and APIs").

export type Id = string;

export type Tier = 'mechanical' | 'routine' | 'risky';
export type HunkDecision = 'pending' | 'accepted' | 'rejected' | 'edited';
export type StepStatus = 'planned' | 'proposed' | 'reviewing' | 'applied' | 'skipped';
export type PlanStatus = 'draft' | 'approved' | 'in-progress' | 'done' | 'abandoned';
export type ThreadMode = 'review' | 'coach';
export type ThreadStatus = 'idle' | 'working' | 'awaiting-you' | 'done';
export type LumiMood = 'awake' | 'look' | 'happy' | 'sleep';

export interface Project {
  id: Id;
  name: string;
  rootPath: string;
  languages: string[];
  branch: string;
}

export interface Thread {
  id: Id;
  projectId: Id;
  title: string;
  mode: ThreadMode;
  status: ThreadStatus;
}

/** 1-based, inclusive line range in the file as it was before the step. */
export interface LineRange {
  start: number;
  end: number;
}

export interface Hunk {
  id: Id;
  stepId: Id;
  /** Function, method or component this hunk belongs to, used to group cards. */
  symbol: string;
  range: LineRange;
  oldText: string;
  newText: string;
  title: string;
  reason: string;
  /** Optional "line N" callout: the line that matters most, 1-based within newText. */
  focusLine?: number;
  tags: string[];
  concepts: string[];
  tier: Tier;
  /** One-line justification for the tier, from the risk guidelines. */
  tierReason: string;
  decision: HunkDecision;
  auto?: boolean;
  userText?: string;
  rejectReason?: string;
  viewedAt?: number;
  stale?: boolean;
}

export interface Step {
  id: Id;
  planId: Id;
  order: number;
  file: string;
  intent: string;
  why: string;
  plannedSymbols: string[];
  tier: Tier;
  status: StepStatus;
  mode: ThreadMode;
}

export interface Plan {
  id: Id;
  threadId: Id;
  goal: string;
  entrySymbol: string;
  steps: Step[];
  status: PlanStatus;
}

export type NodeStatus = 'added' | 'review' | 'planned' | 'removed' | 'modified' | 'unchanged';
export type EdgeStatus = 'new' | 'removed' | 'existing' | 'maybe';

export interface GraphNode {
  id: Id;
  name: string;
  file: string;
  kind: 'function' | 'method' | 'component' | 'route' | 'class';
  layer?: string;
  status: NodeStatus;
  decided?: number;
  total?: number;
  signatureBefore?: string;
  signatureAfter?: string;
  reason?: string;
  stepId?: Id;
}

export interface GraphEdge {
  id: Id;
  from: Id;
  to: Id;
  status: EdgeStatus;
}

export interface GraphDelta {
  scope: 'step' | 'plan' | 'symbol';
  rootId: Id;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface CheckResult {
  stepId: Id;
  name: string;
  passed: boolean;
  detail?: string;
}

export interface ClarifyQuestion {
  id: Id;
  question: string;
  suggestions: string[];
}

/** Coach mode: one line the person writes themselves, with a hint that grows if they get stuck. */
export interface CoachHint {
  id: Id;
  /** 1-based line in the file where this line goes. */
  line: number;
  /** Accepted answers, compared ignoring whitespace. */
  accept: string[];
  /** Ghost hint shown first. */
  partial: string;
  /** Ghost hint shown after a wrong attempt. */
  full: string;
  why: string;
  /** Insert a fresh line to type on. */
  insert?: boolean;
}

export type ToolActivity = { id: Id; label: string; state: 'run' | 'done' };

export interface UsageInfo {
  provider: string;
  model: string;
  free: boolean;
  privacy: 'private' | 'retained' | 'may-train';
  requestsToday: number;
  limitToday?: number;
}

/** Events pushed from the core to the UI over the Tauri event "veeria://event". */
export type ServerEvent =
  | { type: 'agent.delta'; threadId: Id; messageId: Id; text: string; done?: boolean }
  | { type: 'agent.tool'; threadId: Id; activity: ToolActivity }
  | { type: 'agent.status'; threadId: Id; status: ThreadStatus; mood: LumiMood; line: string }
  | { type: 'clarify.asked'; threadId: Id; questions: ClarifyQuestion[] }
  | { type: 'plan.proposed'; plan: Plan; graph: GraphDelta }
  | { type: 'step.proposed'; step: Step; hunks: Hunk[]; before: string; graph: GraphDelta; coach?: CoachHint[] }
  | { type: 'hunk.updated'; hunk: Hunk }
  | { type: 'step.applied'; stepId: Id; after: string }
  | { type: 'check.result'; result: CheckResult }
  | { type: 'usage.updated'; usage: UsageInfo }
  | { type: 'provider.limited'; provider: string; resetAt: number };

/** Calls from the UI to the core. Invoked as "plugin:veeria|<key>" (Tauri plugin crate tauri-plugin-veeria). */
export interface ClientCalls {
  thread_send: { threadId: Id; text: string; mode: ThreadMode };
  thread_cancel: { threadId: Id };
  clarify_answer: { threadId: Id; answers: Record<Id, string> };
  plan_update: { planId: Id; steps: Step[] };
  plan_approve: { planId: Id };
  /** decision 'pending' undoes an earlier decision. */
  hunk_decide: { hunkId: Id; decision: HunkDecision; userText?: string; reason?: string };
  hunk_ask: { hunkId: Id; question: string };
  step_apply: { stepId: Id };
  /** Coach mode: the person wrote the step themselves; the core checks and applies their text. */
  coach_submit: { stepId: Id; text: string };
  /** Raise a hunk's tier from the card ("review this hunk by hunk"). */
  hunk_raise: { hunkId: Id };
  checkpoint_rewind: { stepId: Id };
  graph_get: { scope: GraphDelta['scope']; id: Id };
  fs_read: { path: string };
  fs_list: { path: string };
}

export const EVENT_CHANNEL = 'veeria://event';
