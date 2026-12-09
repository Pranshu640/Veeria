import { create } from 'zustand';
import type {
  CheckResult, ClarifyQuestion, CoachFeedback, CoachHint, GraphDelta, Hunk, LumiMood, Plan, ServerEvent, Step, ThreadMode, ThreadStatus, ToolActivity, UsageInfo,
} from '@veeria/contracts';
import { TASKLY_FILES, TASKLY_TREE } from '../demo/taskly';
import { call, onEvent } from '../core/bridge';

export type FeedItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'agent'; id: string; text: string; done: boolean }
  | { kind: 'tools'; id: string; items: ToolActivity[] }
  | { kind: 'clarify'; id: string; questions: ClarifyQuestion[]; answers?: Record<string, string> }
  | { kind: 'plan'; id: string }
  | { kind: 'step'; id: string; stepId: string }
  | { kind: 'check'; id: string; result: CheckResult };

export type Panel = 'files' | 'search' | 'changes' | 'flow' | 'learn' | 'models';
export const FLOW_TAB = 'flow://plan';

export interface CoachState {
  stepId: string;
  hints: CoachHint[];
  file: string;
  index: number;
  wrong: number;
  revealed: boolean;
  feedback?: CoachFeedback;
}

interface State {
  theme: 'light' | 'dark';
  panel: Panel;
  files: Record<string, string>;
  tree: string[];
  tabs: string[];
  active: string | null;
  agentWidth: number;
  agentOpen: boolean;
  paletteOpen: boolean;
  revealLine: { path: string; line: number; n: number } | null;

  thread: { title: string; status: ThreadStatus; mood: LumiMood; line: string; mode: ThreadMode };
  feed: FeedItem[];
  plan: Plan | null;
  graph: GraphDelta | null;
  hunks: Record<string, Hunk>;
  stepBefore: Record<string, string>;
  currentStepId: string | null;
  focusedHunk: string | null;
  /** A keyboard command for one card (open Ask or Edit), consumed by that card. */
  cardCmd: { unitId: string; cmd: 'ask' | 'edit'; n: number } | null;
  asks: Record<string, { question: string; answer: string; done: boolean }>;
  coach: CoachState | null;
  usage: UsageInfo;

  setTheme(t: 'light' | 'dark'): void;
  setPanel(p: Panel): void;
  open(path: string, line?: number): void;
  closeTab(path: string): void;
  setFile(path: string, text: string): void;
  setAgentWidth(w: number): void;
  toggleAgent(): void;
  setPalette(open: boolean): void;
  setMode(m: ThreadMode): void;
  focusHunk(id: string | null): void;

  send(text: string): void;
  answerClarify(feedId: string, answers: Record<string, string>): void;
  updateStep(stepId: string, patch: Partial<Step>): void;
  approvePlan(): void;
  decide(hunkId: string, decision: Hunk['decision'], extra?: { userText?: string; reason?: string }): void;
  raise(hunkId: string): void;
  ask(hunkId: string, question: string): void;
  applyStep(stepId: string): void;
  coachAdvance(ok: boolean): void;
  coachReveal(): void;
  coachSubmit(text: string): void;
}

let seq = 0;
const nid = (p: string) => `${p}${++seq}`;

const savedTheme = (typeof localStorage !== 'undefined' && localStorage.getItem('veeria.theme')) as 'light' | 'dark' | null;

