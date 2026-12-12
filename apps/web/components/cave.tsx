"use client";
import { useRef, useState } from "react";
import {
  motion,
  useScroll,
  useTransform,
  useReducedMotion,
  useMotionValueEvent,
} from "framer-motion";

function Lantern({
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

function Motes() {
  return (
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
  );
}

export function Cliff() {
  return (
    <>
      <div className="bedrock" aria-hidden="true" />
      <div className="deposits" aria-hidden="true">
        <i className="ore" />
        <i className="ore" />
        <i className="ore" />
        <i className="ore" />
      </div>
      <Lantern />
    </>
  );
}

export function OreSeam() {
  const [active, setActive] = useState(false);
  return (
    <div className="seam">
      <button
        type="button"
        aria-pressed={active}
        aria-label="Illuminate the amber vein"
        title={active ? "Dim the amber" : "Light the amber"}
        onClick={() => setActive(!active)}
      >
        <Motes />
      </button>
    </div>
  );
}

export function Cave() {
  const cave = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const { scrollYProgress: travel } = useScroll({
    target: cave,
    offset: ["start start", "end end"],
  });
  // Perspective projection. The nearer lip passes the camera first.
  const near = useTransform(travel, (t) => 1 / Math.max(0.25, 1 - 1.32 * t));
  const far = useTransform(travel, (t) => 1 / Math.max(0.22, 1 - 0.91 * t));
  const nearLight = useTransform(travel, [0.44, 0.57], [1, 0]);
  const farLight = useTransform(travel, [0.73, 0.86], [1, 0]);
  const mountain = useTransform(travel, [0, 1], ["0%", "32%"]);
  const distance = useTransform(travel, [0, 1], [1, 1.16]);
  const shore = useTransform(travel, [0, 1], [1, 1.46]);
  const sun = useTransform(travel, [0, 1], ["0svh", "18svh"]);
  const nameSize = useTransform(travel, [0, 0.55, 1], [0.28, 0.58, 1]);
  const nameHeight = useTransform(travel, [0, 1], ["0svh", "-3svh"]);
  const reveal = useTransform(travel, [0.43, 0.74], [0, 1]);
  // Once the hanging lantern has left the frame it must also leave tab order.
  const [passed, setPassed] = useState(false);
  useMotionValueEvent(travel, "change", (t) => setPassed(t > 0.39));

  return (
    <div ref={cave} id="cave" className="cavern">
      <div className="cave-view">
        <div className="outside" aria-hidden="true">
          <motion.div className="horizon-sun" style={{ y: sun }} />
          <motion.div
            className="sky-name"
            style={{ y: nameHeight, scale: nameSize, opacity: reveal }}
          >
            Veeria
          </motion.div>
          <motion.div
            className="distant"
            style={{ y: mountain, scale: distance }}
          >
            <div className="peaks" />
            <div className="lake" />
            <div className="reflection" />
          </motion.div>
          <motion.div className="pines" style={{ scale: shore }} />
          <motion.svg
            className="flock"
            style={{ opacity: reveal }}
            viewBox="0 0 120 65"
          >
            <path d="M6 22q12-4 19 5 1-8 14-11M67 15q7-1 12 5 3-7 11-7M50 48q6-3 10 1 1-6 10-7M99 33q5-1 7 2 2-4 7-4" />
          </motion.svg>
        </div>
        <motion.div
          className="arch"
          aria-hidden="true"
          style={{ scale: far, opacity: farLight }}
        />
        <motion.div
          className="rim"
          style={{ scale: near, opacity: nearLight }}
          inert={passed && !reduced}
        >
          <i className="ore" aria-hidden="true" />
          <Lantern name="cave" />
          <Motes />
        </motion.div>
      </div>
    </div>
  );
}
