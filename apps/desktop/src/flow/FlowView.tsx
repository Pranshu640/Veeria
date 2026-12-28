import { useEffect, useMemo, useState } from 'react';
import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';
import type { GraphDelta, GraphNode, NodeStatus, WalkStop } from '@veeria/contracts';
import { useStore, stepHunks } from '../state/store';
import { Icon } from '../shell/Icon';
import { Lumi } from '../lumi/Lumi';
import { agentMode, reveal } from '../agent/brief';
import { ZoomCanvas } from './ZoomCanvas';

const elk = new ELK();
const NW = 196;
const NH = 52;

interface Laid {
  w: number;
  h: number;
  groups: { id: string; x: number; y: number; w: number; h: number }[];
  nodes: Record<string, { x: number; y: number }>;
  edges: Record<string, { points: { x: number; y: number }[] }>;
}

async function layout(g: GraphDelta, groupBy: 'layer' | 'file'): Promise<Laid> {
  const key = (n: GraphNode) => (groupBy === 'layer' ? n.layer ?? 'other' : n.file);
  const groupIds = [...new Set(g.nodes.map(key))];
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.layered.spacing.nodeNodeBetweenLayers': '44',
      'elk.spacing.nodeNode': '28',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.padding': '[top=24,left=24,bottom=24,right=24]',
    },
    children: groupIds.map((gid) => ({
      id: `g:${gid}`,
      layoutOptions: { 'elk.padding': '[top=32,left=16,bottom=16,right=16]' },
      children: g.nodes.filter((n) => key(n) === gid).map((n) => ({ id: n.id, width: NW, height: NH })),
    })),
    edges: g.edges.map((e) => ({ id: e.id, sources: [e.from], targets: [e.to] })),
  };
  const res = await elk.layout(graph);
  const out: Laid = { w: res.width ?? 800, h: res.height ?? 600, groups: [], nodes: {}, edges: {} };
  for (const grp of res.children ?? []) {
    out.groups.push({ id: grp.id.slice(2), x: grp.x!, y: grp.y!, w: grp.width!, h: grp.height! });
    for (const n of grp.children ?? []) out.nodes[n.id] = { x: grp.x! + n.x!, y: grp.y! + n.y! };
  }
  // With INCLUDE_CHILDREN, an edge's points are relative to the lowest common container of its ends.
  const groupOf: Record<string, { id: string; x: number; y: number }> = {};
  for (const grp of res.children ?? []) for (const n of grp.children ?? []) groupOf[n.id] = { id: grp.id, x: grp.x!, y: grp.y! };
  for (const e of (res.edges ?? []) as { id: string; sources: string[]; targets: string[]; sections?: { startPoint: { x: number; y: number }; endPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[] }[] }[]) {
    const sct = e.sections?.[0];
    if (!sct) continue;
    const a = groupOf[e.sources[0]];
    const b = groupOf[e.targets[0]];
    const off = a && b && a.id === b.id ? a : { x: 0, y: 0 };
    out.edges[e.id] = { points: [sct.startPoint, ...(sct.bendPoints ?? []), sct.endPoint].map((p) => ({ x: p.x + off.x, y: p.y + off.y })) };
  }
  return out;
}

const STATUS_LABEL: Record<NodeStatus, string> = {
  added: 'added',
  review: 'needs your review',
  planned: 'planned',
  removed: 'removed',
  modified: 'changed',
  unchanged: 'unchanged caller',
};

/** A walkthrough as a graph: one node per stop's function, edges in the order the tour goes. */
function tourGraph(stops: WalkStop[]): { graph: GraphDelta; nodeOf: string[] } {
  const ids = new Map<string, string>();
  const nodes: GraphNode[] = [];
  const nodeOf = stops.map((s) => {
    const k = s.id;
    if (!ids.has(k)) {
      ids.set(k, `n${ids.size}`);
      nodes.push({ id: ids.get(k)!, name: s.name, file: s.file, kind: s.kind, status: 'unchanged' });
    }
    return ids.get(k)!;
  });
  const edges = nodeOf.slice(1).map((to, i) => ({ id: `e${i}`, from: nodeOf[i], to, status: 'existing' as const })).filter((e) => e.from !== e.to);
  return { graph: { scope: 'symbol', rootId: nodeOf[0] ?? '', nodes, edges }, nodeOf };
}

