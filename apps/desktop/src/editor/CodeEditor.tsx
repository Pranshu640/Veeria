import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { monaco, modelFor } from './monaco';
import { useStore, stepHunks, reviewUnits } from '../state/store';
import { usePrefs } from '../state/prefs';
import { viewStates, saveWorkspaceSoon } from '../state/workspace';
import { compose } from '../core/compose';
import { useZones, type ZoneSpec } from './zones';
import { HunkCard } from './HunkCard';
import { CoachNote } from './CoachNote';
import { TourNote } from '../walkthrough/TourNote';
import { trackEditor } from './status';
import { useGitGutter } from '../git/gutter';

type Editor = monaco.editor.IStandaloneCodeEditor;

export function CodeEditor({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [boundPath, setBoundPath] = useState<string | null>(null);
  const theme = useStore((s) => s.theme);
  const step = useStore((s) => (s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId) : undefined));
  const coach = useStore((s) => s.coach);
  const reviewing = !!step && step.file === path && step.mode === 'review';
  const coaching = !!coach && coach.file === path;
  const touring = useStore((s) => !!s.tour && s.tour.walk.stops[s.tour.index]?.file === path);

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      automaticLayout: true,
      fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
      fontSize: usePrefs.getState().editorFontSize,
      lineHeight: Math.round(usePrefs.getState().editorFontSize * 1.54),
      wordWrap: usePrefs.getState().wordWrap ? 'on' : 'off',
      fontLigatures: false,
      minimap: { enabled: usePrefs.getState().minimap },
      glyphMargin: true,
      lineDecorationsWidth: 12,
      lineNumbersMinChars: 3,
      padding: { top: 12, bottom: 24 },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'line',
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      guides: { indentation: true },
      stickyScroll: { enabled: false },
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      fixedOverflowWidgets: true,
      theme: useStore.getState().theme === 'dark' ? 'veeria-dark' : 'veeria-light',
    });
    setEditor(ed);
    // Cards between the code are as wide as the visible text area, never wider.
    const fit = () => {
      const l = ed.getLayoutInfo();
      host.current?.parentElement?.style.setProperty('--vx-zone-w', `${Math.max(320, l.contentWidth - l.verticalScrollbarWidth - 28)}px`);
    };
    fit();
    const sub = ed.onDidLayoutChange(fit);
    return () => { sub.dispose(); ed.dispose(); };
  }, []);

  useEffect(() => monaco.editor.setTheme(theme === 'dark' ? 'veeria-dark' : 'veeria-light'), [theme]);

  // App preferences apply live.
  const fontSize = usePrefs((p) => p.editorFontSize);
  const wrap = usePrefs((p) => p.wordWrap);
  const minimap = usePrefs((p) => p.minimap);
  useEffect(() => {
    editor?.updateOptions({ fontSize, lineHeight: Math.round(fontSize * 1.54), wordWrap: wrap ? 'on' : 'off', minimap: { enabled: minimap } });
  }, [editor, fontSize, wrap, minimap]);

  // Plain editing: the file model, edits flow back to the store.
  useEffect(() => {
    if (!editor || reviewing) return;
    // The language worker may already hold this file; never blank it before the text has loaded.
    const known = useStore.getState().files[path];
    const m = known != null ? modelFor(path, known) : monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + path })) ?? modelFor(path, '');
    editor.setModel(m);
    const vs = viewStates.get(path);
    if (vs) editor.restoreViewState(vs);
    // Between steps the file is yours: type freely, ⌘S saves. A file under review is shown by ReviewLayer instead.
    editor.updateOptions({ readOnly: false });
    setBoundPath(path);
    const sub = m.onDidChangeContent(() => useStore.getState().setFile(path, m.getValue()));
    // Cursor and scroll come back when the tab or the project is reopened.
    const keep = () => { const v = editor.saveViewState(); if (v && editor.getModel() === m) { viewStates.set(path, v); saveWorkspaceSoon(); } };
    const subs = [editor.onDidChangeCursorPosition(keep), editor.onDidScrollChange(keep)];
    const untrack = trackEditor(editor, path);
    return () => { keep(); sub.dispose(); subs.forEach((d) => d.dispose()); untrack(); setBoundPath(null); };
  }, [editor, path, reviewing, coaching]);

  // Keep the model in sync when the core writes the file (a step was applied).
  const fileText = useStore((s) => s.files[path]);
  useEffect(() => {
    if (!editor || reviewing) return;
    const m = editor.getModel();
    if (m && fileText != null && m.getValue() !== fileText) m.setValue(fileText);
  }, [editor, fileText, reviewing]);

  // Jump to a line (from the palette, the flow view or a step card).
  const reveal = useStore((s) => s.revealLine);
  useEffect(() => {
    if (!editor || !reveal || reveal.path !== path) return;
    editor.revealLineInCenter(reveal.line);
    if (reveal.end && reveal.end >= reveal.line) {
      const m = editor.getModel();
      const endLine = Math.min(reveal.end, m?.getLineCount() ?? reveal.end);
      editor.setSelection({ startLineNumber: reveal.line, startColumn: 1, endLineNumber: endLine, endColumn: m?.getLineMaxColumn(endLine) ?? 1 });
    } else editor.setPosition({ lineNumber: reveal.line, column: 1 });
  }, [editor, reveal, path]);

  useGitGutter(editor, path, !reviewing && !coaching && boundPath === path);

  return (
    <div className={`vx-editor-host ${reviewing ? 'vx-review-ro' : ''}`}>
      <div ref={host} className="vx-monaco" />
      {editor && reviewing && step && <ReviewLayer editor={editor} stepId={step.id} path={path} />}
      {editor && coaching && boundPath === path && <CoachLayer editor={editor} />}
      {editor && touring && !reviewing && !coaching && boundPath === path && <TourLayer editor={editor} />}
    </div>
  );
}

