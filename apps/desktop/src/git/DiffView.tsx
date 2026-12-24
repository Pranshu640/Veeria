import { useEffect, useRef, useState } from 'react';
import { monaco, languageOf } from '../editor/monaco';
import { useStore, projectId } from '../state/store';
import { usePrefs } from '../state/prefs';
import { call } from '../core/bridge';
import { git } from './git';
import { Icon } from '../shell/Icon';

interface Texts {
  before: string;
  now: string;
  /** Line of the file `now` starts on, when it is only part of it. */
  start?: number;
}

/** Working copy against HEAD. */
export function DiffView({ path }: { path: string }) {
  return (
    <TextDiff
      path={path}
      title={path.split('/').join(' › ')}
      note="changes since the last commit"
      load={async () => {
        const { files, core } = useStore.getState();
        const before = await git.headText(path);
        let now = files[path];
        if (now == null && core) now = await (call('fs_read', { projectId: projectId(), path }) as Promise<string>).catch(() => '');
        return { before, now: now ?? '' };
      }}
    />
  );
}

/** Two versions of some code, side by side or inline. */
export function TextDiff({ path, title, note, line, load }: { path: string; title: string; note: string; line?: number; load: () => Promise<Texts> }) {
  const host = useRef<HTMLDivElement>(null);
  const theme = useStore((s) => s.theme);
  const core = useStore((s) => s.core);
  const [inline, setInline] = useState(() => localStorage.getItem('veeria.diffInline') === '1');
  const [texts, setTexts] = useState<Texts | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    load().then((t) => live && setTexts(t), (e) => live && setErr(String(e).replace(/^Error: /, '')));
    return () => { live = false; };
  }, [path, core]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!texts || !host.current) return;
    const lang = languageOf(path);
    const original = monaco.editor.createModel(texts.before, lang);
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
    const start = texts.start;
    if (start) {
      // The old version is not in the file any more, so only the current one has line numbers.
      ed.getOriginalEditor().updateOptions({ lineNumbers: 'off' });
      ed.getModifiedEditor().updateOptions({ lineNumbers: (n) => String(n + start - 1) });
    }
    return () => { ed.dispose(); original.dispose(); modified.dispose(); };
  }, [texts, inline]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="vx-diff">
      <div className="vx-crumbs">
        <span className="muted">{title}</span>
        <span className="muted vx-ellipsis" style={{ flex: '1 1 0' }} title={note}>· {note}</span>
        <div className="vx-seg">
          <button className={!inline ? 'on' : ''} onClick={() => { setInline(false); localStorage.setItem('veeria.diffInline', '0'); }}>Side by side</button>
          <button className={inline ? 'on' : ''} onClick={() => { setInline(true); localStorage.setItem('veeria.diffInline', '1'); }}>Inline</button>
        </div>
        <button className="btn sm" onClick={() => useStore.getState().open(path, line)}><Icon name="files" size={13} /> Open file</button>
      </div>
      {err ? <p className="muted" style={{ padding: 16 }}>{err}</p> : <div ref={host} className="vx-diff-host" />}
    </div>
  );
}
