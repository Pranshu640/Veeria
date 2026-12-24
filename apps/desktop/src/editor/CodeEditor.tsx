import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CoachHint } from '@veeria/contracts';
import { openStory } from '../learn/StoryCard';
import { monaco, modelFor } from './monaco';
import { useStore, stepHunks, reviewUnits } from '../state/store';
import { usePrefs } from '../state/prefs';
import { viewStates, saveWorkspaceSoon } from '../state/workspace';
import { compose } from '../core/compose';
import { useZones, type ZoneSpec } from './zones';
import { HunkCard } from './HunkCard';
import { CoachStrip } from './CoachStrip';
import { isCoachTodo, partLine, registerCoachEditor, todoText } from './coachParts';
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
    ed.addAction({
      id: 'veeria.why', label: 'Why is this code here?', contextMenuGroupId: 'navigation', contextMenuOrder: 9,
      run: (e) => { const m = e.getModel(), at = e.getPosition(); if (m && at) void openStory(m.uri.path.slice(1), at.lineNumber); },
    });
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

/* ---------- Coach: you write the step your way, veeria checks as you go ---------- */

function CoachLayer({ editor }: { editor: Editor }) {
  const coach = useStore((s) => s.coach)!;
  const before = useStore((s) => s.stepBefore[coach.stepId] ?? '');
  const deco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const shown = useRef<string | null>(null);
  const [todoAt, setTodoAt] = useState(0);
  const hint = coach.hints[coach.index];

  // Only the part the person is on has a guide comment in the file. Moving on removes it
  // and places the next one where that part goes, worked out from the text as it is now.
  useEffect(() => {
    const m = editor.getModel()!;
    if (!hint) return;
    const key = `${coach.stepId}:${hint.id}`;
    const lines = m.getLinesContent();
    const todos = lines.map((l, i) => (isCoachTodo(l) ? i + 1 : 0)).filter(Boolean);
    const placed = todos.length === 1 && lines[todos[0] - 1].includes(todoText(coach.file, hint, '').trim());
    if (shown.current !== key && !placed) {
      const edits: monaco.editor.IIdentifiedSingleEditOperation[] = todos
        .reverse()
        .map((ln) => ({ range: ln < m.getLineCount() ? new monaco.Range(ln, 1, ln + 1, 1) : new monaco.Range(Math.max(1, ln - 1), m.getLineMaxColumn(Math.max(1, ln - 1)), ln, m.getLineMaxColumn(ln)), text: '' }));
      if (edits.length) editor.executeEdits('coach', edits);
      const now = m.getLinesContent();
      const at = partLine(now, before.split('\n'), hint);
      const indent = (now[at - 1] ?? now[at - 2] ?? '').match(/^\s*/)?.[0] ?? '';
      const text = todoText(coach.file, hint, indent);
      if (at > m.getLineCount()) {
        const last = m.getLineCount();
        editor.executeEdits('coach', [{ range: new monaco.Range(last, m.getLineMaxColumn(last), last, m.getLineMaxColumn(last)), text: (m.getLineContent(last) ? '\n' : '') + text }]);
      } else {
        editor.executeEdits('coach', [{ range: new monaco.Range(at, 1, at, 1), text: text + '\n' }]);
      }
    }
    shown.current = key;
    const ln = m.getLinesContent().findIndex(isCoachTodo) + 1;
    if (ln > 0) {
      editor.revealLineInCenterIfOutsideViewport(ln);
      editor.setPosition({ lineNumber: ln, column: m.getLineMaxColumn(ln) });
    }
    editor.focus();
  }, [editor, coach.stepId, hint?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the guide comment as the person types: the gutter mark and the small strip sit on it.
  useEffect(() => {
    const m = editor.getModel()!;
    const find = () => setTodoAt(m.getLinesContent().findIndex(isCoachTodo) + 1);
    find();
    const sub = m.onDidChangeContent(find);
    return () => sub.dispose();
  }, [editor, coach.stepId]);
  useEffect(() => {
    deco.current?.clear();
    if (todoAt > 0 && hint) {
      deco.current = editor.createDecorationsCollection([
        {
          range: new monaco.Range(todoAt, 1, todoAt, 1),
          options: { isWholeLine: true, glyphMarginClassName: 'vx-glyph-lumi', linesDecorationsClassName: 'vx-gutter-lamp', glyphMarginHoverMessage: { value: `**${hint.text}**\n\n${hint.reason}` } },
        },
      ]);
    }
    return () => deco.current?.clear();
  }, [editor, todoAt, hint]);

  // Quick checks while typing (syntax and the names the plan needs), shortly after the person pauses.
  useEffect(() => {
    const m = editor.getModel();
    if (!m) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = () => useStore.getState().coachLive(m.getValue());
    run();
    const sub = m.onDidChangeContent(() => {
      clearTimeout(t);
      t = setTimeout(run, 600);
    });
    return () => { clearTimeout(t); sub.dispose(); };
  }, [editor, coach.stepId]);

  // Syntax errors and the last check's notes as squiggles in the file.
  useEffect(() => {
    const m = editor.getModel();
    if (!m) return;
    const sev = (s: string) => (s === 'error' ? monaco.MarkerSeverity.Error : s === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info);
    const notes = [...(coach.live?.notes ?? []), ...(coach.feedback?.notes.filter((n) => n.line > 1) ?? [])];
    monaco.editor.setModelMarkers(
      m,
      'veeria-coach',
      notes
        .filter((n) => n.line <= m.getLineCount())
        .map((n) => ({ severity: sev(n.severity), message: n.text, startLineNumber: n.line, startColumn: 1, endLineNumber: n.line, endColumn: m.getLineMaxColumn(n.line), source: 'veeria' })),
    );
  }, [editor, coach.live, coach.feedback]);
  useEffect(() => () => { const m = editor.getModel(); if (m) monaco.editor.setModelMarkers(m, 'veeria-coach', []); }, [editor]);

  const check = (opts?: { applyUngraded?: boolean; finishRest?: boolean }) => useStore.getState().coachSubmit(editor.getModel()!.getValue(), opts);

  // ⌘↵ checks the step.
  useEffect(() => {
    const sub = editor.onKeyDown((e) => {
      if (e.keyCode !== monaco.KeyCode.Enter || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      e.stopPropagation();
      check();
    });
    return () => sub.dispose();
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  // "The code" rung: replace the lines the hint changes when they are still there, else insert at its line.
  const insert = (h: CoachHint) => {
    const m = editor.getModel()!;
    const old = h.old.replace(/\n$/, '');
    const found = old.trim() ? m.findMatches(old, false, false, true, null, false, 1)[0] : undefined;
    if (found) {
      const r = found.range;
      editor.executeEdits('coach', [{ range: new monaco.Range(r.startLineNumber, 1, r.endLineNumber, m.getLineMaxColumn(r.endLineNumber)), text: h.ghost.replace(/\n$/, '') }]);
      editor.setPosition({ lineNumber: r.startLineNumber, column: 1 });
      editor.focus();
      return;
    }
    // A pure insertion goes right under its TODO(veeria) comment, found by its text so edits elsewhere don't matter.
    const mark = `TODO(veeria): ${h.text.trim().replace(/\.+$/, '')}.`;
    const todo = m.findMatches(mark, false, false, true, null, false, 1)[0]?.range.startLineNumber;
    const at = todo ?? Math.min(partLine(m.getLinesContent(), before.split('\n'), h), m.getLineCount());
    let ln = at;
    if (m.getLineContent(ln).includes('TODO(veeria)')) ln = Math.min(ln + 1, m.getLineCount() + 1);
    if (ln > m.getLineCount()) {
      const last = m.getLineCount();
      editor.executeEdits('coach', [{ range: new monaco.Range(last, m.getLineMaxColumn(last), last, m.getLineMaxColumn(last)), text: '\n' }]);
    }
    const indent = m.getLineContent(Math.min(at, m.getLineCount())).match(/^\s*/)?.[0] ?? '';
    const text = h.ghost.split('\n').map((l, i) => (i === 0 ? indent + l.trimStart() : l)).join('\n') + '\n';
    editor.executeEdits('coach', [{ range: new monaco.Range(ln, 1, ln, 1), text }]);
    editor.setPosition({ lineNumber: ln, column: 1 });
    editor.focus();
  };

  // The chat card drives the editor through these while the file is open.
  const acts = useRef({ check, insert });
  acts.current = { check, insert };
  useEffect(() => registerCoachEditor(editor, { check: (o) => acts.current.check(o), insert: (h) => acts.current.insert(h) }), [editor]);

  // A one-line strip above the part's guide comment; the details are in the chat.
  const zones: ZoneSpec[] = todoAt > 0 ? [{ id: `coach-${coach.stepId}`, afterLine: todoAt - 1, className: 'vx-zone-strip', node: <CoachStrip coach={coach} /> }] : [];
  return <>{useZones(editor, zones, `coach-${coach.stepId}:${todoAt}`)}</>;
}
