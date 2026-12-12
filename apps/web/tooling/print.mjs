// Engraved panorama. Run with Node, librsvg & cwebp to regenerate the landing page artwork.
import { cave } from "./cave.mjs";
import { valley } from "./valley.mjs";
import { execFileSync as run } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
const temp = mkdtempSync(tmpdir() + "/veeria-");
let seed = 118;
const r = () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const n = (x) => +x.toFixed(2);
let s = "",
  plates = "";
const path = (d, c, a = 1, w = 0) =>
  (s +=
    '<path d="' +
    d +
    '" ' +
    (w
      ? 'fill="none" stroke="' + c + '" stroke-width="' + w + '"'
      : 'fill="' + c + '"') +
    ' opacity="' +
    n(a) +
    '"/>');
function edge(points, v) {
  let xy = [];
  function sub(x, y, u, t, k) {
    if (u - x < 1.4) {
      xy.push([x, y]);
      return;
    }
    let i = 0.35 + r() * 0.3,
      h = y + (t - y) * i + (r() - 0.5) * k;
    sub(x, y, x + (u - x) * i, h, k * 0.56);
    sub(x + (u - x) * i, h, u, t, k * 0.56);
  }
  points.forEach(([x, y], i) => {
    if (i + 1 < points.length) {
      let [u, t] = points[i + 1];
      sub(x, y, u, t, v * Math.pow(u - x, 0.78));
    }
  });
  return xy;
}
const trace = (xy) =>
  xy.map(([x, y], i) => (i ? "L" : "M") + n(x) + " " + n(y)).join("");