export const useStore = create<State>((set, get) => ({
  theme: savedTheme ?? 'light',
  panel: 'files',
  files: { ...TASKLY_FILES },
  tree: [...TASKLY_TREE],
  tabs: ['src/routes/tasks.ts'],
  active: 'src/routes/tasks.ts',
  agentWidth: 420,
  agentOpen: true,
  paletteOpen: false,
  revealLine: null,

  thread: { title: 'New thread', status: 'idle', mood: 'sleep', line: 'resting', mode: 'review' },
  feed: [],
  plan: null,
  graph: null,
  hunks: {},
  stepBefore: {},
  currentStepId: null,
  focusedHunk: null,
  cardCmd: null,
  asks: {},
  coach: null,
  usage: { provider: 'OpenCode', model: 'deepseek-v4.1-flash', free: true, privacy: 'private', requestsToday: 12 },

  setTheme(theme) {
    localStorage.setItem('veeria.theme', theme);
    set({ theme });
  },
  setPanel(panel) {
    if (panel === 'flow') {
      get().open(FLOW_TAB);
    }
    set({ panel });
  },
  open(path, line) {
    const { tabs } = get();
    set({ tabs: tabs.includes(path) ? tabs : [...tabs, path], active: path });
    if (line) set({ revealLine: { path, line, n: Date.now() } });
  },
  closeTab(path) {
    const { tabs, active } = get();
    const i = tabs.indexOf(path);
    const next = tabs.filter((t) => t !== path);
    set({ tabs: next, active: active === path ? next[Math.min(i, next.length - 1)] ?? null : active });
  },
  setFile(path, text) {
    set((s) => ({ files: { ...s.files, [path]: text } }));
  },
  setAgentWidth(w) {
    set({ agentWidth: Math.max(340, Math.min(640, w)) });
  },
  toggleAgent() {
    set((s) => ({ agentOpen: !s.agentOpen }));
  },
  setPalette(paletteOpen) {
    set({ paletteOpen });
  },
  setMode(mode) {
    set((s) => ({ thread: { ...s.thread, mode } }));
  },
  focusHunk(id) {
    set({ focusedHunk: id });
  },

  send(text) {
    const t = text.trim();
    if (!t) return;
    set((s) => ({
      feed: [...s.feed, { kind: 'user', id: nid('u'), text: t }],
      thread: s.thread.title === 'New thread' ? { ...s.thread, title: titleFrom(t) } : s.thread,
    }));
    void call('thread_send', { threadId: 't1', text: t, mode: get().thread.mode });
  },
  answerClarify(feedId, answers) {
    set((s) => ({ feed: s.feed.map((f) => (f.id === feedId && f.kind === 'clarify' ? { ...f, answers } : f)) }));
    void call('clarify_answer', { threadId: 't1', answers });
  },
  updateStep(stepId, patch) {
    const plan = get().plan;
    if (!plan) return;
    const steps = plan.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s));
    set({ plan: { ...plan, steps } });
    void call('plan_update', { planId: plan.id, steps, comment: null });
  },
  approvePlan() {
    const plan = get().plan;
    if (!plan) return;
    set({ plan: { ...plan, status: 'approved' } });
    void call('plan_approve', { planId: plan.id });
  },
  decide(hunkId, decision, extra) {
    const h = get().hunks[hunkId];
    if (!h) return;
    set((s) => ({ hunks: { ...s.hunks, [hunkId]: { ...h, decision, userText: extra?.userText ?? h.userText, rejectReason: extra?.reason } } }));
    void call('hunk_decide', { hunkId, decision, userText: extra?.userText ?? null, reason: extra?.reason ?? null });
  },
  raise(hunkId) {
    void call('hunk_raise', { hunkId });
  },
  ask(hunkId, question) {
    set((s) => ({ asks: { ...s.asks, [hunkId]: { question, answer: '', done: false } } }));
    void call('hunk_ask', { hunkId, question });
  },
  applyStep(stepId) {
    void call('step_apply', { stepId });
  },
  coachAdvance(ok) {
    const c = get().coach;
    if (!c) return;
    if (!ok) return set({ coach: { ...c, wrong: c.wrong + 1 } });
    set({ coach: { ...c, index: c.index + 1, wrong: 0, revealed: false } });
  },
  coachReveal() {
    const c = get().coach;
    if (!c || c.revealed) return;
    set({ coach: { ...c, revealed: true } });
    const h = c.hints[c.index];
    if (h) void call('coach_reveal', { hintId: h.id });
  },
  coachSubmit(text) {
    const c = get().coach;
    if (!c) return;
    set({ coach: { ...c, index: c.hints.length } });
    void call('coach_submit', { stepId: c.stepId, text });
  },
}));

