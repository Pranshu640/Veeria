import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { monaco, modelFor } from './monaco';
import { useStore, stepHunks, reviewUnits } from '../state/store';
import { compose } from '../core/compose';
import { useZones, type ZoneSpec } from './zones';
import { HunkCard } from './HunkCard';
import { CoachNote } from './CoachNote';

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

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      automaticLayout: true,
      fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
      fontSize: 13,
      lineHeight: 20,
      fontLigatures: false,
      minimap: { enabled: false },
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

  // Plain editing: the file model, edits flow back to the store.
  useEffect(() => {
    if (!editor || reviewing) return;
    const m = modelFor(path, useStore.getState().files[path] ?? '');
    editor.setModel(m);
    editor.updateOptions({ readOnly: false });
    setBoundPath(path);
    const sub = m.onDidChangeContent(() => useStore.getState().setFile(path, m.getValue()));
    return () => { sub.dispose(); setBoundPath(null); };
  }, [editor, path, reviewing]);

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
    editor.setPosition({ lineNumber: reveal.line, column: 1 });
  }, [editor, reveal, path]);

  return (
    <div className={`vx-editor-host ${reviewing ? 'vx-review-ro' : ''}`}>
      <div ref={host} className="vx-monaco" />
      {editor && reviewing && step && <ReviewLayer editor={editor} stepId={step.id} path={path} />}
      {editor && coaching && boundPath === path && <CoachLayer editor={editor} />}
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

/* ---------- Coach: you type, lumi hints and checks each line ---------- */

const norm = (s: string) => s.replace(/\s+/g, '');

function CoachLayer({ editor }: { editor: Editor }) {
  const coach = useStore((s) => s.coach)!;
  const hint = coach.hints[coach.index];
  const [inserted, setInserted] = useState<Record<string, boolean>>({});
  const [checked, setChecked] = useState<number[]>([]);
  const deco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);

  // Give the person a fresh line to type on, then park the cursor there.
  useEffect(() => {
    if (!hint) return;
    const m = editor.getModel()!;
    if (hint.insert && !inserted[hint.id]) {
      // Make sure the hinted line exists and is empty, pushing existing code down.
      if (hint.line > m.getLineCount()) {
        const last = m.getLineCount();
        editor.executeEdits('coach', [{ range: new monaco.Range(last, m.getLineMaxColumn(last), last, m.getLineMaxColumn(last)), text: '\n' }]);
      } else if (m.getLineContent(hint.line).trim() !== '') {
        editor.executeEdits('coach', [{ range: new monaco.Range(hint.line, 1, hint.line, 1), text: '\n' }]);
      }
      setInserted((x) => ({ ...x, [hint.id]: true }));
    }
    editor.focus();
    editor.setPosition({ lineNumber: hint.line, column: m.getLineMaxColumn(Math.min(hint.line, m.getLineCount())) });
    editor.revealLineInCenterIfOutsideViewport(hint.line);
  }, [editor, hint?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ghost hint on the line, lumi in the gutter, checks for finished lines.
  const [, force] = useState(0);
  useEffect(() => {
    const m = editor.getModel();
    if (!m) return;
    const sub = m.onDidChangeContent(() => force((n) => n + 1));
    return () => sub.dispose();
  }, [editor]);
  useEffect(() => {
    deco.current ??= editor.createDecorationsCollection();
    const m = editor.getModel()!;
    const ds: monaco.editor.IModelDeltaDecoration[] = checked.map((ln) => ({
      range: new monaco.Range(ln, 1, ln, 1),
      options: { isWholeLine: true, glyphMarginClassName: 'vx-glyph-ok', className: 'vx-line-ok', linesDecorationsClassName: 'vx-gutter-ok' },
    }));
    if (hint && hint.line <= m.getLineCount()) {
      const content = m.getLineContent(hint.line);
      const shown = coach.wrong > 0 ? hint.full : hint.partial;
      ds.push({
        range: new monaco.Range(hint.line, 1, hint.line, m.getLineMaxColumn(hint.line)),
        options: {
          isWholeLine: true,
          className: coach.wrong > 0 ? 'vx-line-wrong' : 'vx-line-lamp',
          linesDecorationsClassName: coach.wrong > 0 ? 'vx-gutter-wrong' : 'vx-gutter-lamp',
          glyphMarginClassName: 'vx-glyph-lumi',
          after: content.trim() === '' || coach.wrong > 0 ? { content: (content.trim() === '' ? '' : '   ') + shown, inlineClassName: 'vx-ghost' } : undefined,
        },
      });
    }
    deco.current.set(ds);
  });
  useEffect(() => () => deco.current?.clear(), []);

  // Enter on the coached line checks it.
  useEffect(() => {
    const sub = editor.onKeyDown((e) => {
      const st = useStore.getState().coach;
      const h = st?.hints[st.index];
      const pos = editor.getPosition();
      if (!st || !h || !pos || pos.lineNumber !== h.line) return;
      if (e.keyCode === monaco.KeyCode.Tab && st.wrong > 0) {
        e.preventDefault();
        const m = editor.getModel()!;
        const indent = m.getLineContent(h.line).match(/^\s*/)?.[0] ?? '';
        editor.executeEdits('coach', [{ range: new monaco.Range(h.line, 1, h.line, m.getLineMaxColumn(h.line)), text: indent + h.full }]);
        return;
      }
      if (e.keyCode !== monaco.KeyCode.Enter) return;
      e.preventDefault();
      e.stopPropagation();
      const typed = editor.getModel()!.getLineContent(h.line);
      const ok = h.accept.some((a) => norm(a) === norm(typed));
      if (ok) setChecked((c) => [...c, h.line]);
      useStore.getState().coachAdvance(ok);
    });
    return () => sub.dispose();
  }, [editor]);

  // All lines written: hand the file to the core.
  useEffect(() => {
    if (coach.index >= coach.hints.length && coach.hints.length) {
      const t = setTimeout(() => useStore.getState().coachSubmit(editor.getModel()!.getValue()), 700);
      return () => clearTimeout(t);
    }
  }, [coach.index, coach.hints.length, editor]);

  const zones: ZoneSpec[] = hint
    ? [{ id: `coach-${hint.id}`, afterLine: hint.line, className: 'vx-zone-card', node: <CoachNote hint={hint} wrong={coach.wrong} index={coach.index} total={coach.hints.length} /> }]
    : [];
  return <>{useZones(editor, zones, zones.map((z) => z.id + z.afterLine + coach.wrong).join())}</>;
}
