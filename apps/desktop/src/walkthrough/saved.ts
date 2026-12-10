import type { Walkthrough } from '@veeria/contracts';

// Interim until the core stores walkthroughs in veeria.db (VEE-029 T2): kept per project in localStorage.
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
