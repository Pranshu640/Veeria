import { useEffect, useRef, useState } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB, REVIEW_TAB, isViewTab, groupView } from '../state/store';
import { Icon } from './Icon';
import { fileIcon } from './Explorer';
import { DIFF_PREFIX } from '../git/SourceControl';
import { SHORTCUTS_TAB, shortcutOf } from '../commands/registry';
import { LEARN_TAB } from '../learn/CodeMap';
import { SINCE_PREFIX } from '../learn/SinceView';
import { MD_PREFIX } from '../preview/kinds';

type Menu = { x: number; y: number; path: string };

function label(t: string) {
  if (t === FLOW_TAB) return 'Flow view';
  if (t === SETTINGS_TAB) return 'Settings';
  if (t === SHORTCUTS_TAB) return 'Keyboard shortcuts';
  if (t === REVIEW_TAB) return 'Task review';
  if (t === LEARN_TAB) return 'Code map';
  if (t.startsWith(DIFF_PREFIX)) return `${t.split('/').pop()} (diff)`;
  if (t.startsWith(SINCE_PREFIX)) return `${t.split('::').pop()} (what changed)`;
  if (t.startsWith(MD_PREFIX)) return `${t.split('/').pop()} (preview)`;
  return t.split('/').pop() ?? t;
}

/** Two open files with the same name get their folder beside the name. */
function hintFor(t: string, tabs: string[]) {
  if (isViewTab(t)) return '';
  const name = t.split('/').pop();
  const twins = tabs.filter((x) => x !== t && !isViewTab(x) && x.split('/').pop() === name);
  if (!twins.length) return '';
  const parts = t.split('/');
  return parts.length > 1 ? parts[parts.length - 2] : '';
}

export function Tabs({ g = 0 }: { g?: number }) {
  const tabs = useStore((s) => groupView(s, g).tabs);
  const active = useStore((s) => groupView(s, g).active);
  const preview = useStore((s) => groupView(s, g).preview);
  const pinned = useStore((s) => groupView(s, g).pinned);
  const split = useStore((s) => s.groups.length > 1);
  const reviewFile = useStore((s) => (s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId)?.file : undefined));
  const dirty = useStore((s) => groupView(s, g).tabs.filter((t) => s.files[t] != null && s.saved[t] != null && s.files[t] !== s.saved[t]).join('\n'));
  const [menu, setMenu] = useState<Menu | null>(null);
  const [drop, setDrop] = useState<{ path: string; after: boolean } | null>(null);
  const strip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); };
  }, [menu]);

  // Keep the active tab in view when the strip overflows.
  useEffect(() => {
    if (!active) return;
    strip.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(active)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);

  const st = () => useStore.getState();

  /** Arrow keys move between tabs, Home/End jump, Delete closes: the usual tablist keys. */
  function onTabKey(e: React.KeyboardEvent) {
    const cur = (e.target as HTMLElement).closest<HTMLElement>('[role="tab"]')?.dataset.tab;
    if (!cur) return;
    const i = tabs.indexOf(cur);
    const go = (j: number) => {
      const t = tabs[(j + tabs.length) % tabs.length];
      useStore.setState({ active: t });
      strip.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(t)}"]`)?.focus();
    };
    if (e.key === 'ArrowRight') go(i + 1);
    else if (e.key === 'ArrowLeft') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(tabs.length - 1);
    else if (e.key === 'Delete') st().closeTab(cur);
    else return;
    e.preventDefault();
  }

  return (
    <div
      ref={strip}
      className="vx-tabs"
      onWheel={(e) => { if (e.deltaY && strip.current) strip.current.scrollLeft += e.deltaY; }}
    >
      {/* Only the tabs are in the tablist; the drop area and split button sit beside it. */}
      <div role="tablist" aria-label="Open files" className="vx-tablist" onKeyDown={onTabKey}>
      {tabs.map((t) => {
        const isPinned = pinned.includes(t);
        const hint = hintFor(t, tabs);
        const ic = fileIcon(t);
        return (
          <div
            key={t}
            data-tab={t}
            role="tab"
            aria-selected={t === active}
            tabIndex={t === active ? 0 : -1}
            title={isViewTab(t) ? label(t) : t}
            className={`vx-tab ${t === active ? 'on' : ''} ${t === preview ? 'preview' : ''} ${isPinned ? 'pinned' : ''} ${drop?.path === t ? (drop.after ? 'drop-after' : 'drop-before') : ''}`}
            draggable
            onDragStart={(e) => { e.dataTransfer.setData('application/x-veeria-tab', t); e.dataTransfer.setData('application/x-veeria-group', String(g)); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('application/x-veeria-tab')) return;
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDrop({ path: t, after: e.clientX > r.left + r.width / 2 });
            }}
            onDragLeave={() => setDrop((d) => (d?.path === t ? null : d))}
            onDrop={(e) => {
              const from = e.dataTransfer.getData('application/x-veeria-tab');
              setDrop(null);
              if (!from || from === t) return;
              e.preventDefault();
              const fromGroup = Number(e.dataTransfer.getData('application/x-veeria-group') || g);
              if (fromGroup !== g) {
                const at = st().groups[g]?.tabs.indexOf(t) ?? 0;
                st().moveToGroup(from, g, at + (drop?.after ? 1 : 0));
                return;
              }
              const cur = st().tabs;
              const fi = cur.indexOf(from);
              let to = cur.indexOf(t) + (drop?.after ? 1 : 0);
              if (fi < to) to -= 1;
              st().moveTab(from, to);
            }}
            onDragEnd={() => setDrop(null)}
            onClick={() => useStore.setState({ active: t })}
            onDoubleClick={() => st().keepTab(t)}
            onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); st().closeTab(t); } }}
            onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, path: t }); }}
          >
            {isViewTab(t) ? <Icon name={t === FLOW_TAB ? 'flow' : t === SETTINGS_TAB ? 'settings' : t === SHORTCUTS_TAB ? 'code' : t === LEARN_TAB || t.startsWith(MD_PREFIX) ? 'learn' : 'changes'} size={13} /> : <Icon name={ic.icon} size={13} color={ic.color} />}
            <span className="vx-tab-name">{label(t)}</span>
            {hint && <span className="vx-tab-hint">{hint}</span>}
            {t === reviewFile ? <span className="vx-tab-dot" title="Waiting for your review" /> : dirty.split('\n').includes(t) && <span className="vx-tab-dot unsaved" title={`Unsaved changes.${shortcutOf('file.save') ? ` ${shortcutOf('file.save')} saves` : ''}`} />}
            {isPinned ? (
              <span className="vx-tab-x pin" aria-hidden="true" title="Unpin" onClick={(e) => { e.stopPropagation(); st().pinTab(t, false); }}>
                <Icon name="pin" size={12} />
              </span>
            ) : (
              <span className="vx-tab-x" aria-hidden="true" title={`Close (${shortcutOf('file.closeTab') ? `${shortcutOf('file.closeTab')}, or ` : ''}Delete on a focused tab)`} onClick={(e) => { e.stopPropagation(); st().closeTab(t); }}>
                <Icon name="close" size={12} />
              </span>
            )}
          </div>
        );
      })}
      </div>
      <div
        className="vx-tabs-rest"
        onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-veeria-tab')) e.preventDefault(); }}
        onDrop={(e) => {
          const from = e.dataTransfer.getData('application/x-veeria-tab');
          const fromGroup = Number(e.dataTransfer.getData('application/x-veeria-group') || g);
          if (!from) return;
          e.preventDefault();
          if (fromGroup !== g) st().moveToGroup(from, g, st().groups[g]?.tabs.length ?? 0);
          else st().moveTab(from, st().tabs.length - 1);
        }}
      />
      {active && (
        <button className="btn ghost icon xs vx-tabs-split" title={`${split ? 'Open in the other group' : 'Split editor right'}${shortcutOf('view.split') ? ` (${shortcutOf('view.split')})` : ''}`} aria-label="Split editor right" onClick={() => { st().focusGroup(g); st().splitRight(); }}>
          <Icon name="split" size={14} />
        </button>
      )}
      {menu && <TabMenu menu={menu} close={() => setMenu(null)} />}
    </div>
  );
}

