import { create } from 'zustand';
import type { CatchUpItem, CatchUpReason, LearnBrief, LearnMark, ProjectOwnership } from '@veeria/contracts';
import { call } from '../core/bridge';
import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';
import { refreshOwnership, useLearn } from './data';

/**
 * Catching up: the functions you haven't read as they are now, one at a time. The core
 * decides what is on the list (knowledge.rs) and writes the briefs; this file walks
 * through a list and records what you did with each one.
 */
interface BriefState { brief?: LearnBrief; error?: string }

interface CatchUp {
  /** The list being walked, taken when it started so it doesn't shift under you. */
  items: CatchUpItem[] | null;
  at: number;
  /** What the list is limited to ("this task"), or null for the whole project. */
  scope: string | null;
  briefs: Record<string, BriefState>;
  /** The question is showing for the current function. */
  asking: boolean;
  picked: number | null;
  /** Where to start in a project you don't know yet; loaded when there is nothing to catch up on. */
  start: CatchUpItem[];
  /** Plans whose end-of-task line was dismissed. */
  dismissed: string[];
}

export const useCatchUp = create<CatchUp>(() => ({ items: null, at: 0, scope: null, briefs: {}, asking: false, picked: null, start: [], dismissed: [] }));

/** One version of one function: a brief is only good for the change it was written about. */
export const keyOf = (i: CatchUpItem) => `${i.id}@${i.at}`;

const errText = (err: unknown) => String(err).replace(/^Error: /, '');

async function loadBrief(item: CatchUpItem) {
  const key = keyOf(item);
  const p = useStore.getState().project;
  const have = useCatchUp.getState().briefs[key];
  if (!p || (have && !have.error)) return;
  const put = (b: BriefState) => {
    // The project may have changed while the brief was being written.
    if (useStore.getState().project?.id === p.id) useCatchUp.setState((s) => ({ briefs: { ...s.briefs, [key]: b } }));
  };
  put({});
  try {
    put({ brief: (await call('learn_brief', { projectId: p.id, file: item.file, symbol: item.symbol })) as LearnBrief });
  } catch (err) {
    put({ error: errText(err) });
  }
}

export const retryBrief = (item: CatchUpItem) => void loadBrief(item);

function show(at: number) {
  const items = useCatchUp.getState().items;
  if (!items) return;
  const item = items[at];
  if (!item) {
    useCatchUp.setState({ items: null, at: 0, scope: null, asking: false, picked: null });
    return;
  }
  useCatchUp.setState({ at, asking: false, picked: null });
  const st = useStore.getState();
  st.showRange(item.file, item.lines.start, item.lines.end);
  void loadBrief(item);
}

/** Below this score a project counts as new to you, so Learn suggests where to start. */
const NEW_BELOW = 50;

export async function loadStart(own: ProjectOwnership | null) {
  const p = useStore.getState().project;
  if (!p || !own || own.projectId !== p.id) return;
  const start = own.score < NEW_BELOW ? ((await call('learn_start', { projectId: p.id }).catch(() => [])) as CatchUpItem[]) : [];
  if (useStore.getState().project?.id === p.id) useCatchUp.setState({ start });
}

/** Starts on a list: the whole project's, or the part of it a task or a commit is about. */
export function startCatchUp(items: CatchUpItem[], scope: string | null = null) {
  if (!items.length) return;
  // The code sits next to the brief, which agent mode has no room for.
  if (usePrefs.getState().layout === 'agent') usePrefs.getState().setPref('layout', 'editor');
  const st = useStore.getState();
  if (st.tour) st.endTour();
  if (st.panel !== 'learn') st.setPanel('learn');
  useCatchUp.setState({ items, scope });
  show(0);
}

export const stopCatchUp = () => useCatchUp.setState({ items: null, at: 0, scope: null, asking: false, picked: null });

/** Records what you did with a function. Failing to record it never gets in the way. */
export async function markKnown(file: string, symbol: string, mark: LearnMark) {
  const p = useStore.getState().project;
  if (!p) return;
  try {
    await call('learn_mark', { projectId: p.id, file, symbol, mark });
    void refreshOwnership();
  } catch { /* the function moved or an older core: it stays on the list */ }
}

/** Marks the current function (unless its question already did) and moves on. */
export function nextItem(mark: LearnMark | null) {
  const { items, at } = useCatchUp.getState();
  const item = items?.[at];
  if (!item) return;
  if (mark) void markKnown(item.file, item.symbol, mark);
  show(at + 1);
}

export function pickAnswer(choice: number) {
  const { items, at, briefs, picked } = useCatchUp.getState();
  const item = items?.[at];
  const check = item && briefs[keyOf(item)]?.brief?.check;
  if (!item || !check || picked != null) return;
  useCatchUp.setState({ picked: choice });
  void markKnown(item.file, item.symbol, choice === check.answer ? 'right' : 'missed');
}

/** The list for one finished task, or for the files about to be committed. */
export const forPlan = (items: CatchUpItem[], planId: string) => items.filter((i) => i.planId === planId);
export const forFiles = (items: CatchUpItem[], files: string[]) => items.filter((i) => files.includes(i.file));

const EMPTY: CatchUpItem[] = [];
export const useCatchUpList = () => useLearn((s) => s.own?.catchUp ?? EMPTY);

export const REASON: Record<CatchUpReason, string> = {
  unread: 'Landed without you opening it',
  changed: 'Changed since you knew it',
  outside: 'Changed outside veeria since you knew it',
  missed: 'You missed the question on this one',
  central: 'Much of this project runs through it',
};

export const functions = (n: number) => `${n} function${n === 1 ? '' : 's'}`;

/** Clears the walk when the project changes, and counts walkthrough stops you moved past as read. */
export function wireCatchUp() {
  let project = useStore.getState().project?.id;
  useStore.subscribe((s, prev) => {
    const was = prev.tour;
    if (was && s.tour !== was) {
      const same = s.tour?.walk.id === was.walk.id;
      const finished = !s.tour && was.index === was.walk.stops.length - 1;
      const stop = was.walk.stops[was.index];
      if (stop?.note && (finished || (same && s.tour!.index > was.index))) void markKnown(stop.file, stop.name, 'read');
    }
    if (s.project?.id === project) return;
    project = s.project?.id;
    useCatchUp.setState({ items: null, at: 0, scope: null, briefs: {}, asking: false, picked: null, start: [], dismissed: [] });
  });
}