function TourFlow() {
  const tour = useStore((s) => s.tour)!;
  const theme = useStore((s) => s.theme);
  const { graph, nodeOf } = useMemo(() => tourGraph(tour.walk.stops), [tour.walk]);
  const [laid, setLaid] = useState<Laid | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const active = hover ?? focus;
  useEffect(() => {
    let live = true;
    void layout(graph, 'file').then((l) => { if (live) setLaid(l); });
    return () => { live = false; };
  }, [graph]);
  const here = nodeOf[tour.index];
  const seen = new Set(nodeOf.slice(0, tour.index));
  return (
    <div className="vx-flow">
      <div className="vx-flow-bar">
        <span className="display" style={{ fontSize: 15 }}>{tour.walk.title}</span>
        <span className="mono muted" style={{ fontSize: 11.5 }}>walkthrough · stop {tour.index + 1} of {tour.walk.stops.length}</span>
        <span style={{ flex: 1 }} />
        <button className="btn sm ghost" onClick={() => useStore.getState().endTour()}>End walkthrough</button>
      </div>
      {laid ? (
        <ZoomCanvas width={laid.w} height={laid.h}>
          {laid.groups.map((g) => (
            <div key={g.id} className="vx-flow-group" style={{ left: g.x, top: g.y, width: g.w, height: g.h }}><span className="mono">{g.id}</span></div>
          ))}
          <svg className="vx-flow-edges" width={laid.w} height={laid.h} key={theme}>
            <defs>
              <marker id="arr-tour" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" className="vx-arrow existing" /></marker>
            </defs>
            {graph.edges.map((e) => {
              const p = laid.edges[e.id];
              if (!p) return null;
              const hot = e.to === here || (active && (e.from === active || e.to === active));
              const d = p.points.map((pt, i) => `${i ? 'L' : 'M'}${pt.x} ${pt.y}`).join(' ');
              return <path key={e.id} d={d} className={`vx-edge existing ${hot ? 'hot' : ''}`} markerEnd="url(#arr-tour)" />;
            })}
          </svg>
          {graph.nodes.map((n) => {
            const pos = laid.nodes[n.id];
            if (!pos) return null;
            const st = n.id === here ? 'review' : seen.has(n.id) ? 'added' : 'planned';
            return (
              <button
                key={n.id}
                className={`vx-node st-${st}`}
                style={{ left: pos.x, top: pos.y, width: NW, height: NH }}
                onClick={() => useStore.getState().tourGo(nodeOf.indexOf(n.id))}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={(e) => {
                  setHover(null);
                  setFocus(n.id);
                  e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }}
                onBlur={() => setFocus((cur) => (cur === n.id ? null : cur))}
                title={`${n.file}\nclick to go to this stop`}
              >
                <span className="vx-node-name mono">{n.name}</span>
                <span className="vx-node-sub"><span className="vx-ellipsis">{n.file.split('/').pop()}</span>{n.id === here && <Icon name="dot" size={10} color="var(--lamp-edge)" />}</span>
                {active === n.id && (
                  <span className="vx-node-tip">
                    <span className="mono">{n.file}</span>
                    <span className="muted">Click to go to this stop</span>
                  </span>
                )}
              </button>
            );
          })}
        </ZoomCanvas>
      ) : (
        <div className="vx-flow-canvas" />
      )}
    </div>
  );
}

/** compact: the narrow copy in agent mode's briefing panel, without the long captions. */
export function FlowView({ compact }: { compact?: boolean } = {}) {
  const touring = useStore((s) => !!s.tour);
  return touring ? <TourFlow /> : <PlanFlow compact={compact} />;
}

