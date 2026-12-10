import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { monaco } from './monaco';

type Editor = monaco.editor.IStandaloneCodeEditor;

export interface ZoneSpec {
  id: string;
  afterLine: number;
  node: ReactNode;
  className?: string;
}

interface Entry {
  dom: HTMLDivElement;
  inner: HTMLDivElement;
  h: number;
  zoneId?: string;
  afterLine?: number;
  gen?: number;
  zone?: monaco.editor.IViewZone;
  ro: ResizeObserver;
}

/**
 * React content rendered inside Monaco view zones. Each zone takes the measured height of its content,
 * so cards can grow (an answer streams in, an edit box opens) and the code below moves down with them.
 */
export function useZones(editor: Editor | null, specs: ZoneSpec[], layoutKey: string) {
  const entries = useRef(new Map<string, Entry>());
  const editorRef = useRef(editor);
  editorRef.current = editor;
  // Monaco drops view zones when the model changes, so lay them out again.
  const [modelGen, setModelGen] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const sub = editor.onDidChangeModel(() => setModelGen((n) => n + 1));
    return () => sub.dispose();
  }, [editor]);

  for (const s of specs) {
    if (!entries.current.has(s.id)) {
      const dom = document.createElement('div');
      dom.className = 'vx-zone';
      const inner = document.createElement('div');
      inner.className = 'vx-zone-inner ' + (s.className ?? '');
      dom.appendChild(inner);
      const entry: Entry = {
        dom,
        inner,
        h: 0,
        ro: new ResizeObserver(() => {
          const h = Math.ceil(inner.getBoundingClientRect().height);
          if (h === entry.h) return;
          entry.h = h;
          const ed = editorRef.current;
          if (ed && entry.zone && entry.zoneId) {
            entry.zone.heightInPx = h;
            ed.changeViewZones((a) => a.layoutZone(entry.zoneId!));
          }
        }),
      };
      entry.ro.observe(inner);
      entries.current.set(s.id, entry);
    }
  }

  useLayoutEffect(() => {
    if (!editor) return;
    const live = new Set(specs.map((s) => s.id));
    // Only move zones whose anchor changed; re-attaching a zone's DOM would steal focus from inputs in it.
    editor.changeViewZones((a) => {
      for (const [id, e] of entries.current) {
        if (!live.has(id)) {
          if (e.zoneId) a.removeZone(e.zoneId);
          e.ro.disconnect();
          entries.current.delete(id);
        }
      }
      for (const s of specs) {
        const e = entries.current.get(s.id)!;
        if (e.zoneId && e.afterLine === s.afterLine && e.gen === modelGen) continue;
        if (e.zoneId && e.gen === modelGen) a.removeZone(e.zoneId);
        e.h = Math.ceil(e.inner.getBoundingClientRect().height) || e.h || 24;
        const zone: monaco.editor.IViewZone = { afterLineNumber: s.afterLine, heightInPx: e.h, domNode: e.dom, suppressMouseDown: false };
        e.zone = zone;
        e.zoneId = a.addZone(zone);
        e.afterLine = s.afterLine;
        e.gen = modelGen;
      }
    });
    // Monaco hides view zones from screen readers, but ours hold review cards and notes people act on.
    editor.getDomNode()?.querySelector('.view-zones')?.removeAttribute('aria-hidden');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, layoutKey, modelGen]);

  useLayoutEffect(
    () => () => {
      const ed = editorRef.current;
      ed?.changeViewZones((a) => entries.current.forEach((e) => e.zoneId && a.removeZone(e.zoneId)));
      entries.current.forEach((e) => e.ro.disconnect());
      entries.current.clear();
    },
    [],
  );

  return specs.map((s) => {
    const e = entries.current.get(s.id);
    return e ? createPortal(s.node, e.inner, s.id) : null;
  });
}