/* ---------- Review: proposed text, removed lines, cards between the code ---------- */

function ReviewLayer({ editor, stepId, path }: { editor: Editor; stepId: string; path: string }) {
  const hunksMap = useStore((s) => s.hunks);
  const before = useStore((s) => s.stepBefore[stepId] ?? '');
  const focused = useStore((s) => s.focusedHunk);
  const hs = useMemo(() => stepHunks(hunksMap, stepId), [hunksMap, stepId]);
  const units = useMemo(() => reviewUnits(hs), [hs]);
  const { text, spans } = useMemo(() => compose(before, hs), [before, hs]);

  const model = useMemo(() => modelFor(path, text, 'review'), [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (model.getValue() !== text) model.setValue(text);
  }, [model, text]);
  useLayoutEffect(() => {
    editor.setModel(model);
    editor.updateOptions({ readOnly: true, readOnlyMessage: { value: 'Decide the open cards first, or press E on a card to edit it.' } });
    return () => editor.updateOptions({ readOnly: false });
  }, [editor, model]);

  // Line decorations: green for proposed lines, lamp wash for the unit being read.
  const deco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  useEffect(() => {
    deco.current ??= editor.createDecorationsCollection();
    const ds: monaco.editor.IModelDeltaDecoration[] = [];
    for (const sp of spans) {
      const h = hs.find((x) => x.id === sp.hunkId)!;
      if (sp.count === 0 || h.decision === 'rejected') continue;
      const unit = units.find((u) => u.hunkIds.includes(h.id));
      const lamp = unit && unit.id === focused && h.decision === 'pending';
      const cls = h.tier === 'mechanical' ? 'auto' : h.decision === 'edited' ? 'mine' : lamp ? 'lamp' : h.decision === 'accepted' ? 'ok' : 'added';
      ds.push({
        range: new monaco.Range(sp.start, 1, sp.start + sp.count - 1, 1),
        options: { isWholeLine: true, className: `vx-line-${cls}`, linesDecorationsClassName: `vx-gutter-${cls}` },
      });
      if (lamp && h.focusLine) {
        const ln = sp.start + h.focusLine - 1;
        ds.push({ range: new monaco.Range(ln, 1, ln, 1), options: { isWholeLine: true, className: 'vx-line-focus' } });
      }
    }
    deco.current.set(ds);
  }, [editor, spans, hs, units, focused]);
  useEffect(() => () => deco.current?.clear(), []);

  // Scroll the unit being read into view.
  useEffect(() => {
    const u = units.find((x) => x.id === focused);
    const sp = u && spans.find((s) => s.hunkId === u.hunkIds[0]);
    if (sp) editor.revealLinesInCenterIfOutsideViewport(Math.max(1, sp.start - 2), sp.start + sp.count + 8);
  }, [focused]); // eslint-disable-line react-hooks/exhaustive-deps

  const zones: ZoneSpec[] = [];
  for (const sp of spans) {
    if (sp.removed.length)
      zones.push({
        id: `rm-${sp.hunkId}`,
        afterLine: sp.start - 1,
        className: 'vx-zone-removed',
        node: (
          <div className="vx-removed">
            {sp.removed.map((l, i) => (
              <div key={i} className="vx-removed-line">
                <span className="vx-removed-mark">−</span>
                <span>{l || ' '}</span>
              </div>
            ))}
          </div>
        ),
      });
  }
  units.forEach((u, i) => {
    const last = spans.filter((s) => u.hunkIds.includes(s.hunkId)).sort((a, b) => b.start - a.start)[0];
    if (!last) return;
    zones.push({
      id: `card-${u.id}`,
      afterLine: last.start + Math.max(last.count, 1) - 1,
      className: 'vx-zone-card',
      node: <HunkCard unit={u} index={i} total={units.length} />,
    });
  });
  const layoutKey = text + '|' + zones.map((z) => `${z.id}:${z.afterLine}`).join(',');
  return <>{useZones(editor, zones, layoutKey)}</>;
}

