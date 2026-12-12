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
    [17, 422, 292],
    [144, 469, 105],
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
  // Only the vertical rock and falling water stretch. Shelves, the impact
  // plumes and the shoreline keep their proportions as the copy reflows.
  const cliff = edge(
    [
      [-5, 118],
      [181, 143],
      [343, 103],
      [566, 141],
      [733, 106],
      [843, 134],
      [1075, 108],
      [1180, 145],
      [1385, 115],
      [1480, 156],
    ],
    0.42,
  );
  path(trace(cliff.map(([y, x]) => [x, y])) + "H0V0Z", "#aa4529");
  for (const [y, x] of cliff) {
    const len = r() * 120;
    line(
      x,
      y,
      x - len,
      y + len * 0.45,
      r() < 0.6 ? "#ffb363" : "#53242a",
      r() * 0.7,
      1,
    );
  }
  const stone = (x, y, w, h) =>
    rock(x, y, w, h, "#b44c2b", "#59272a", "#ffb266");
  for (let y = 75; y < 1480; y += 65 + r() * 76) {
    const edge = 92 + r() * 48;
    for (let i = 0; i < 6; i++)
      pine(edge - r() * 70, y, 20 + r() * 86, "#632925", true);
    for (let i = 0; i < 9; i++)
      stone(r() * (edge - 20), y + r() * 26, 18 + r() * 42, 28 + r() * 86);
  }
  plate("falls", 180, 1480, 360);

  // Headwater coming around the edge of the hero's rock face.
  for (let i = 0; i < 6; i++)
    pine(10 + r() * 84, 79, 25 + r() * 51, "#572724", true);
  for (let i = 0; i < 12; i++)
    stone(r() * 86, 79, 19 + r() * 29, 13 + r() * 22);
  path("M0 63 Q77 55 74 90 L74 111 H14 V91 Q12 81 0 81 Z", "#aedccc");
  for (let i = 0; i < 90; i++) {
    const t = r(),
      x = 14 + 60 * t,
      y = 82 - 19 * t;
    path(
      `M0 ${n(y)} Q${n(x)} ${n(y - 4)} ${n(x)} 92 v17`,
      i % 3 ? "#fff7d0" : "#509592",
      r() * 0.98,
      1.3,
    );
  }
  stone(75, 92, 27, 31);
  stone(-8, 91, 24, 14);
  plate("spring", 140, 115, 336);

  // A bowed curtain, pale along the sunlit edges, breaking up near the foot.
  // Coordinates are shared with the animated streaks in Waterfall.
  path("M9 0 H69 Q62 275 80 500 H0 Q14 250 9 0Z", "#ffedc9");
  for (let i = 0; i < 140; i++) {
    const t = r(),
      x = 9 + t * 60;
    path(
      `M${n(x)} 0 Q${n(13 + t * 50)} 260 ${n(80 * t)} 500`,
      ["#93c8bf", "#458f97", "#fff8de", "#fffef2"][i % 4],
      0.14 + r() * 0.6,
      0.45 + r() * 2.5,
    );
  }
  for (let i = 0; i < 90; i++) {
    const x = r() * 76;
    line(
      x,
      500,
      x + (38 - x) * 0.2,
      500 - r() * 128,
      "#fffae2",
      r(),
      1 + r() * 2,
    );
  }
  plate("torrent", 80, 500, 200);

  // The water hits each terrace at y=80. The rounded spillway at y=120
  // meets the next curtain, slightly offset to alternate sides of the pool.
  for (const [name, outlet, bank] of [
    ["upper", 34, 222],
    ["lower", 12, 255],
  ]) {
    const w = bank - 26;
    path(
      `M0 55 H${bank - 43} L${bank} 90 L${bank - 18} 118 L${bank - 64} 128 L143 131 L117 154 L0 168Z`,
      "#763027",
    );
    for (let i = 0; i < 115; i++) {
      const x = r() * bank;
      line(
        x,
        92,
        x - 18,
        156 - (52 * x) / bank + r() * 9,
        r() < 0.5 ? "#e17037" : "#47212a",
        r() * 0.8,
      );
    }
    for (let i = 0; i < 9; i++)
      stone(96 + r() * 63, 136 - r() * 11, 22 + r() * 28, 15 + r() * 21);
    for (let i = 0; i < 12; i++) {
      const x = 107 + r() * (bank - 127);
      pine(
        x,
        80,
        Math.min(name === "upper" ? 43 : 66, (bank - x) * 0.53) *
          (r() * 0.72 + 0.28),
        "#692a25",
        true,
      );
    }
    for (let i = 0; i < 17; i++) {
      const x = 92 + r() * (bank - 127);
      stone(x, 76 + r() * 10, 24 + r() * 23, 15 + r() * 17);
    }
    append(`<defs><linearGradient id="pool" x2="0" y2="1">
      <stop stop-color="#285866"/><stop offset=".4" stop-color="#59a9a2"/>
      <stop offset=".85" stop-color="#a3dcc3"/><stop offset="1" stop-color="#fff2cc"/>
      </linearGradient></defs>`);
    const pool = `M0 60 Q${w} 54 ${w} 83 Q${w + 6} 108 103 116 L0 119Z`;
    path(pool, "url(#pool)");
    append(
      `<clipPath id="pond"><path d="${pool}"/></clipPath><g clip-path="url(#pond)">`,
    );
    for (let i = 0; i < 230; i++) {
      const x = r() * w,
        y = 62 + r() * 56;
      line(
        x,
        y,
        x + 3 + r() * 35,
        y - 0.4,
        r() < 0.76 ? "#fff4c7" : "#286772",
        r() * 0.78,
        0.4 + r() * 1.25,
      );
    }
    append("</g>");
    for (let i = 0; i < 22; i++) {
      const x = outlet + 60 + r() * (bank - outlet - 86);
      const y = 119 - 31 * ((x - outlet - 60) / (bank - outlet - 86)) ** 2;
      stone(x, y + r() * 12, 14 + r() * 24, 7 + r() * 16);
    }
    for (let i = 0; i < 9; i++)
      stone(r() * outlet - 19, 121 + r() * 8, 15 + r() * 14, 7 + r() * 14);
    path(`M${outlet} 123 q0 -13 -9 -17 q33 5 78 -2 q-9 8 -9 19Z`, "#97d3c1");
    for (let i = 0; i < 89; i++) {
      const x = outlet + 60 * r();
      path(
        `M${n(x)} 122 q0 -${n(8 + r() * 9)} ${n((x - outlet - 30) * 0.38)} -${n(10 + r() * 12)}`,
        i % 4 ? "#fff8dc" : "#469590",
        r() * 0.95,
        1.3,
      );
    }
    path(`M${outlet} 120 h60 v24 h-60Z`, "#a6d5c4");
    for (let i = 0; i < 64; i++) {
      const x = outlet + r() * 60;
      line(x, 114 + r() * 8, x, 144, i % 4 ? "#fffcdf" : "#458f97", r(), 1.5);
    }
    plate(name + "-pool", 280, 170, 675);
  }

  // A rocky foot for the last drop. Leave open lake water under the spray.
  path("M0 0 L132 0 L147 23 L185 37 L176 47 L106 49 L0 45Z", "#6b3029");
  for (let i = 0; i < 22; i++)
    stone(80 + r() * 76, 34 + r() * 16, 14 + r() * 35, 11 + r() * 29);
  stone(81, 25, 47, 24);
  stone(106, 31, 39, 30);
  for (let i = 0; i < 72; i++) {
    const x = 50 + r() * 119,
      y = 50 + r() * r() * 24;
    line(
      x,
      y,
      x + r() * 65,
      y,
      r() < 0.6 ? "#ffefb9" : "#9b563b",
      r() * 0.7,
      1.4,
    );
  }
  plate("shore", 240, 80, 576);
  for (let i = 0; i < 195; i++) {
    const x = 92 + (r() - r()) * 80;
    const y = 57 - r() * r() * 43 * (1 - Math.abs(x - 92) / 98);
    const radius = y > 46 ? 2 + r() * 8 : r() * 2;
    append(
      `<circle cx="${n(x)}" cy="${n(y)}" r="${n(radius)}" fill="${i % 3 ? "#fffbe7" : "#cfebdc"}" opacity="${n(0.4 + r() * 0.6)}"/>`,
    );
  }
  plate("spray", 184, 80, 460);
}
