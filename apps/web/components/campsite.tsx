"use client";
import { useRef, useState } from "react";
import {
  motion,
  useInView,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { switchSky } from "@/lib/theme";

export function Waterfall() {
  const cliff = useRef<HTMLDivElement>(null);
  const visible = useInView(cliff, { margin: "0px 0px 480px 0px" });
  return (
    <div
      ref={cliff}
      data-visible={visible}
      className="falls"
      aria-hidden="true"
    >
      <div className="shore" />
      <div className="drop spring">
        <svg
          className="torrent"
          viewBox="0 0 80 500"
          preserveAspectRatio="none"
        >
          {[3, 14, 21, 34, 41, 54].map((x, i) => (
            <path
              key={x}
              d={`M${9 + x} 0 Q${13 + (x * 5) / 6} 260 ${(x * 4) / 3} 500`}
              style={{
                animationDelay: -i * 0.23 + "s",
                animationDuration: 1.15 + i * 0.12 + "s",
              }}
            />
          ))}
        </svg>
        <svg className="splash" viewBox="0 0 184 80">
          <ellipse cx="92" cy="59" rx="59" ry="8" />
          <ellipse cx="92" cy="59" rx="59" ry="8" />
        </svg>
        <span className="mist" />
      </div>
    </div>
  );
}

function Fishing() {
  const [caught, setCaught] = useState(false);
  return (
    <button
      className="angler"
      aria-label="Go fishing with the cat"
      aria-pressed={caught}
      title={caught ? "Release the fish" : "Go fishing with the cat"}
      onClick={() => setCaught(!caught)}
    >
      <span className="frames" aria-hidden="true" />
      <svg viewBox="0 0 60 58" aria-hidden="true">
        <path d="M12 38 Q-20 -9 -57 5" stroke="#482922" strokeWidth="3" />
        <path d="M12 37 Q-21 -10 -57 4" stroke="#ffc06b" strokeWidth="1" />
        <g className="line">
          <path d="M-57 4V67" stroke="#fff7de" strokeWidth="1" />
          <circle cx="-57" cy="67" r="3.5" fill="#ff5c24" stroke="#fff7de" />
          <path
            className="ring"
            d="M-73 67a16 3 0 1 0 32 0a16 3 0 1 0 -32 0"
            stroke="#ffefc7"
          />
          <g
            className="trout"
            fill="#fa772c"
            stroke="#511d12"
            strokeWidth="1.5"
          >
            <path d="M-57 68Q-43 75 -57 86L-51 92H-63L-58 86Q-69 78 -57 68Z" />
            <circle cx="-55" cy="74" r="1" />
            <path d="M-62 77q4 4 10 0" stroke="#ffdc9c" />
          </g>
        </g>
      </svg>
    </button>
  );
}

export function Campsite() {
  const scene = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const visible = useInView(scene);
  const { scrollYProgress } = useScroll({
    target: scene,
    offset: ["start end", "end start"],
  });
  const pointer = useMotionValue(0);
  const drift = useSpring(pointer, { stiffness: 70, damping: 22 });
  const far = useTransform(drift, (v) => v * 5);
  const near = useTransform(drift, (v) => v * -13);
  const peaks = useTransform(scrollYProgress, [0, 1], ["9%", "-7%"]);
  const bank = useTransform(scrollYProgress, [0, 1], ["5%", "0%"]);
  return (
    <div
      id="lake"
      className="basin"
      data-visible={visible}
      ref={scene}
      onPointerMove={(e) => {
        if (!reduced && e.pointerType === "mouse")
          pointer.set((2 * e.clientX) / window.innerWidth - 1);
      }}
      onPointerLeave={() => pointer.set(0)}
    >
      <div className="vista">
        <div className="afterglow" />
        <motion.div className="peaks" style={{ x: far, y: peaks }} />
        <div className="lake" />
        <div className="reflection" />
        <div className="currents">
          {Array.from({ length: 12 }, (_, i) => (
            <i
              key={i}
              style={{
                left: ((i * 17) % 70) + "%",
                top: ((i * 31) % 92) + "%",
                animationDelay: -i * 0.65 + "s",
              }}
            />
          ))}
        </div>
        <svg
          className="ripples"
          preserveAspectRatio="none"
          viewBox="0 0 1600 550"
          aria-hidden="true"
        >
          <path d="M515 327h220M409 350h420M483 394h292M502 437h161" />
          <path d="M343 369h482M434 418h349M291 316h361M624 303h179" />
        </svg>
        <motion.div className="near-bank" style={{ x: near, y: bank }}>
          <div className="camp" />
          <Fishing />
          <button
            className="fire"
            onClick={() => switchSky()}
            aria-label="Switch day and night at the campfire"
            title="Switch day and night"
          >
            <svg viewBox="0 0 80 84" aria-hidden="true">
              <path
                fill="#fc4a12"
                d="M20 80Q0 70 15 35Q13 49 25 54C15 29 47 26 36 2Q59 16 54 43Q66 35 63 26Q85 62 59 80Z"
              />
              <path
                fill="#ffbb23"
                d="M26 79Q14 68 21 52L30 61Q27 41 46 25Q42 36 55 58L62 50Q69 77 53 79Z"
              />
              <path
                fill="#fffccc"
                d="M33 78Q24 67 39 49Q36 59 48 65L53 58Q56 75 48 78Z"
              />
            </svg>
            <i />
            <i />
            <i />
            <i />
          </button>
        </motion.div>
      </div>
    </div>
  );
}
