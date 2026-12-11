"use client";
import { useId, useState, useEffect } from "react";

// Original 16-pixel face and palette from apps/desktop/src/lumi/Lumi.tsx.
const palette: Record<string, string> = {
  k: "#201b18",
  O: "#ea903e",
  D: "#b96126",
  C: "#fff1dc",
  w: "#fffefa",
  p: "#f4b9a8",
  y: "#ffcb52",
  r: "#e45b30",
};
function grid(lines: string[]) {
  const paths: Record<string, string> = {};
  lines.forEach((row, y) => {
    for (const run of row.matchAll(/(.)\1*/g)) {
      const color = run[1];
      if (!palette[color]) continue;
      const length = run[0].length;
      paths[color] =
        (paths[color] || "") +
        "M" +
        run.index +
        " " +
        y +
        "h" +
        length +
        "v1h-" +
        length +
        "Z";
    }
  });
  return Object.entries(paths).map(([key, d]) => (
    <path key={key} d={d} fill={palette[key]} />
  ));
}
const face = grid([
  ".kk..........kk.",
  ".kpk........kpk.",
  ".kppkkkkkkkkppk.",
  ".kOOOODOODOOOOk.",
  "kOOOOODOODOOOOOk",
  "kOkkkkOOOOkkkkOk",
  "kOkwwkkkkkkwwkOk",
  "kOkwwkOOOOkwwkOk",
  "kOkkkkOOOOkkkkOk",
  "kOOOOOOppOOOOOOk",
  "kOOOOOkOOkOOOOOk",
  ".kOOOOOkkOOOOOk.",
  "..kkOOOOOOOOkk..",
  "...kCCCCCCCCk...",
  "...kkkkkkkkkk...",
]);
const body = grid([
  "...kkkkkkkkkk...",
  "..kOOOOOOOOOOk..",
  "..kOOCCCCCCOOk..",
  "..kDDCCyyCCDDk..",
  ".kOOOCCCCCCOOOk.",
  ".kDOOkCCCCkOODk.",
  ".kDOOkCCCCkOODk.",
  ".kOOOkOkkOkOOOk.",
  ".kOODkOkkOkDOOk.",
  "kCCkkCCkkCCkkCCk",
  "kCCkCCCkkCCCkCCk",
  ".kkkkkkkkkkkkkk.",
]);
const tail = grid([
  "......kkk.",
  ".....kCCCk",
  ".....kCCCk",
  ".....kOOOk",
  "......kDDk",
  "......kDDk",
  "......kOOk",
  ".....kOOOk",
  "....kOODk.",
  "kkkkOODDk.",
  "OOODDOOk..",
  "OOODDOk...",
  "kkkkkk....",
]);
const ball = grid([
  "...kkkk...",
  "..kryyrk..",
  ".krryryrk.",
  "kryryrryrk",
  "krryryrrrk",
  "kyrryryryk",
  "kryrryrrrk",
  ".kryrryrk.",
  "..krrrrk..",
  "...kkkk...",
]);
const paw = grid([
  "..k.k..",
  "k.k.k.k",
  "k..k..k",
  "..kkk..",
  ".kkkkk.",
  ".kk.kk.",
]);
export function Prints() {
  return (
    <span className="prints" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <svg key={i} viewBox="0 0 7 6" shapeRendering="crispEdges">
          {paw}
        </svg>
      ))}
    </span>
  );
}
export function Lumi({
  pose,
  tip,
}: {
  pose: "look" | "play" | "nap" | "walk" | "peek";
  tip: string;
}) {
  const [active, setActive] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setActive(false), 4800);
    return () => clearTimeout(timer);
  }, [active]);
  return (
    <div className={"lumi " + pose + (active ? " petted" : "")}>
      <Prints />
      <svg
        className="fluff"
        aria-hidden="true"
        viewBox="0 0 25 14"
        fill="none"
        stroke="#dd873a"
        strokeWidth="1.6"
        strokeLinecap="round"
      >
        <path d="M2 4q4 1 6 6m4-2q0-5 5-6m2 8q1 2 4 1" />
      </svg>
      <button
        type="button"
        className="kitten"
        aria-label={
          pose === "play"
            ? "Roll Lumi’s yarn"
            : pose === "nap"
              ? "Wake Lumi"
              : "Pet Lumi"
        }
        aria-expanded={active}
        aria-controls={id}
        onClick={() => setActive(!active)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setActive(false);
        }}
        onBlur={() => setActive(false)}
      >
        <svg
          className="cat"
          viewBox="0 0 32 28"
          shapeRendering="crispEdges"
          aria-hidden="true"
        >
          <g className="tail">
            <g transform="translate(16 13)">{tail}</g>
          </g>
          <g className="body" transform="translate(3 14)">
            {body}
          </g>
          <g className="head">
            <g transform="translate(3 2)">
              {face}
              <path
                className="eyes"
                fill="#201b18"
                d="M4 6h1v1H4zM11 6h1v1h-1z"
              />
              <path
                className="blink"
                fill="#201b18"
                d="M3 7h2v1H3zM11 7h2v1h-2z"
              />
            </g>
          </g>
          <path
            className="heart"
            fill="#e55027"
            d="M21 4h1V3h2v1h1v1h1V4h1V3h2v1h1v3h-1v1h-1v1h-1v1h-1v1h-1v-1h-1V9h-1V8h-1V7h-1Z"
          />
        </svg>
        {pose === "play" && (
          <svg className="strand" viewBox="0 0 86 26" aria-hidden="true">
            <path
              d="M84 20C76 19 66 27 64 14C62 1 76 9 65 17S42 12 33 18S15 23 2 19"
              pathLength="1"
            />
          </svg>
        )}
        {pose === "play" && (
          <svg
            className="wool"
            viewBox="0 0 10 10"
            aria-hidden="true"
            shapeRendering="crispEdges"
          >
            {ball}
          </svg>
        )}
        {pose === "nap" && !active && (
          <span className="zzz" aria-hidden="true">
            z Z
          </span>
        )}
      </button>
      <span id={id} role="status" className="speech">
        {active ? tip : ""}
      </span>
    </div>
  );
}
