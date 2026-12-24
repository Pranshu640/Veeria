import { create } from 'zustand';
import type { ModuleGraph, OwnLevel, ProjectOwnership } from '@veeria/contracts';
import { call } from '../core/bridge';
import { useStore } from '../state/store';

/**
 * Learn's data, from the core (VEE-028): ownership_get scores what you did in veeria from
 * veeria.db, module_graph draws the code map from the call graph. The browser demo answers
 * both from src/demo.
 */
interface LearnData {
  own: ProjectOwnership | null;
  graph: ModuleGraph | null;
  graphLoading: boolean;
  error: string | null;
}

export const useLearn = create<LearnData>(() => ({ own: null, graph: null, graphLoading: false, error: null }));

/** One look at the commit history at a time, shared by whoever asks meanwhile. */
const scans = new Map<string, Promise<number>>();
function scanHistory(projectId: string) {
  let scan = scans.get(projectId);
  if (!scan) {
    scan = (call('learn_history', { projectId }) as Promise<number>).catch(() => 0).finally(() => scans.delete(projectId));
    scans.set(projectId, scan);
  }
  return scan;
}

let ownSeq = 0;
export async function refreshOwnership() {
  const p = useStore.getState().project;
  if (!p) { useLearn.setState({ own: null }); return; }
  const n = ++ownSeq;
  const current = () => n === ownSeq && useStore.getState().project?.id === p.id;
  const get = async () => {
    const own = (await call('ownership_get', { projectId: p.id })) as ProjectOwnership;
    if (current()) useLearn.setState({ own });
  };
  try {
    await get();
    // The first look at a long history takes seconds, so the answer without it shows first.
    if ((await scanHistory(p.id)) && current()) await get();
  } catch (err) {
    if (n === ownSeq) useLearn.setState({ error: String(err).replace(/^Error: /, '') });
  }
}

let graphSeq = 0;
export async function loadGraph(folder: string | null = null) {
  const p = useStore.getState().project;
  if (!p) return;
  const n = ++graphSeq;
  useLearn.setState({ graphLoading: true, error: null });
  try {
    const graph = (await call('module_graph', { projectId: p.id, folder })) as ModuleGraph;
    if (n === graphSeq && useStore.getState().project?.id === p.id) useLearn.setState({ graph, graphLoading: false });
  } catch (err) {
    if (n === graphSeq && useStore.getState().project?.id === p.id) useLearn.setState({ graphLoading: false, error: String(err).replace(/^Error: /, '') });
  }
}

/** A file's level and score from the last ownership answer. */
export function ownOf(own: ProjectOwnership | null, file: string): { level: OwnLevel; score: number } {
  const f = own?.files.find((x) => x.file === file);
  return f ? { level: f.level, score: f.score } : { level: 'unseen', score: 0 };
}

/**
 * Keeps ownership fresh: on project open, and a moment after anything that can change it
 * (a decided hunk, an applied step, graded questions, a file created or deleted), or when a panel that shows it opens.
 */
export function wireLearn() {
  let prev = useStore.getState();
  let t: ReturnType<typeof setTimeout> | undefined;
  const soon = () => { clearTimeout(t); t = setTimeout(() => void refreshOwnership(), 600); };
  if (prev.project) void refreshOwnership();
  useStore.subscribe((s) => {
    if (s.project?.id !== prev.project?.id) {
      graphSeq++; // a map still loading for the old project must not land
      useLearn.setState({ own: null, graph: null, graphLoading: false, error: null });
      if (s.project) void refreshOwnership();
    } else if (s.hunks !== prev.hunks || s.plan !== prev.plan || s.feed !== prev.feed || s.tree !== prev.tree) soon();
    // A pull or a commit in a terminal changes none of those, so look again when it is about to be seen.
    else if (s.panel !== prev.panel && (s.panel === 'learn' || s.panel === 'changes')) soon();
    prev = s;
  });
}
