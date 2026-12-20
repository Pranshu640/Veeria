import type { ClipboardEvent } from 'react';
import { call } from '../core/bridge';
import { useStore } from '../state/store';

let pasted = 0;

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

function dataUrl(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('could not read the image'));
    r.readAsDataURL(f);
  });
}

/**
 * Images on the clipboard (a screenshot, an image copied from a browser) become
 * attachments: the core saves each one and it is attached like a picked file. Text on
 * the clipboard still pastes as text. Resolves to an error message, or null.
 */
export async function pasteImages(e: ClipboardEvent<HTMLTextAreaElement>): Promise<string | null> {
  const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type in EXT);
  if (!images.length) return null;
  if (!e.clipboardData.getData('text/plain')) e.preventDefault();
  for (const f of images) {
    // Screenshots arrive as "image.png"; number them so several can be told apart.
    const name = f.name && f.name !== 'image.png' ? f.name : `Pasted image ${++pasted}.${EXT[f.type]}`;
    try {
      const path = (await call('attach_paste', { name, data: await dataUrl(f) })) as string;
      useStore.getState().attachFiles([path]);
    } catch (err) {
      return `${name} was not attached: ${String(err).replace(/^Error: /, '')}`;
    }
  }
  return null;
}
