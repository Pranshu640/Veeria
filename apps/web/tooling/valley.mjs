// Printed by print.mjs. Each transparent plate moves independently on the site.
export function valley({ r, n, path, trace, edge, ridge, plate, append }) {
  const dark = "#192326",
    warm = "#ffce8b";
  const line = (x, y, u, v, c, a = 1, w = 1) =>
    path(
      trace([
        [x, y],
        [u, v],
      ]),
      c,
      a,
      w,
    );
  function pine(x, y, h, c, lit = false) {
    const top = y - h;
    line(x, top, x, y, c, 1, Math.max(1, h * 0.015));
    for (let side of [-1, 1]) {
      const branches = [[x, top]];
      for (let k = 1; k <= 28; k++) {
        const b = k / 32;
        const reach = h * side * (0.017 + b * 0.145) * (0.55 + r() * 0.65);
        const v = top + h * b;
        branches.push(
          [x + reach * 0.5, v - h * 0.044],
          [x + reach, v],
          [x + reach * 0.7, v - h * 0.006],
          [x + reach * 0.83, v + h * 0.015],
          [x + reach * 0.25, v - h * 0.01],
        );
        if (lit && side < 0)
          line(
            x + reach,
            v,
            x + reach * 0.26,
            v - h * 0.047,
            warm,
            r() * 0.65,
            1.5,
          );
      }
      path(trace([...branches, [x, y - h * 0.14]]) + "Z", c);
    }
  }
  function rock(x, y, w, h, face, shade, light) {
    const top = y - h;
    path(
      trace([
        [x, y],
        [x + w * 0.1, top + h * 0.26],
        [x + w * 0.55, top],
        [x + w * 0.84, top + h * 0.16],
        [x + w, y],
        [x + w * 0.35, y + h * 0.08],
      ]) + "Z",
      shade,
    );
    path(
      trace([
        [x, y],
        [x + w * 0.1, top + h * 0.26],
        [x + w * 0.64, top + h * 0.18],
        [x + w * 0.43, y - h * 0.13],
      ]) + "Z",
      face,
    );
    line(x + w * 0.1, top + h * 0.26, x + w * 0.55, top, light, 0.9, 1.7);
    for (let i = 0; i < w * 0.24; i++) {
      const u = x + w * (0.14 + r() * 0.45);
      line(
        u,
        top + h * 0.27,
        u - w * 0.09,
        top + h * (0.3 + r() * 0.55),
        shade,
        0.6,
        0.8,
      );
    }
  }
  // Long valley opening toward the setting sun.
  ridge(
    [
      [-10, 70],
      [270, 159],
      [445, 121],
      [530, 198],
      [650, 232],
      [852, 151],
      [954, 183],
      [1050, 98],
      [1220, 180],
      [1432, 94],
      [1610, 115],
    ],
    1.2,
    "#ffd3a0",
    "#e9a379",
    2,
    80,
    0.35,
    0,
    true,
  );
  ridge(
    [
      [-10, 118],
      [207, 176],
      [326, 104],
      [418, 169],
      [475, 162],
      [630, 256],
      [740, 229],
      [850, 208],
      [954, 120],
      [1032, 156],
      [1190, 47],
      [1285, 134],
      [1430, 91],
      [1620, 175],
    ],
    1,
    "#fa9f66",
    "#bd552e",
    1.7,
    165,
    0.48,
    0,
    true,
  );
  ridge(
    [
      [-10, 67],
      [204, 155],
      [305, 202],
      [413, 192],
      [570, 250],
      [697, 274],
      [922, 203],
      [1060, 205],
      [1270, 115],
      [1380, 162],
      [1610, 56],
    ],
    0.75,
    "#d86539",
    "#893627",
    2,
    111,
    0.33,
    0,
    true,
  );
  plate("peaks", 1600, 550, 2400);
  // Mirror the tree line, then break its reflection into bands of light.
  append(`<defs><linearGradient id="water" x2="0" y2="1"><stop stop-color="#ffcb85"/><stop offset=".33" stop-color="#eb9263"/><stop offset=".72" stop-color="#865557"/><stop offset="1" stop-color="#28363e"/></linearGradient>
  <clipPath id="surface"><rect y="281" width="1600" height="269"/></clipPath>
<linearGradient id="shine" gradientUnits="userSpaceOnUse" x1="435" x2="855"><stop stop-color="#fff0b2" stop-opacity="0"/><stop offset=".5" stop-color="#ffefa9"/><stop offset="1" stop-color="#fff0b2" stop-opacity="0"/></linearGradient></defs>
  <g id="forest">`);
  ridge(
    [
      [-10, 121],
      [277, 216],
      [420, 239],
      [588, 272],
      [770, 267],
      [994, 240],
      [1150, 202],
      [1440, 210],
      [1610, 111],
    ],
    0.33,
    "#a4402b",
    "#672d25",
    3,
    78,
    0.35,
    24,
    true,
  );
  ridge(
    [
      [-10, 180],
      [235, 228],
      [393, 254],
      [512, 282],
      [788, 282],
      [1117, 237],
      [1340, 222],
      [1610, 172],
    ],
    0.17,
    "#593031",
    "#382329",
    3,
    41,
    0.3,
    47,
    true,
  );
  append(`</g><path fill="url(#water)" d="M0 281H1600V550H0Z"/>
  <g clip-path="url(#surface)"><use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#forest" transform="translate(0 561) scale(1 -1)" opacity=".51"/></g>
  <path fill="url(#shine)" d="M435 281H855V530H435Z" opacity=".65"/>`);
  for (let i = 0; i < 3200; i++) {
    const t = r(),
      x = r() * 1600,
      y = 282 + 268 * t,
      w = 4 + r() * (25 + t * 98);
    line(
      x,
      y,
      x + w,
      y + 0.5,
      r() < 0.5 ? "#ffdf99" : "#713437",
      0.05 + r() * 0.36,
      0.45 + r() * 1.5,
    );
  }
  for (let i = 0; i < 420; i++) {
    const t = r(),
      x = 645 + (r() - r()) * (85 + 180 * t),
      y = 282 + t * 227;
    line(x, y, x + r() * 35, y, "#fff9c9", r() * 0.94, 1 + r() * 1.8);
  }
  for (let side of [0, 1]) {
    append(side ? '<g transform="translate(1600 30) scale(-1 1)">' : "<g>");
    const ink = "#35272b";
    path("M-1 245L251 279L399 294L442 302L0 309Z", ink);
    for (let i = 0; i < 115; i++) {
      const x = r() * 381;
      pine(x, 270 + 0.08 * x, 9 + r() * (401 - x) * 0.36, ink);
    }
    for (let i = 0; i < 100; i++) {
      const x = r() * 405;
      line(x, 303 + r() * 10, x + r() * 98, 303 + r() * 10, ink, 0.45);
    }
    append("</g>");
  }
  plate("lake", 1600, 550, 2400);

  // A pine-framed campsite. The tent faces the fire at (1110, 458).
  const shore = edge(
    [
      [-5, 376],
      [140, 433],
      [292, 503],
      [501, 556],
      [686, 521],
      [883, 456],
      [980, 430],
      [1150, 427],
      [1302, 380],
      [1610, 307],
    ],
    0.24,
  );
  path(trace(shore) + "V560H0Z", "#38292a");
  for (let i = 0; i < 90; i++) {
    let x = 1260 + r() * 360;
    pine(x, 460 - (x - 1260) * 0.22, 80 + r() * 285, "#43282a");
  }
  for (let [x, y, h] of [
    [1292, 404, 190],
    [1433, 414, 320],
    [1520, 405, 382],
    [1586, 450, 493],
    [43, 422, 345],
    [144, 469, 220],
    [240, 507, 123],
  ])
    pine(x, y, h, dark, true);
  append(
    `<radialGradient id="light"><stop stop-color="#ffb14f"/><stop offset=".5" stop-color="#bb5026"/><stop offset="1" stop-color="#38292a"/></radialGradient><ellipse cx="1120" cy="465" rx="230" ry="36" fill="url(#light)"/>`,
  );
  for (let i = 0; i < 700; i++) {
    const x = r() * 610 + 894,
      y = r() * 64 + 432;
    line(
      x,
      y,
      x + r() * 34,
      y - r() * 2,
      r() < 0.4 ? "#ffcc64" : dark,
      r() * 0.32,
    );
  }
  // Canvas, guy lines, open flap and seams.
  path("M1168 429L1267 290Q1326 291 1381 269L1480 408L1324 443Z", "#b74021");
  path(
    "M1267 290Q1309 379 1350 440L1478 408Q1415 343 1381 269Q1326 291 1267 290",
    "#e66929",
  );
  path("M1168 429Q1226 374 1267 290L1350 440Z", "#ffbf49");
  path("M1210 432L1264 320L1313 437Z", "#41272a");
  path("M1264 320Q1279 401 1255 436L1313 437Z", "#fa832b");
  for (let i = 0; i < 80; i++) {
    const t = r(),
      x = 1267 + t * 114,
      y = 290 - t * t * 21;
    line(x, y, x + r() * 44, y + r() * 65, "#973320", 0.55, 0.9);
  }
  for (let [x, y] of [
    [1125, 435],
    [1368, 456],
    [1521, 402],
  ])
    line(x > 1400 ? 1381 : 1267, x > 1400 ? 269 : 290, x, y, warm, 0.84, 1.4);
  for (let i = 0; i < 16; i++) {
    let a = (i * Math.PI) / 8;
    rock(
      1099 + 52 * Math.cos(a),
      466 + 12 * Math.sin(a),
      18 + r() * 12,
      8 + r() * 9,
      "#ac512b",
      dark,
      warm,
    );
  }
  for (let [x, y, u, v] of [
    [1075, 453, 1134, 467],
    [1081, 467, 1138, 452],
  ]) {
    line(x, y, u, v, dark, 1, 10);
    line(x, y - 3, u, v - 3, "#fb7626", 1, 2);
  }
  for (let i = 0; i < 72; i++) {
    let x = r() * 1600;
    rock(
      x,
      537 - Math.pow((x - 820) / 800, 2) * 85 + r() * 40,
      24 + r() * 83,
      18 + r() * 44,
      "#693930",
      dark,
      "#ea7735",
    );
  }
  const ground = edge(
    [
      [-5, 393],
      [290, 485],
      [697, 545],
      [952, 504],
      [1132, 523],
      [1410, 477],
      [1610, 405],
    ],
    0.26,
  );
  path(trace(ground) + "V570H0Z", dark);
  for (let [x, y] of ground) {
    const h = r() * r() * (9 + Math.pow((x - 800) / 800, 4) * 85);
    line(x, y + 2, x + (r() - 0.5) * h, y - h, dark, 1, 2);
  }
  plate("camp", 1600, 550, 2400);
  // Rotate the same rough ridge algorithm down the page to cut the cliff.
  const lip = edge(
    [
      [-5, 121],
      [157, 177],
      [251, 150],
      [446, 189],
      [537, 141],
      [645, 147],
      [807, 211],
      [850, 127],
      [972, 153],
      [1176, 181],
      [1259, 149],
      [1350, 174],
      [1460, 228],
      [1483, 115],
    ],
    0.55,
  );
  path(trace(lip.map(([y, x]) => [x, y])) + "H0V0Z", "#9e4029");
  for (let [y, x] of lip) {
    const len = r() * 130;
    line(
      x,
      y,
      x - len,
      y + len * 0.39,
      r() < 0.6 ? "#ffb363" : "#52262a",
      r() * 0.78,
      1.25,
    );
  }
  for (let [y, x] of [
    [1455, 173],
    [1290, 127],
    [1140, 120],
    [915, 109],
    [804, 157],
    [633, 95],
    [480, 116],
    [322, 105],
    [153, 100],
  ]) {
    for (let i = 0; i < 9; i++) {
      const u = x - r() * 94;
      pine(u, y + 22, r() * 115 + 36, "#592a24", true);
    }
    for (let i = 0; i < 10; i++) {
      const u = r() * x;
      rock(
        u,
        y + r() * 55,
        35 + r() * 56,
        18 + r() * 94,
        "#c65329",
        "#602725",
        "#ffab58",
      );
    }
  }
  for (let [y, b, x, w] of [
    [44, 463, 25, 57],
    [445, 801, 44, 64],
    [782, 1144, 21, 67],
    [1120, 1473, 47, 72],
  ]) {
    path(
      `M0 ${y - 14}H${x + w - 15}Q${x + w} ${y - 10} ${x + w} ${y + 30}L${x + w + 15} ${b}H${x - 14}L${x} ${y + 26}Q${x} ${y} 0 ${y}Z`,
      "#ffedc7",
    );
    for (let i = 0; i < 110; i++) {
      let t = r(),
        u = x + t * w,
        z = y + r() * (b - y) * 0.55;
      line(
        u,
        z,
        u + (t - 0.5) * 21,
        b - 7,
        r() < 0.51 ? "#68a8aa" : "#fffbe4",
        r() * 0.79,
        r() * 4,
      );
    }
    for (let i = 0; i < 24; i++) {
      const u = x + r() * w;
      path(
        `M0 ${y - r() * 12}Q${u} ${y - 16} ${u} ${y + 14 + r() * 85}`,
        "#ffd68f",
        0.66,
        1,
      );
    }
    for (let side of [0, 1]) {
      for (let i = 0; i < 11; i++) {
        const u = side ? x + w + 4 + r() * 24 : -35 + r() * 16;
        rock(
          u,
          b - r() * 63,
          24 + r() * 40,
          r() * 62 + 12,
          "#ab4727",
          "#582a27",
          warm,
        );
      }
    }
    for (let i = 0; i < 150; i++) {
      const u = x + w / 2 + (r() - r()) * w * 1.35;
      const v = b - r() * r() * 48;
      append(
        `<circle cx="${n(u)}" cy="${n(v)}" r="${n(r() * (v > b - 17 ? 12 : 3))}" fill="#fff7de" opacity="${n(0.35 + r() * 0.65)}"/>`,
      );
    }
  }
  for (let i = 0; i < 88; i++) {
    const x = r() * 174,
      y = 1470 + r() * 37;
    line(x, y, x + r() * 74, y, "#ffebbf", r(), 2);
  }
  plate("falls", 250, 1510, 500);
}