function TabMenu({ menu, close }: { menu: Menu; close: () => void }) {
  const s = useStore.getState();
  const t = menu.path;
  const i = s.tabs.indexOf(t);
  const file = !isViewTab(t);
  const root = s.project?.rootPath ?? '';
  const item = (text: string, fn: () => void, hint?: string, disabled?: boolean) => (
    <button className="vx-menu-item" role="menuitem" disabled={disabled} onClick={() => { close(); fn(); }}>
      {text}
      {hint && <span className="muted mono">{hint}</span>}
    </button>
  );
  const copy = (v: string) => void navigator.clipboard?.writeText(v);
  return (
    <div className="vx-menu card" style={{ left: Math.min(menu.x, window.innerWidth - 290), top: Math.min(menu.y, window.innerHeight - 320) }} onPointerDown={(e) => e.stopPropagation()} role="menu">
      {item('Close', () => s.closeTab(t), shortcutOf('file.closeTab'))}
      {item('Close others', () => s.closeTabs('others', t), undefined, s.tabs.length < 2)}
      {item('Close to the right', () => s.closeTabs('right', t), undefined, i === s.tabs.length - 1)}
      {item('Close saved', () => s.closeTabs('saved'))}
      {item('Close all', () => s.closeTabs('all'))}
      <div className="vx-menu-sep" />
      {item(s.groups.length > 1 ? 'Open in other group' : 'Split right', () => s.splitRight(t), shortcutOf('view.split'))}
      {s.groups.length > 1 && item('Move to other group', () => s.moveToGroup(t, s.focus === 0 ? 1 : 0, 999))}
      <div className="vx-menu-sep" />
      {s.pinned.includes(t) ? item('Unpin', () => s.pinTab(t, false)) : item('Pin', () => s.pinTab(t, true))}
      {s.preview === t && item('Keep open', () => s.keepTab(t))}
      {file && (
        <>
          <div className="vx-menu-sep" />
          {item('Copy path', () => copy(root ? `${root}/${t}` : t))}
          {item('Copy relative path', () => copy(t))}
          {item('Reveal in explorer', () => { useStore.setState({ panel: 'files', active: t }); })}
        </>
      )}
      <div className="vx-menu-sep" />
      {item('Reopen closed tab', () => s.reopenClosed(), shortcutOf('file.reopenClosed'), !s.closed.length)}
    </div>
  );
}