/* ---------- Walkthrough: one stop at a time, lamp wash on the code, the note above it ---------- */

function TourLayer({ editor }: { editor: Editor }) {
  const tour = useStore((s) => s.tour)!;
  const stop = tour.walk.stops[tour.index];
  const deco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const lines = editor.getModel()?.getLineCount() ?? stop.lines.end;
  const start = Math.min(stop.lines.start, lines);
  const end = Math.max(start, Math.min(stop.lines.end, lines));

  useEffect(() => {
    deco.current ??= editor.createDecorationsCollection();
    deco.current.set([
      { range: new monaco.Range(start, 1, end, 1), options: { isWholeLine: true, className: 'vx-line-lamp', linesDecorationsClassName: 'vx-gutter-lamp' } },
      { range: new monaco.Range(start, 1, start, 1), options: { glyphMarginClassName: 'vx-glyph-lumi' } },
    ]);
    // The note sits above the code, so keep both in view.
    editor.revealLinesInCenterIfOutsideViewport(Math.max(1, start - 6), end + 2);
    editor.setPosition({ lineNumber: start, column: 1 });
  }, [editor, start, end, stop.id]);
  useEffect(() => () => deco.current?.clear(), []);

  const zones: ZoneSpec[] = [{ id: `tour-${tour.walk.id}-${stop.id}`, afterLine: start - 1, className: 'vx-zone-card', node: <TourNote stop={stop} index={tour.index} total={tour.walk.stops.length} /> }];
  return <>{useZones(editor, zones, zones[0].id + start)}</>;
}

/* ---------- Coach: you type, veeria hints and checks ---------- */

const norm = (s: string) => s.replace(/\s+/g, '');

