// Print the cliff face and the two independently moving edges of the cave.
export function cave({ r, edge, trace, path, plate, append }) {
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

  // A jagged joint between rock beds. The crystal cluster grows from the ledge.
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
}
