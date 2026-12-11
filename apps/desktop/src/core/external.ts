import { isDemo } from './bridge';

/** Links veeria hands to the browser. Anything else (file:, javascript:, custom schemes) is refused. */
export const isWebLink = (url: string) => /^(https?:\/\/|mailto:)/i.test(url.trim());

/** Opens a web link in the person's default browser. */
export async function openExternal(url: string) {
  if (!isWebLink(url)) return false;
  if (isDemo) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }
  const { openUrl } = await import('@tauri-apps/plugin-opener');
  await openUrl(url);
  return true;
}