function titleFrom(t: string) {
  const s = t.replace(/\s+/g, ' ').slice(0, 48);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function reduce(ev: ServerEvent) {
  const s = useStore.getState();
  const set = useStore.setState;
  switch (ev.type) {
    case 'agent.status':
      set({ thread: { ...s.thread, status: ev.status, mood: ev.mood, line: ev.line } });
      break;
    case 'agent.delta': {
      if (ev.messageId.startsWith('ask:')) {
        const id = ev.messageId.slice(4);
        const a = s.asks[id];
        if (a) set({ asks: { ...s.asks, [id]: { ...a, answer: ev.text, done: !!ev.done } } });
        break;
      }
      const i = s.feed.findIndex((f) => f.id === ev.messageId);
      if (i >= 0) {
        const feed = [...s.feed];
        feed[i] = { kind: 'agent', id: ev.messageId, text: ev.text, done: !!ev.done };
        set({ feed });
      } else set({ feed: [...s.feed, { kind: 'agent', id: ev.messageId, text: ev.text, done: !!ev.done }] });
      break;
    }
    case 'agent.tool': {
      const last = s.feed[s.feed.length - 1];
      if (last?.kind === 'tools') {
        const exists = last.items.some((x) => x.id === ev.activity.id);
        const items = exists ? last.items.map((x) => (x.id === ev.activity.id ? ev.activity : x)) : [...last.items, ev.activity];
        set({ feed: [...s.feed.slice(0, -1), { ...last, items }] });
      } else set({ feed: [...s.feed, { kind: 'tools', id: nid('t'), items: [ev.activity] }] });
      break;
    }
    case 'clarify.asked':
      set({ feed: [...s.feed, { kind: 'clarify', id: nid('c'), questions: ev.questions }] });
      break;
    case 'plan.proposed':
      set({ plan: ev.plan, graph: ev.graph, feed: [...s.feed, { kind: 'plan', id: nid('p') }] });
      break;
    case 'step.proposed': {
      const hunks = { ...s.hunks };
      ev.hunks.forEach((h) => (hunks[h.id] = h));
      const plan = s.plan && { ...s.plan, status: 'in-progress' as const, steps: s.plan.steps.map((x) => (x.id === ev.step.id ? ev.step : x)) };
      const firstOpen = ev.hunks.find((h) => h.decision === 'pending');
      set({
        hunks,
        plan,
        graph: ev.graph,
        currentStepId: ev.step.id,
        stepBefore: { ...s.stepBefore, [ev.step.id]: ev.before },
        feed: [...s.feed, { kind: 'step', id: nid('s'), stepId: ev.step.id }],
        focusedHunk: firstOpen?.id ?? null,
        coach: null,
        tree: s.tree.includes(ev.step.file) ? s.tree : [...s.tree, ev.step.file].sort(),
      });
      useStore.getState().open(ev.step.file);
      break;
    }
    case 'coach.hints':
      set({ coach: { stepId: ev.stepId, file: ev.file, hints: ev.hints, index: 0, wrong: 0, revealed: false } });
      break;
    case 'coach.feedback':
      if (s.coach?.stepId === ev.feedback.stepId) set({ coach: { ...s.coach, feedback: ev.feedback } });
      break;
    case 'hunk.answered':
      set({ asks: { ...s.asks, [ev.hunkId]: { question: ev.question, answer: ev.answer, done: true } } });
      break;
    case 'agent.error':
      set({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: ev.message, done: true }] });
      break;
    case 'thread.updated':
      set({ thread: { ...s.thread, title: ev.thread.title, mode: ev.thread.mode, status: ev.thread.status } });
      break;
    case 'plan.updated':
      set({ plan: ev.plan });
      break;
    case 'questions.asked':
    case 'questions.graded':
      break;
    case 'hunk.updated':
      set({ hunks: { ...s.hunks, [ev.hunk.id]: ev.hunk } });
      break;
    case 'step.applied': {
      const plan = s.plan && {
        ...s.plan,
        steps: s.plan.steps.map((x) => (x.id === ev.stepId ? { ...x, status: 'applied' as const } : x)),
      };
      const step = s.plan?.steps.find((x) => x.id === ev.stepId);
      set({
        plan,
        files: step ? { ...s.files, [step.file]: ev.after } : s.files,
        currentStepId: s.currentStepId === ev.stepId ? null : s.currentStepId,
        focusedHunk: null,
        coach: s.coach?.stepId === ev.stepId ? null : s.coach,
      });
      break;
    }
    case 'check.result':
      set({ feed: [...s.feed, { kind: 'check', id: nid('k'), result: ev.result }] });
      break;
    case 'usage.updated':
      set({ usage: ev.usage });
      break;
    case 'provider.limited':
      break;
  }
}

onEvent(reduce);
(window as unknown as { __store: typeof useStore }).__store = useStore;

/** Hunks of a step, in file order. */
export function stepHunks(hunks: Record<string, Hunk>, stepId: string) {
  return Object.values(hunks)
    .filter((h) => h.stepId === stepId)
    .sort((a, b) => a.range.start - b.range.start || a.id.localeCompare(b.id));
}

/** Review units: risky hunks one by one, routine hunks grouped per symbol, mechanical hidden. */
export interface ReviewUnit {
  id: string;
  tier: 'routine' | 'risky';
  symbol: string;
  hunkIds: string[];
}
export function reviewUnits(hs: Hunk[]): ReviewUnit[] {
  const units: ReviewUnit[] = [];
  for (const h of hs) {
    if (h.tier === 'mechanical') continue;
    if (h.tier === 'risky') units.push({ id: h.id, tier: 'risky', symbol: h.symbol, hunkIds: [h.id] });
    else {
      const u = units.find((x) => x.tier === 'routine' && x.symbol === h.symbol);
      if (u) u.hunkIds.push(h.id);
      else units.push({ id: h.id, tier: 'routine', symbol: h.symbol, hunkIds: [h.id] });
    }
  }
  return units;
}
