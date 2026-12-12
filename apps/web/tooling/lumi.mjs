// Render tiny transparent sprite strips from Lumi's original pixel runs.
// From apps/web, run node tooling/lumi.mjs with librsvg installed.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const width = 60,
  height = 58,
  frames = 32;
for (const pose of ["sit", "hello", "pounce", "nap"]) {
  const play = pose === "pounce" || pose === "nap";
  const wave = pose === "hello";
  const source = readFileSync(
    "public/lumi/" + (play ? "pounce" : pose) + ".svg",
    "utf8",
  );
  const pixels = Array.from({ length: height }, () => Array(width).fill(null));
  for (const [, color, d] of source.matchAll(/fill="(.*?)" d="(.*?)"/g)) {
    for (const [, x, y, len] of d.matchAll(/M(\d+) (\d+)h(\d+)v1/g)) {
      pixels[y].fill(color, Number(x), Number(x) + Number(len));
    }
  }
  // Lens interiors, in the source sprite's coordinates.
  const lenses = play
    ? [
        [28, 34, 30, 34],
        [40, 42, 30, 33],
      ]
    : wave
      ? [
          [22, 26, 14, 18],
          [32, 34, 14, 16],
        ]
      : [
          [21, 25, 17, 21],
          [32, 34, 16, 19],
        ];
  const ink = pixels.flat().find(Boolean);
  const strip = [];
  for (let f = 0; f < frames; f++) {
    const drawing = pixels.map((row) => row.slice());
    const sleeping = pose === "nap";
    if (sleeping || f === 13 || f === 14 || f === 27) {
      for (const [l, r, t, b] of lenses) {
        for (let y = t; y <= b; y++) {
          for (let x = l; x <= r; x++) {
            drawing[y][x] =
              y === b - (x === l || x === r ? 1 : 0) ? ink : "#ffdfa0";
          }
        }
      }
    }
    // Keep planted feet fixed. Move the joints one pixel at a time.
    const phase = (f * Math.PI * 2) / frames;
    const breath = Math.round((1 - Math.cos(phase * 2)) * 0.9);
    const tilt = [0, 1, 2, 3, 2, 1, 0][f - 16] || 0;
    const reach = [0, 2, 4, 5, 5, 4, 2, 0][f - 7] || 0;
    const paw = [0, 1, 2, 3, 2, 1, 0, -1, -2, -1, 0][f % 16] || 0;
    const frame = Array.from({ length: height }, () => Array(width).fill(null));
    for (let y = 0; y < height; y++) {
      const row = drawing[y];
      for (let x = 0; x < width - 5; x++) {
        let c = row[x];
        if (play && x > 43 && y >= 37) continue;
        let dx = 0,
          dy = 0;
        if (play) {
          if (y < 18 && (y < 15 || x < 11)) {
            dx = Math.round(
              (18 - y) * Math.sin(phase * 2) * (sleeping ? 0.08 : 0.22),
            );
            dy = breath;
          } else if (y < 39) {
            dy = Math.min(breath, 39 - y);
            if (x > 21 && !sleeping)
              c =
                row[x - Math.round(reach * Math.min(1, (x - 21) / 17) * 0.48)];
          } else if (x > 32 && !sleeping) {
            dx = reach;
          }
        } else {
          if (y <= 28) {
            dx = Math.round((tilt * (28 - y)) / 26);
            dy = Math.min(breath, 28 - y);
            if (x < 23 && y < 9 && (f === 4 || f === 6))
              dx -= Math.round((9 - y) * 0.4);
          }
          if (wave && x >= 31 && y >= 27 && y <= 34) {
            dy = Math.round((x - 31) * paw * 0.2);
          }
        }
        if (!c) continue;
        const u = x + dx + (play ? 5 : 8),
          v = y + dy + (play ? 11 : wave ? 4 : 3);
        // Fill the connection to the foreleg as the paw extends.
        if (play && x === 33 && dx && y >= 39) frame[v].fill(c, u - dx, u);
        frame[v][u] = c;
      }
    }
    frame.forEach((row, y) => {
      for (let x = 0; x < width;) {
        const c = row[x],
          start = x;
        while (x < width && row[x] === c) x++;
        if (c)
          strip.push(
            `<rect x="${f * width + start}" y="${y}" width="${x - start}" height="1" fill="${c}"/>`,
          );
      }
    });
  }
  execFileSync("rsvg-convert", ["-o", "public/lumi/" + pose + ".png"], {
    input: `<svg xmlns="http://www.w3.org/2000/svg" width="${width * frames}" height="${height}">${strip.join("")}</svg>`,
  });
}
