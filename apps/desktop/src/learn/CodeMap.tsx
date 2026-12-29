import { useEffect, useMemo, useState } from 'react';
import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';
import { useStore } from '../state/store';
import type { ModuleGraph } from '@veeria/contracts';
import { useLearn, loadGraph, ownOf } from './data';
import { Lumi } from '../lumi/Lumi';
import { ZoomCanvas } from '../flow/ZoomCanvas';

export const LEARN_TAB = 'veeria://learn';

const elk = new ELK();
const NW = 168;
const NH = 44;

interface Laid { w: number; h: number; groups: { id: string; x: number; y: number; w: number; h: number }[]; nodes: Record<string, { x: number; y: number }>; edges: { from: string; to: string; d: string; certain: boolean; calls: number }[] }

const dirOf = (p: string) => p.split('/').slice(0, -1).join('/') || '.';

async function layout(g: ModuleGraph): Promise<Laid> {
  const files = g.modules.map((m) => m.id);
  const dirs = [...new Set(files.map(dirOf))];
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'DOWN', 'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.layered.spacing.nodeNodeBetweenLayers': '36', 'elk.spacing.nodeNode': '20', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.padding': '[top=24,left=24,bottom=24,right=24]',
    },
    children: dirs.map((d) => ({ id: `g:${d}`, layoutOptions: { 'elk.padding': '[top=30,left=12,bottom=12,right=12]' }, children: files.filter((f) => dirOf(f) === d).map((f) => ({ id: f, width: NW, height: NH })) })),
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
    const ge = g.edges[Number(e.id.slice(1))];
    out.edges.push({ from: e.sources[0], to: e.targets[0], d, certain: ge?.certain ?? true, calls: ge?.calls ?? 1 });
  }
  return out;
}

// A folder's Explain asks veeria a normal question. It must not start with "Walk me through":
// that phrase is the walkthrough shortcut, which only takes a function, a route or a file.
const folderName = (dir: string) => (dir === '.' ? 'the project root folder' : `the ${dir} folder`);
const explainFolder = (dir: string) => `Explain ${folderName(dir)}: what each file in it does and how the files connect.`;
const LEVEL_LABEL = { understood: 'you understand', wrote: 'you wrote', reviewed: 'you read', skimmed: 'landed unread', unseen: 'not seen in veeria' } as const;

/** The project as files and the calls between them, coloured by how well you know each file. */
export function CodeMap() {
  const projectId = useStore((s) => s.project?.id);
  const g = useLearn((s) => s.graph);
  const own = useLearn((s) => s.own);
  const error = useLearn((s) => s.error);
  const [laid, setLaid] = useState<Laid | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const active = hover ?? focus;

  useEffect(() => { if (projectId) void loadGraph(); }, [projectId]);
  useEffect(() => {
    if (!g) return;
    let live = true;
    void layout(g).then((l) => { if (live) setLaid(l); });
    return () => { live = false; };
  }, [g]);

  const known = useMemo(() => (g ? g.modules.filter((m) => !['unseen', 'skimmed'].includes(ownOf(own, m.id).level)).length : 0), [g, own]);

  if (!g && error) return <div className="vx-flow-empty"><Lumi mood="sleep" scale={4} /><p className="soft">Couldn't draw the code map. {error}</p><button className="btn sm" onClick={() => void loadGraph()}>Try again</button></div>;
  if (!g || !laid) return <div className="vx-flow-empty"><Lumi mood="awake" scale={4} /><p className="soft">Drawing the code map…</p></div>;
  if (!g.modules.length) return <div className="vx-flow-empty"><Lumi mood="sleep" scale={4} /><p className="soft">No JavaScript, TypeScript or Python files to map yet.</p></div>;

  return (
    <div className="vx-flow">
      <div className="vx-flow-bar">
        <span className="display" style={{ fontSize: 15 }}>Code map</span>
        <span className="mono muted" style={{ fontSize: 11.5 }}>{g.modules.length} files · {g.edges.length} links · you know {known} of them{g.truncated ? ' · not every file shown' : ''}</span>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => void loadGraph()}>Refresh</button>
      </div>
      <div className="vx-legend">
        {(['understood', 'wrote', 'reviewed', 'skimmed', 'unseen'] as const).map((l) => (
          <span key={l} className="vx-legend-item"><span className={`vx-legend-swatch own-${l}`} />{LEVEL_LABEL[l]}</span>
        ))}
      </div>
      <ZoomCanvas width={laid.w} height={laid.h}>
        {laid.groups.map((grp) => (
          <div key={grp.id} className="vx-flow-group" style={{ left: grp.x, top: grp.y, width: grp.w, height: grp.h }}>
            <span className="mono">{grp.id}</span>
            <button className="vx-map-explain" title={`Ask veeria to explain ${folderName(grp.id)}`} onClick={() => { useStore.setState({ agentOpen: true }); void useStore.getState().send(explainFolder(grp.id)); }}>Explain</button>
          </div>
        ))}
        <svg className="vx-flow-edges" width={laid.w} height={laid.h}>
          <defs>
            <marker id="map-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" className="vx-arrow existing" /></marker>
          </defs>
          {laid.edges.map((e, i) => <path key={i} d={e.d} className={`vx-edge existing ${e.certain ? '' : 'guess'} ${active && (e.from === active || e.to === active) ? 'hot' : ''}`} markerEnd="url(#map-arr)"><title>{`${e.calls} call${e.calls === 1 ? '' : 's'}${e.certain ? '' : ', some guessed by name'}`}</title></path>)}
        </svg>
        {g.modules.map((m) => {
          const f = m.id;
          const pos = laid.nodes[f];
          if (!pos) return null;
          const o = ownOf(own, f);
          const lv = o.level;
          return (
            <button
              key={f}
              className={`vx-node own-${lv}`}
              style={{ left: pos.x, top: pos.y, width: NW, height: NH }}
              onClick={() => useStore.getState().open(f)}
              onMouseEnter={() => setHover(f)}
              onMouseLeave={() => setHover(null)}
              onFocus={(e) => {
                setHover(null);
                setFocus(f);
                e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }}
              onBlur={() => setFocus((cur) => (cur === f ? null : cur))}
              title={`${f}\n${LEVEL_LABEL[lv]} · ${o.score}%${m.symbols ? ` · ${m.symbols} functions` : ''}`}
            >
              <span className="vx-node-name mono">{f.split('/').pop()}</span>
              <span className="vx-node-sub">
                <span className="vx-own-bar"><span style={{ width: `${o.score}%` }} /></span>
                <span className="mono">{o.score}%</span>
              </span>
              {active === f && (
                <span className="vx-node-tip">
                  <span className="mono">{f}</span>
                  <span>{LEVEL_LABEL[lv]} · {o.score}%{m.symbols ? ` · ${m.symbols} functions` : ''}</span>
                  <span className="muted">Click to open</span>
                </span>
              )}
            </button>
          );
        })}
      </ZoomCanvas>
      <div className="vx-flow-foot muted">Dashed links are matched by name only. Hover or focus a file for how you know it.</div>
    </div>
  );
}
