import { useEffect, useMemo, useState } from 'react';
import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';
import { useStore } from '../state/store';
import { useLangs } from '../editor/langs';
import { buildModuleGraph, type ModuleGraph } from './imports';
import { useOwnership, score, levelOf } from './ownership';
import { Lumi } from '../lumi/Lumi';

export const LEARN_TAB = 'veeria://learn';

const elk = new ELK();
const NW = 168;
const NH = 44;

interface Laid { w: number; h: number; groups: { id: string; x: number; y: number; w: number; h: number }[]; nodes: Record<string, { x: number; y: number }>; edges: { from: string; to: string; d: string }[] }

const dirOf = (p: string) => p.split('/').slice(0, -1).join('/') || '.';

async function layout(g: ModuleGraph): Promise<Laid> {
  const dirs = [...new Set(g.files.map(dirOf))];
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'DOWN', 'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.layered.spacing.nodeNodeBetweenLayers': '36', 'elk.spacing.nodeNode': '20', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.padding': '[top=24,left=24,bottom=24,right=24]',
    },
    children: dirs.map((d) => ({ id: `g:${d}`, layoutOptions: { 'elk.padding': '[top=30,left=12,bottom=12,right=12]' }, children: g.files.filter((f) => dirOf(f) === d).map((f) => ({ id: f, width: NW, height: NH })) })),
    edges: g.edges.map((e, i) => ({ id: `e${i}`, sources: [e.from], targets: [e.to] })),
  };
  const res = await elk.layout(graph);
  const out: Laid = { w: res.width ?? 800, h: res.height ?? 600, groups: [], nodes: {}, edges: [] };
  const groupOf: Record<string, { id: string; x: number; y: number }> = {};
  for (const grp of res.children ?? []) {
    out.groups.push({ id: grp.id.slice(2), x: grp.x!, y: grp.y!, w: grp.width!, h: grp.height! });
    for (const n of grp.children ?? []) { out.nodes[n.id] = { x: grp.x! + n.x!, y: grp.y! + n.y! }; groupOf[n.id] = { id: grp.id, x: grp.x!, y: grp.y! }; }
  }
  for (const e of (res.edges ?? []) as { id: string; sources: string[]; targets: string[]; sections?: { startPoint: { x: number; y: number }; endPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[] }[] }[]) {
    const s = e.sections?.[0];
    if (!s) continue;
    const a = groupOf[e.sources[0]], b = groupOf[e.targets[0]];
    const off = a && b && a.id === b.id ? a : { x: 0, y: 0 };
    const d = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p, i) => `${i ? 'L' : 'M'}${p.x + off.x} ${p.y + off.y}`).join(' ');
    out.edges.push({ from: e.sources[0], to: e.targets[0], d });
  }
  return out;
}

const LEVEL_LABEL = { wrote: 'you wrote', reviewed: 'you reviewed', skimmed: 'applied on its own', unseen: 'not seen in veeria' } as const;

/** The project as modules and imports, coloured by how well you know each file. */
export function CodeMap() {
  const tree = useStore((s) => s.tree);
  const loading = useLangs((s) => s.loading);
  const own = useOwnership((s) => s.files);
  const [g, setG] = useState<ModuleGraph | null>(null);
  const [laid, setLaid] = useState<Laid | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [n, setN] = useState(0);

  useEffect(() => { if (!loading) setG(buildModuleGraph()); }, [tree, loading, n]);
  useEffect(() => { if (g) void layout(g).then(setLaid); }, [g]);

  const known = useMemo(() => (g ? g.files.filter((f) => own[f]).length : 0), [g, own]);

  if (!g || !laid) return <div className="vx-flow-empty"><Lumi mood="awake" scale={4} /><p className="soft">{loading ? 'Reading the project…' : 'Drawing the code map…'}</p></div>;
  if (!g.files.length) return <div className="vx-flow-empty"><Lumi mood="sleep" scale={4} /><p className="soft">No JavaScript, TypeScript or Python files to map yet.</p></div>;

  return (
    <div className="vx-flow">
      <div className="vx-flow-bar">
        <span className="display" style={{ fontSize: 15 }}>Code map</span>
        <span className="mono muted" style={{ fontSize: 11.5 }}>{g.files.length} files · {g.edges.length} imports · you know {known} of them{g.truncated ? ' · first 400 files' : ''}</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => setN((x) => x + 1)}>Refresh</button>
      </div>
      <div className="vx-legend">
        {(['wrote', 'reviewed', 'skimmed', 'unseen'] as const).map((l) => (
          <span key={l} className="vx-legend-item"><span className={`vx-legend-swatch own-${l}`} />{LEVEL_LABEL[l]}</span>
        ))}
      </div>
      <div className="vx-flow-canvas">
        <div className="vx-flow-stage" style={{ width: laid.w, height: laid.h }}>
          {laid.groups.map((grp) => (
            <div key={grp.id} className="vx-flow-group" style={{ left: grp.x, top: grp.y, width: grp.w, height: grp.h }}>
              <span className="mono">{grp.id}</span>
              <button className="vx-map-explain" title={`Ask veeria to walk you through ${grp.id}`} onClick={() => useStore.getState().send(`Walk me through ${grp.id}: what each file does and how they connect.`)}>Explain</button>
            </div>
          ))}
          <svg className="vx-flow-edges" width={laid.w} height={laid.h}>
            <defs>
              <marker id="map-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" className="vx-arrow existing" /></marker>
            </defs>
            {laid.edges.map((e, i) => <path key={i} d={e.d} className={`vx-edge existing ${hover && (e.from === hover || e.to === hover) ? 'hot' : ''}`} markerEnd="url(#map-arr)" />)}
          </svg>
          {g.files.map((f) => {
            const pos = laid.nodes[f];
            if (!pos) return null;
            const o = own[f];
            const lv = levelOf(o);
            return (
              <button
                key={f}
                className={`vx-node own-${lv}`}
                style={{ left: pos.x, top: pos.y, width: NW, height: NH }}
                onClick={() => useStore.getState().open(f)}
                onMouseEnter={() => setHover(f)}
                onMouseLeave={() => setHover(null)}
                title={`${f}\n${LEVEL_LABEL[lv]}${o ? ` · ${score(o)}%` : ''}`}
              >
                <span className="vx-node-name mono">{f.split('/').pop()}</span>
                <span className="vx-node-sub">
                  <span className="vx-own-bar"><span style={{ width: `${score(o)}%` }} /></span>
                  <span className="mono">{score(o)}%</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="vx-flow-foot muted">Imports between files, as veeria reads them. Colour shows what you did in veeria: wrote in Coach mode, reviewed, or let apply on its own.</div>
    </div>
  );
}
