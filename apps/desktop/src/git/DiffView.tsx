import { useEffect, useRef, useState } from 'react';
import { monaco, languageOf } from '../editor/monaco';
import { useStore, projectId } from '../state/store';
import { usePrefs } from '../state/prefs';
import { call } from '../core/bridge';
import { git } from './git';
import { Icon } from '../shell/Icon';

/** Working copy against HEAD, side by side or inline. */
export function DiffView({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const theme = useStore((s) => s.theme);
  const core = useStore((s) => s.core);
  const [inline, setInline] = useState(() => localStorage.getItem('veeria.diffInline') === '1');
  const [texts, setTexts] = useState<{ head: string; now: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const head = await git.headText(path);
      let now = useStore.getState().files[path];
      if (now == null && core) now = await (call('fs_read', { projectId: projectId(), path }) as Promise<string>).catch(() => '');
      if (live) setTexts({ head, now: now ?? '' });
    })().catch((e) => live && setErr(String(e)));
    return () => { live = false; };
  }, [path, core]);

  useEffect(() => {
    if (!texts || !host.current) return;
    const lang = languageOf(path);
    const original = monaco.editor.createModel(texts.head, lang);
    const modified = monaco.editor.createModel(texts.now, lang);
    const ed = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: !inline,
      useInlineViewWhenSpaceIsLimited: false,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
      fontSize: usePrefs.getState().editorFontSize,
      lineHeight: 20,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderOverviewRuler: false,
      hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 4 },
      theme: theme === 'dark' ? 'veeria-dark' : 'veeria-light',
    });
    ed.setModel({ original, modified });
    return () => { ed.dispose(); original.dispose(); modified.dispose(); };
  }, [texts, inline]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="vx-diff">
      <div className="vx-crumbs">
        <span className="muted">{path.split('/').join(' › ')}</span>
        <span className="muted">· changes since the last commit</span>
        <span style={{ flex: 1 }} />
        <div className="vx-seg">
          <button className={!inline ? 'on' : ''} onClick={() => { setInline(false); localStorage.setItem('veeria.diffInline', '0'); }}>Side by side</button>
          <button className={inline ? 'on' : ''} onClick={() => { setInline(true); localStorage.setItem('veeria.diffInline', '1'); }}>Inline</button>
        </div>
        <button className="btn sm" onClick={() => useStore.getState().open(path)}><Icon name="files" size={13} /> Open file</button>
      </div>
      {err ? <p className="muted" style={{ padding: 16 }}>{err}</p> : <div ref={host} className="vx-diff-host" />}
    </div>
  );
}
