import { useEffect, useMemo, useRef, useState } from 'react';
import { Marked, type Tokens } from 'marked';
import { useStore } from '../state/store';
import { Icon } from '../shell/Icon';
import { isWebLink, openExternal } from '../core/external';
import { MD_PREFIX, absPath, isImage, isMarkdown, mimeOf, sizeText } from './kinds';

/* ---------- Bytes from the shell ---------- */

const cache = new Map<string, Promise<string>>();

/** A data: URL for a project image (the app's CSP allows data: images only). */
function imageUrl(path: string, fresh = false): Promise<string> {
  const root = useStore.getState().project?.rootPath;
  if (!useStore.getState().core || !root) return Promise.reject(new Error('Image previews need the desktop app.'));
  if (fresh) cache.delete(path);
  let p = cache.get(path);
  if (!p) {
    p = import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<ArrayBuffer>('file_bytes', { path: absPath(root, path) }))
      .then(
        (buf) =>
          new Promise<string>((ok, fail) => {
            const r = new FileReader();
            r.onload = () => ok(String(r.result));
            r.onerror = () => fail(r.error);
            r.readAsDataURL(new Blob([buf], { type: mimeOf(path) }));
          }),
      );
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return p;
}

/* ---------- Image ---------- */

export function ImageView({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [actual, setActual] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setErr(null);
    imageUrl(path, n > 0).then(
      (u) => live && setUrl(u),
      (e: unknown) => live && setErr(String(e).replace(/^Error: /, '')),
    );
    return () => { live = false; };
  }, [path, n]);
  const bytes = url ? Math.floor(((url.length - url.indexOf(',') - 1) * 3) / 4) : 0;
  return (
    <div className="vx-preview" data-testid="image-preview">
      <div className="vx-preview-bar">
        <span className="muted">{dims ? `${dims.w} × ${dims.h}` : ' '}{url ? ` · ${sizeText(bytes)}` : ''}</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" disabled={!url} onClick={() => setActual((a) => !a)}>{actual ? 'Fit to window' : 'Actual size'}</button>
        <button className="btn ghost icon sm" title="Reload from disk" aria-label="Reload from disk" onClick={() => setN((x) => x + 1)}><Icon name="undo" size={13} /></button>
      </div>
      <div className={`vx-preview-stage ${actual ? 'actual' : ''}`}>
        {err ? (
          <p className="muted">{err}</p>
        ) : url ? (
          <img src={url} alt={path.split('/').pop()} onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
        ) : (
          <p className="muted">Loading…</p>
        )}
      </div>
    </div>
  );
}

/* ---------- Binary ---------- */

export function BinaryView({ path, size }: { path: string; size: number }) {
  return (
    <div className="vx-preview" data-testid="binary-preview">
      <div className="vx-preview-stage plain">
        <div className="vx-preview-note">
          <Icon name="file-data" size={20} />
          <p><b>{path.split('/').pop()}</b> is not a text file ({sizeText(size)}).</p>
          <p className="muted">veeria opens text files and images. Use another app for this one.</p>
        </div>
      </div>
    </div>
  );
}

/* ---------- Markdown ---------- */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Resolves a link in a Markdown file to a project path, or null for outside links. */
function resolve(from: string, href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//') || href.startsWith('#')) return null;
  const clean = decodeURIComponent(href.split('#')[0].split('?')[0]);
  if (!clean) return null;
  const parts = clean.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

const slug = (s: string) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');

function renderer(from: string) {
  const md = new Marked({ gfm: true, breaks: false });
  md.use({
    renderer: {
      // Raw HTML in a project's Markdown shows as text: the preview never runs or styles it.
      html: (t: Tokens.HTML | Tokens.Tag) => esc(t.text),
      heading(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, t: Tokens.Heading) {
        const inner = this.parser.parseInline(t.tokens);
        return `<h${t.depth} id="${slug(inner)}">${inner}</h${t.depth}>\n`;
      },
      image(t: Tokens.Image) {
        const local = resolve(from, t.href);
        if (local && isImage(local)) return `<img data-path="${esc(local)}" alt="${esc(t.text)}" />`;
        // Remote images are blocked by the app's CSP; show where they point instead.
        return `<span class="vx-md-img-out" title="${esc(t.href)}">${esc(t.text || 'image')}</span>`;
      },
    },
  });
  return md;
}

export function MarkdownView({ path }: { path: string }) {
  const text = useStore((s) => s.files[path]);
  const ref = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (text == null) useStore.getState().ensureFiles([path]); }, [path, text]);
  const html = useMemo(() => (text == null ? '' : (renderer(path).parse(text) as string)), [path, text]);
  // Fill in local images once the HTML is in place.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelectorAll<HTMLImageElement>('img[data-path]').forEach((img) => {
      imageUrl(img.dataset.path!).then((u) => { img.src = u; }, () => img.replaceWith(Object.assign(document.createElement('span'), { className: 'vx-md-img-out', textContent: img.alt || img.dataset.path })));
    });
  }, [html]);
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      ref.current?.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView({ block: 'start' });
      return;
    }
    const local = resolve(path, href);
    const s = useStore.getState();
    if (local != null) {
      if (isMarkdown(local) && s.tree.includes(local)) s.open(MD_PREFIX + local);
      else if (s.tree.includes(local)) s.open(local);
      else setNote(`${local} is not in this project.`);
      return;
    }
    if (isWebLink(href)) {
      openExternal(href).catch(() => { void navigator.clipboard?.writeText(href); setNote(`Could not open the browser; link copied: ${href}`); });
      return;
    }
    setNote(`veeria does not open ${href.split(':')[0]}: links.`);
  };
  return (
    <div className="vx-preview" data-testid="markdown-preview">
      <div className="vx-preview-bar">
        <span className="muted">{note ?? 'Preview · updates as you edit'}</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => useStore.getState().open(path)}>Edit source</button>
      </div>
      <div className="vx-preview-scroll">
        {text == null ? <p className="muted vx-md">Loading…</p> : <div ref={ref} className="vx-md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />}
      </div>
    </div>
  );
}
