import { call, isDemo } from '../core/bridge';
import { useStore, projectId } from '../state/store';
import { demoUploads } from '../demo/engine';

/**
 * Bringing files from elsewhere into the project (VEE-061): dropped from Finder on the file
 * tree, or picked with Import files (⌘I). The core copies them (fs_import) and never replaces
 * anything: a taken name becomes "name 2.ext".
 */

/** The folder ⌘I imports into: the explorer keeps it in step with its selection. */
export const importTarget = { dir: '' };

/** Copies absolute paths into `dir` (project-relative, "" = root). Returns the new paths. */
export async function importInto(paths: string[], dir: string): Promise<string[]> {
  if (!paths.length) return [];
  const made = (await call('fs_import', { projectId: projectId(), paths, dir })) as string[];
  let st = useStore.getState();
  if (st.core) await st.loadTree();
  else {
    // The demo has no file index to reload: list the new files and their text by hand.
    paths.forEach((p, i) => made[i] != null && st.setDisk(made[i], demoUploads.get(p) ?? ''));
    useStore.setState((s) => ({ tree: [...new Set([...s.tree, ...made])].sort() }));
  }
  st = useStore.getState();
  if (made.length === 1 && st.tree.includes(made[0])) st.open(made[0], undefined, true);
  window.dispatchEvent(new CustomEvent('vx-imported', { detail: made }));
  return made;
}

/** Asks for files, then imports them into `dir`. */
export async function pickAndImport(dir = importTarget.dir): Promise<string[]> {
  if (!useStore.getState().core) return [];
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple: true, directory: false, title: dir ? `Import files into ${dir}` : 'Import files into the project' });
  const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : [];
  return importInto(paths, dir);
}

/** The browser demo has no disk: dropped files are read and handed to the demo engine. */
export async function importDropped(files: File[], dir: string): Promise<string[]> {
  if (!isDemo) return [];
  const paths = await Promise.all(files.map(async (f) => {
    const p = `/dropped/${Date.now().toString(36)}/${f.name}`;
    demoUploads.set(p, await f.text());
    return p;
  }));
  return importInto(paths, dir);
}

type DropEvent = { type: 'enter' | 'over' | 'drop' | 'leave'; paths?: string[]; position?: { x: number; y: number } };

/**
 * Files dragged in from the OS. Tauri takes those drops away from the page, so they arrive
 * here with their paths and a position in physical pixels. Returns an unsubscribe.
 */
export function onOsDrop(fn: (e: { type: DropEvent['type']; paths: string[]; x: number; y: number }) => void): () => void {
  if (isDemo) return () => {};
  let off: (() => void) | null = null;
  let dead = false;
  let paths: string[] = [];
  void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
    getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload as DropEvent;
      if (p.paths) paths = p.paths;
      const r = window.devicePixelRatio || 1;
      fn({ type: p.type, paths, x: (p.position?.x ?? -1) / r, y: (p.position?.y ?? -1) / r });
      if (p.type === 'drop' || p.type === 'leave') paths = [];
    }),
  ).then((u) => { if (dead) u(); else off = u; });
  return () => { dead = true; off?.(); };
}
