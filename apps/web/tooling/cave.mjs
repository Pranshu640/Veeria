// Print the cliff face and the two independently moving edges of the cave.
export function cave({ r, edge, trace, path, plate, append, ridge }) {
  const line = (a, b, c, opacity, width = 1) =>
    path(trace([a, b]), c, opacity, width);
  const mix = (p, q, t) => p.map((value, i) => value + (q[i] - value) * t);
  function facet(x, y, w, h, lit) {
    const top = [x + w * 0.34, y],
      shoulder = [x + w * 0.77, y + h * 0.16],
      tip = [x + w, y + h * 0.52],
      foot = [x + w * 0.52, y + h],
      notch = [x + w * 0.13, y + h * 0.77],
      ridge = [x + w * (0.31 + 0.28 * r()), y + h * 0.48];
    const poly = (points, color) => path(trace(points) + "Z", color);
    poly([[x, y + h * 0.3], top, shoulder, tip, foot, notch], "#111922");
    poly([top, shoulder, tip, ridge], lit ? "#9d5436" : "#34404a");
    poly([[x, y + h * 0.3], top, ridge, notch], lit ? "#452f2d" : "#202833");
    poly([ridge, tip, foot], lit ? "#613f37" : "#26313a");
    poly([notch, ridge, foot], "#17202a");
    const light = lit ? "#ffb567" : "#89969d";
    line(shoulder, tip, light, 0.68, 1.6);
    for (let i = 0; i < w * 0.24; i++) {
      const t = r();
      const a = mix(shoulder, tip, t);
      line(a, mix(a, mix(top, ridge, t), r() * 0.9), light, r() * 0.48);
      const b = mix(tip, foot, t);
      line(b, mix(b, ridge, r() * 0.76), "#11151c", r() * 0.77, 1.6);
    }
  }
  // Large beds of slate, then successively finer splits at either edge.
  path("M0 0H1600V3200H0Z", "#111b24");
  for (let i = 0; i < 170; i++) {
    facet(
      -210 + r() * 1700,
      -300 + r() * 3500,
      180 + r() * 385,
      140 + r() * 350,
      false,
    );
  }
  for (let side of [0, 1]) {
    append(side ? '<g transform="translate(1600 0) scale(-1 1)">' : "<g>");
    for (let y = -350; y < 3200; y += 96 + r() * 155) {
      const w = 205 + 105 * Math.cos(y / 490 + side * 2.7) + r() * 115;
      facet(-60, y, w, 230 + r() * 245, r() > 0.55);
      for (let j = 0; j < 6; j++)
        facet(
          -30 + r() * w * 0.54,
          y + r() * 199,
          32 + r() * 116,
          45 + r() * 148,
          r() > 0.7,
        );
    }
    append("</g>");
  }
  plate("slate", 1600, 3200, 1600);

  // A jagged joint between rock beds. The ore follows this same contour.
  const shelf = edge(
    [
      [-10, 50],
      [137, 89],
      [351, 82],
      [440, 119],
      [672, 145],
      [813, 120],
      [968, 145],
      [1200, 79],
      [1430, 105],
      [1610, 65],
    ],
    0.69,
  );
  path(trace(shelf) + "V220H0Z", "#111922");
  for (const [x, y] of shelf) {
    const length = r() * 53;
    line(
      [x, y],
      [x - length * 0.61, y + length],
      r() > 0.35 ? "#9a613d" : "#fbb868",
      r() * 0.58,
      1.6,
    );
  }
  for (let i = 0; i < 80; i++) {
    const [x, y] = shelf[Math.floor(r() * shelf.length)];
    facet(x, y - 10, 18 + r() * 49, 18 + r() * 42, r() > 0.63);
  }
  plate("ledge", 1600, 215, 2000);

  // Recessed arch and nearer overhang, each framing the same valley outside.
  for (const near of [false, true]) {
    const opening = near
      ? [
          [-10, 562],
          [198, 496],
          [299, 405],
          [340, 239],
          [460, 178],
          [557, 85],
          [798, 42],
          [930, 82],
          [1055, 67],
          [1194, 156],
          [1231, 268],
          [1340, 373],
          [1390, 513],
          [1610, 561],
        ]
      : [
          [-10, 557],
          [354, 491],
          [428, 402],
          [488, 290],
          [522, 222],
          [602, 175],
          [762, 134],
          [835, 171],
          [945, 141],
          [1066, 241],
          [1106, 363],
          [1197, 408],
          [1249, 510],
          [1610, 540],
        ];
    const rim = edge(opening, 1.2);
    const fill = near ? "#10171e" : "#56373a",
      light = near ? "#865039" : "#feb067";
    path(trace(rim) + "V-10H-10Z", fill);
    for (const [x, y] of rim) {
      const dx = (x - 800) / 630;
      const len = 15 + r() * 96;
      line(
        [x, y - 1],
        [x + dx * len * 0.82, y - len],
        light,
        0.1 + r() * 0.6,
        1.2,
      );
      if (r() < 0.049 && y < 330) {
        const h = 6 + r() ** 3 * (near ? 153 : 83),
          w = 4 + h * 0.125;
        path(
          trace([
            [x - w, y - w],
            [x, y + h],
            [x + w, y - w],
          ]) + "Z",
          fill,
        );
        line(
          [x, y + h],
          [x + (x > 800 ? -1 : 1) * w * 0.74, y],
          light,
          0.75,
          1.4,
        );
      }
    }
    for (let i = 0; i < 42; i++) {
      const x = r() * 1540;
      const y = (x - 800) ** 2 * 0.00073 + (near ? -100 : -33) - r() * 86;
      facet(x, y, 68 + r() * 109, 36 + r() * 95, !near);
    }
    const floor = edge(
      near
        ? [
            [-5, 353],
            [260, 430],
            [472, 493],
            [703, 542],
            [908, 554],
            [1072, 517],
            [1329, 453],
            [1605, 327],
          ]
        : [
            [-5, 324],
            [305, 401],
            [550, 428],
            [671, 451],
            [760, 475],
            [879, 503],
            [1010, 466],
            [1160, 426],
            [1605, 315],
          ],
      0.65,
    );
    path(trace(floor) + "V620H0Z", near ? "#0b1017" : "#342935");
    for (let i = 0; i < 95; i++) {
      const [x, y] = floor[Math.floor(r() * floor.length)];
      if (x > 634 && x < 984) continue;
      const h = 7 + r() ** 3 * 91;
      path(
        trace([
          [x - 16, y + 12],
          [x - 3, y - h],
          [x + 14, y + 15],
        ]) + "Z",
        near ? "#0b1017" : "#342935",
      );
      line([x - 3, y - h], [x + (x > 800 ? -12 : 10), y], light, 0.7, 1.3);
    }
    plate(near ? "cave" : "arch", 1600, 600, 2080);
  }
  // The bank straddles the join at y=72. Keep the lip above that point
  // even at the deepest notch, then let the strata fade into the wall.
  const bank = edge(
    [
      [-10, 8],
      [225, 22],
      [380, 43],
      [632, 61],
      [790, 40],
      [935, 31],
      [1076, 48],
      [1390, 22],
      [1610, 11],
    ],
    0.42,
  ).map(([x, y]) => [x, Math.min(y, 64)]);
  path(trace(bank) + "V260H-10Z", "#1b2429");
  for (let i = 0; i < 170; i++) {
    const [x, y] = bank[Math.floor(r() * bank.length)];
    const w = 36 + 155 * r();
    facet(x - w * 0.45, y + 12 + r() * 67, w, 36 + r() * 150, r() > 0.94);
  }
  for (const [x, y] of bank) {
    const h = 8 + r() ** 2 * 69;
    line(
      [x, y],
      [x - h * 0.4, y + h],
      r() > 0.8 ? "#dd8b50" : "#0f151a",
      r() * 0.45,
    );
    if (r() < 0.052)
      facet(x - 11, y - 3, 7 + r() * 30, 6 + r() * 27, r() > 0.76);
  }
  plate("bank", 1600, 250, 2000);

  // Strands of honey-coloured ore, fractured along the bedding planes.
  function vein(points, weight) {
    path(trace(points), "#090f15", 0.83, 9 * weight);
    path(trace(points), "#e25b23", 0.6, 2.5 * weight);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      for (let j = 0; j < Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.45; j++) {
        const [x, y] = mix(a, b, r());
        const d = (1.2 + r() ** 3 * 10) * weight;
        const off = (r() - 0.5) * (r() > 0.7 ? 62 : 14) * weight;
        append(
          `<g transform="translate(${x} ${y + off}) rotate(${r() * 105 - 60}) scale(${d})">`,
        );
        path("M-1 .2L-.6 -.5L.4 -.8L1 -.1L.3 .7L-.6 .85Z", "#ac4823");
        path("M-1 .2L-.6 -.5L.4 -.8L.1 .1L-.6 .85Z", "#ff9c32");
        path("M-.6 -.5L.4 -.8L1 -.1L.1 .1Z", "#fff3ac");
        append("</g>");
      }
    }
  }
  vein(
    [
      [1, 84],
      [72, 68],
      [109, 96],
      [187, 103],
      [224, 128],
      [318, 124],
      [355, 152],
      [439, 162],
      [491, 144],
      [540, 169],
      [643, 173],
      [718, 156],
      [747, 169],
      [816, 139],
      [870, 163],
      [952, 172],
      [1068, 136],
      [1140, 143],
      [1209, 114],
      [1267, 111],
      [1314, 132],
      [1420, 121],
      [1523, 94],
      [1600, 101],
    ],
    1,
  );
  vein(
    [
      [625, 210],
      [712, 175],
      [736, 189],
      [816, 139],
      [845, 147],
      [883, 126],
      [943, 139],
    ],
    0.69,
  );
  plate("amber", 1600, 215, 2000);
  vein(
    [
      [0, 273],
      [29, 214],
      [49, 209],
      [57, 183],
      [100, 165],
      [94, 129],
      [136, 83],
      [179, 71],
      [195, 42],
      [227, 36],
    ],
    1.28,
  );
  vein(
    [
      [6, 56],
      [34, 108],
      [64, 111],
      [94, 129],
      [140, 114],
      [170, 132],
    ],
    0.7,
  );
  vein(
    [
      [57, 183],
      [123, 191],
      [141, 210],
      [166, 206],
      [182, 228],
    ],
    0.54,
  );
  plate("ore", 240, 290, 480);
  // Pine silhouettes frame the lower edge of the open sky.
  ridge(
    [
      [-10, 54],
      [106, 128],
      [256, 150],
      [420, 228],
      [611, 239],
      [843, 278],
      [1150, 239],
      [1245, 194],
      [1388, 175],
      [1610, 66],
    ],
    0.32,
    "#0b1017",
    "#131620",
    0,
    0,
    0,
    94,
    true,
  );
  plate("firs", 1600, 325, 2100);
}