function PlanFlow({ compact }: { compact?: boolean }) {
  const graph = useStore((s) => s.graph);
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  const theme = useStore((s) => s.theme);
  const [groupBy, setGroupBy] = useState<'layer' | 'file'>('layer');
  const [laid, setLaid] = useState<Laid | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const active = hover ?? focus;

  // A slower layout of an older graph must not land on top of the newest one.
  useEffect(() => {
    if (!graph) return;
    let live = true;
    void layout(graph, groupBy).then((l) => { if (live) setLaid(l); });
    return () => { live = false; };
  }, [graph, groupBy]);

  // Live status: planned until its step is proposed, yellow while you review it, green once applied.
  const status = useMemo(() => {
    const m: Record<string, { s: NodeStatus; decided: number; total: number }> = {};
    for (const n of graph?.nodes ?? []) {
      const st = plan?.steps.find((x) => x.id === n.stepId);
      const hs = st ? stepHunks(hunks, st.id).filter((h) => h.symbol === n.id || h.symbol === n.name) : [];
      const decided = hs.filter((h) => h.decision !== 'pending').length;
      let s: NodeStatus = n.status;
      if (st) {
        if (st.status === 'applied') s = n.signatureBefore ? 'modified' : 'added';
        else if (st.status === 'reviewing') s = hs.length && decided === hs.length ? 'added' : 'review';
        else s = 'planned';
      }
      m[n.id] = { s, decided, total: hs.length };
    }
    return m;
  }, [graph, plan, hunks]);

  if (!graph || !plan) {
    return (
      <div className="vx-flow-empty">
        {!compact && <Lumi mood="sleep" scale={4} />}
        <p className="soft">{compact ? 'When veeria starts a change, the functions it touches show up here as it works.' : 'The Flow view draws a change as the functions it touches, from the entry point down. Ask veeria for a change to see one.'}</p>
      </div>
    );
  }

  const applied = plan.steps.filter((s) => s.status === 'applied').length;
  const openNode = (n: GraphNode) => {
    const st = useStore.getState();
    const step = plan.steps.find((x) => x.id === n.stepId);
    const h = step && step.id === st.currentStepId ? stepHunks(st.hunks, step.id).find((x) => x.symbol === n.name) : undefined;
    if (agentMode()) return reveal(n.file, { symbol: n.name, hunkId: h?.id });
    st.open(n.file);
    if (h) st.focusHunk(h.id);
  };

  return (
    <div className="vx-flow">
      <div className="vx-flow-bar">
        {!compact && <span className="display" style={{ fontSize: 15 }}>{plan.goal}</span>}
        <span className="mono muted" style={{ fontSize: 11.5 }}>
          {graph.nodes.filter((n) => n.stepId).length} functions · {plan.steps.length} files · {applied} of {plan.steps.length} applied
        </span>
        <span style={{ flex: 1 }} />
        <div className="vx-seg">
          <button className={groupBy === 'layer' ? 'on' : ''} onClick={() => setGroupBy('layer')}>By layer</button>
          <button className={groupBy === 'file' ? 'on' : ''} onClick={() => setGroupBy('file')}>By file</button>
        </div>
      </div>
      <div className="vx-legend">
        {(['added', 'review', 'planned', 'modified', 'unchanged'] as NodeStatus[]).map((s) => (
          <span key={s} className="vx-legend-item">
            <span className={`vx-legend-swatch st-${s}`} />
            {STATUS_LABEL[s]}
          </span>
        ))}
        <span className="vx-legend-item"><svg width="24" height="8"><path d="M0 4h24" stroke="var(--text-3)" strokeDasharray="2 3" strokeWidth="1.5" /></svg>maybe (dynamic call)</span>
      </div>
      {laid ? (
        <ZoomCanvas width={laid.w} height={laid.h}>
          {laid.groups.map((g) => (
            <div key={g.id} className="vx-flow-group" style={{ left: g.x, top: g.y, width: g.w, height: g.h }}>
              <span className="mono">{g.id}</span>
            </div>
          ))}
          <svg className="vx-flow-edges" width={laid.w} height={laid.h} key={theme}>
            <defs>
              {['existing', 'new', 'removed', 'maybe'].map((k) => (
                <marker key={k} id={`arr-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
                  <path d="M0 0L8 4L0 8z" className={`vx-arrow ${k}`} />
                </marker>
              ))}
            </defs>
            {graph.edges.map((e) => {
              const p = laid.edges[e.id];
              if (!p) return null;
              const hot = active && (e.from === active || e.to === active);
              const d = p.points.map((pt, i) => `${i ? 'L' : 'M'}${pt.x} ${pt.y}`).join(' ');
              return <path key={e.id} d={d} className={`vx-edge ${e.status} ${hot ? 'hot' : ''}`} markerEnd={`url(#arr-${e.status})`} />;
            })}
          </svg>
          {graph.nodes.map((n) => {
            const pos = laid.nodes[n.id];
            if (!pos) return null;
            const st = status[n.id];
            return (
              <button
                key={n.id}
                className={`vx-node st-${st.s} ${n.id === graph.rootId ? 'root' : ''}`}
                style={{ left: pos.x, top: pos.y, width: NW, height: NH }}
                onClick={() => openNode(n)}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={(e) => {
                  setHover(null);
                  setFocus(n.id);
                  e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }}
                onBlur={() => setFocus((cur) => (cur === n.id ? null : cur))}
              >
                <span className="vx-node-name mono">{n.name}{n.id === graph.rootId && <span className="vx-node-entry">entry</span>}</span>
                <span className="vx-node-sub">
                  <span className="vx-ellipsis">{n.file.split('/').pop()}</span>
                  {st.total > 0 && <span className="mono">{st.decided}/{st.total}</span>}
                  {st.s === 'review' && <Icon name="dot" size={10} color="var(--lamp-edge)" />}
                </span>
                {active === n.id && (n.signatureAfter || n.reason) && (
                  <span className="vx-node-tip">
                    {n.signatureBefore && n.signatureBefore !== n.signatureAfter && <span className="mono" style={{ textDecoration: 'line-through', color: 'var(--removed)' }}>{n.signatureBefore}</span>}
                    {n.signatureAfter && <span className="mono">{n.signatureAfter}</span>}
                    {n.reason && <span className="muted">{n.reason}</span>}
                    <span className="muted">{STATUS_LABEL[st.s]} · click to open</span>
                  </span>
                )}
              </button>
            );
          })}
        </ZoomCanvas>
      ) : (
        <div className="vx-flow-canvas" />
      )}
    </div>
  );
}
