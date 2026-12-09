import { memo } from 'react';
import type { LumiMood } from '@veeria/contracts';

// lumi: a 16x16 ginger pixel cat in round glasses. Scaled by whole numbers only.
const PAL: Record<string, string> = {
  O: '#E08A3C', D: '#B9652A', C: '#FFF1DC', e: '#1F1C18', k: '#1F1C18',
  G: '#3E7C5A', g: '#6FB08A', b: '#C9952E', B: '#8A6419', y: '#FFE38A',
  Y: '#F5C542', w: '#FFFEFA', r: '#E06A4F', p: '#F4B9A8',
};

const TOP = [
  '................',
  '.kk..........kk.',
  '.kpk........kpk.',
  '.kppkkkkkkkkppk.',
  '.kOOOODOODOOOOk.',
  'kOOOOODOODOOOOOk',
  'kOkkkkOOOOkkkkOk',
];
const BOT = [
  'kOkkkkOOOOkkkkOk',
  'kOOOOOOppOOOOOOk',
  'kOOOOOkOOkOOOOOk',
  '.kOOOOOkkOOOOOk.',
  '..kkOOOOOOOOkk..',
  '...kCCCCCCCCk...',
  '...kkkkkkkkkk...',
];

const CAT: Record<LumiMood, string[]> = {
  awake: [...TOP, 'kOkwekkkkkkewkOk', 'kOkwwkOOOOkwwkOk', ...BOT],
  look: [...TOP, 'kOkwwkkkkkkwwkOk', 'kOkwekOOOOkewkOk', ...BOT],
  happy: [...TOP, 'kOkwwkkkkkkwwkOk', 'kOkkkkOOOOkkkkOk', BOT[0], 'kpOOOOOppOOOOOpk', ...BOT.slice(2)],
  sleep: [...TOP.slice(0, 6), 'kOOOOOOOOOOOOOOk', 'kOkkkOOOOOOkkkOk', 'kOOOOOOOOOOOOOOk', 'kOOOOOOOOOOOOOOk', ...BOT.slice(1)],
};

const LAMP_ON = [
  '................',
  '....kkkkkkkk....',
  '...kGGGGGGGGk...',
  '..kGgGGGGGGGGk..',
  '..kGgGGGGGGGGk..',
  '.kGGGkGGGGkGGGk.',
  '.kGGGkGGGGkGGGk.',
  'kkkkkkkkkkkkkkkk',
  '..yyyyyyyyyyyy..',
  '....yyyyyyyy....',
  '.......bB.......',
  '.......bB.......',
  '.......bB.......',
  '.....bbbbBB.....',
  '...bbbbbbbbBB...',
  '..kkkkkkkkkkkk..',
];

function runs(grid: string[]) {
  const out: { x: number; y: number; w: number; c: string }[] = [];
  grid.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      if (PAL[c]) {
        let x2 = x;
        while (x2 + 1 < row.length && row[x2 + 1] === c) x2++;
        out.push({ x, y, w: x2 - x + 1, c: PAL[c] });
        x = x2 + 1;
      } else x++;
    }
  });
  return out;
}

const CACHE = new Map<string[], ReturnType<typeof runs>>();
function Sprite({ grid, scale, label }: { grid: string[]; scale: number; label?: string }) {
  let r = CACHE.get(grid);
  if (!r) { r = runs(grid); CACHE.set(grid, r); }
  const w = 16;
  const h = grid.length;
  return (
    <svg
      width={w * scale}
      height={h * scale}
      viewBox={`0 0 ${w} ${h}`}
      shapeRendering="crispEdges"
      style={{ display: 'block', flex: 'none', imageRendering: 'pixelated' }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {r.map((p, i) => <rect key={i} x={p.x} y={p.y} width={p.w} height={1} fill={p.c} />)}
    </svg>
  );
}

export const Lumi = memo(function Lumi({ mood = 'awake', scale = 1, label }: { mood?: LumiMood; scale?: number; label?: string }) {
  return <Sprite grid={CAT[mood]} scale={scale} label={label} />;
});

export const DeskLamp = memo(function DeskLamp({ scale = 1 }: { scale?: number }) {
  return <Sprite grid={LAMP_ON} scale={scale} />;
});

export const MOOD_LINE: Record<LumiMood, string> = {
  awake: 'working',
  look: 'your turn',
  happy: 'got it',
  sleep: 'resting',
};