function ridge(points, v, base, ink, step, amp, skew, tree, full = false) {
  let xy = edge(points, v);
  path(trace(xy) + "V730H-60Z", base);
  if (tree)
    for (let i = 1; i < xy.length; i++) {
      let [x, y] = xy[i];
      if (!full && x > 290 && x < 1310) continue;
      let h =
        tree *
        (0.04 + Math.pow(r(), 3) * 0.96) *
        (0.78 + Math.sin(x / 34) * 0.22);
      let d = "M" + n(x) + " " + n(y - h);
      for (let j = 1; j <= 11; j++) {
        let a = x + ((r() * 0.07 + 0.05) * j * h) / 11,
          b = y - h + (h * j) / 11;
        d +=
          "L" +
          n(a) +
          " " +
          n(b) +
          "L" +
          n(x + h * j * 0.003) +
          " " +
          n(b - h * 0.051);
      }
      d += "l0 2H" + n(2 * x - (x + h * 0.09));
      for (let j = 11; j > 0; j--) {
        let b = y - h + (h * j) / 11;
        d +=
          "L" +
          n(x - ((r() * 0.07 + 0.05) * j * h) / 11) +
          " " +
          n(b) +
          "L" +
          n(x - h * j * 0.003) +
          " " +
          n(b - h * 0.051);
      }
      path(d + "Z", base);
    }
  if (!step) return;
  let top = -1;
  const lines = [];
  for (let i = 0; i < xy.length; i += 2) {
    let [x, y] = xy[i];
    if (!full && x > 550 && x < 1050) continue;
    let slope =
      (xy[Math.min(i + 6, xy.length - 1)][1] - xy[Math.max(0, i - 6)][1]) / 10;
    let len =
      amp *
      (0.06 + r() * 0.64) *
      Math.max(
        0.06,
        Math.min(1.4, 0.55 + slope * 0.68 + 0.18 * Math.sin(x * 0.13)),
      );
    if (x - top < step) continue;
    top = x;
    let end = x + skew * len;
    lines.push(
      "M" +
        n(x) +
        " " +
        n(y + 1) +
        "q" +
        n(skew * len * 0.48 + r() * 2) +
        " " +
        n(len * 0.51) +
        " " +
        n(end - x) +
        " " +
        n(len),
    );
  }
  path(lines.join(""), ink, 0.78, 0.76);
}
function plate(name, width = 1600, height = 720, pixels = 2800) {
  if (height === 720) plates += s;
  let svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    s +
    "</svg>";
  writeFileSync(temp + "/" + name + ".svg", svg);
  run("rsvg-convert", [
    "-w",
    String(pixels),
    temp + "/" + name + ".svg",
    "-o",
    temp + "/plate.png",
  ]);
  run("cwebp", [
    "-quiet",
    "-q",
    "92",
    temp + "/plate.png",
    "-o",
    "public/art/" + name + ".webp",
  ]);
  s = "";
}
ridge(
  [
    [-60, 200],
    [50, 174],
    [100, 148],
    [157, 178],
    [279, 129],
    [322, 167],
    [389, 190],
    [452, 235],
    [555, 273],
    [774, 291],
    [1020, 250],
    [1105, 208],
    [1150, 218],
    [1310, 152],
    [1400, 177],
    [1470, 112],
    [1580, 161],
    [1660, 118],
  ],
  1.38,
  "#fae3c9",
  "#eab493",
  1.7,
  85,
  0.36,
);
ridge(
  [
    [-60, 153],
    [12, 177],
    [65, 140],
    [105, 105],
    [140, 126],
    [181, 159],
    [214, 171],
    [255, 199],
    [320, 223],
    [410, 244],
    [570, 286],
    [780, 356],
    [1000, 342],
    [1190, 260],
    [1280, 209],
    [1350, 188],
    [1400, 172],
    [1500, 209],
    [1610, 133],
    [1660, 132],
  ],
  1.28,
  "#f5c196",
  "#e58759",
  1.6,
  128,
  0.51,
);
plate("high");
ridge(
  [
    [-60, 253],
    [18, 190],
    [49, 216],
    [126, 186],
    [179, 206],
    [242, 215],
    [335, 256],
    [500, 340],
    [852, 435],
    [1130, 363],
    [1330, 279],
    [1416, 266],
    [1530, 196],
    [1585, 167],
    [1660, 215],
  ],
  0.95,
  "#f59762",
  "#cc5f32",
  1.28,
  125,
  0.42,
  5,
);
ridge(
  [
    [-60, 216],
    [38, 245],
    [120, 264],
    [186, 285],
    [245, 270],
    [540, 400],
    [830, 470],
    [1200, 397],
    [1345, 341],
    [1420, 300],
    [1550, 243],
    [1660, 225],
  ],
  0.74,
  "#e96c35",
  "#bd3c13",
  1.55,
  135,
  0.38,
  9,
);
plate("middle");
ridge(
  [
    [-60, 320],
    [10, 311],
    [100, 343],
    [170, 365],
    [335, 451],
    [801, 520],
    [1190, 490],
    [1410, 385],
    [1555, 320],
    [1660, 288],
  ],
  0.57,
  "#cc4823",
  "#a03621",
  1.7,
  156,
  0.33,
  22,
);
ridge(
  [
    [-60, 366],
    [35, 401],
    [120, 422],
    [225, 457],
    [702, 560],
    [1307, 517],
    [1410, 452],
    [1573, 378],
    [1660, 345],
  ],
  0.55,
  "#993822",
  "#762f24",
  2,
  155,
  0.3,
  51,
);
ridge(
  [
    [-60, 475],
    [40, 532],
    [200, 570],
    [900, 641],
    [1330, 617],
    [1450, 590],
    [1600, 472],
    [1660, 417],
  ],
  0.57,
  "#662f27",
  "#462b28",
  2,
  155,
  0.3,
  94,
);
plate("low");

// The social preview uses the same engraved plates as the scroll scene.
const social =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1600 840">' +
  '<rect width="1600" height="840" fill="#fffcf5"/><circle cx="1328" cy="352" r="98" fill="#ff7134"/>' +
  '<g transform="translate(0,244)">' +
  plates +
  "</g>" +
  '<g text-anchor="middle" fill="#241e19">' +
  '<text x="800" y="118" font-family="Helvetica Neue,Arial,sans-serif" font-weight="bold" font-size="62" letter-spacing="-3">veeria</text>' +
  '<text x="800" y="273" font-family="Helvetica Neue,Arial,sans-serif" font-weight="bold" font-size="94" letter-spacing="-7">Keep the agent moving.</text>' +
  '<text x="800" y="392" font-family="Georgia,serif" font-style="italic" font-size="114" letter-spacing="-6">Stay in control.</text>' +
  '</g><path d="M470 438Q760 398 1124 427Q912 417 615 438" fill="none" stroke="#f66128" stroke-width="7" stroke-linecap="round"/></svg>';
writeFileSync(temp + "/social.svg", social);
run("rsvg-convert", [temp + "/social.svg", "-o", "app/opengraph-image.png"]);
const tools = {
  r,
  n,
  path,
  trace,
  edge,
  ridge,
  plate,
  append: (svg) => (s += svg),
};
valley(tools);
cave(tools);
rmSync(temp, { recursive: true });
