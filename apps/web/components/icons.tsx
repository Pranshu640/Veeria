const paths = {
  moon: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11M17 3v6m-3-3h6",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  reset: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
  branch:
    "M6 15V3m11 6q0 9-8 9M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  play: "M7 4l12 8-12 8Z",
  terminal: "m4 5 7 7-7 7m10 0h7",
  download: "M12 3v12m-5-5 5 5 5-5M4 20h16",
  menu: "M3 8h18M3 16h18",
  close: "M5 5l14 14M19 5 5 19",
  git: "M12 .7A11.6 11.6 0 0 0 8.3 23.3c.58.1.8-.25.8-.56v-2.18c-3.23.7-3.91-1.37-3.91-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.78 1.2 1.78 1.2 1.04 1.77 2.72 1.26 3.38.96.1-.75.4-1.26.74-1.55-2.58-.3-5.3-1.3-5.3-5.75 0-1.27.46-2.3 1.2-3.12-.12-.3-.51-1.48.12-3.08 0 0 .98-.32 3.2 1.19a11.1 11.1 0 0 1 5.83 0c2.22-1.5 3.2-1.19 3.2-1.19.63 1.6.24 2.78.12 3.08.75.82 1.2 1.85 1.2 3.12 0 4.47-2.72 5.45-5.31 5.74.42.36.79 1.07.79 2.16v3.19c0 .31.21.67.8.56A11.6 11.6 0 0 0 12 .7Z",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* Paint on the path: the global `a svg` / `button svg` rule resets fill on the svg. */}
      <path
        d={paths[name]}
        fill={name === "play" || name === "git" ? "currentColor" : "none"}
        strokeWidth={name === "git" ? 0 : 1.7}
      />
    </svg>
  );
}
