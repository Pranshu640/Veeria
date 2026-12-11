/** Files the editor shows as a picture instead of text. */
export const isImage = (path: string) => /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(path);
export const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

export const MD_PREFIX = 'veeria://md/';

export function mimeOf(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'ico') return 'image/x-icon';
  return `image/${ext}`;
}

export function sizeText(n: number) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Absolute path of a project file, for the shell's file commands. */
export function absPath(root: string, path: string) {
  return `${root.replace(/[\\/]+$/, '')}/${path}`;
}
