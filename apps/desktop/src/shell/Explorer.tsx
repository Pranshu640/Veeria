import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { Icon } from './Icon';
import { useGit } from '../git/git';

const GIT_COLOR: Record<string, string> = { M: 'var(--accent-text)', A: 'var(--added)', '?': 'var(--added)', D: 'var(--removed)', R: 'var(--accent-text)' };

interface TreeNode { name: string; path: string; children: TreeNode[]; file: boolean }

function buildTree(files: string[], dirs: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [], file: false };
  const add = (p: string, isFile: boolean) => {
    const parts = p.split('/').filter(Boolean);
    let cur = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join('/');
      let n = cur.children.find((c) => c.name === part);
      if (!n) {
        n = { name: part, path, children: [], file: isFile && i === parts.length - 1 };
        cur.children.push(n);
      }
      cur = n;
    });
  };
  dirs.forEach((d) => add(d, false));
  files.forEach((f) => add(f, true));
  const sort = (ns: TreeNode[]) => {
    ns.sort((a, b) => Number(a.file) - Number(b.file) || a.name.localeCompare(b.name));
    ns.forEach((n) => sort(n.children));
  };
  sort(root.children);
  return root.children;
}

type Edit = { kind: 'new-file' | 'new-dir'; parent: string } | { kind: 'rename'; path: string };
type Menu = { x: number; y: number; node: TreeNode | null };
const parentOf = (p: string) => p.split('/').slice(0, -1).join('/');
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

export function Explorer() {
  const tree = useStore((s) => s.tree);
  const dirs = useStore((s) => s.dirs);
  const nodes = useMemo(() => buildTree(tree, dirs), [tree, dirs]);
  const name = useStore((s) => s.project?.name ?? 'no project');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const active = useStore((s) => s.active);

  // New files go next to the open file unless a folder was picked.
  const here = () => (active && tree.includes(active) ? parentOf(active) : '');
  const run = async (fn: () => Promise<void>) => {
    setErr(null);
    try { await fn(); } catch (e) { setErr(String(e).replace(/^Error: /, '')); }
  };
  const commit = (value: string) => {
    const e = edit;
    setEdit(null);
    const v = value.trim().replace(/^\/+|\/+$/g, '');
    if (!e || !v) return;
    const st = useStore.getState();
    if (e.kind === 'rename') {
      const to = join(parentOf(e.path), v);
      if (to !== e.path) void run(() => st.renamePath(e.path, to));
    } else {
      const path = join(e.parent, v);
      if (tree.includes(path) || dirs.includes(path)) { setErr(`${path} already exists.`); return; }
      void run(() => st.createPath(path, e.kind === 'new-dir'));
      if (e.kind === 'new-dir' || v.includes('/')) setCollapsed((c) => { const n = new Set(c); parentOf(path).split('/').forEach((_, i, a) => n.delete(a.slice(0, i + 1).join('/'))); return n; });
    }
  };
  const startNew = (kind: 'new-file' | 'new-dir', parent: string) => {
    if (parent) setCollapsed((c) => { const n = new Set(c); n.delete(parent); return n; });
    setEdit({ kind, parent });
  };

  useEffect(() => {
    const onRename = (e: Event) => setEdit({ kind: 'rename', path: (e as CustomEvent<string>).detail });
    window.addEventListener('vx-rename', onRename);
    return () => window.removeEventListener('vx-rename', onRename);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); };
  }, [menu]);

  const rowProps = { collapsed, setCollapsed, edit, commit, cancel: () => setEdit(null), onMenu: (e: React.MouseEvent, node: TreeNode) => { e.preventDefault(); setConfirmDel(null); setMenu({ x: e.clientX, y: e.clientY, node }); } };

  return (
    <>
      <div className="vx-side-head vx-explorer-head">
        <span className="vx-ellipsis">{name}</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost icon xs" title="New file" aria-label="New file" onClick={() => startNew('new-file', here())}><Icon name="plus" size={14} /></button>
        <button className="btn ghost icon xs" title="New folder" aria-label="New folder" onClick={() => startNew('new-dir', here())}><Icon name="folder" size={14} /></button>
        <button className="btn ghost icon xs" title="Refresh" aria-label="Refresh" onClick={() => void run(() => useStore.getState().loadTree())}><Icon name="undo" size={13} /></button>
        <button className="btn ghost icon xs" title="Collapse folders" aria-label="Collapse folders" onClick={() => setCollapsed(new Set(dirs.length ? dirs : nodes.filter((n) => !n.file).map((n) => n.path)))}><Icon name="chevd" size={14} /></button>
      </div>
      {err && <div className="vx-explorer-err" onClick={() => setErr(null)}>{err}</div>}
      <div className="vx-tree" role="tree" onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node: null }); } }}>
        {edit && edit.kind !== 'rename' && edit.parent === '' && <NewRow depth={0} dir={edit.kind === 'new-dir'} commit={commit} cancel={() => setEdit(null)} />}
        {nodes.map((n) => <TreeRow key={n.path} node={n} depth={0} {...rowProps} />)}
      </div>
      {menu && (
        <div className="vx-menu card" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()} role="menu">
          {confirmDel ? (
            <>
              <div className="vx-menu-note">Delete <span className="mono">{confirmDel.split('/').pop()}</span>{dirs.includes(confirmDel) ? ' and everything in it' : ''}? It goes to git history only if committed.</div>
              <button className="vx-menu-item danger" onClick={() => { const p = confirmDel; setMenu(null); setConfirmDel(null); void run(() => useStore.getState().deletePath(p)); }}>Delete</button>
              <button className="vx-menu-item" onClick={() => setConfirmDel(null)}>Cancel</button>
            </>
          ) : (
            <>
              {(() => {
                const n = menu.node;
                const dir = n ? (n.file ? parentOf(n.path) : n.path) : '';
                const item = (label: string, fn: () => void, hint?: string) => (
                  <button className="vx-menu-item" role="menuitem" onClick={() => { setMenu(null); fn(); }}>{label}{hint && <span className="muted mono">{hint}</span>}</button>
                );
                return (
                  <>
                    {n?.file && item('Open', () => useStore.getState().open(n.path))}
                    {item('New file', () => startNew('new-file', dir))}
                    {item('New folder', () => startNew('new-dir', dir))}
                    {n && <div className="vx-menu-sep" />}
                    {n && item('Rename', () => setEdit({ kind: 'rename', path: n.path }), 'F2')}
                    {n && item('Copy path', () => void navigator.clipboard.writeText(join(useStore.getState().project?.rootPath ?? '', n.path)))}
                    {n && item('Copy relative path', () => void navigator.clipboard.writeText(n.path))}
                    {n && n.file && item('Ask lumi about this file', () => useStore.getState().send(`Explain what ${n.path} does and how it fits in the project.`))}
                    {n && <div className="vx-menu-sep" />}
                    {n && <button className="vx-menu-item danger" role="menuitem" onClick={() => setConfirmDel(n.path)}>Delete</button>}
                  </>
                );
              })()}
            </>
          )}
        </div>
      )}
    </>
  );
}

