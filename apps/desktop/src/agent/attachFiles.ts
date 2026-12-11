import { useStore } from '../state/store';
import { isTauri } from '../core/bridge';

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** True for files the model sees as images. */
export const isImageName = (name: string) => IMAGE.test(name);

/** Asks for files anywhere on disk and attaches them to the next message. */
export async function pickAttachments() {
  if (!useStore.getState().core) return false;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple: true, directory: false, title: 'Attach files to your message' });
  const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : [];
  useStore.getState().attachFiles(paths);
  return true;
}

/** The agent panel under a window point (CSS pixels), if any. */
const panelAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('.vx-agent') ?? null;

/**
 * The desktop app takes file drops from the OS itself (the page never sees them), so
 * drops over the agent panel are picked up here and attached. `hover` reports whether
 * a drag is over the panel, to light it up. Returns a cleanup.
 */
export function listenForOsDrops(hover: (on: boolean) => void): () => void {
  if (!isTauri || !useStore.getState().core) return () => {};
  let off: (() => void) | undefined;
  let dead = false;
  void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
    getCurrentWebview()
      .onDragDropEvent((ev) => {
        const p = ev.payload;
        if (p.type === 'leave') return hover(false);
        const r = window.devicePixelRatio || 1;
        const over = panelAt(p.position.x / r, p.position.y / r);
        if (p.type === 'over' || p.type === 'enter') return hover(!!over);
        hover(false);
        if (over && p.paths.length) useStore.getState().attachFiles(p.paths);
      })
      .then((u) => (dead ? u() : (off = u))),
  );
  return () => {
    dead = true;
    off?.();
  };
}
