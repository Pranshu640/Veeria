import type { Walkthrough } from '@veeria/contracts';
import { call } from '../core/bridge';

// The core keeps walkthroughs in veeria.db; the browser demo keeps them per project in localStorage.
const key = (root: string) => `veeria.walks:${root}`;

export function savedWalks(root: string): Walkthrough[] {
  try { return JSON.parse(localStorage.getItem(key(root)) ?? '[]') as Walkthrough[]; } catch { return []; }
}

export function saveWalk(root: string, w: Walkthrough) {
  const list = [w, ...savedWalks(root).filter((x) => x.id !== w.id && x.title !== w.title)].slice(0, 20);
  localStorage.setItem(key(root), JSON.stringify(list));
  window.dispatchEvent(new Event('veeria:walks-changed'));
}

export function forgetWalk(root: string, id: string) {
  localStorage.setItem(key(root), JSON.stringify(savedWalks(root).filter((x) => x.id !== id)));
  window.dispatchEvent(new Event('veeria:walks-changed'));
}

/** Walkthroughs for the Learn list, newest first: from the core when there is one. */
export async function listWalks(core: boolean, projectId: string, root: string): Promise<Walkthrough[]> {
  if (!core) return savedWalks(root);
  try {
    const list = (await call('walkthrough_list', { projectId })) as Walkthrough[];
    return [...list].sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}
