"use client";
import { useRef, useState } from "react";
import { motion, useScroll, useTransform } from "framer-motion";

export function Lantern({
  name = "cliff",
  on = true,
}: {
  name?: string;
  on?: boolean;
}) {
  const [lit, setLit] = useState(on);
  return (
    <button
      type="button"
      className={"lantern " + name}
      aria-pressed={lit}
      aria-label={"Light the " + name + " lantern"}
      title={lit ? "Dim the lantern" : "Light the lantern"}
      onClick={() => setLit(!lit)}
    >
      <svg
        viewBox="0 0 72 108"
        aria-hidden="true"
        stroke="#21191b"
        strokeWidth="2"
      >
        <path
          d="M15 47Q6 10 36 7Q66 10 57 47"
          stroke="#a06136"
          strokeWidth="4"
          fill="none"
        />
        <path d="M26 17H46L49 32H23Z" fill="#a05227" />
        <path d="M22 26H50L60 40H12Z" fill="#b86a30" />
        <path d="M24 27L18 39H27L30 27Z" fill="#ffd586" stroke="none" />
        <path d="M14 41H58L54 86H18Z" fill={lit ? "#ffb544" : "#35424a"} />
        {lit && (
          <path
            className="wick"
            d="M28 80Q20 70 34 57L35 67Q44 58 39 48Q61 74 41 81Z"
            stroke="none"
            fill="#fffbd2"
          />
        )}
        <path
          d="M16 41L53 87M56 41L18 87M10 41H62M18 86H54"
          fill="none"
          stroke="#49261a"
          strokeWidth="3"
        />
        <path d="M18 85H54L61 99H11Z" fill="#824024" />
        <path d="M17 91H55" stroke="#ecaf57" />
      </svg>
    </button>
  );
}

export function CrystalSeam() {
  const [active, setActive] = useState(false);
  return (
    <div className="seam">
      <button
        type="button"
        aria-pressed={active}
        aria-label="Illuminate the crystal seam"
        title="Touch the crystals"
        onClick={() => setActive(!active)}
      >
        <svg viewBox="0 0 200 110" aria-hidden="true">
          {[
            [94, 0, 1.05],
            [70, -29, 0.75],
            [124, 30, 0.9],
            [47, -54, 0.54],
            [143, 57, 0.51],
            [115, 12, 0.54],
            [80, -12, 0.46],
          ].map(([x, angle, k]) => (
            <g
              key={x}
              transform={`translate(${x} 98) rotate(${angle}) scale(${k})`}
            >
              <path
                d="M-13 0L-15 -65L-2 -88L14 -66L12 0Z"
                fill="#307b89"
                stroke="#122830"
              />
              <path d="M-2 -88L-4 -61L-15 -65Z" fill="#c5fafa" />
              <path d="M-2 -88L14 -66L-4 -61Z" fill="#7feada" />
              <path d="M-4 -61L14 -66L12 0L0 -1Z" fill="#4bc6bc" />
              <path d="M-4 -61L0 -9M-12 -67L-2 -86" stroke="#ebfffd" />
            </g>
          ))}
        </svg>
        <i />
        <i />
        <i />
      </button>
    </div>
  );
}

export function Cave() {
  const cave = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: cave,
    offset: ["start end", "end end"],
  });
  const outside = useTransform(scrollYProgress, [0, 1], ["-9%", "3%"]);
  const rim = useTransform(scrollYProgress, [0, 1], ["8%", "0%"]);
  return (
    <div ref={cave} className="cavern">
      <div className="opening" aria-hidden="true">
        <motion.div className="beyond" style={{ y: outside }}>
          <div className="evening" />
          <div className="peaks" />
          <div className="lake" />
          <div className="reflection" />
        </motion.div>
        <div className="arch" />
        <motion.div className="rim" style={{ y: rim }} />
      </div>
      <Lantern name="cave" />
      <div className="motes" aria-hidden="true">
        {Array.from({ length: 19 }, (_, i) => (
          <i
            key={i}
            style={{
              left: 8 + ((i * 21) % 83) + "%",
              bottom: 9 + ((i * 7) % 46) + "%",
              animationDelay: -i * 1.7 + "s",
            }}
          />
        ))}
      </div>
    </div>
  );
}
