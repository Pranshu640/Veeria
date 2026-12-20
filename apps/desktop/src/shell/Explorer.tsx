import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { Icon, type IconName } from './Icon';
import { useGit } from '../git/git';
import { showChord, shortcutOf } from '../commands/registry';
import { importDropped, importInto, importTarget, onOsDrop, pickAndImport } from './importFiles';

const GIT_COLOR: Record<string, string> = { M: 'var(--accent-text)', A: 'var(--added)', '?': 'var(--added)', D: 'var(--removed)', R: 'var(--accent-text)' };

interface TreeNode { name: string; path: string; children: TreeNode[]; file: boolean }

function buildTree(files: string[], dirs: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [], file: false };
  // Path -> node, so a project of tens of thousands of files builds in linear time.
  const byPath = new Map<string, TreeNode>([['', root]]);
  const add = (p: string, isFile: boolean) => {
    const parts = p.split('/').filter(Boolean);
    let cur = root;
    let path = '';
    parts.forEach((part, i) => {
      path = path ? `${path}/${part}` : part;
      let n = byPath.get(path);
      if (!n) {
        n = { name: part, path, children: [], file: isFile && i === parts.length - 1 };
        cur.children.push(n);
        byPath.set(path, n);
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

/** File-type icon and a quiet tint, in the house line style. */
export function fileIcon(name: string): { icon: IconName; color: string } {
  const n = name.toLowerCase();
  if (/\.(tsx?|mts|cts)$/.test(n)) return { icon: 'file-code', color: '#3b6fb6' };
  if (/\.(jsx?|mjs|cjs)$/.test(n)) return { icon: 'file-code', color: '#b08a1e' };
  if (/\.py$/.test(n)) return { icon: 'file-code', color: '#3e7c5a' };
  if (/\.(rs|go|java|kt|rb|php|c|h|cpp|hpp|cs|swift|sh|sql|vue|svelte|html)$/.test(n)) return { icon: 'file-code', color: 'var(--text-3)' };
  if (/\.(json|ya?ml|toml|lock)$/.test(n)) return { icon: 'file-data', color: 'var(--text-3)' };
  if (/\.(css|scss|less)$/.test(n)) return { icon: 'file-style', color: '#8a3fa8' };
  if (/\.(md|mdx|txt|rst)$/.test(n)) return { icon: 'file-text', color: 'var(--text-3)' };
  if (/\.(png|jpe?g|gif|svg|webp|ico|avif)$/.test(n)) return { icon: 'file-image', color: 'var(--text-3)' };
  if (/^(\.|dockerfile|makefile)|config\.|rc$/.test(n)) return { icon: 'file-config', color: 'var(--text-3)' };
  return { icon: 'files', color: 'var(--text-3)' };
}

type Edit = { kind: 'new-file' | 'new-dir'; parent: string } | { kind: 'rename'; path: string };
type Menu = { x: number; y: number; node: TreeNode | null };
const parentOf = (p: string) => p.split('/').slice(0, -1).join('/');
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const ancestors = (p: string) => p.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'));
/** Drops paths that sit inside another listed folder: deleting or moving the folder takes them along. */
const outermost = (paths: string[]) => { const set = new Set(paths); return [...set].filter((p) => !ancestors(p).some((a) => set.has(a))); };

export function Explorer() {
  const tree = useStore((s) => s.tree);
  const dirs = useStore((s) => s.dirs);
  const nodes = useMemo(() => buildTree(tree, dirs), [tree, dirs]);
  const name = useStore((s) => s.project?.name ?? 'no project');
  const active = useStore((s) => s.active);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const ignored = useStore((s) => s.ignored);
  const truncated = useStore((s) => s.treeTruncated);
  const root = useStore((s) => s.project?.rootPath);
  // Folders with something listed inside. An ignored folder starts unlisted (VEE-043) and is
  // read from disk the first time it is opened.
  const listed = useMemo(() => {
    const out = new Set<string>();
    for (const p of [...tree, ...dirs]) { const i = p.lastIndexOf('/'); if (i > 0) out.add(p.slice(0, i)); }
    return out;
  }, [tree, dirs]);
  const closed = useMemo(() => {
    const c = new Set(collapsed);
    for (const d of dirs) if (ignored.has(d) && !listed.has(d)) c.add(d);
    return c;
  }, [collapsed, dirs, ignored, listed]);
  // A big project opens with its folders closed; a small one opens fully, as before.
  const initFor = useRef<string | null>(null);
  useEffect(() => {
    if (!root || !tree.length || initFor.current === root) return;
    initFor.current = root;
    if (tree.length > 300) {
      const keep = new Set(active ? ancestors(active) : []);
      setCollapsed(new Set(dirs.filter((d) => !keep.has(d))));
    } else setCollapsed(new Set());
  }, [root, tree.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [confirmDel, setConfirmDel] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [dropTo, setDropTo] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  // Rows in screen order, for arrows and shift-click.
  const visible = useMemo(() => {
    const out: TreeNode[] = [];
    const walk = (ns: TreeNode[]) => ns.forEach((n) => { out.push(n); if (!n.file && !closed.has(n.path)) walk(n.children); });
    walk(nodes);
    return out;
  }, [nodes, closed]);
  const isDir = (p: string) => dirs.includes(p) || visible.some((n) => n.path === p && !n.file);

  const here = () => {
    const s = sel[sel.length - 1];
    if (s) return isDir(s) ? s : parentOf(s);
    return active && tree.includes(active) ? parentOf(active) : '';
  };
  const run = async (fn: () => Promise<void>) => {
    setErr(null);
    try { await fn(); } catch (e) { setErr(String(e).replace(/^Error: /, '')); }
  };
  const expand = (paths: string[]) => {
    for (const p of paths) if (ignored.has(p) && !listed.has(p)) void run(() => useStore.getState().loadDir(p));
    setCollapsed((c) => { const n = new Set(c); paths.forEach((p) => n.delete(p)); return n; });
  };
  const commit = (value: string) => {
    const e = edit;
    setEdit(null);
    treeRef.current?.focus();
    const v = value.trim().replace(/^\/+|\/+$/g, '');
    if (!e || !v) return;
    const st = useStore.getState();
    if (e.kind === 'rename') {
      const to = join(parentOf(e.path), v);
      if (to !== e.path) { void run(() => st.renamePath(e.path, to)); setSel([to]); }
    } else {
      const path = join(e.parent, v);
      if (tree.includes(path) || dirs.includes(path)) { setErr(`${path} already exists.`); return; }
      void run(() => st.createPath(path, e.kind === 'new-dir'));
      expand(ancestors(path));
      setSel([path]);
    }
  };
  const startNew = (kind: 'new-file' | 'new-dir', parent: string) => {
    if (parent) expand([parent, ...ancestors(parent)]);
    setEdit({ kind, parent });
  };
  const move = (from: string[], toDir: string) => {
    const moves = outermost(from).filter((p) => p !== toDir && !toDir.startsWith(p + '/') && parentOf(p) !== toDir);
    if (!moves.length) return;
    void run(async () => {
      for (const p of moves) await useStore.getState().renamePath(p, join(toDir, p.split('/').pop()!));
    });
    expand([toDir, ...ancestors(toDir)]);
    setSel(moves.map((p) => join(toDir, p.split('/').pop()!)));
  };
  const reveal = (path: string | null) => {
    if (!path || !tree.includes(path)) return;
    expand(ancestors(path));
    setSel([path]);
    requestAnimationFrame(() => treeRef.current?.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest' }));
  };

  // Follow the active tab, as most editors do.
  useEffect(() => { if (active) reveal(active); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); };
  }, [menu]);

  // Files created or changed outside veeria (terminal, git) show up when the window regains focus.
  useEffect(() => {
    const onFocus = () => { void useStore.getState().loadTree(); void useStore.getState().checkDisk(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // ⌘I imports where you are in the tree.
  useEffect(() => { importTarget.dir = here(); });

  const revealImported = (made: string[]) => {
    if (!made.length) return;
    expand(ancestors(made[0]));
    setSel(made);
    requestAnimationFrame(() => treeRef.current?.querySelector(`[data-path="${CSS.escape(made[0])}"]`)?.scrollIntoView({ block: 'nearest' }));
  };
  const revealRef = useRef(revealImported);
  revealRef.current = revealImported;
  useEffect(() => {
    const on = (e: Event) => { setErr(null); revealRef.current((e as CustomEvent<string[]>).detail); };
    const onErr = (e: Event) => setErr((e as CustomEvent<string>).detail);
    window.addEventListener('vx-imported', on);
    window.addEventListener('vx-explorer-error', onErr);
    return () => { window.removeEventListener('vx-imported', on); window.removeEventListener('vx-explorer-error', onErr); };
  }, []);

  // Files dragged in from Finder (the app gets their paths, not a browser drop): highlight the
  // folder under the pointer, and copy them there on drop.
  const dropRef = useRef<string | null>(null);
  useEffect(() => onOsDrop(({ type, paths, x, y }) => {
    const over = type === 'over' || type === 'enter' || type === 'drop' ? document.elementFromPoint(x, y) : null;
    const inTree = over && treeRef.current?.contains(over);
    const row = inTree ? (over.closest('[data-path]') as HTMLElement | null) : null;
    const to = !inTree ? null : row ? (row.classList.contains('dir') ? row.dataset.path! : parentOf(row.dataset.path!)) : '';
    if (type === 'drop') {
      setDropTo(null);
      dropRef.current = null;
      if (to != null && paths.length) void run(async () => { await importInto(paths, to); });
      return;
    }
    if (type === 'leave') { setDropTo(null); dropRef.current = null; return; }
    if (to !== dropRef.current) { dropRef.current = to; setDropTo(to); }
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const click = (e: React.MouseEvent, n: TreeNode) => {
    if (e.metaKey || e.ctrlKey) {
      setSel((s) => (s.includes(n.path) ? s.filter((x) => x !== n.path) : [...s, n.path]));
      setAnchor(n.path);
      return;
    }
    if (e.shiftKey && anchor) {
      const a = visible.findIndex((x) => x.path === anchor);
      const b = visible.findIndex((x) => x.path === n.path);
      if (a >= 0 && b >= 0) { setSel(visible.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.path)); return; }
    }
    setSel([n.path]);
    setAnchor(n.path);
    if (n.file) useStore.getState().open(n.path, undefined, true);
    else if (closed.has(n.path)) expand([n.path]);
    else setCollapsed((c) => new Set(c).add(n.path));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (edit || e.target !== treeRef.current) return;
    const cur = sel[sel.length - 1];
    const i = visible.findIndex((x) => x.path === cur);
    const node = visible[i];
    const go = (j: number) => {
      const n = visible[Math.max(0, Math.min(visible.length - 1, j))];
      if (!n) return;
      if (e.shiftKey && anchor) {
        const a = visible.findIndex((x) => x.path === anchor);
        const k = visible.indexOf(n);
        setSel(visible.slice(Math.min(a, k), Math.max(a, k) + 1).map((x) => x.path));
      } else { setSel([n.path]); setAnchor(n.path); }
      treeRef.current?.querySelector(`[data-path="${CSS.escape(n.path)}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i < 0 ? 0 : i - 1); }
    else if (e.key === 'ArrowRight' && node && !node.file) { e.preventDefault(); if (closed.has(node.path)) expand([node.path]); else go(i + 1); }
    else if (e.key === 'ArrowLeft' && node) {
      e.preventDefault();
      if (!node.file && !closed.has(node.path)) setCollapsed((c) => new Set(c).add(node.path));
      else { const p = parentOf(node.path); if (p) { setSel([p]); setAnchor(p); } }
    } else if (e.key === 'Enter' && node) { e.preventDefault(); if (node.file) useStore.getState().open(node.path); else click({} as React.MouseEvent, node); }
    else if (e.key === 'F2' && node) { e.preventDefault(); setEdit({ kind: 'rename', path: node.path }); }
    else if ((e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) || e.key === 'Delete') { if (sel.length) { e.preventDefault(); const r = treeRef.current!.querySelector(`[data-path="${CSS.escape(cur)}"]`)?.getBoundingClientRect(); setConfirmDel(outermost(sel)); setMenu({ x: (r?.left ?? 80) + 40, y: (r?.bottom ?? 120), node: null }); } }
    else if (e.key === 'Escape') setSel([]);
    else if (e.key === 'a' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setSel(visible.map((x) => x.path)); }
  };

  const rowProps = {
    collapsed: closed, ignored, sel, edit, commit, dropTo,
    cancel: () => { setEdit(null); treeRef.current?.focus(); },
    onClick: click,
    onMenu: (e: React.MouseEvent, node: TreeNode) => { e.preventDefault(); setConfirmDel(null); if (!sel.includes(node.path)) setSel([node.path]); setMenu({ x: e.clientX, y: e.clientY, node }); },
    onDrag: (e: React.DragEvent, node: TreeNode) => {
      const paths = sel.includes(node.path) ? sel : [node.path];
      if (!sel.includes(node.path)) setSel([node.path]);
      e.dataTransfer.setData('application/x-veeria-paths', JSON.stringify(paths));
      e.dataTransfer.setData('text/plain', paths.join('\n'));
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragOver: (e: React.DragEvent, node: TreeNode) => {
      const kind = dragKind(e);
      if (!kind) return;
      e.preventDefault();
      if (kind === 'files') e.dataTransfer.dropEffect = 'copy';
      e.stopPropagation();
      setDropTo(node.file ? parentOf(node.path) : node.path);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const raw = e.dataTransfer.getData('application/x-veeria-paths');
      // The folder under the pointer (as the highlight shows it), read from the drop itself.
      const row = (e.target as HTMLElement).closest('[data-path]') as HTMLElement | null;
      const to = row && treeRef.current?.contains(row) ? (row.classList.contains('dir') ? row.dataset.path! : parentOf(row.dataset.path!)) : dropTo ?? '';
      setDropTo(null);
      if (raw && to != null) move(JSON.parse(raw), to);
      else if (!raw && to != null && e.dataTransfer.files.length) void run(async () => { await importDropped([...e.dataTransfer.files], to); });
    },
  };
  const targets = menu?.node && sel.includes(menu.node.path) && sel.length > 1 ? sel : menu?.node ? [menu.node.path] : [];

  return (
    <>
      <div className="vx-side-head vx-explorer-head">
        <span className="vx-ellipsis">{name}</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost icon xs" title="New file" aria-label="New file" onClick={() => startNew('new-file', here())}><Icon name="plus" size={14} /></button>
        <button className="btn ghost icon xs" title="New folder" aria-label="New folder" onClick={() => startNew('new-dir', here())}><Icon name="folder" size={14} /></button>
        <button className="btn ghost icon xs" title="Reveal active file" aria-label="Reveal active file" onClick={() => reveal(active)}><Icon name="target" size={13} /></button>
        <button className="btn ghost icon xs" title="Refresh" aria-label="Refresh" onClick={() => void run(async () => { await useStore.getState().loadTree(); await useStore.getState().checkDisk(); })}><Icon name="undo" size={13} /></button>
        <button className="btn ghost icon xs" title="Collapse folders" aria-label="Collapse folders" onClick={() => setCollapsed(new Set(visible.filter((n) => !n.file).map((n) => n.path).concat(dirs)))}><Icon name="chevd" size={14} /></button>
      </div>
      {err && <div className="vx-explorer-err" onClick={() => setErr(null)}>{err}</div>}
      <div
        ref={treeRef}
        className={`vx-tree ${dropTo === '' ? 'drop' : ''}`}
        role="tree"
        aria-multiselectable
        tabIndex={0}
        onKeyDown={onKey}
        onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); setSel([]); setMenu({ x: e.clientX, y: e.clientY, node: null }); } }}
        onDragOver={(e) => { if (dragKind(e)) { e.preventDefault(); setDropTo(''); } }}
        onDragLeave={(e) => { if (e.target === e.currentTarget) setDropTo(null); }}
        onDrop={rowProps.onDrop}
        onClick={(e) => { if (e.target === e.currentTarget) setSel([]); }}
      >
        {edit && edit.kind !== 'rename' && edit.parent === '' && <NewRow depth={0} dir={edit.kind === 'new-dir'} commit={commit} cancel={rowProps.cancel} />}
        {nodes.map((n) => <TreeRow key={n.path} node={n} depth={0} {...rowProps} />)}
        {truncated && <p className="muted vx-tree-note">This project has more files than veeria lists. Use search or quick open{shortcutOf('go.file') ? ` (${shortcutOf('go.file')})` : ''} for the rest.</p>}
      </div>
      {menu && (
        <div className="vx-menu card" style={{ left: Math.min(menu.x, window.innerWidth - 290), top: Math.min(menu.y, window.innerHeight - 320) }} onPointerDown={(e) => e.stopPropagation()} role="menu">
          {confirmDel ? (
            <>
              <div className="vx-menu-note">
                Delete {confirmDel.length > 1 ? `${confirmDel.length} items` : <span className="mono">{confirmDel[0].split('/').pop()}</span>}
                {confirmDel.some(isDir) ? ' and everything inside' : ''}? It goes to the Trash.
              </div>
              <button className="vx-menu-item danger" autoFocus onClick={() => { const ps = confirmDel; setMenu(null); setConfirmDel(null); setSel([]); void run(async () => { for (const p of ps) await useStore.getState().deletePath(p); }); treeRef.current?.focus(); }}>Delete</button>
              <button className="vx-menu-item" onClick={() => { setConfirmDel(null); setMenu(null); treeRef.current?.focus(); }}>Cancel</button>
            </>
          ) : (() => {
            const n = menu.node;
            const dir = n ? (n.file ? parentOf(n.path) : n.path) : '';
            const item = (label: string, fn: () => void, hint?: string) => (
              <button className="vx-menu-item" role="menuitem" onClick={() => { setMenu(null); fn(); }}>{label}{hint && <span className="muted mono">{hint}</span>}</button>
            );
            const root = useStore.getState().project?.rootPath ?? '';
            return (
              <>
                {n?.file && targets.length === 1 && item('Open', () => useStore.getState().open(n.path), showChord('enter'))}
                {item('New file', () => startNew('new-file', dir))}
                {item('New folder', () => startNew('new-dir', dir))}
                {useStore.getState().core && item('Import files here…', () => void run(async () => { await pickAndImport(dir); }), shortcutOf('file.import'))}
                {n && <div className="vx-menu-sep" />}
                {n && targets.length === 1 && item('Rename', () => setEdit({ kind: 'rename', path: n.path }), 'F2')}
                {n?.file && targets.length === 1 && item('Duplicate', () => {
                  // "a copy.ts", then "a copy 2.ts"...: the core refuses to replace a file that exists.
                  const taken = new Set(useStore.getState().tree);
                  // A leading dot (.env) is part of the name, not an extension.
                  const named = (suffix: string) => join(dir, n.name.replace(/(?<=.)(\.[^.]+)?$/, `${suffix}$1`));
                  let to = named(' copy');
                  for (let i = 2; taken.has(to); i++) to = named(` copy ${i}`);
                  void run(() => useStore.getState().copyPath(n.path, to));
                })}
                {n && item(targets.length > 1 ? `Copy ${targets.length} paths` : 'Copy path', () => void navigator.clipboard.writeText(targets.map((p) => join(root, p)).join('\n')))}
                {n && item(targets.length > 1 ? `Copy ${targets.length} relative paths` : 'Copy relative path', () => void navigator.clipboard.writeText(targets.join('\n')))}
                {n && item('Open in terminal', () => openTerminalAt(n.file ? parentOf(n.path) : n.path))}
                {n?.file && targets.length === 1 && item('Ask veeria about this file', () => useStore.getState().send(`Explain what ${n.path} does and how it fits in the project.`))}
                {n && <div className="vx-menu-sep" />}
                {n && <button className="vx-menu-item danger" role="menuitem" onClick={() => setConfirmDel(outermost(targets))}>{targets.length > 1 ? `Delete ${targets.length} items` : 'Delete'}<span className="muted mono">{showChord('mod+backspace')}</span></button>}
              </>
            );
          })()}
        </div>
      )}
    </>
  );
}

/** A drag the tree takes: its own rows being moved, or files from outside (browser demo). */
function dragKind(e: React.DragEvent): 'move' | 'files' | null {
  const t = e.dataTransfer.types;
  return t.includes('application/x-veeria-paths') ? 'move' : t.includes('Files') ? 'files' : null;
}

function openTerminalAt(rel: string) {
  const st = useStore.getState();
  st.setBottom('terminal');
  window.dispatchEvent(new CustomEvent('vx-terminal-run', { detail: `cd ${JSON.stringify(join(st.project?.rootPath ?? '.', rel))}\r` }));
}

type RowProps = {
  node: TreeNode; depth: number; collapsed: Set<string>; ignored: Set<string>; sel: string[]; dropTo: string | null;
  edit: Edit | null; commit: (v: string) => void; cancel: () => void;
  onClick: (e: React.MouseEvent, n: TreeNode) => void; onMenu: (e: React.MouseEvent, n: TreeNode) => void;
  onDrag: (e: React.DragEvent, n: TreeNode) => void; onDragOver: (e: React.DragEvent, n: TreeNode) => void; onDrop: (e: React.DragEvent) => void;
};

function TreeRow(p: RowProps) {
  const { node, depth, collapsed, ignored, sel, edit, commit, cancel, dropTo } = p;
  const dim = ignored.has(node.path) ? ' ignored' : '';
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
  const selected = sel.includes(node.path);
  const pad = { paddingLeft: 8 + depth * 14 };
  const common = {
    'data-path': node.path,
    draggable: !renaming,
    onDragStart: (e: React.DragEvent) => p.onDrag(e, node),
    onDragOver: (e: React.DragEvent) => p.onDragOver(e, node),
    onDrop: p.onDrop,
    onClick: (e: React.MouseEvent) => p.onClick(e, node),
    onDoubleClick: () => node.file && useStore.getState().keepTab(node.path),
    onContextMenu: (e: React.MouseEvent) => p.onMenu(e, node),
  };

  if (!node.file) {
    const open = !collapsed.has(node.path);
    return (
      <div className={dropTo === node.path ? 'vx-tree-drop' : undefined}>
        {renaming ? <NewRow depth={depth} dir initial={node.name} commit={commit} cancel={cancel} /> : (
          <div role="treeitem" aria-expanded={open} aria-selected={selected} className={`vx-tree-row dir ${selected ? 'sel' : ''}${dim}`} title={dim ? 'Ignored by .gitignore' : undefined} style={pad} {...common}>
            <span className="vx-tree-chev" style={{ transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="chev" size={11} /></span>
            <Icon name="folder" size={14} color="var(--text-3)" />
            <span className="vx-ellipsis">{node.name}</span>
            {gitMark === 'dir' && <span className="vx-tree-gitdot" title="Has changes since the last commit" />}
          </div>
        )}
        {open && edit && edit.kind !== 'rename' && edit.parent === node.path && <NewRow depth={depth + 1} dir={edit.kind === 'new-dir'} commit={commit} cancel={cancel} />}
        {open && node.children.map((c) => <TreeRow key={c.path} {...p} node={c} depth={depth + 1} />)}
      </div>
    );
  }
  if (renaming) return <NewRow depth={depth} dir={false} initial={node.name} commit={commit} cancel={cancel} />;
  const fi = fileIcon(node.name);
  return (
    <div role="treeitem" aria-selected={selected} className={`vx-tree-row ${active ? 'on' : ''} ${selected ? 'sel' : ''}${dim}`} style={pad} {...common}>
      <span className="vx-tree-chev" />
      <Icon name={fi.icon} size={14} color={fi.color} />
      <span className="vx-ellipsis" style={nameColor ? { color: nameColor } : undefined}>{node.name}</span>
      {badge ? <span className="vx-tree-badge" style={{ color: badge.c }}>{badge.t}</span>
        : dirty ? <span className="vx-tab-dot unsaved" style={{ marginLeft: 'auto' }} title="Unsaved changes" />
        : gitMark && gitMark !== 'dir' && <span className="vx-tree-badge" style={{ color: nameColor }}>{gitMark === '?' ? 'U' : gitMark}</span>}
    </div>
  );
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
      <Icon name={dir ? 'folder' : fileIcon(initial || 'x').icon} size={14} color="var(--text-3)" />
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