function CoachLayer({ editor }: { editor: Editor }) {
  const coach = useStore((s) => s.coach)!;
  const hint = coach.hints[coach.index];
  const [checked, setChecked] = useState<number[]>([]);
  const deco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const showGhost = coach.wrong > 0 || coach.revealed;

  // Give the person a line to type on: edit in place when the line is the one to change, else a fresh line.
  useEffect(() => {
    if (!hint) return;
    const m = editor.getModel()!;
    const ghost0 = norm(hint.ghost.split('\n')[0]);
    if (hint.line > m.getLineCount()) {
      const last = m.getLineCount();
      editor.executeEdits('coach', [{ range: new monaco.Range(last, m.getLineMaxColumn(last), last, m.getLineMaxColumn(last)), text: '\n' }]);
    } else {
      const cur = norm(m.getLineContent(hint.line));
      if (cur !== '' && cur.slice(0, 8) !== ghost0.slice(0, 8)) {
        editor.executeEdits('coach', [{ range: new monaco.Range(hint.line, 1, hint.line, 1), text: '\n' }]);
      }
    }
    editor.focus();
    editor.setPosition({ lineNumber: hint.line, column: m.getLineMaxColumn(hint.line) });
    editor.revealLineInCenterIfOutsideViewport(hint.line);
  }, [editor, hint?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [, force] = useState(0);
  useEffect(() => {
    const m = editor.getModel();
    if (!m) return;
    const sub = m.onDidChangeContent(() => force((n) => n + 1));
    return () => sub.dispose();
  }, [editor]);

  // The hinted line gets the lamp wash and the cat in the gutter; the code itself appears as a ghost
  // only after a wrong try or when asked for (Tab).
  useEffect(() => {
    deco.current ??= editor.createDecorationsCollection();
    const m = editor.getModel()!;
    const ds: monaco.editor.IModelDeltaDecoration[] = checked.map((ln) => ({
      range: new monaco.Range(ln, 1, ln, 1),
      options: { isWholeLine: true, glyphMarginClassName: 'vx-glyph-ok', className: 'vx-line-ok', linesDecorationsClassName: 'vx-gutter-ok' },
    }));
    if (hint && hint.line <= m.getLineCount()) {
      const content = m.getLineContent(hint.line);
      const ghost = hint.ghost.split('\n')[0];
      ds.push({
        range: new monaco.Range(hint.line, 1, hint.line, m.getLineMaxColumn(hint.line)),
        options: {
          isWholeLine: true,
          className: coach.wrong > 0 ? 'vx-line-wrong' : 'vx-line-lamp',
          linesDecorationsClassName: coach.wrong > 0 ? 'vx-gutter-wrong' : 'vx-gutter-lamp',
          glyphMarginClassName: 'vx-glyph-lumi',
          after: showGhost && norm(content) !== norm(ghost) ? { content: (content.trim() === '' ? '' : '    ') + ghost, inlineClassName: 'vx-ghost' } : undefined,
        },
      });
    }
    deco.current.set(ds);
  });
  useEffect(() => () => deco.current?.clear(), []);

  // Enter checks what was typed against the hint; Tab shows (then fills in) the code.
  useEffect(() => {
    const sub = editor.onKeyDown((e) => {
      const st = useStore.getState();
      const c = st.coach;
      const h = c?.hints[c.index];
      const pos = editor.getPosition();
      if (!c || !h || !pos) return;
      const lines = h.ghost.split('\n');
      const lastLine = h.line + lines.length - 1;
      if (pos.lineNumber < h.line || pos.lineNumber > lastLine) return;
      const m = editor.getModel()!;
      if (e.keyCode === monaco.KeyCode.Tab) {
        e.preventDefault();
        if (!(c.revealed || c.wrong > 0)) return st.coachReveal();
        const indent = m.getLineContent(h.line).match(/^\s*/)?.[0] ?? '';
        editor.executeEdits('coach', [{ range: new monaco.Range(h.line, 1, h.line, m.getLineMaxColumn(h.line)), text: indent + lines[0] }]);
        return;
      }
      if (e.keyCode !== monaco.KeyCode.Enter) return;
      const typed: string[] = [];
      for (let i = h.line; i <= Math.min(pos.lineNumber, m.getLineCount()); i++) typed.push(m.getLineContent(i));
      // Multi-line hints: let Enter make a new line while the typed text is still a prefix of the hint.
      if (pos.lineNumber < lastLine && norm(h.ghost).startsWith(norm(typed.join('')))) return;
      e.preventDefault();
      e.stopPropagation();
      const ok = norm(typed.join('')) === norm(h.ghost);
      if (ok) setChecked((x) => [...x, ...lines.map((_, i) => h.line + i)]);
      st.coachAdvance(ok);
    });
    return () => sub.dispose();
  }, [editor]);

  // All hints written: hand the file to the core, which checks it and applies the step.
  const submitted = useRef(false);
  useEffect(() => {
    if (coach.index >= coach.hints.length && coach.hints.length && !submitted.current) {
      submitted.current = true;
      const t = setTimeout(() => useStore.getState().coachSubmit(editor.getModel()!.getValue()), 500);
      return () => clearTimeout(t);
    }
  }, [coach.index, coach.hints.length, editor]);

  const zones: ZoneSpec[] = hint
    ? [{ id: `coach-${hint.id}`, afterLine: hint.line + hint.ghost.split('\n').length - 1, className: 'vx-zone-card', node: <CoachNote hint={hint} wrong={coach.wrong} revealed={coach.revealed} index={coach.index} total={coach.hints.length} /> }]
    : [];
  return <>{useZones(editor, zones, zones.map((z) => z.id + z.afterLine).join())}</>;
}