type RowProps = {
  node: TreeNode; depth: number; collapsed: Set<string>; setCollapsed: (f: (c: Set<string>) => Set<string>) => void;
  edit: Edit | null; commit: (v: string) => void; cancel: () => void; onMenu: (e: React.MouseEvent, n: TreeNode) => void;
};

function TreeRow(p: RowProps) {
  const { node, depth, collapsed, setCollapsed, edit, commit, cancel, onMenu } = p;
  const active = useStore((s) => s.active === node.path);
  const dirty = useStore((s) => node.file && s.files[node.path] != null && s.saved[node.path] != null && s.files[node.path] !== s.saved[node.path]);
  const badgeKey = useStore((s) => {
    const plan = s.plan;
    if (!plan || !node.file) return null;
    const st = plan.steps.find((x) => x.file === node.path);
    if (!st) return null;
    if (st.status === 'reviewing') return st.mode === 'coach' ? 'yours|var(--accent-text)' : 'review|var(--accent-text)';
    if (st.status === 'applied') return (s.stepBefore[st.id] === '' ? 'new' : 'edited') + '|var(--added)';
    if (plan.status !== 'draft') return 'planned|var(--text-4)';
    return null;
  });
  const badge = badgeKey ? { t: badgeKey.split('|')[0], c: badgeKey.split('|')[1] } : null;
  // Git state: a file's own letter, or for a folder whether anything inside changed.
  const gitMark = useGit((s) => {
    const fs = s.status?.files;
    if (!fs) return null;
    if (node.file) { const f = fs.find((x) => x.path === node.path); return f ? (f.index !== ' ' && f.index !== '?' ? f.index : f.worktree === ' ' ? f.index : f.index === '?' ? '?' : f.worktree) : null; }
    return fs.some((x) => x.path.startsWith(node.path + '/')) ? 'dir' : null;
  });
  const nameColor = gitMark && gitMark !== 'dir' ? GIT_COLOR[gitMark] : undefined;
  const renaming = edit?.kind === 'rename' && edit.path === node.path;
  const pad = { paddingLeft: 8 + depth * 14 };

  if (!node.file) {
    const open = !collapsed.has(node.path);
    const toggle = () => setCollapsed((c) => { const n = new Set(c); if (n.has(node.path)) n.delete(node.path); else n.add(node.path); return n; });
    return (
      <>
        {renaming ? <NewRow depth={depth} dir initial={node.name} commit={commit} cancel={cancel} /> : (
          <div role="treeitem" aria-expanded={open} tabIndex={0} className="vx-tree-row dir" style={pad} onClick={toggle} onContextMenu={(e) => onMenu(e, node)}
            onKeyDown={(e) => { if (e.key === 'F2') onF2(node, p); if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
            <span className="vx-tree-chev" style={{ transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="chev" size={11} /></span>
            <Icon name="folder" size={14} color="var(--text-3)" />
            <span className="vx-ellipsis">{node.name}</span>
            {gitMark === 'dir' && <span className="vx-tree-gitdot" title="Has changes since the last commit" />}
          </div>
        )}
        {open && edit && edit.kind !== 'rename' && edit.parent === node.path && <NewRow depth={depth + 1} dir={edit.kind === 'new-dir'} commit={commit} cancel={cancel} />}
        {open && node.children.map((c) => <TreeRow key={c.path} {...p} node={c} depth={depth + 1} />)}
      </>
    );
  }
  if (renaming) return <NewRow depth={depth} dir={false} initial={node.name} commit={commit} cancel={cancel} />;
  return (
    <div
      role="treeitem"
      tabIndex={0}
      className={`vx-tree-row ${active ? 'on' : ''}`}
      style={pad}
      onClick={() => useStore.getState().open(node.path)}
      onContextMenu={(e) => onMenu(e, node)}
      onKeyDown={(e) => { if (e.key === 'Enter') useStore.getState().open(node.path); if (e.key === 'F2') onF2(node, p); }}
    >
      <span className="vx-tree-chev" />
      <Icon name="files" size={14} color="var(--text-3)" />
      <span className="vx-ellipsis" style={nameColor ? { color: nameColor } : undefined}>{node.name}</span>
      {badge ? <span className="vx-tree-badge" style={{ color: badge.c }}>{badge.t}</span> : dirty ? <span className="vx-tab-dot unsaved" style={{ marginLeft: 'auto' }} title="Unsaved changes" /> : gitMark && gitMark !== 'dir' && <span className="vx-tree-badge" style={{ color: nameColor }}>{gitMark === '?' ? 'U' : gitMark}</span>}
    </div>
  );
}

// F2 renames through the same inline row; RowProps carries no setter, so a custom event reaches Explorer.
function onF2(node: TreeNode, _p: RowProps) {
  window.dispatchEvent(new CustomEvent('vx-rename', { detail: node.path }));
}

function NewRow({ depth, dir, initial = '', commit, cancel }: { depth: number; dir: boolean; initial?: string; commit: (v: string) => void; cancel: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    const dot = initial.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 && !dir ? dot : initial.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const finish = (ok: boolean) => {
    if (done.current) return;
    done.current = true;
    if (ok) commit(ref.current!.value); else cancel();
  };
  return (
    <div className="vx-tree-row editing" style={{ paddingLeft: 8 + depth * 14 }}>
      <span className="vx-tree-chev" />
      <Icon name={dir ? 'folder' : 'files'} size={14} color="var(--text-3)" />
      <input
        ref={ref}
        defaultValue={initial}
        className="vx-tree-input"
        spellCheck={false}
        placeholder={dir ? 'folder name' : 'file name, or path/to/file.ts'}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }}
        onBlur={() => finish(!!ref.current?.value.trim() && ref.current.value !== initial)}
      />
    </div>
  );
}
